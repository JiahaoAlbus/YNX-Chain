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
  pending: { id: string; update: Uint8Array | null; digest?: string }[],
  lookup: (id: string) => Promise<unknown>,
  digest: (update: Uint8Array) => Promise<string>,
): Promise<CollaborationUpdateReceipt[]> {
  const results: CollaborationUpdateReceipt[] = [];
  for (const entry of pending) {
    try {
      const [value, expected] = await Promise.all([lookup(entry.id), entry.update ? digest(entry.update) : Promise.resolve(entry.digest)]);
      if (!value || typeof value !== "object" || !("status" in value) || value.status !== "confirmed") { results.push({ id: entry.id, status: "unknown" }); continue; }
      const receipt = value as { operationId?: unknown; updateSha256?: unknown };
      results.push({ id: entry.id, status: typeof expected === "string" && receipt.operationId === entry.id && receipt.updateSha256 === expected ? "confirmed" : "mismatch" });
    } catch { results.push({ id: entry.id, status: "unknown" }); }
  }
  return results;
}

// Updates are kept until the original connection acknowledges them. This is
// intentionally an in-memory guard, not a durable recovery journal.
export function createCollaborationUpdateLedger(maxUpdates = 128, maxBytes = 4 * 1024 * 1024) {
  const pending: { id: string; update: Uint8Array | null; digest?: string }[] = [];
  let paused = false, unreconciledProtocol = false, bytes = 0, checkpointPending: string | null = null;
  const verified = (updates: CollaborationUpdateReceipt[], checkpoint?: CollaborationCheckpointReceipt) =>
    paused && !unreconciledProtocol && Boolean(pending.length || checkpointPending) && updates.length === pending.length &&
    pending.every((entry, index) => updates[index]?.id === entry.id && updates[index]?.status === "confirmed") &&
    (!checkpointPending || checkpoint?.id === checkpointPending && checkpoint.status === "confirmed");
  return {
    stage(update: Uint8Array, id: string): boolean {
      if (paused) return false;
      if (!id || pending.some(item => item.id === id) || pending.length >= maxUpdates || bytes + update.byteLength > maxBytes) { paused = true; unreconciledProtocol = true; return false; }
      const copy = update.slice(); pending.push({ id, update: copy }); bytes += copy.byteLength; return true;
    },
    acknowledge(id: unknown): boolean {
      if (paused) return false;
      const entry = pending[0];
      if (!entry || entry.id !== id) { paused = true; unreconciledProtocol = true; return false; }
      pending.shift(); bytes -= entry.update?.byteLength || 0; return true;
    },
    pause() { paused = true; },
    invalidate() { paused = true; unreconciledProtocol = true; },
    beginCheckpoint(id: string): boolean {
      if (paused || pending.length || checkpointPending || !id) return false;
      checkpointPending = id; return true;
    },
    acknowledgeCheckpoint(id: unknown): boolean {
      if (paused) return false;
      if (!checkpointPending || checkpointPending !== id) { paused = true; unreconciledProtocol = true; return false; }
      checkpointPending = null; return true;
    },
    hasCheckpoint() { return checkpointPending !== null; },
    checkpointId() { return checkpointPending; },
    restoreCheckpoint(id: string): boolean {
      if (checkpointPending || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) { paused = true; unreconciledProtocol = true; return false; }
      checkpointPending = id; paused = true; return true;
    },
    isPaused() { return paused; },
    pendingCount() { return pending.length; },
    pendingBytes() { return bytes; },
    snapshot() { return pending.map(entry => ({ id: entry.id, update: entry.update?.slice() || null, ...(entry.digest ? { digest: entry.digest } : {}) })); },
    restoreIntents(entries: { id: string; digest: string }[]): boolean {
      if (paused || pending.length || checkpointPending || !entries.length || entries.length > maxUpdates ||
          entries.some(entry => !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(entry.id) || !/^[0-9a-f]{64}$/.test(entry.digest)) || new Set(entries.map(entry => entry.id)).size !== entries.length) {
        paused = true; unreconciledProtocol = true; return false;
      }
      for (const entry of entries) pending.push({ id: entry.id, update: null, digest: entry.digest });
      paused = true; return true;
    },
    canResumeVerified: verified,
    resumeVerified(updates: CollaborationUpdateReceipt[], checkpoint?: CollaborationCheckpointReceipt): boolean {
      if (!verified(updates, checkpoint)) return false;
      pending.length = 0; bytes = 0; checkpointPending = null; paused = false; return true;
    },
  };
}
