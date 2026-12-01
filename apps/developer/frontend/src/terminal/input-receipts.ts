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
  return {
    read(): InputReceiptState {
      const raw = storage.getItem(key);
      if (raw === null) return { version: 1, sessionId, nextInputId: 1, pending: [], legacyUnknown: false };
      try { return validate(JSON.parse(raw)); } catch { throw Error('Terminal input receipt record is invalid; original input remains unconfirmed.'); }
    },
    write(value: InputReceiptState) { storage.setItem(key, JSON.stringify(validate(value))); },
  };
}
export type InputReceiptStore = ReturnType<typeof createInputReceiptStore>;
