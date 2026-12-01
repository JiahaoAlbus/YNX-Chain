export function createBreakpointSync() {
  const sent = new Map<string, string>();
  const pending = new Map<number, { path: string; value: string }>();
  const inFlight = new Set<string>();
  let initialRegistered = false, configured = false, initialized = false;
  return {
    reset() { sent.clear(); pending.clear(); inFlight.clear(); initialRegistered = false; configured = false; initialized = false; },
    initialize() { if (initialized) return false; initialized = true; return true; },
    changed(path: string, lines: number[]) { return !inFlight.has(path) && sent.get(path) !== JSON.stringify(lines); },
    markSent(path: string, lines: number[], id: number) {
      if (inFlight.has(path) || pending.has(id)) throw new Error('Breakpoint request already in flight');
      inFlight.add(path); pending.set(id, { path, value: JSON.stringify(lines) });
    },
    markInitial() { initialRegistered = true; },
    finishRequest(id: unknown) {
      if (typeof id !== 'number') return false;
      const entry = pending.get(id);
      if (!entry) return false;
      pending.delete(id); inFlight.delete(entry.path); sent.set(entry.path, entry.value);
      return true;
    },
    claimConfiguration() {
      if (initialRegistered && !configured && pending.size === 0) { configured = true; return true; }
      return false;
    },
  };
}
