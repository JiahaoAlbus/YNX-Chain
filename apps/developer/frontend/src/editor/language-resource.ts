// Language servers run in temporary workspaces. Only an exact path relative
// to the root returned by that request identifies a project file.
export function languageResourcePath(uri: unknown, rootUri: unknown, files: Record<string, string>): string | undefined {
  if (typeof uri !== "string" || typeof rootUri !== "string") return;
  try {
    const target = new URL(uri), root = new URL(rootUri);
    if (target.protocol !== "file:" || root.protocol !== "file:" || target.host !== root.host || target.search || target.hash || root.search || root.hash) return;
    const rootPath = decodeURIComponent(root.pathname).replace(/\/+$/, "");
    const targetPath = decodeURIComponent(target.pathname);
    const prefix = `${rootPath}/`;
    if (!targetPath.startsWith(prefix)) return;
    const path = targetPath.slice(prefix.length);
    return Object.hasOwn(files, path) ? path : undefined;
  } catch {
    return;
  }
}

// Resolve every document before returning any edit, so an unknown target can
// never turn a multi-file rename into a partially applied rename.
export function languageRenameTargets(value: any, rootUri: unknown, files: Record<string, string>): { path: string; edits: any[] }[] {
  const targets: { path: string; edits: any[] }[] = [];
  const add = (uri: unknown, edits: unknown) => {
    const path = languageResourcePath(uri, rootUri, files);
    if (!path || !Array.isArray(edits)) throw new Error("Rename target is outside the current project or invalid.");
    targets.push({ path, edits });
  };
  for (const [uri, edits] of Object.entries(value?.changes || {})) add(uri, edits);
  for (const change of value?.documentChanges || []) add(change?.textDocument?.uri, change?.edits);
  for (const path of new Set(targets.map(target => target.path))) validateRenameEdits(files[path], targets.filter(target => target.path === path).flatMap(target => target.edits));
  return targets;
}

function validateRenameEdits(content: string, edits: any[]) {
  const lines = content.split(/\r\n|\r|\n/);
  const point = (position: any): [number, number] => {
    if (!Number.isInteger(position?.line) || position.line < 0 || position.line >= lines.length ||
        !Number.isInteger(position?.character) || position.character < 0 || position.character > lines[position.line].length) {
      throw new Error("Rename contains an invalid edit range.");
    }
    return [position.line, position.character];
  };
  const compare = (a: [number, number], b: [number, number]) => a[0] - b[0] || a[1] - b[1];
  const ranges = edits.map(edit => {
    if (typeof edit?.newText !== "string") throw new Error("Rename contains invalid replacement text.");
    const start = point(edit.range?.start), end = point(edit.range?.end);
    if (compare(start, end) > 0) throw new Error("Rename contains an invalid edit range.");
    return { start, end };
  }).sort((a, b) => compare(a.start, b.start) || compare(a.end, b.end));
  for (let i = 1; i < ranges.length; i++) {
    if (compare(ranges[i].start, ranges[i - 1].end) < 0 ||
        (compare(ranges[i].start, ranges[i - 1].start) === 0 && compare(ranges[i - 1].start, ranges[i - 1].end) === 0)) {
      throw new Error("Rename contains overlapping edit ranges.");
    }
  }
}

export function requireObservedRenameTargets(targets: { path: string }[], observed: ReadonlySet<string>, version: (path: string) => number | undefined) {
  for (const target of targets) {
    if (!observed.has(target.path) || version(target.path) === undefined) {
      throw new Error("Rename currently supports only files visible in the editor or split view. Other files were not changed.");
    }
  }
}

// Monaco tries another provider when one returns rejectReason. Throwing makes
// the failure terminal for this operation and prevents a less-aware fallback.
export function failRename(error: unknown): never {
  throw error instanceof Error ? error : new Error("Rename failed.");
}

export function renameSelector(language: string) {
  return { language, scheme: "file", exclusive: true };
}

type SnapshotModel = { getVersionId(): number; getValue(): string };
export function captureLanguageWorkspace(files: Record<string, string>, getModel: (path: string) => SnapshotModel | null) {
  const entries = Object.entries(files), models = new Map(entries.map(([path]) => {
    const model = getModel(path);
    return [path, { model, version: model?.getVersionId() }] as const;
  }));
  const normalize = (value: string) => value.replace(/\r\n|\r/g, "\n");
  return {
    version(path: string) { return models.get(path)?.version; },
    current(currentFiles: Record<string, string>) {
      if (Object.keys(currentFiles).length !== entries.length) return false;
      return entries.every(([path, content]) => {
        if (!Object.hasOwn(currentFiles, path) || currentFiles[path] !== content) return false;
        const captured = models.get(path)!, model = getModel(path);
        return model === captured.model && (!model || (model.getVersionId() === captured.version && normalize(model.getValue()) === normalize(content)));
      });
    },
  };
}
