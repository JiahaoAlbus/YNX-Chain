import { identityActivity } from '../codeoss/identityActivity';
export type ProjectState = { id:string; name:string; revision:number; remoteRevision:number; files:Record<string,string>; folders:string[]; open:string[]; active:string };
type DesktopWorkspace = {
  initialProject: unknown;
  saveProject: (project: ProjectState) => Promise<void>;
  exportProject: (filename: string, content: string) => Promise<void>;
};
declare global { interface Window { ynxDesktopWorkspace?: DesktopWorkspace; __ynxFlushWorkspace?: () => Promise<void> } }
const KEY="ynx-code-project-v1";
export type WorkspaceRecoveryProblem = { kind: "invalid" | "conflict"; raw: string } | { kind: "unreadable"; raw: null };
let lastNativeAcknowledgement: { host: DesktopWorkspace; snapshot: ProjectState } | undefined;
export function nativeRecoverySnapshot(): ProjectState | null {
  const host = typeof window !== "undefined" ? window.ynxDesktopWorkspace : undefined;
  if (!host) return null;
  return restoreProject(lastNativeAcknowledgement?.host === host ? lastNativeAcknowledgement.snapshot : host.initialProject);
}
function workspaceCopiesConflict(native: ProjectState | null, local: ProjectState | null): boolean {
  if (!native || !local) return false;
  if (native.id !== local.id) return true;
  const content = (value: ProjectState) => JSON.stringify({ name: value.name, folders: [...value.folders].sort(), files: Object.keys(value.files).sort().map(path => [path, value.files[path]]) });
  return content(native) !== content(local);
}
export function installWorkspaceFlush(target: Window, currentProject: () => ProjectState): () => void {
  const flush = async () => {
    for (;;) {
      const snapshot = currentProject(), savedKey = JSON.stringify(snapshot);
      await saveProject(snapshot);
      if (JSON.stringify(currentProject()) === savedKey) return;
    }
  };
  target.__ynxFlushWorkspace = flush;
  return () => { if (target.__ynxFlushWorkspace === flush) delete target.__ynxFlushWorkspace; };
}
export function workspaceRecoveryProblem(): WorkspaceRecoveryProblem | null {
  let raw: string | null;
  try { raw = localStorage.getItem(KEY); } catch {
    // The native host has already completed its independent durable restore.
    // Preserve its existing ability to work when WebKit storage is unavailable.
    if (typeof window !== "undefined" && window.ynxDesktopWorkspace) return null;
    return { kind: "unreadable", raw: null };
  }
  if (raw === null) return null;
  try {
    const local = restoreProject(JSON.parse(raw));
    if (local) {
      return workspaceCopiesConflict(nativeRecoverySnapshot(), local) ? { kind: "conflict", raw } : null;
    }
  } catch { /* Preserve the original bytes for recovery. */ }
  return { kind: "invalid", raw };
}
export function backupRecoveryAndStartNew(expectedRaw: string): void {
  // Re-read so another tab's newer edits cannot be discarded by an old dialog.
  if (localStorage.getItem(KEY) !== expectedRaw) throw new Error("Saved data changed. Retry recovery before starting a new workspace.");
  const backupKey = `ynx-code-recovery-backup-v1:${crypto.randomUUID()}`;
  localStorage.setItem(backupKey, expectedRaw);
  if (localStorage.getItem(backupKey) !== expectedRaw) throw new Error("The recovery backup could not be verified. Original data is unchanged.");
  if (localStorage.getItem(KEY) !== expectedRaw) throw new Error("Saved data changed. Both the recovery backup and newer data have been kept.");
  localStorage.removeItem(KEY);
}
const initial:ProjectState={id:crypto.randomUUID(),name:"YNX C++ Starter",revision:1,remoteRevision:0,open:["src/main.cpp"],active:"src/main.cpp",folders:["src"],files:{"src/main.cpp":"#include <iostream>\n\nint main() {\n  std::cout << \"Hello from YNX Code\" << std::endl;\n  return 0;\n}\n","README.md":"# YNX C++ Starter\n\nRun the active C++ file through an isolated YNX Code workspace runtime.\n"}};

