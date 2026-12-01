import type { InputReceiptState, InputReceiptStore } from './input-receipts';

type TerminalSocket = { readonly readyState: number; send(data: string): void };
// A JSON string can expand each UTF-16 code unit to six ASCII bytes. Keep
// each encoded frame below the service's 64 KiB WebSocket limit.
const INPUT_CHUNK_UNITS = 8192;

export function createTerminalConnectionState() {
  let phase: 'active' | 'recovery' | 'stopping' | 'stopped' = 'active';
  let stopInFlight = false;
  return {
    requireRecovery: () => { phase = 'recovery'; return stopInFlight ? 'stopping' as const : 'recovery' as const; },
    beginStop: () => { if (stopInFlight || phase === 'stopped') return null; stopInFlight = true; phase = 'stopping'; return 'stopping' as const; },
    canCompleteFromExit: () => !stopInFlight && phase === 'active',
    canAdmitInput: () => !stopInFlight && phase === 'active',
    stopFailed: () => { stopInFlight = false; phase = 'recovery'; return 'recovery' as const; },
    completed: () => { stopInFlight = false; phase = 'stopped'; return 'stopped' as const; },
    closed: () => stopInFlight ? 'stopping' as const : phase === 'active' ? 'detached' as const : phase,
  };
}

export function suspendTerminalInput(channel: { detach(): number } | undefined | null, terminal: { options: { disableStdin?: boolean } } | undefined | null): number {
  const pending = channel?.detach() || 0;
  if (terminal) terminal.options.disableStdin = true;
  return pending;
}

export function assertTerminalInputHandoff(channel: { detach(): number } | undefined | null): void {
  if (!channel || channel.detach() > 0) throw new Error('Terminal input handoff is unconfirmed. The original session identity and input receipts are retained.');
}

