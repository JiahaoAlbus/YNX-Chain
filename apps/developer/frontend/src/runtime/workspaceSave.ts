export type WorkspaceSaveIntent = Readonly<{ projectId: string; expectedRevision: number; workspace: Record<string, unknown>; idempotencyKey: string }>;
export type WorkspaceSaveRecord = Readonly<{ intent: WorkspaceSaveIntent; attempted: true }>;
export type WorkspaceSaveStatus = Readonly<{ state: 'prepared' | 'saving' | 'unknown' | 'saved' | 'rejected'; workspace?: Record<string, any>; code?: string }>;
type Request = (url: string, init: RequestInit) => Promise<Response>;
type Persist = (record: WorkspaceSaveRecord) => Promise<void>;

function freezeTree(value: any): any {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freezeTree(child); Object.freeze(value); }
  return value;
}
export async function workspaceSaveHash(intent: WorkspaceSaveIntent): Promise<string> {
  const bytes = new TextEncoder().encode(`${intent.expectedRevision}:${JSON.stringify(intent.workspace)}`);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// A persisted attempted record identifies one original PUT. Recovery only reads
// its receipt and original revision; absence of a receipt remains UNKNOWN.
export function createWorkspaceSave(input: Omit<WorkspaceSaveIntent, 'idempotencyKey'> & { idempotencyKey?: string }, options: { persist: Persist; request?: Request; resumed?: boolean }) {
  const workspace = freezeTree(JSON.parse(JSON.stringify(input.workspace)));
  const intent: WorkspaceSaveIntent = Object.freeze({ projectId: input.projectId, expectedRevision: input.expectedRevision, workspace, idempotencyKey: input.idempotencyKey || crypto.randomUUID() });
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(intent.projectId) || !Number.isSafeInteger(intent.expectedRevision) || intent.expectedRevision < 0 ||
      !workspace || typeof workspace !== 'object' || Array.isArray(workspace) || !/^[A-Za-z0-9_-]{8,160}$/.test(intent.idempotencyKey)) throw new Error('A project, revision, workspace and operation key are required.');
  const request = options.request || fetch, url = `/runtime/workspaces/${encodeURIComponent(intent.projectId)}`;
  let attempted = Boolean(options.resumed), state: WorkspaceSaveStatus = { state: attempted ? 'unknown' : 'prepared' }, inflight: Promise<WorkspaceSaveStatus> | undefined;
  const result = (next: WorkspaceSaveStatus) => (state = Object.freeze(next));
  const matches = (value: any) => value && value.revision === intent.expectedRevision + 1 &&
    Object.entries(intent.workspace).every(([key, entry]) => JSON.stringify(value[key]) === JSON.stringify(entry));
  async function reconcileOriginal(signal?: AbortSignal): Promise<WorkspaceSaveStatus> {
    if (state.state === 'saved' || state.state === 'rejected') return state;
    if (!attempted) throw new Error('The original save has not been attempted.');
    try {
      const receiptResponse = await request(`${url}?view=mutation&idempotencyKey=${encodeURIComponent(intent.idempotencyKey)}`, { credentials: 'same-origin', cache: 'no-store', signal });
      if (!receiptResponse.ok) {
        if (receiptResponse.status === 404) {
          const outcomeResponse = await request(`${url}?view=save-outcome&idempotencyKey=${encodeURIComponent(intent.idempotencyKey)}`, { credentials: 'same-origin', cache: 'no-store', signal });
          if (outcomeResponse.ok) {
            const outcome = (await outcomeResponse.json()).outcome;
            if (outcome?.state === 'rejected' && outcome.idempotencyKey === intent.idempotencyKey && outcome.expectedRevision === intent.expectedRevision && outcome.requestHash === await workspaceSaveHash(intent) && outcome.code === 'revision_conflict' && Number.isSafeInteger(outcome.observedRevision) && outcome.observedRevision > intent.expectedRevision) return result({ state: 'rejected', code: outcome.code });
          }
        }
        return result({ state: 'unknown', code: 'save_receipt_unavailable' });
      }
      const receipt = (await receiptResponse.json()).receipt;
      if (receipt?.revision !== intent.expectedRevision + 1 || receipt?.requestHash !== await workspaceSaveHash(intent)) return result({ state: 'unknown', code: 'save_receipt_mismatch' });
      const response = await request(`${url}?view=snapshot&revision=${receipt.revision}`, { credentials: 'same-origin', cache: 'no-store', signal });
      if (!response.ok) return result({ state: 'unknown', code: 'save_snapshot_unavailable' });
      const saved = (await response.json()).workspace;
      return matches(saved) ? result({ state: 'saved', workspace: saved }) : result({ state: 'unknown', code: 'save_snapshot_mismatch' });
    } catch { return result({ state: 'unknown', code: 'save_connection_unavailable' }); }
  }
  async function dispatch(signal?: AbortSignal): Promise<WorkspaceSaveStatus> {
    if (attempted) return reconcileOriginal(signal);
    signal?.throwIfAborted();
    await options.persist({ intent, attempted: true });
    attempted = true; result({ state: 'saving' });
    try {
      const response = await request(url, { method: 'PUT', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ protocolVersion: 'ynx-code/v1', expectedRevision: intent.expectedRevision, idempotencyKey: intent.idempotencyKey, workspace: intent.workspace }), signal });
      const value = await response.json();
      if (response.ok && matches(value.workspace)) return result({ state: 'saved', workspace: value.workspace });
      if (!response.ok && ['revision_conflict', 'workspace_save_rejected', 'core_writer_active', 'core_native_project', 'invalid_revision', 'invalid_workspace_snapshot'].includes(value.code)) return result({ state: 'rejected', code: value.code });
      return result({ state: 'unknown', code: value.code || 'save_response_unverified' });
    } catch { return result({ state: 'unknown', code: 'save_connection_unavailable' }); }
  }
  return Object.freeze({ intent, status: () => state, submit(signal?: AbortSignal) { if (inflight) return inflight; inflight = dispatch(signal).finally(() => { inflight = undefined; }); return inflight; }, reconcile(signal?: AbortSignal) { if (inflight) return inflight; inflight = reconcileOriginal(signal).finally(() => { inflight = undefined; }); return inflight; } });
}

export function resumeWorkspaceSave(record: WorkspaceSaveRecord, options: { persist: Persist; request?: Request }) {
  if (!record || record.attempted !== true) throw new Error('An original attempted save is required for recovery.');
  return createWorkspaceSave(record.intent, { ...options, resumed: true });
}
