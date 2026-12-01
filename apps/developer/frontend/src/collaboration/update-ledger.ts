export type CollaborationUpdateReceipt = { id: string; status: "confirmed" | "unknown" | "mismatch" };
export type CollaborationCheckpointReceipt = { id: string; status: "confirmed" | "workspace-confirmed-room-unknown" | "unknown" | "mismatch"; revision?: number };

export function inspectCollaborationCheckpoint(id: string, value: unknown): CollaborationCheckpointReceipt {
  if (!value || typeof value !== "object") return { id, status: "unknown" };
  const receipt = value as { operationId?: unknown; status?: unknown; revision?: unknown };
  if (receipt.operationId !== id) return { id, status: "mismatch" };
  if (receipt.status === "unknown") return { id, status: "unknown" };
  if (receipt.status === "mismatch") return { id, status: "mismatch" };
  if ((receipt.status === "confirmed" || receipt.status === "workspace-confirmed-room-unknown") && Number.isSafeInteger(receipt.revision) && Number(receipt.revision) > 0)
    return { id, status: receipt.status, revision: Number(receipt.revision) };
  return { id, status: "unknown" };
}

export async function inspectCollaborationUpdates(
  pending: { id: string; update: Uint8Array }[],
  lookup: (id: string) => Promise<unknown>,
  digest: (update: Uint8Array) => Promise<string>,
): Promise<CollaborationUpdateReceipt[]> {
  const results: CollaborationUpdateReceipt[] = [];
  for (const entry of pending) {
    try {
      const [value, expected] = await Promise.all([lookup(entry.id), digest(entry.update)]);
      if (!value || typeof value !== "object" || !("status" in value) || value.status !== "confirmed") { results.push({ id: entry.id, status: "unknown" }); continue; }
      const receipt = value as { operationId?: unknown; updateSha256?: unknown };
      results.push({ id: entry.id, status: receipt.operationId === entry.id && receipt.updateSha256 === expected ? "confirmed" : "mismatch" });
    } catch { results.push({ id: entry.id, status: "unknown" }); }
  }
  return results;
}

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
    checkpointId() { return checkpointPending; },
    isPaused() { return paused; },
    pendingCount() { return pending.length; },
    pendingBytes() { return bytes; },
    snapshot() { return pending.map(entry => ({ id: entry.id, update: entry.update.slice() })); },
  };
}
