export async function recoverCollaborationCheckpoint(roomId: string, operationId: string): Promise<unknown> {
  // The original checkpoint must never be replayed after an uncertain reply.
  const response = await fetch(`/runtime/collaboration/rooms/${encodeURIComponent(roomId)}/checkpoints/${encodeURIComponent(operationId)}/recover`, { method: "POST", credentials: "same-origin" });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(value.error || "Checkpoint recovery remains unconfirmed."), { code: value.code, status: response.status });
  return value;
}
