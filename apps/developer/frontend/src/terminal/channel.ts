type TerminalSocket = { readonly readyState: number; send(data: string): void };

// An open WebSocket does not yet mean that the server has attached the PTY.
export function createTerminalChannel(socket: TerminalSocket) {
  let ready = false;
  const send = (frame: object) => {
    if (!ready || socket.readyState !== 1) return false;
    socket.send(JSON.stringify(frame));
    return true;
  };
  return {
    admit: () => { ready = true; },
    detach: () => { ready = false; },
    input: (data: string) => send({ type: 'input', data }),
    resize: (cols: number, rows: number) => Number.isInteger(cols) && Number.isInteger(rows)
      ? send({ type: 'resize', cols: Math.max(20, Math.min(cols, 400)), rows: Math.max(5, Math.min(rows, 200)) })
      : false,
  };
}
