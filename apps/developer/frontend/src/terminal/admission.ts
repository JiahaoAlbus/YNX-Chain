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
export async function stopAndSynchronizeTerminal(id: string, stop: (id: string) => Promise<unknown>, load: () => Promise<{ revision: number } | null>, sync: (revision: number) => void | Promise<void>, forget: (id: string) => void): Promise<void> {
  const receipt = await stop(id);
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
    !('protocolVersion' in receipt) || receipt.protocolVersion !== 'ynx-code-terminal-v1' ||
    !('stopped' in receipt) || receipt.stopped !== id)
    throw new Error('Terminal stop is unconfirmed. The original session identity is retained.');
  const remote = await load();
  if (!remote || !Number.isSafeInteger(remote.revision) || remote.revision < 1) throw new Error('Terminal workspace synchronization is unconfirmed. Recovery data is retained.');
  await sync(remote.revision);
  forget(id);
}
export function forgetSynchronizedTerminal(storage: Pick<Storage, 'getItem' | 'removeItem'>, key: string, id: string, completed: { current: string | null }): void {
  const current = storage.getItem(key);
  if (current === id) { storage.removeItem(key); completed.current = id; return; }
  if (current === null && completed.current === id) return;
  throw new Error('Terminal session identity changed; recovery is retained.');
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
  for (const value of selected) await stop(value.sessionId);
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
