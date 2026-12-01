// Updates are kept until the original connection acknowledges them. This is
// intentionally an in-memory guard, not a durable recovery journal.
export function createCollaborationUpdateLedger(maxUpdates = 128, maxBytes = 4 * 1024 * 1024) {
  const pending: { id: string; update: Uint8Array }[] = [];
  let paused = false, bytes = 0, checkpointPending: string | null = null;
  return {
    stage(update: Uint8Array, id: string): boolean {
      if (paused) return false;
      if (!id || pending.some(item => item.id === id) || pending.length >= maxUpdates || bytes + update.byteLength > maxBytes) { paused = true; return false; }
      const copy = update.slice(); pending.push({ id, update: copy }); bytes += copy.byteLength; return true;
    },
    acknowledge(id: unknown): boolean {
      if (paused) return false;
      const entry = pending[0];
      if (!entry || entry.id !== id) { paused = true; return false; }
      pending.shift(); bytes -= entry.update.byteLength; return true;
    },
    pause() { paused = true; },
    beginCheckpoint(id: string): boolean {
      if (paused || pending.length || checkpointPending || !id) return false;
      checkpointPending = id; return true;
    },
    acknowledgeCheckpoint(id: unknown): boolean {
      if (paused) return false;
      if (!checkpointPending || checkpointPending !== id) { paused = true; return false; }
      checkpointPending = null; return true;
    },
    hasCheckpoint() { return checkpointPending !== null; },
    isPaused() { return paused; },
    pendingCount() { return pending.length; },
    pendingBytes() { return bytes; },
  };
}
