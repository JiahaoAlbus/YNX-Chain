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
