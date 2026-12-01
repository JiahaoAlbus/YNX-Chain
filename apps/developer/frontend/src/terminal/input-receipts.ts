type ReceiptStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };
export type InputReceiptState = { version: 1; sessionId: string; nextInputId: number; pending: number[]; legacyUnknown: boolean };

// This is a per-tab warning aid, not proof of PTY delivery. Never store input.
export function createInputReceiptStore(storage: ReceiptStorage, key: string, sessionId: string) {
  const validate = (value: InputReceiptState) => {
    if (!value || value.version !== 1 || value.sessionId !== sessionId || !Number.isSafeInteger(value.nextInputId) || value.nextInputId < 1 ||
      !Array.isArray(value.pending) || value.pending.length > 4096 || value.pending.some(id => !Number.isSafeInteger(id) || id < 1 || id >= value.nextInputId) ||
      new Set(value.pending).size !== value.pending.length || typeof value.legacyUnknown !== 'boolean') throw Error('Terminal input receipt record is invalid; original input remains unconfirmed.');
    return value;
  };
  const read = (): InputReceiptState => {
    const raw = storage.getItem(key);
    if (raw === null) return { version: 1, sessionId, nextInputId: 1, pending: [], legacyUnknown: false };
    try { return validate(JSON.parse(raw)); } catch { throw Error('Terminal input receipt record is invalid; original input remains unconfirmed.'); }
  };
  return {
    read,
    write(value: InputReceiptState, previous: InputReceiptState) {
      const current = read(); validate(previous); validate(value);
      if (current.nextInputId !== previous.nextInputId || current.legacyUnknown !== previous.legacyUnknown ||
        current.pending.length !== previous.pending.length || current.pending.some((id, index) => id !== previous.pending[index]))
        throw Error('Terminal input receipt record changed; original input remains unconfirmed.');
      storage.setItem(key, JSON.stringify(value));
    },
  };
}
export type InputReceiptStore = ReturnType<typeof createInputReceiptStore>;

// A missing record is not proof that a separately stopped terminal had no input.
export function assertStoredTerminalInputHandoff(storage: ReceiptStorage, terminalKey: string, sessionId: string): void {
  const key = `${terminalKey}:input:${sessionId}`;
  if (storage.getItem(key) === null) throw Error('Terminal input handoff is unknown. The original session identity is retained.');
  const state = createInputReceiptStore(storage, key, sessionId).read();
  if (state.pending.length || state.legacyUnknown) throw Error('Terminal input handoff is unconfirmed. The original session identity is retained.');
}

export function recordTerminalInputSeal(storage: ReceiptStorage, terminalKey: string, sessionId: string, seal: string): void {
  if (!/^[0-9a-f-]{36}$/.test(sessionId) || !/^[0-9a-f-]{36}$/.test(seal)) throw Error('Terminal input seal identity is invalid.');
  const key = `${terminalKey}:seal:${sessionId}`, raw = JSON.stringify({ version: 1, sessionId, seal }), previous = storage.getItem(key);
  if (previous !== null && previous !== raw) throw Error('The original terminal input seal changed. Recovery is retained.');
  if (previous === null) storage.setItem(key, raw);
  if (storage.getItem(key) !== raw) throw Error('The original terminal input seal could not be retained.');
}

export function assertStoredTerminalInputSeal(storage: ReceiptStorage, terminalKey: string, sessionId: string, receipt: unknown): void {
  const raw = storage.getItem(`${terminalKey}:seal:${sessionId}`);
  if (raw === null || !receipt || typeof receipt !== 'object' || !('inputSeal' in receipt) || typeof receipt.inputSeal !== 'string') throw Error('Terminal input seal is unconfirmed. The original session identity is retained.');
  const expected = JSON.stringify({ version: 1, sessionId, seal: receipt.inputSeal });
  if (!/^[0-9a-f-]{36}$/.test(receipt.inputSeal) || raw !== expected) throw Error('Terminal input seal does not match the original session. Recovery is retained.');
}

export function assertRuntimeTerminalStopPrepared(storage: ReceiptStorage, projectId: string, session: { sessionId: string; runtimeId?: string | null }): void {
  const key = `ynx-code-terminal:${projectId}:${session.runtimeId || 'local'}`;
  try { assertStoredTerminalInputHandoff(storage, key, session.sessionId); }
  catch { throw Error('Open the original terminal and stop it there first; its input handoff is unconfirmed.'); }
  const raw = storage.getItem(`${key}:seal:${session.sessionId}`);
  let seal: unknown;
  try { seal = raw === null ? undefined : JSON.parse(raw).seal; } catch { /* Invalid proof is retained. */ }
  if (typeof seal !== 'string') throw Error('Open the original terminal and stop it there first; its input seal is unavailable.');
  assertStoredTerminalInputSeal(storage, key, session.sessionId, { inputSeal: seal });
}
