// Execution events supersede an earlier control response, even if it arrives late.
export function createControlRequest() {
  let pending: number | undefined;
  return {
    reset() { pending = undefined; },
    begin(id: number) { if (pending !== undefined) return false; pending = id; return true; },
    observeEvent() { pending = undefined; },
    settle(id: unknown) { if (typeof id !== 'number' || pending !== id) return false; pending = undefined; return true; },
    hasPending() { return pending !== undefined; },
  };
}
