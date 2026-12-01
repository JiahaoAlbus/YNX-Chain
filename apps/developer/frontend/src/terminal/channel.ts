type TerminalSocket = { readonly readyState: number; send(data: string): void };
// A JSON string can expand each UTF-16 code unit to six ASCII bytes. Keep
// each encoded frame below the service's 64 KiB WebSocket limit.
const INPUT_CHUNK_UNITS = 8192;

// An open WebSocket does not yet mean that the server has attached the PTY.
export function createTerminalChannel(socket: TerminalSocket) {
  let ready = false;
  let receiptSupport = false, unconfirmedLegacyInput = false;
  let nextInputId = 1;
  const pendingInputs = new Set<number>();
  const send = (frame: object) => {
    if (!ready || socket.readyState !== 1) return false;
    socket.send(JSON.stringify(frame));
    return true;
  };
  const sendInput = (data: string) => {
    if (!ready || socket.readyState !== 1) return false;
    if (!receiptSupport) { unconfirmedLegacyInput = true; return send({ type: 'input', data }); }
    if (!Number.isSafeInteger(nextInputId) || pendingInputs.size >= 4096) return false;
    const inputId = nextInputId++;
    pendingInputs.add(inputId);
    socket.send(JSON.stringify({ type: 'input', data, inputId }));
    return true;
  };
  return {
    admit: (supportsReceipts = false) => { receiptSupport = supportsReceipts; ready = true; },
    detach: () => { ready = false; return pendingInputs.size + Number(unconfirmedLegacyInput); },
    accepted: (inputId: number) => pendingInputs.delete(inputId),
    input: (data: string) => {
      if (!data.length) return sendInput(data);
      for (let start = 0; start < data.length;) {
        let end = Math.min(start + INPUT_CHUNK_UNITS, data.length);
        if (end < data.length && data.charCodeAt(end - 1) >= 0xd800 && data.charCodeAt(end - 1) <= 0xdbff && data.charCodeAt(end) >= 0xdc00 && data.charCodeAt(end) <= 0xdfff) end--;
        if (!sendInput(data.slice(start, end))) return false;
        start = end;
      }
      return true;
    },
    resize: (cols: number, rows: number) => Number.isInteger(cols) && Number.isInteger(rows)
      ? send({ type: 'resize', cols: Math.max(20, Math.min(cols, 400)), rows: Math.max(5, Math.min(rows, 200)) })
      : false,
  };
}
