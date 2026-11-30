import { createWorkspaceSave, resumeWorkspaceSave, type WorkspaceSaveIntent, type WorkspaceSaveStatus } from './workspaceSave';
import { createWorkspaceSaveJournal } from './workspaceSaveJournal';

type Request = (url: string, init: RequestInit) => Promise<Response>;
export type CoordinatedSave = Readonly<{ state: 'saved' | 'recovered' | 'unknown' | 'rejected'; intent?: WorkspaceSaveIntent; workspace?: Record<string, any>; code?: string }>;

// A coordinator never substitutes a new PUT for an unresolved original.
// Recovery of an earlier operation is returned separately from a new save so
// callers can update their revision before deciding whether anything remains.
export function createWorkspaceSaveCoordinator(projectId: string, request: Request = fetch) {
  const journal = createWorkspaceSaveJournal(request);
  let inflight: Promise<CoordinatedSave> | undefined, inflightKey: string | undefined, unconfirmed: WorkspaceSaveIntent | undefined;
  async function finish(intent: WorkspaceSaveIntent, status: WorkspaceSaveStatus, recovered: boolean): Promise<CoordinatedSave> {
    if (status.state === 'saved') {
      unconfirmed = intent;
      try { await journal.confirm(intent); unconfirmed = undefined; return { state: recovered ? 'recovered' : 'saved', intent, workspace: status.workspace }; }
      catch { return { state: 'unknown', intent, code: 'save_confirmation_unavailable' }; }
    }
    return status.state === 'rejected' ? { state: 'rejected', intent, code: status.code } : { state: 'unknown', intent, code: status.code || 'save_outcome_unknown' };
  }
  async function run(expectedRevision: number, workspace: Record<string, unknown>): Promise<CoordinatedSave> {
    try {
      if (unconfirmed) {
        const original = resumeWorkspaceSave({ intent: unconfirmed, attempted: true }, { request, persist: journal.persist });
        return finish(original.intent, await original.reconcile(), true);
      }
      const pending = await journal.load(projectId);
      if (pending) {
        const original = resumeWorkspaceSave(pending, { request, persist: journal.persist });
        return finish(original.intent, await original.reconcile(), true);
      }
      const operation = createWorkspaceSave({ projectId, expectedRevision, workspace }, { request, persist: journal.persist });
      const result = await operation.submit();
      if (result.state === 'rejected') {
        // Only the server's durable original outcome may retire a prepared
        // record; a generic transport or writer error is not that evidence.
        const original = resumeWorkspaceSave({ intent: operation.intent, attempted: true }, { request, persist: journal.persist });
        return finish(original.intent, await original.reconcile(), false);
      }
      return finish(operation.intent, result, false);
    } catch { return { state: 'unknown', code: 'save_journal_unavailable' }; }
  }
  return Object.freeze({
    save(expectedRevision: number, workspace: Record<string, unknown>) {
      const serialized = JSON.stringify(workspace), key = `${expectedRevision}:${serialized}`;
      if (inflight) return inflightKey === key ? inflight : Promise.resolve({ state: 'unknown' as const, code: 'save_in_progress' });
      const snapshot = JSON.parse(serialized);
      inflightKey = key; inflight = run(expectedRevision, snapshot).finally(() => { inflight = undefined; inflightKey = undefined; }); return inflight;
    },
    acknowledgeRejection(intent: WorkspaceSaveIntent) { if (intent.projectId !== projectId) throw new Error('Save belongs to another project.'); return journal.acknowledgeRejection(intent); },
  });
}
