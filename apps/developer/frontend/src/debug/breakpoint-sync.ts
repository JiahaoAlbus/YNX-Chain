export function createBreakpointSync() {
  const sent = new Map<string, string>();
  const pending = new Map<number, { path: string; value: string }>();
  const inFlight = new Set<string>();
  const failed = new Map<string, string>();
  let initialRegistered = false, configured = false, initialized = false;
  return {
    reset() { sent.clear(); pending.clear(); inFlight.clear(); failed.clear(); initialRegistered = false; configured = false; initialized = false; },
    initialize() { if (initialized) return false; initialized = true; return true; },
    changed(path: string, lines: number[]) { const value = JSON.stringify(lines); return !inFlight.has(path) && (failed.has(path) ? failed.get(path) !== value : sent.get(path) !== value); },
    markSent(path: string, lines: number[], id: number) {
      if (inFlight.has(path) || pending.has(id)) throw new Error('Breakpoint request already in flight');
      failed.delete(path); inFlight.add(path); pending.set(id, { path, value: JSON.stringify(lines) });
    },
    markInitial() { initialRegistered = true; },
    pendingInfo(id: unknown) { return typeof id === 'number' ? pending.get(id) : undefined; },
    finishRequest(id: unknown) {
      if (typeof id !== 'number') return false;
      const entry = pending.get(id);
      if (!entry) return false;
      pending.delete(id); inFlight.delete(entry.path); sent.set(entry.path, entry.value);
      return true;
    },
    failRequest(id: unknown) {
      if (typeof id !== 'number') return false;
      const entry = pending.get(id);
      if (!entry) return false;
      pending.delete(id); inFlight.delete(entry.path); failed.set(entry.path, entry.value);
      return true;
    },
    hasFailures() { return failed.size > 0; },
    retryFailures() { for (const path of failed.keys()) sent.delete(path); failed.clear(); },
    claimConfiguration() {
      if (initialRegistered && !configured && pending.size === 0 && failed.size === 0) { configured = true; return true; }
      return false;
    },
  };
}
