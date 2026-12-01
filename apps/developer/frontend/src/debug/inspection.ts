// Requests are invalidated whenever execution resumes or another frame is selected.
export function createDebugInspection() {
  const requests = new Set<number>();
  return {
    reset() { requests.clear(); },
    track(id: number) { requests.add(id); },
    accept(id: unknown) {
      if (typeof id !== 'number' || !requests.has(id)) return false;
      requests.delete(id); return true;
    },
  };
}

export function createVariableRequests() {
  const requests = new Map<number, number | null>(), pending = new Set<number>();
  return {
    reset() { requests.clear(); pending.clear(); },
    hasPending(reference: number) { return pending.has(reference); },
    track(id: number, reference: number | null) { requests.set(id, reference); if (reference !== null) pending.add(reference); },
    take(id: number) { const reference = requests.get(id); requests.delete(id); if (reference !== undefined && reference !== null) pending.delete(reference); return reference; },
  };
}
