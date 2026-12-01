type EditableProject = { id: string; revision: number; files: Record<string, string> };

function mergeSeparatedTextEdits(base: string, local: string, remote: string): string | null {
  // Bound allocation and compare whole Unicode code points, not UTF-16 halves.
  if (Math.max(base.length, local.length, remote.length) > 200000) return null;
  const original = Array.from(base), ours = Array.from(local), theirs = Array.from(remote);
  const change = (next: string[]) => {
    let start = 0, suffix = 0;
    const shorter = Math.min(original.length, next.length);
    while (start < shorter && original[start] === next[start]) start++;
    while (suffix < shorter && original[original.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
    // Repeated text can make a deletion or insertion's position ambiguous.
    if (start + suffix > shorter) return null;
    const end = original.length - suffix, nextEnd = next.length - suffix;
    return { start, end, insert: next.slice(start, nextEnd) };
  };
  const left = change(ours), right = change(theirs);
  if (!left || !right) return null;
  const touches = (insertion: typeof left, other: typeof left) => insertion.start === insertion.end && insertion.start >= other.start && insertion.start <= other.end;
  if (touches(left, right) || touches(right, left) || left.start < right.end && right.start < left.end) return null;
  let result = original;
  for (const edit of [left, right].sort((a, b) => b.start - a.start)) result = result.slice(0, edit.start).concat(edit.insert, result.slice(edit.end));
  return result.join("");
}

export function mergeCollaborationUpdate(base: Record<string, string> | null, local: Record<string, string>, remote: Record<string, string>): Record<string, string> | null {
  const paths = new Set([...Object.keys(base || {}), ...Object.keys(local), ...Object.keys(remote)]), merged: Record<string, string> = {};
  for (const path of paths) {
    const before = base && Object.hasOwn(base, path) ? base[path] : undefined;
    const ours = Object.hasOwn(local, path) ? local[path] : undefined, theirs = Object.hasOwn(remote, path) ? remote[path] : undefined;
    if (base === null && ours !== theirs) return null;
    let value = base === null || ours === before ? theirs : ours;
    if (base !== null && ours !== before && theirs !== before && ours !== theirs) {
      if (typeof before !== "string" || typeof ours !== "string" || typeof theirs !== "string") return null;
      const combined = mergeSeparatedTextEdits(before, ours, theirs);
      if (combined === null) return null;
      value = combined;
    }
    if (value !== undefined) Object.defineProperty(merged, path, { value, enumerable: true, writable: true, configurable: true });
  }
  return merged;
}

export function updateCollaborationFiles<T extends EditableProject & { folders: string[]; active: string; open: string[] }>(current: T, projectId: string, files: Record<string, string>, foldersFromFiles: (paths: string[]) => string[]): T {
  if (current.id !== projectId || JSON.stringify(current.files) === JSON.stringify(files)) return current;
  const paths = Object.keys(files), active = Object.hasOwn(files, current.active) ? current.active : paths[0] || "";
  const open = current.open.filter(path => Object.hasOwn(files, path));
  return { ...current, files, folders: foldersFromFiles(paths), active, open: active && !open.includes(active) ? [...open, active] : open, revision: current.revision + 1 };
}

export function collaborationCheckpointMatches(local: { name: string; folders: string[]; files: Record<string, string> }, remote: { name: string; folders: string[]; files: Record<string, string> }): boolean {
  const content = (value: typeof local) => JSON.stringify({ name: value.name, folders: [...value.folders].sort(), files: Object.keys(value.files).sort().map(path => [path, value.files[path]]) });
  return content(local) === content(remote);
}

export function retainLocalCheckpoint<T extends { id: string; remoteRevision: number }>(current: T, projectId: string, revision: number): T {
  if (current.id !== projectId || current.remoteRevision > revision) return current;
  return { ...current, remoteRevision: revision };
}

export function applyEditorContent<T extends EditableProject>(project: T, projectId: string, path: string, content: string): T {
  if (project.id !== projectId || !Object.hasOwn(project.files, path) || project.files[path] === content) return project;
  return { ...project, revision: project.revision + 1, files: { ...project.files, [path]: content } };
}

export function savedWorkspaceIsCurrent(savedProjectId: string, savedKey: string, currentProjectId: string, currentKey: string): boolean {
  return savedProjectId === currentProjectId && savedKey === currentKey;
}

export function dirtyAfterSavedWorkspace<T>(dirty: Set<T>, visitCurrent: boolean, pendingEdits: boolean, savedProjectId: string, savedKey: string, currentProjectId: string, currentKey: string): Set<T> {
  return visitCurrent && !pendingEdits && savedWorkspaceIsCurrent(savedProjectId, savedKey, currentProjectId, currentKey) ? new Set<T>() : dirty;
}

export async function settleProjectSave<T>(projectId: string, currentProjectId: () => string, request: () => Promise<T>, success: (value: T) => void, failure: (error: unknown) => void, currentVisit: () => boolean = () => true, staleFailure: (error: unknown) => void = () => {}): Promise<void> {
  try {
    const value = await request();
    if (currentProjectId() === projectId && currentVisit()) success(value);
  } catch (error) {
    if (currentProjectId() === projectId && currentVisit()) failure(error); else staleFailure(error);
  }
}

export type StaleSaveIssue = { projectId: string; name: string; kind: 'local' | 'local-unconfirmed' | 'remote' };
export function localSaveIssueKind(error: unknown): 'local' | 'local-unconfirmed' {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'native_save_unconfirmed' ? 'local-unconfirmed' : 'local';
}
export function addStaleSaveIssue(issues: StaleSaveIssue[], issue: StaleSaveIssue): StaleSaveIssue[] {
  return issues.some(value => value.projectId === issue.projectId && value.kind === issue.kind) ? issues : [...issues, issue];
}

export type PendingEditorContent = { projectId: string; files: Map<string, string> };
export function stageEditorContent(pending: PendingEditorContent, projectId: string, path: string, content: string): void {
  if (pending.projectId !== projectId) { pending.projectId = projectId; pending.files.clear(); }
  pending.files.set(path, content);
}
export function mergePendingEditorContent<T extends EditableProject>(project: T, pending: PendingEditorContent): T {
  if (pending.projectId !== project.id) return project;
  let result = project;
  for (const [path, content] of pending.files) result = applyEditorContent(result, project.id, path, content);
  return result;
}
export function acknowledgeEditorContent(project: EditableProject, pending: PendingEditorContent): void {
  if (pending.projectId !== project.id) { pending.files.clear(); pending.projectId = project.id; return; }
  for (const [path, content] of pending.files) if (!Object.hasOwn(project.files, path) || project.files[path] === content) pending.files.delete(path);
}