// The native host uses an ephemeral loopback port. Its private, app-scoped
// snapshot preserves the UI's project identity without persisting Wallet or
// collaboration credentials, or weakening the runtime's origin checks.
export function restoreProject(value: unknown): ProjectState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const project = value as Record<string, unknown>;
  if (typeof project.id !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(project.id) || typeof project.name !== "string" || project.name.length > 160) return null;
  if (!project.files || typeof project.files !== "object" || Array.isArray(project.files)) return null;
  const entries = Object.entries(project.files);
  if (entries.length > 256 || entries.some(([path, content]) => !validPath(path) || typeof content !== "string")) return null;
  const files = Object.fromEntries(entries) as Record<string, string>;
  if (new TextEncoder().encode(JSON.stringify(files)).byteLength > 2 * 1024 * 1024) return null;
  const active = typeof project.active === "string" ? project.active : "";
  if (active && !Object.hasOwn(files, active)) return null;
  const folders = Array.isArray(project.folders) ? project.folders.filter((path): path is string => typeof path === "string" && validPath(path)) : foldersFromFiles(Object.keys(files));
  const open = Array.isArray(project.open) ? project.open.filter((path): path is string => typeof path === "string" && Object.hasOwn(files, path)) : active ? [active] : [];
  return { id: project.id, name: project.name, files, active, folders, open,
    revision: Number.isSafeInteger(project.revision) && Number(project.revision) >= 0 ? Number(project.revision) : 1,
    remoteRevision: Number.isSafeInteger(project.remoteRevision) && Number(project.remoteRevision) >= 0 ? Number(project.remoteRevision) : 0 };
}
export function loadProject(): ProjectState {
  const restored = nativeRecoverySnapshot();
  let local: ProjectState | null = null;
  try { local = restoreProject(JSON.parse(localStorage.getItem(KEY) || "null")); } catch { /* Recover from the app snapshot when browser storage is unavailable. */ }
  if (workspaceCopiesConflict(restored, local)) throw new Error("Workspace recovery conflict: both snapshots are retained.");
  if (restored) return local?.id === restored.id && local.revision >= restored.revision ? local : restored;
  return local || initial;
}
let pendingSave: Promise<void> = Promise.resolve();
// A rejected bridge call may already have written the snapshot. Keep its input
// until this page ends; a later save cannot safely stand in for its receipt.
let unconfirmedNativeSave: { host: DesktopWorkspace; snapshot: ProjectState } | undefined;
function nativeSaveUnconfirmed(cause?: unknown): Error & { code: string } {
  const detail = cause instanceof Error && cause.message ? ` ${cause.message}` : "";
  return Object.assign(new Error(`Native workspace save is unconfirmed; later saves are paused.${detail}`, { cause }), { code: "native_save_unconfirmed" });
}
export function saveProject(project: ProjectState): Promise<void> {
  const snapshot = restoreProject(project);
  if (!snapshot) return Promise.reject(new Error("Workspace exceeds its safe recovery limits."));
  const save = pendingSave.then(async () => {
    if (unconfirmedNativeSave) throw nativeSaveUnconfirmed();
    if (workspaceRecoveryProblem()) throw new Error("Saved workspace data needs recovery before it can be replaced.");
    const native = typeof window !== "undefined" ? window.ynxDesktopWorkspace : undefined;
    // Native acknowledgement is required before the UI reports a durable save.
    if (native) {
      try { await native.saveProject(snapshot); }
      catch (error) { unconfirmedNativeSave = { host: native, snapshot }; throw nativeSaveUnconfirmed(error); }
      lastNativeAcknowledgement = { host: native, snapshot };
    }
    try { localStorage.setItem(KEY, JSON.stringify(snapshot)); } catch (error) { if (!native) throw error; }
    void identityActivity.savedTrustedEdit().catch(() => {});
  });
  pendingSave = save.catch(() => {});
  return save;
}
export function validPath(path:string){return path.length>0&&path.length<=240&&!path.startsWith("/")&&!path.includes("..")&&/^[A-Za-z0-9_./ +@-]+$/.test(path)&&!path.split("/").some(part=>!part||part===".");}
export function foldersFromFiles(paths:string[]){const folders=new Set<string>();for(const path of paths){const parts=path.split("/").slice(0,-1);for(let index=1;index<=parts.length;index++)folders.add(parts.slice(0,index).join("/"));}return [...folders].sort();}
