export function createBreakpointSync() {
  const sent = new Map<string, string>();
  const pending = new Set<number>();
  let initialRegistered = false, configured = false, initialized = false;
  return {
    reset() { sent.clear(); pending.clear(); initialRegistered = false; configured = false; initialized = false; },
    initialize() { if (initialized) return false; initialized = true; return true; },
    changed(path: string, lines: number[]) { return sent.get(path) !== JSON.stringify(lines); },
    markSent(path: string, lines: number[]) { sent.set(path, JSON.stringify(lines)); },
    track(id: number) { if (!configured) pending.add(id); },
    markInitial() { initialRegistered = true; },
    finishRequest(id: unknown) {
      if (typeof id !== 'number' || !pending.delete(id)) return false;
      if (initialRegistered && !configured && pending.size === 0) { configured = true; return true; }
      return false;
    },
  };
}
