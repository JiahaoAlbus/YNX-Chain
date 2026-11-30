import { workspaceSaveHash, type WorkspaceSaveIntent, type WorkspaceSaveRecord } from './workspaceSave';

type Request = (url: string, init: RequestInit) => Promise<Response>;
const protocolVersion = 'ynx-code/v1';
const projectUrl = (projectId: string) => {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(projectId)) throw new Error('A valid project identity is required.');
  return `/runtime/workspaces/${encodeURIComponent(projectId)}`;
};

// The authenticated service owns the durable original. A missing, malformed,
// or unconfirmed response never authorizes a workspace PUT.
export function createWorkspaceSaveJournal(request: Request = fetch) {
  async function json(url: string, init: RequestInit) {
    const response = await request(url, { credentials: 'same-origin', cache: 'no-store', ...init });
    const body = await response.json();
    if (!response.ok) throw Object.assign(new Error(body?.error || 'Workspace save journal unavailable.'), { code: body?.code });
    if (body?.protocolVersion !== protocolVersion) throw new Error('Workspace save journal response is invalid.');
    return body;
  }
  const post = (projectId: string, body: Record<string, unknown>) => json(projectUrl(projectId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ protocolVersion, ...body }) });
  return Object.freeze({
    async persist(record: WorkspaceSaveRecord) {
      if (record?.attempted !== true) throw new Error('An original save record is required.');
      const intent = record.intent, expectedHash = await workspaceSaveHash(intent);
      const value = await post(intent.projectId, { action: 'prepare-save-intent', expectedRevision: intent.expectedRevision, idempotencyKey: intent.idempotencyKey, workspace: intent.workspace });
      if (value.intent?.state !== 'pending' || value.intent.idempotencyKey !== intent.idempotencyKey || value.intent.expectedRevision !== intent.expectedRevision || value.intent.requestHash !== expectedHash) throw new Error('Original save preparation is unconfirmed.');
    },
    async load(projectId: string): Promise<WorkspaceSaveRecord | null> {
      const value = await json(`${projectUrl(projectId)}?view=save-intent`, {});
      if (!Object.hasOwn(value, 'pending')) throw new Error('Original save state is unavailable.');
      if (value.pending === null) return null;
      const pending = value.pending, intent = pending?.intent;
      if (pending?.attempted !== true || !['pending', 'rejected'].includes(pending.state) || intent?.projectId !== projectId ||
          typeof intent?.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{8,160}$/.test(intent.idempotencyKey) ||
          !Number.isSafeInteger(intent.expectedRevision) || intent.expectedRevision < 0 || !intent.workspace || typeof intent.workspace !== 'object' || Array.isArray(intent.workspace) ||
          pending.requestHash !== await workspaceSaveHash(intent)) throw new Error('Original save record is invalid; it was retained.');
      return { intent, attempted: true };
    },
    async confirm(intent: WorkspaceSaveIntent) {
      const requestHash = await workspaceSaveHash(intent);
      const value = await post(intent.projectId, { action: 'confirm-save-intent', idempotencyKey: intent.idempotencyKey, requestHash });
      if (value.intent?.state !== 'applied' || value.intent.idempotencyKey !== intent.idempotencyKey || value.intent.revision !== intent.expectedRevision + 1 || value.intent.requestHash !== requestHash) throw new Error('Original save confirmation is unavailable.');
    },
    async acknowledgeRejection(intent: WorkspaceSaveIntent) {
      const requestHash = await workspaceSaveHash(intent);
      const value = await post(intent.projectId, { action: 'acknowledge-save-rejection', idempotencyKey: intent.idempotencyKey, requestHash });
      const outcome = value.outcome;
      if (outcome?.state !== 'rejected' || outcome.idempotencyKey !== intent.idempotencyKey || outcome.expectedRevision !== intent.expectedRevision || outcome.requestHash !== requestHash || outcome.code !== 'revision_conflict' || !Number.isSafeInteger(outcome.observedRevision) || outcome.observedRevision <= intent.expectedRevision) throw new Error('Original save rejection acknowledgement is unavailable.');
    },
  });
}
