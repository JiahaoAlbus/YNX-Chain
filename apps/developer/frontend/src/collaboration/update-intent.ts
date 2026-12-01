export function parseCollaborationUpdateIntents(value: unknown): { id: string; digest: string }[] | null {
  if (!value || typeof value !== "object") return null;
  const result = value as { operations?: unknown; more?: unknown; completeForLegacyOperations?: unknown };
  if (!Array.isArray(result.operations) || result.more !== false || result.completeForLegacyOperations !== false || result.operations.length > 128) return null;
  const items: { id: string; digest: string }[] = [];
  for (const item of result.operations) {
    if (!item || typeof item !== "object" || item.status !== "unknown" || typeof item.operationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.operationId) || typeof item.updateSha256 !== "string" || !/^[0-9a-f]{64}$/.test(item.updateSha256)) return null;
    items.push({ id: item.operationId, digest: item.updateSha256 });
  }
  return new Set(items.map(item => item.id)).size === items.length ? items : null;
}

export async function prepareCollaborationUpdate(roomId: string, operationId: string, updateSha256: string): Promise<void> {
  const response = await fetch(`/runtime/collaboration/rooms/${encodeURIComponent(roomId)}/update-intents`, {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ operationId, updateSha256 }),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(value.error || "Original collaboration update preparation is unconfirmed."), { code: value.code, status: response.status });
  if (value.status !== "prepared" || value.operationId !== operationId || value.updateSha256 !== updateSha256) throw new Error("Original collaboration update preparation did not match.");
}

export async function acknowledgeCollaborationUpdate(roomId: string, operationId: string, updateSha256: string): Promise<void> {
  const response = await fetch(`/runtime/collaboration/rooms/${encodeURIComponent(roomId)}/update-intents/${encodeURIComponent(operationId)}/acknowledge`, {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ updateSha256 }),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok || value.status !== "acknowledged" || value.operationId !== operationId || value.updateSha256 !== updateSha256) throw new Error("Original update acknowledgement is unconfirmed.");
}
