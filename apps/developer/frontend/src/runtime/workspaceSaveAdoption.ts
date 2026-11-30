import type { CoordinatedSave } from './workspaceSaveCoordinator';
import type { WorkspaceSaveIntent } from './workspaceSave';

// Persist the user's current local work before retiring the original record.
// Any concurrent edit or project switch leaves the original recoverable.
export async function adoptRecoveredWorkspace<T extends { id: string }>(result: CoordinatedSave, current: () => T, persist: (project: T) => Promise<void>, confirm: (intent: WorkspaceSaveIntent) => Promise<void>) {
  const saved = result.workspace;
  if (result.state !== 'recovered' || !result.intent || !saved || typeof saved.revision !== 'number' || !Number.isSafeInteger(saved.revision) || saved.revision !== result.intent.expectedRevision + 1) throw new Error('The original save is not confirmed.');
  const snapshot = current(), before = JSON.stringify(snapshot);
  if (snapshot.id !== result.intent.projectId) throw new Error('The project changed; check recovery again.');
  await persist(snapshot);
  if (current().id !== snapshot.id || JSON.stringify(current()) !== before) throw new Error('The project changed while preserving local work; check recovery again.');
  await confirm(result.intent);
  return { projectId: snapshot.id, revision: saved.revision, baseline: JSON.stringify(result.intent.workspace) };
}