// An open WebSocket does not yet mean that the server has attached the PTY.
export function createTerminalChannel(socket: TerminalSocket) {
  let ready = false;
  let receiptSupport = false, unconfirmedLegacyInput = false;
  let sealSupport = false, handoffSupport = false, sealSession: string | undefined, sealToken: string | undefined;
  let sealWait: { sessionId: string; resolve: (token: string) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  let handoffWait: { sessionId: string; resolve: (token: string) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  let handoffSession: string | undefined, handoffToken: string | undefined;
  let nextInputId = 1;
  const pendingInputs = new Set<number>();
  let receiptStore: InputReceiptStore | undefined, receiptState: InputReceiptState | undefined;
  const persist = (next: number, pending: number[], legacy: boolean) => {
    if (!receiptStore || !receiptState) return;
    const updated = { ...receiptState, nextInputId: next, pending, legacyUnknown: legacy };
    receiptStore.write(updated, receiptState);
    receiptState = updated;
  };
  const send = (frame: object) => {
    if (!ready || socket.readyState !== 1) return false;
    socket.send(JSON.stringify(frame));
    return true;
  };
  const sendInput = (data: string) => {
    if (!ready || socket.readyState !== 1) return false;
    if (!receiptSupport) { persist(nextInputId, [...pendingInputs], true); unconfirmedLegacyInput = true; return send({ type: 'input', data }); }
    if (!Number.isSafeInteger(nextInputId + 1) || pendingInputs.size >= 4096) return false;
    const inputId = nextInputId;
    persist(inputId + 1, [...pendingInputs, inputId], unconfirmedLegacyInput);
    nextInputId++;
    pendingInputs.add(inputId);
    socket.send(JSON.stringify({ type: 'input', data, inputId }));
    return true;
  };
  return {
    admit: (supportsReceipts = false, store?: InputReceiptStore, supportsSeal = false, supportsHandoff = false) => {
      const saved = store?.read();
      receiptStore = store; receiptState = saved;
      if (saved) {
        nextInputId = saved.nextInputId; unconfirmedLegacyInput = saved.legacyUnknown;
        pendingInputs.clear(); for (const id of saved.pending) pendingInputs.add(id);
      }
      receiptSupport = supportsReceipts; sealSupport = supportsSeal; handoffSupport = supportsHandoff; ready = true;
      return pendingInputs.size + Number(unconfirmedLegacyInput);
    },
    detach: () => { ready = false; if (sealWait) { clearTimeout(sealWait.timer); sealWait.reject(new Error('Terminal input seal is unconfirmed.')); sealWait = undefined; } if (handoffWait) { clearTimeout(handoffWait.timer); handoffWait.reject(new Error('Terminal reattachment is unconfirmed.')); handoffWait = undefined; } handoffSession = undefined; handoffToken = undefined; return pendingInputs.size + Number(unconfirmedLegacyInput); },
    supportsSeal: () => sealSupport,
    supportsHandoff: () => handoffSupport,
    canPrepareReattach: () => handoffSupport && (ready || Boolean(handoffSession)) && socket.readyState === 1 && !sealWait && !handoffWait && pendingInputs.size === 0 && !unconfirmedLegacyInput,
    canRetryReattach: () => Boolean(handoffSession) && socket.readyState === 1 && !handoffWait,
    seal: (sessionId: string): Promise<string> => {
      if (sealToken && sealSession === sessionId) return Promise.resolve(sealToken);
      if (!sealSupport || (!ready && sealSession !== sessionId) || socket.readyState !== 1 || sealWait || handoffWait || handoffSession) return Promise.reject(new Error('Terminal input seal is unavailable.'));
      sealSession = sessionId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { sealWait = undefined; reject(new Error('Terminal input seal is unconfirmed.')); }, 15000);
        sealWait = { sessionId, resolve, reject, timer };
        try { socket.send(JSON.stringify({ type: 'seal-input' })); ready = false; }
        catch { clearTimeout(timer); sealWait = undefined; ready = false; reject(new Error('Terminal input seal is unconfirmed.')); }
      });
    },
    sealed: (sessionId: unknown, token: unknown) => {
      if (!sealSession || sessionId !== sealSession || typeof token !== 'string' || !/^[0-9a-f-]{36}$/.test(token) || (sealToken && sealToken !== token)) {
        if (sealWait) { clearTimeout(sealWait.timer); sealWait.reject(new Error('Terminal input seal identity is invalid.')); sealWait = undefined; }
        return false;
      }
      sealToken = token;
      if (sealWait) { const waiting = sealWait; sealWait = undefined; clearTimeout(waiting.timer); waiting.resolve(token); }
      return true;
    },
    prepareReattach: (sessionId: string): Promise<string> => {
      if (handoffToken && handoffSession === sessionId) return Promise.resolve(handoffToken);
      if (!handoffSupport || (!ready && handoffSession !== sessionId) || socket.readyState !== 1 || sealWait || handoffWait || pendingInputs.size || unconfirmedLegacyInput) return Promise.reject(new Error('Terminal input history must be confirmed before reattaching.'));
      handoffSession = sessionId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { handoffWait = undefined; reject(new Error('Terminal reattachment is unconfirmed.')); }, 15000);
        handoffWait = { sessionId, resolve, reject, timer };
        try { socket.send(JSON.stringify({ type: 'prepare-reattach' })); ready = false; }
        catch { clearTimeout(timer); handoffWait = undefined; ready = false; reject(new Error('Terminal reattachment is unconfirmed.')); }
      });
    },
    reattachPrepared: (sessionId: unknown, token: unknown) => {
      if (!handoffSession || sessionId !== handoffSession || typeof token !== 'string' || !/^[0-9a-f-]{36}$/.test(token) || (handoffToken && handoffToken !== token)) {
        if (handoffWait) { clearTimeout(handoffWait.timer); handoffWait.reject(new Error('Terminal reattachment identity is invalid.')); handoffWait = undefined; }
        return false;
      }
      handoffToken = token;
      if (handoffWait) { const waiting = handoffWait; handoffWait = undefined; clearTimeout(waiting.timer); waiting.resolve(token); }
      return true;
    },
    accepted: (inputId: number) => {
      if (!pendingInputs.has(inputId)) return false;
      persist(nextInputId, [...pendingInputs].filter(id => id !== inputId), unconfirmedLegacyInput);
      return pendingInputs.delete(inputId);
    },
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
