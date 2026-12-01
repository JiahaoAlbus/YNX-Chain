export function parseCheckpointPreparations(value: unknown): string[] | null {
  if (!value || typeof value !== "object") return null;
  const result = value as { operations?: unknown; more?: unknown; completeForLegacyOperations?: unknown };
  if (!Array.isArray(result.operations) || result.more !== false || result.completeForLegacyOperations !== false || result.operations.length > 1) return null;
  const items: string[] = [];
  for (const item of result.operations) {
    if (!item || typeof item !== "object" || item.status !== "unknown" || typeof item.operationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.operationId)) return null;
    items.push(item.operationId);
  }
  return items;
}

export async function prepareCollaborationCheckpoint(roomId: string, operationId: string): Promise<void> {
  const response = await fetch(`/runtime/collaboration/rooms/${encodeURIComponent(roomId)}/checkpoint-preparations`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ operationId }) });
  const value = await response.json().catch(() => ({}));
  if (!response.ok || value.status !== "prepared" || value.operationId !== operationId) throw new Error("Original checkpoint preparation is unconfirmed.");
}

export async function acknowledgeCollaborationCheckpoint(roomId: string, operationId: string): Promise<void> {
  const response = await fetch(`/runtime/collaboration/rooms/${encodeURIComponent(roomId)}/checkpoint-preparations/${encodeURIComponent(operationId)}/acknowledge`, { method: "POST", credentials: "same-origin" });
  const value = await response.json().catch(() => ({}));
  if (!response.ok || value.status !== "acknowledged" || value.operationId !== operationId) throw new Error("Original checkpoint acknowledgement is unconfirmed.");
}

export async function recoverCollaborationCheckpoint(roomId: string, operationId: string): Promise<unknown> {
  // The original checkpoint must never be replayed after an uncertain reply.
  const response = await fetch(`/runtime/collaboration/rooms/${encodeURIComponent(roomId)}/checkpoints/${encodeURIComponent(operationId)}/recover`, { method: "POST", credentials: "same-origin" });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(value.error || "Checkpoint recovery remains unconfirmed."), { code: value.code, status: response.status });
  return value;
}
