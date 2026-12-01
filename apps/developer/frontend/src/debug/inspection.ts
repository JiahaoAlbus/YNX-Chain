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
  const requests = new Map<number, { reference: number | null; offset: number }>(), pending = new Set<number>();
  return {
    reset() { requests.clear(); pending.clear(); },
    hasPending(reference: number) { return pending.has(reference); },
    track(id: number, reference: number | null, offset = 0) { requests.set(id, { reference, offset }); if (reference !== null) pending.add(reference); },
    take(id: number) { const item = requests.get(id); requests.delete(id); if (item?.reference != null) pending.delete(item.reference); return item; },
  };
}
