// A terminal stop commits the remote snapshot. Merge only changes with an
// unambiguous common base; conflicting file edits require user reconciliation.
export function mergeTerminalFiles(base: Record<string, string>, local: Record<string, string>, remote: Record<string, string>) {
  const files: Record<string, string> = {}, conflicts: string[] = [];
  const own = (value: Record<string, string>, path: string) => Object.hasOwn(value, path) ? value[path] : undefined;
  for (const path of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    const before = own(base, path), ours = own(local, path), theirs = own(remote, path);
    if (ours !== before && theirs !== before && ours !== theirs) { conflicts.push(path); continue; }
    const value = ours === before ? theirs : ours;
    if (value !== undefined) Object.defineProperty(files, path, { value, enumerable: true, writable: true, configurable: true });
  }
  if (conflicts.length) throw new Error(`Local and terminal edits conflict: ${conflicts.join(", ")}. Both copies are retained; reconcile them before installing packages.`);
  return files;
}
type TerminalWorkspace = { name: string; files: Record<string, string>; folders: string[]; open: string[]; active: string };
export function terminalWorkspaceKey(value: TerminalWorkspace): string {
  return JSON.stringify({ name: value.name, folders: value.folders, files: value.files, open: value.open, active: value.active });
}
export function terminalCommitMatches(receipt: { projectId: string; revision: number; appliedKey: string }, projectId: string, revision: number, appliedKey: string, pending: boolean): boolean {
  return !pending && receipt.projectId === projectId && receipt.revision === revision && receipt.appliedKey === appliedKey;
}
export async function readForCurrentProject<T>(projectId: string, currentProjectId: () => string, read: () => Promise<T>): Promise<T | undefined> {
  const value = await read();
  return currentProjectId() === projectId ? value : undefined;
}
export function createTerminalSyncTracker(sync: (revision: number) => void | Promise<void>) {
  let observed = false, conflict = false, pending = Promise.resolve();
  return {
    record(revision: number) {
      if (!Number.isSafeInteger(revision) || revision < 1) { conflict = true; return; }
      observed = true;
      pending = pending.then(() => sync(revision));
      void pending.catch(() => {});
    },
    conflict() { conflict = true; },
    async finish() {
      if (!observed || conflict) throw new Error('Terminal workspace synchronization is unconfirmed. Recovery data is retained.');
      await pending;
      if (conflict) throw new Error('Terminal workspace synchronization is unconfirmed. Recovery data is retained.');
    },
  };
}
export function recordTerminalSyncEvent(tracker: ReturnType<typeof createTerminalSyncTracker>, event: { type?: unknown; revision?: unknown }): void {
  if (event.type === 'workspace-synced') tracker.record(event.revision as number);
  else if (event.type === 'workspace-sync-conflict') tracker.conflict();
}
function assertTerminalStopReceipt(id: string, receipt: unknown): void {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
    !('protocolVersion' in receipt) || receipt.protocolVersion !== 'ynx-code-terminal-v1' ||
    !('stopped' in receipt) || receipt.stopped !== id)
    throw new Error('Terminal stop is unconfirmed. The original session identity is retained.');
}
export async function stopAndSynchronizeTerminal(id: string, stop: (id: string) => Promise<unknown>, load: () => Promise<{ revision: number } | null>, sync: (revision: number) => void | Promise<void>, forget: (id: string, receipt: unknown, revision: number) => void): Promise<void> {
  const receipt = await stop(id); assertTerminalStopReceipt(id, receipt);
  const durableRevision = (receipt as { durable?: unknown; workspaceRevision?: unknown }).durable === true ? (receipt as { workspaceRevision?: unknown }).workspaceRevision : undefined;
  if ((receipt as { durable?: unknown }).durable === true && (!Number.isSafeInteger(durableRevision) || (durableRevision as number) < 1)) throw new Error('The durable terminal stop revision is unconfirmed. Recovery data is retained.');
  const remote = await load();
  if (!remote || !Number.isSafeInteger(remote.revision) || remote.revision < 1) throw new Error('Terminal workspace synchronization is unconfirmed. Recovery data is retained.');
  if (typeof durableRevision === 'number' && remote.revision < durableRevision) throw new Error('The workspace predates the original terminal stop. Recovery data is retained.');
  await sync(remote.revision);
  forget(id, receipt, remote.revision);
}
type RuntimeStopSession = { sessionId: string; runtimeId?: string | null };
type RuntimeStopStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
type RuntimeStopIntent = { version: 1; projectId: string; sessionId: string; runtimeId: string | null };
export function assertTerminalIdentity(storage: Pick<Storage, 'getItem'>, key: string, expected: string | null): void {
  if (storage.getItem(key) !== expected) throw Error('Terminal session identity changed; recovery is retained.');
}
export function knownTerminalIdentities(storage: Pick<Storage, 'length' | 'key' | 'getItem'>, projectId: string): RuntimeStopSession[] {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(projectId)) throw Error('Terminal recovery project is invalid.');
  const prefix = `ynx-code-terminal:${projectId}:`, result: RuntimeStopSession[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index); if (!key?.startsWith(prefix)) continue;
    const runtime = key.slice(prefix.length), sessionId = storage.getItem(key);
    if (!sessionId) throw Error('The original terminal identity is unavailable.');
    const value = runtimeStopIntent(projectId, { sessionId, runtimeId: runtime === 'local' ? null : runtime });
    result.push({ sessionId: value.sessionId, runtimeId: value.runtimeId });
  }
  return result;
}
export function runtimeStopProtectionActive(projectId: string, state: { projectId: string; ids: Set<string> }): boolean {
  return state.projectId !== projectId || state.ids.size > 0;
}
function runtimeStopIntent(projectId: string, session: RuntimeStopSession): RuntimeStopIntent {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(projectId) || !/^[0-9a-f-]{36}$/.test(session.sessionId) ||
      (session.runtimeId != null && !/^(?:ssh-)?[a-f0-9]{24}$/.test(session.runtimeId))) throw Error('Terminal recovery identity is invalid.');
  return { version: 1, projectId, sessionId: session.sessionId, runtimeId: session.runtimeId ?? null };
}
const runtimeStopPrefix = (projectId: string) => `ynx-runtime-terminal-stop:${projectId}:`;
const runtimeStopKey = (value: RuntimeStopIntent) => `${runtimeStopPrefix(value.projectId)}${value.sessionId}`;
const runtimeStopsInFlight = new Set<string>();
export function pendingRuntimeTerminalStops(storage: RuntimeStopStorage, projectId: string): RuntimeStopIntent[] {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(projectId)) throw Error('Terminal recovery project is invalid.');
  const result: RuntimeStopIntent[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index); if (!key?.startsWith(runtimeStopPrefix(projectId))) continue;
    try {
      const raw = storage.getItem(key); if (raw === null) throw Error('missing');
      const value = JSON.parse(raw); const checked = runtimeStopIntent(projectId, value);
      if (value.version !== 1 || value.projectId !== projectId || key !== runtimeStopKey(checked) || JSON.stringify(value) !== JSON.stringify(checked)) throw Error('changed');
      result.push(checked);
    } catch { throw Error('A terminal stop record is invalid. The original record is retained.'); }
  }
  return result;
}
export async function stopRuntimeTerminal(storage: RuntimeStopStorage, projectId: string, session: RuntimeStopSession,
  onPending: (sessionId: string, pending: boolean) => void,
  stop: (id: string) => Promise<unknown>, load: () => Promise<{ revision: number } | null>, sync: (revision: number) => Promise<void>, onComplete: (session: RuntimeStopSession, receipt: unknown, revision: number) => void = () => {}): Promise<void> {
  const value = runtimeStopIntent(projectId, session), key = runtimeStopKey(value), raw = JSON.stringify(value);
  if (runtimeStopsInFlight.has(key)) throw Error('The original terminal stop is already in progress.');
  runtimeStopsInFlight.add(key);
  try {
    const existing = storage.getItem(key);
    if (existing !== null && existing !== raw) throw Error('The original terminal stop record changed. Recovery is retained.');
    if (existing === null) storage.setItem(key, raw);
    onPending(value.sessionId, true);
    await stopAndSynchronizeTerminal(value.sessionId, stop, load, sync, (_id, receipt, revision) => {
      if (storage.getItem(key) !== raw) throw Error('The original terminal stop record changed. Recovery is retained.');
      onComplete(value, receipt, revision);
      storage.removeItem(key); onPending(value.sessionId, false);
    });
  } finally { runtimeStopsInFlight.delete(key); }
}
export function retainUnconfirmedTerminalRecovery(): never {
  throw new Error('Terminal stopped and workspace synchronized; input handoff is unconfirmed and the original recovery is retained.');
}
type TerminalStopEvidence = { version: 1; projectId: string; sessionId: string; runtimeId: string | null; revision: number; inputSeal: string | null; inputHandoff: 'unknown' };
export function recordUnconfirmedTerminalStop(storage: RuntimeStopStorage, projectId: string, session: RuntimeStopSession, receipt: unknown, revision: number): void {
  const original = runtimeStopIntent(projectId, session); assertTerminalStopReceipt(original.sessionId, receipt);
  if (!Number.isSafeInteger(revision) || revision < 1) throw Error('Terminal synchronization evidence is invalid.');
  const seal = (receipt as { inputSeal?: unknown }).inputSeal;
  if (seal !== undefined && (typeof seal !== 'string' || !/^[0-9a-f-]{36}$/.test(seal))) throw Error('Terminal stop evidence contains an invalid input seal.');
  const value: TerminalStopEvidence = { ...original, revision, inputSeal: seal ?? null, inputHandoff: 'unknown' };
  const key = `ynx-terminal-stop-evidence:${projectId}:${original.sessionId}:${revision}`, raw = JSON.stringify(value), previous = storage.getItem(key);
  if (previous !== null && previous !== raw) throw Error('Original terminal stop evidence conflicts; both records are retained.');
  if (previous === null) storage.setItem(key, raw);
  if (storage.getItem(key) !== raw) throw Error('Terminal stop evidence could not be retained.');
}
export function terminalStopEvidence(storage: RuntimeStopStorage, projectId: string, session: RuntimeStopSession): TerminalStopEvidence[] {
  const original = runtimeStopIntent(projectId, session), prefix = `ynx-terminal-stop-evidence:${projectId}:${original.sessionId}:`, result: TerminalStopEvidence[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index); if (!key?.startsWith(prefix)) continue;
    try {
      const raw = storage.getItem(key); if (raw === null) throw Error('missing');
      const value = JSON.parse(raw), expected = { ...original, revision: value.revision, inputSeal: value.inputSeal, inputHandoff: 'unknown' };
      if (!Number.isSafeInteger(value.revision) || value.revision < 1 || (value.inputSeal !== null && (typeof value.inputSeal !== 'string' || !/^[0-9a-f-]{36}$/.test(value.inputSeal))) || key !== `${prefix}${value.revision}` || JSON.stringify(expected) !== raw) throw Error('invalid');
      result.push(expected as TerminalStopEvidence);
    } catch { throw Error('Terminal stop evidence is invalid and remains retained.'); }
  }
  return result.sort((a, b) => a.revision - b.revision);
}
export function forgetSynchronizedTerminal(storage: Pick<Storage, 'getItem' | 'removeItem'>, key: string, id: string, completed: { current: Set<string> }): void {
  const identity = JSON.stringify([key, id]);
  const current = storage.getItem(key);
  if (current === id) { storage.removeItem(key); completed.current.add(identity); if (completed.current.size > 256) completed.current.delete(completed.current.values().next().value!); return; }
  if (current === null && completed.current.has(identity)) return;
  throw new Error('Terminal session identity changed; recovery is retained.');
}
export function completeSynchronizedRuntimeTerminal(storage: Pick<Storage, 'getItem' | 'removeItem'>, projectId: string, session: RuntimeStopSession, completed: { current: Set<string> }): boolean {
  const value = runtimeStopIntent(projectId, session), key = `ynx-code-terminal:${projectId}:${value.runtimeId || 'local'}`, current = storage.getItem(key);
  if (current === value.sessionId) { forgetSynchronizedTerminal(storage, key, value.sessionId, completed); return true; }
  return current === null && completed.current.has(JSON.stringify([key, value.sessionId]));
}
export function mergeStoppedTerminalWorkspace(base: TerminalWorkspace, local: TerminalWorkspace, remote: TerminalWorkspace): TerminalWorkspace {
  const changedUnder = (folder: string, side: TerminalWorkspace) => {
    const prefix = `${folder}/`;
    return Object.keys(side.files).some(path => path.startsWith(prefix) && (!Object.hasOwn(base.files, path) || side.files[path] !== base.files[path])) ||
      side.folders.some(path => path.startsWith(prefix) && !base.folders.includes(path));
  };
  for (const folder of base.folders) {
    if ((!local.folders.includes(folder) && changedUnder(folder, remote)) || (!remote.folders.includes(folder) && changedUnder(folder, local))) {
      throw new Error(`Local and terminal directory changes conflict: ${folder}. Both copies are retained.`);
    }
  }
  const files = mergeTerminalFiles(base.files, local.files, remote.files);
  if (Object.keys(files).length > 256 || new TextEncoder().encode(JSON.stringify(files)).byteLength > 2 * 1024 * 1024) {
    throw new Error("Combined workspace exceeds the project recovery limit. Local and terminal copies are retained.");
  }
  if (local.name !== base.name && remote.name !== base.name && local.name !== remote.name) throw new Error("Local and terminal project names conflict. Both copies are retained.");
  const folders = [...new Set([...base.folders, ...local.folders, ...remote.folders])].filter(path => {
    const before = base.folders.includes(path), ours = local.folders.includes(path);
    return ours === before ? remote.folders.includes(path) : ours;
  }).sort();
  const filePaths = Object.keys(files);
  for (const file of filePaths) {
    if (folders.some(folder => folder === file || folder.startsWith(`${file}/`)) || filePaths.some(other => other.startsWith(`${file}/`))) {
      throw new Error(`Local and terminal file paths conflict: ${file}. Both copies are retained.`);
    }
  }
  const open = local.open.filter(path => Object.hasOwn(files, path));
  const active = Object.hasOwn(files, local.active) ? local.active : open[0] || Object.keys(files)[0] || "";
  if (active && !open.includes(active)) open.push(active);
  return { name: local.name === base.name ? remote.name : local.name, files, folders, open, active };
}
export async function stopSelectedTerminals<T extends { sessionId: string; runtimeId?: string }>(runtimeId: string, list: () => Promise<T[]>, stop: (id: string) => Promise<unknown>) {
  const selected = (await list()).filter(value => value.runtimeId === runtimeId);
  for (const value of selected) assertTerminalStopReceipt(value.sessionId, await stop(value.sessionId));
  if ((await list()).some(value => value.runtimeId === runtimeId)) throw new Error("The selected terminal is still active or awaiting recovery. Retry Stop before installing packages.");
}
export async function persistTerminalWorkspace<T>(expectedKey: string, currentKey: () => string, save: () => Promise<T>): Promise<T> {
  if (currentKey() !== expectedKey) throw new Error("The editor changed while stopping the terminal. Edits are retained; review the package request again.");
  const saved = await save();
  if (currentKey() !== expectedKey) throw new Error("Edits made during workspace synchronization are retained. Review the package request again.");
  return saved;
}
export function terminalCommonBase(previous: string, remoteKey: string, expectedRevision: number, actualRevision: number) {
  return expectedRevision === actualRevision ? remoteKey : previous;
}
export function applyPackageMetadata(current: Record<string, string>, expected: Record<string, string>, updates: Record<string, string>) {
  if (Object.keys(updates).some(path => current[path] !== expected[path])) return null;
  return { ...current, ...updates };
}
