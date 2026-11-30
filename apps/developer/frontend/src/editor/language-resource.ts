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
