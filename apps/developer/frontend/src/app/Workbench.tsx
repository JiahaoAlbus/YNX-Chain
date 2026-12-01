import { readOpenedFiles } from "../explorer/openFiles";
import { applyPackageMetadata, completeSynchronizedRuntimeTerminal, knownTerminalIdentities, pendingRuntimeTerminalStops, persistTerminalWorkspace, readForCurrentProject, runtimeStopProtectionActive, terminalCommitMatches, terminalCommonBase, terminalWorkspaceKey, mergeTerminalFiles, mergeStoppedTerminalWorkspace, stopRuntimeTerminal, stopSelectedTerminals } from "../terminal/admission";
import { installHostCommands } from "../desktop/host-commands";
import { desktopEditorReady } from "../editor/native-edit";
import { EditorTabs } from "../editor/EditorTabs";
import { acknowledgeEditorContent, addStaleSaveIssue, applyEditorContent, collaborationCheckpointMatches, dirtyAfterSavedWorkspace, localSaveIssueKind, mergeCollaborationUpdate, mergePendingEditorContent, retainLocalCheckpoint, savedWorkspaceIsCurrent, settleProjectSave, stageEditorContent, updateCollaborationFiles, type StaleSaveIssue } from "../editor/editor-content";
import { flushSync } from "react-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { Braces, Bug, ChevronRight, CircleAlert, Cloud, Files, GitBranch, History, Info, Link2, ListTree, PackagePlus, Play, Save, Search, Settings, Sparkles, SplitSquareHorizontal, TerminalSquare, TestTube2, TriangleAlert, Users, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { QuickPicker } from "../components/QuickPicker";
import { DebugPanel } from "../debug/DebugPanel";
import { languageForPath } from "../editor/languages";
import { ExtensionPanel } from "../extensions/ExtensionPanel";
import { FileExplorer } from "../explorer/FileExplorer";
import { PROJECT_BYTE_LIMIT, PROJECT_FILE_LIMIT, PROJECT_TRANSFER_SCHEMA, projectExportJSON, validateImportedProject, type ImportedProject } from "../explorer/projectTransfer";
import { loadTerminalSessions, stopTerminalSession, installContainerPackage, installContainerPythonPackage, loadChainStatus, loadWorkspace, loadExtensions, runActive, runContainerActive, runProjectTests, runtimeHealth, saveWorkspace, type CollaborationRole, type InstalledExtension } from "../runtime/client";
import { installWorkspaceFlush, loadProject, foldersFromFiles, saveProject, validPath, type ProjectState } from "../state/workspace";
import { SourceControlPanel } from "../scm/SourceControlPanel";
import { InteractiveTerminal, TerminalPanel } from "../terminal/TerminalPanel";
import { retainTerminalDock } from "../terminal/dock-lifecycle";
import { assertRuntimeTerminalStopPrepared, assertStoredTerminalInputHandoff, assertStoredTerminalInputSeal } from "../terminal/input-receipts";
import { prepareRuntimeTerminalStop } from "../terminal/stop-registry";
import { PortPreviewDialog } from "../runtime/PortPreviewDialog";
import { AgentPanel } from "../chat/AgentPanel";
import { WorkspaceHistoryPanel } from "../history/WorkspaceHistoryPanel";
import { buildLiteralReplacement } from "../search/literalReplace";
import type { EditorProblem } from "../editor/CodeEditor";
import { installDesktopEditBridge } from "../editor/native-edit";
import { OutlinePanel } from "../outline/OutlinePanel";
import { NativeIDEPanel } from "../codeoss/NativeIDEPanel";
import { captureTaskSource, ownsTaskSource } from "../runtime/taskSource";
import { createWorkspaceSaveCoordinator, type CoordinatedRecovery } from "../runtime/workspaceSaveCoordinator";
import { adoptRecoveredWorkspace } from "../runtime/workspaceSaveAdoption";

const CodeEditor = lazy(() => import("../editor/CodeEditor"));
const CollaborationPanel = lazy(() =>
  import("../collaboration/CollaborationPanel").then((module) => ({
    default: module.CollaborationPanel,
  })),
);
const RuntimePanel = lazy(() =>
  import("../runtime/RuntimePanel").then((module) => ({
    default: module.RuntimePanel,
  })),
);
const ChainPanel = lazy(() =>
  import("../chain/ChainPanel").then((module) => ({
    default: module.ChainPanel,
  })),
);
type View = "files" | "outline" | "search" | "source" | "run" | "extensions" | "agent" | "collaboration" | "remote" | "history" | "chain" | "native";
const activity: [View, React.ReactNode, string][] = [
  ["files", <Files />, "Explorer"],
  ["outline", <ListTree />, "Outline"],
  ["search", <Search />, "Search"],
  ["source", <GitBranch />, "Source Control"],
  ["run", <Bug />, "Run and Debug"],
  ["extensions", <Braces />, "Extensions"],
  ["agent", <Sparkles />, "AI Engineer"],
  ["collaboration", <Users />, "Collaboration"],
  ["remote", <Cloud />, "Remote Explorer"],
  ["history", <History />, "Workspace History"],
  ["chain", <Link2 />, "YNX Chain"],
  ["native", <Braces />, "YNX Native IDE"],
];
type EditorPreferences = {
  fontSize: number;
  uiSize: "compact" | "standard" | "large";
  minimap: boolean;
  wordWrap: "off" | "on";
  autoSave: boolean;
  autoSaveDelay: number;
};
const defaultEditorPreferences: EditorPreferences = { fontSize: 13, uiSize: "standard", minimap: true, wordWrap: "off", autoSave: true, autoSaveDelay: 700 };
const exactPackageSpec = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const exactPythonPackageSpec = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}==\d+\.\d+\.\d+(?:[A-Za-z0-9._+-]*)?$/;
function loadEditorPreferences(): EditorPreferences {
  try {
    const value = JSON.parse(localStorage.getItem("ynx-code-editor-preferences/v1") || "null");
    return {
      fontSize: Number.isInteger(value?.fontSize) ? Math.max(10, Math.min(24, value.fontSize)) : 13,
      uiSize: value?.uiSize === "compact" || value?.uiSize === "large" ? value.uiSize : "standard",
      minimap: typeof value?.minimap === "boolean" ? value.minimap : true,
      wordWrap: value?.wordWrap === "on" ? "on" : "off",
      autoSave: typeof value?.autoSave === "boolean" ? value.autoSave : true,
      autoSaveDelay: Number.isInteger(value?.autoSaveDelay) ? Math.max(300, Math.min(5000, value.autoSaveDelay)) : 700,
    };
  } catch {
    return defaultEditorPreferences;
  }
}
async function sha256Text(content: string) {
  const bytes = new TextEncoder().encode(content),
    digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function verifiedBuildArtifacts(
  artifacts: {
    path: string;
    bytes: number;
    sha256: string;
    content?: string;
  }[],
) {
  const files: Record<string, string> = {};
  let total = 0;
  for (const artifact of artifacts) {
    if (!artifact.path.startsWith(".ynx-build/") || !validPath(artifact.path) || typeof artifact.content !== "string" || !/^[a-f0-9]{64}$/.test(artifact.sha256)) throw new Error("Compiler returned an invalid build artifact envelope.");
    const bytes = new TextEncoder().encode(artifact.content);
    total += bytes.byteLength;
    if (bytes.byteLength !== artifact.bytes || bytes.byteLength > 2 * 1024 * 1024 || total > 8 * 1024 * 1024) throw new Error("Compiler artifact size evidence does not match its bounded content.");
    const digest = await sha256Text(artifact.content);
    if (digest !== artifact.sha256) throw new Error(`Compiler artifact digest mismatch: ${artifact.path}`);
    files[artifact.path] = artifact.content;
  }
  return files;
}

export function Workbench() {
  useEffect(() => installDesktopEditBridge(window, document), []);
  const [project, setProject] = useState<ProjectState>(() => loadProject()),
    [view, setView] = useState<View>("files"),
    [dirty, setDirty] = useState<Set<string>>(new Set()),
    [bottom, setBottom] = useState<"task" | "terminal" | "problems">("terminal"),
    [output, setOutput] = useState("YNX Code task output\n"),
    [running, setRunning] = useState(false),
    [runtime, setRuntime] = useState("connecting"),
    [connectionBusy, setConnectionBusy] = useState(true),
    [split, setSplit] = useState(false),
    [diff] = useState<{ path: string; base: string } | null>(null),
    [palette, setPalette] = useState(false),
    [quickOpen, setQuickOpen] = useState(false),
    [settingsOpen, setSettingsOpen] = useState(false),
    [editorPreferences, setEditorPreferences] = useState(loadEditorPreferences),
    [runReview, setRunReview] = useState(false),
    [testReview, setTestReview] = useState(false),
    [packageReview, setPackageReview] = useState(false),
    [previewOpen, setPreviewOpen] = useState(false),
    [packageEcosystem, setPackageEcosystem] = useState<"npm" | "python">("npm"),
    [packageSpec, setPackageSpec] = useState(""),
    [packageBusy, setPackageBusy] = useState(false),
    [nativeReadOnly, setNativeReadOnly] = useState(false),
    [packageMetadataResult, setPackageMetadataResult] = useState<{ expected: Record<string, string>; updates: Record<string, string> }>(),
    [theme, setTheme] = useState<"light" | "dark">(() => (localStorage.getItem("ynx-code-theme") === "dark" ? "dark" : "light")),
    [search, setSearch] = useState(""),
    [replacement, setReplacement] = useState(""),
    [matchCase, setMatchCase] = useState(false),
    [hydrated, setHydrated] = useState(false),
    [workspaceAdmitted, setWorkspaceAdmitted] = useState(false),
    [admissionAttempt, setAdmissionAttempt] = useState(0),
    [terminalActive, setTerminalActive] = useState(false),
    [terminalSyncBlocked, setTerminalSyncBlocked] = useState(false),
    [runtimeStopBlocked, setRuntimeStopBlocked] = useState(true),
    [knownTerminalBlocked, setKnownTerminalBlocked] = useState(true),
    [knownTerminals, setKnownTerminals] = useState<ReturnType<typeof knownTerminalIdentities>>([]),
    [breakpoints, setBreakpoints] = useState<Record<string, number[]>>({}),
    [debugLocation, setDebugLocation] = useState<{ line: number; path: string }>(),
    [editorLocation, setEditorLocation] = useState<{ path: string; line: number; column: number; nonce: number }>(),
    [problemsByPath, setProblemsByPath] = useState<Record<string, { content: string; items: EditorProblem[] }>>({}),
    [extensions, setExtensions] = useState<InstalledExtension[]>([]),
    [extensionTheme, setExtensionTheme] = useState(() => localStorage.getItem("ynx-extension-theme") || ""),
    [collaborationRole, setCollaborationRole] = useState<CollaborationRole>(),
    [collaborationSession, setCollaborationSession] = useState(() => Boolean(localStorage.getItem(`ynx-code-room:${project.id}`))),
    [collaborationCursor, setCollaborationCursor] = useState({
      path: project.active,
      anchor: 0,
      head: 0,
    });
  const [selectedRuntime, setSelectedRuntime] = useState<string | undefined>(() => localStorage.getItem(`ynx-code-runtime:${project.id}`) || undefined);
  const [saveRecovery, setSaveRecovery] = useState<{ projectId: string; result: CoordinatedRecovery }>();
  const [saveRecoveryBusy, setSaveRecoveryBusy] = useState(false);
  const [staleSaveIssues, setStaleSaveIssues] = useState<StaleSaveIssue[]>([]);
  const [workspaceBaselineCommit, setWorkspaceBaselineCommit] = useState<{ projectId: string; revision: number; appliedKey: string; baselineKey: string; terminal: boolean; resolve?: () => void; reject?: (error: Error) => void }>();
  const saveCoordinator = useMemo(() => createWorkspaceSaveCoordinator(project.id), [project.id]);
  const saveRecoveryGeneration = useRef(0);
  useLayoutEffect(() => { saveRecoveryGeneration.current++; setSaveRecoveryBusy(false); }, [project.id]);
  const [collaborationMounted, setCollaborationMounted] = useState(() => Boolean(localStorage.getItem(`ynx-code-room:${project.id}`)));
  useEffect(() => {
    if (!packageMetadataResult) return;
    const { expected, updates } = packageMetadataResult;
    if (Object.keys(updates).some(path => project.files[path] !== updates[path]) && !applyPackageMetadata(project.files, expected, updates)) {
      setOutput(current => current + "\n[local metadata conflict] Installation completed in the isolated package store, but newer local metadata was retained. Reconcile the saved package recovery metadata before running or saving this dependency.\n");
      setRuntime("Package installed · local metadata conflict");
    }
    setPackageMetadataResult(undefined);
  }, [packageMetadataResult, project.files]);
  const lastSynced = useRef("");
  const packageSequence = useRef(false);
  const baselineProject = useRef(project.id);
  const reconnect = useCallback(async () => {
    setConnectionBusy(true);
    setRuntime("connecting");
    try {
      const [health, chain] = await Promise.all([runtimeHealth(), loadChainStatus()]);
      if (!health.sandboxReady) throw new Error("Workspace sandbox is unavailable.");
      if (chain.chainId !== 6423 || chain.catchingUp) throw new Error("YNX Testnet identity is not ready.");
      setRuntime(`connected · block ${chain.height}`);
      return true;
    } catch {
      setRuntime("offline · retry");
      return false;
    } finally {
      setConnectionBusy(false);
    }
  }, []);
  const workspace = useMemo(
      () => ({
        name: project.name,
        folders: project.folders,
        files: project.files,
        open: project.open,
        active: project.active,
      }),
      [project.name, project.folders, project.files, project.open, project.active],
    ),
    workspaceKey = useMemo(() => JSON.stringify(workspace), [workspace]);
  const workspaceKeyRef = useRef(workspaceKey);
  workspaceKeyRef.current = workspaceKey;
  const workspaceProjectRef = useRef(project.id);
  workspaceProjectRef.current = project.id;
  const workspaceVisitRef = useRef({ projectId: project.id, generation: 0 });
  if (workspaceVisitRef.current.projectId !== project.id) workspaceVisitRef.current = { projectId: project.id, generation: workspaceVisitRef.current.generation + 1 };
  const workspaceVisit = workspaceVisitRef.current.generation;
  const recordSaveIssue = (kind: StaleSaveIssue['kind'], source: ProjectState) => setStaleSaveIssues(current => addStaleSaveIssue(current, { projectId: source.id, name: source.name, kind }));
  const projectSourceRef = useRef(project); projectSourceRef.current = project;
  const pendingEditorContent = useRef({ projectId: project.id, files: new Map<string, string>() });
  const terminalSyncInFlight = useRef<{ projectId: string; revision: number; promise: Promise<void> } | null>(null);
  const terminalCompletedSession = useRef<Set<string>>(new Set());
  const terminalOwner = useRef<{ projectId: string; runtimeId?: string } | undefined>(undefined);
  const updateTerminalActive = useCallback((active: boolean) => {
    if (active) terminalOwner.current = { projectId: project.id, runtimeId: selectedRuntime };
    else if (terminalOwner.current?.projectId === project.id && terminalOwner.current.runtimeId === selectedRuntime) terminalOwner.current = undefined;
    setTerminalActive(active);
  }, [project.id, selectedRuntime]);
  const selectedRuntimeRef = useRef(selectedRuntime); selectedRuntimeRef.current = selectedRuntime;
  const runtimeStopPending = useRef<{ projectId: string; ids: Set<string> }>({ projectId: project.id, ids: new Set() });
  const knownTerminalPending = useRef<{ projectId: string; entries: Map<string, { sessionId: string; runtimeId?: string | null } | null> }>({ projectId: project.id, entries: new Map() });
  const taskGeneration = useRef({ projectId:project.id, value:0 });
  if (taskGeneration.current.projectId !== project.id) { taskGeneration.current.projectId=project.id; taskGeneration.current.value++; }
  useLayoutEffect(() => { setRunning(false); },[project.id]);
  useLayoutEffect(() => { acknowledgeEditorContent(project, pendingEditorContent.current); }, [project]);
  useLayoutEffect(() => {
    if (!workspaceBaselineCommit) return;
    const pending = pendingEditorContent.current.projectId === project.id && pendingEditorContent.current.files.size > 0;
    if (terminalCommitMatches(workspaceBaselineCommit, project.id, project.remoteRevision, workspaceKey, pending)) {
      lastSynced.current = workspaceBaselineCommit.baselineKey;
      if (workspaceBaselineCommit.terminal) { setTerminalSyncBlocked(false); setWorkspaceAdmitted(true); setRuntime("Terminal synchronized · local edits retained"); }
      workspaceBaselineCommit.resolve?.();
    } else if (workspaceBaselineCommit.terminal && workspaceBaselineCommit.projectId === project.id) {
      setRuntime("Workspace changed during synchronization · local edits retained; retry synchronization");
    }
    if (!terminalCommitMatches(workspaceBaselineCommit, project.id, project.remoteRevision, workspaceKey, pending)) workspaceBaselineCommit.reject?.(new Error("Workspace changed during synchronization; original terminal recovery is retained."));
    setWorkspaceBaselineCommit(undefined);
  }, [workspaceBaselineCommit, project.id, project.remoteRevision, workspaceKey]);
  useEffect(() => () => { taskGeneration.current.value++; },[]);
  const languageOf = useCallback(
    (path: string) => {
      const lower = path.toLowerCase();
      for (const extension of extensions) if (extension.enabled) for (const contribution of extension.manifest.contributes.languages) if (contribution.extensions.some((suffix) => lower.endsWith(suffix.toLowerCase()))) return contribution.id;
      return languageForPath(path);
    },
    [extensions],
  );
  useEffect(() => {
    const currentVisit = () => workspaceProjectRef.current === project.id && workspaceVisitRef.current.generation === workspaceVisit && workspaceKeyRef.current === workspaceKey;
    void settleProjectSave(project.id, () => workspaceProjectRef.current, () => saveProject(project), () => {},
      error => { recordSaveIssue(localSaveIssueKind(error), project); setRuntime(current => currentVisit() ? "Workspace recovery save not confirmed" : current); }, currentVisit,
      error => recordSaveIssue(localSaveIssueKind(error), project));
  }, [project, workspaceKey, workspaceVisit]);
  useLayoutEffect(() => {
    if (!window.ynxDesktopWorkspace) return;
    return installWorkspaceFlush(window, () => mergePendingEditorContent(projectSourceRef.current, pendingEditorContent.current));
  }, []);
  useEffect(() => {
    const key = `ynx-code-runtime:${project.id}`;
    if (selectedRuntime) localStorage.setItem(key, selectedRuntime);
    else localStorage.removeItem(key);
  }, [project.id, selectedRuntime]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("ynx-code-theme", theme);
  }, [theme]);
  useEffect(() => {
    localStorage.setItem("ynx-code-editor-preferences/v1", JSON.stringify(editorPreferences));
    document.documentElement.style.setProperty("--ynx-ui-font-factor", String(editorPreferences.uiSize === "compact" ? 0.9 : editorPreferences.uiSize === "large" ? 1.2 : 1));
    return () => { document.documentElement.style.removeProperty("--ynx-ui-font-factor"); };
  }, [editorPreferences]);
  useEffect(() => {
    localStorage.setItem("ynx-extension-theme", extensionTheme);
    const selected = extensions
        .filter((extension) => extension.enabled)
        .flatMap((extension) =>
          extension.manifest.contributes.themes.map((value) => ({
            extension,
            value,
          })),
        )
        .find(({ extension, value }) => `${extension.id}/${value.id}` === extensionTheme),
      style = document.documentElement.style,
      mapping = {
        background: "--bg",
        panel: "--panel",
        editor: "--editor",
        text: "--text",
        muted: "--muted",
        border: "--border",
        accent: "--blue",
      };
    for (const variable of Object.values(mapping)) style.removeProperty(variable);
    if (selected)
      for (const [key, value] of Object.entries(selected.value.colors)) {
        const variable = mapping[key as keyof typeof mapping];
        if (variable) style.setProperty(variable, value);
      }
    return () => {
      for (const variable of Object.values(mapping)) style.removeProperty(variable);
    };
  }, [extensionTheme, extensions]);
  useEffect(() => {
    loadExtensions()
      .then(setExtensions)
      .catch(() => {});
  }, []);
  useEffect(() => {
    let cancelled = false;
    setWorkspaceAdmitted(false);
    setNativeReadOnly(false);
    setTerminalSyncBlocked(false);
    try {
      const ids = new Set(pendingRuntimeTerminalStops(sessionStorage, project.id).map(value => value.sessionId));
      runtimeStopPending.current = { projectId: project.id, ids }; setRuntimeStopBlocked(ids.size > 0);
    } catch { runtimeStopPending.current = { projectId: project.id, ids: new Set(['unreadable']) }; setRuntimeStopBlocked(true); }
    try {
      const known = knownTerminalIdentities(localStorage, project.id);
      const entries = new Map(known.map(value => [JSON.stringify([value.runtimeId ?? null, value.sessionId]), value]));
      knownTerminalPending.current = { projectId: project.id, entries }; setKnownTerminals(known); setKnownTerminalBlocked(entries.size > 0);
    } catch { knownTerminalPending.current = { projectId: project.id, entries: new Map([['unreadable', null]]) }; setKnownTerminals([]); setKnownTerminalBlocked(true); }
    if (baselineProject.current !== project.id) { lastSynced.current = ""; baselineProject.current = project.id; }
    (async () => {
      try {
        const health = await runtimeHealth();
        if (cancelled) return;
        if (!health.sandboxReady) throw new Error("Workspace sandbox is unavailable.");
        const remote = await loadWorkspace(project.id);
        if (cancelled) return;
        if (remote) {
          setNativeReadOnly(remote.storageMode === "native-volume");
          const remoteKey = JSON.stringify({ name: remote.name, folders: remote.folders, files: remote.files, open: remote.open, active: remote.active });
          // Any restored browser or native profile can contain offline edits.
          // Compare the current model, including edits made while loading, and
          // retain differences. The existing revision check protects the server.
          if (remoteKey !== workspaceKeyRef.current) {
            lastSynced.current = terminalCommonBase(lastSynced.current, remoteKey, project.remoteRevision, remote.revision);
            setDirty((current) => new Set([...current, ...Object.keys(project.files)]));
            setRuntime(remote.revision === project.remoteRevision ? "Recovered local changes" : "save conflict");
            setConnectionBusy(false);
            setHydrated(true);
            return;
          }
          lastSynced.current = remoteKey;
          setProject((current) => {
            const currentKey = JSON.stringify({ name: current.name, folders: current.folders, files: current.files, open: current.open, active: current.active });
            return currentKey === remoteKey ? { ...current, remoteRevision: remote.revision } : current;
          });
        } else {
          if (runtimeStopProtectionActive(project.id, runtimeStopPending.current) || knownTerminalPending.current.projectId !== project.id || knownTerminalPending.current.entries.size) {
            setRuntime("Terminal recovery pending · local edits retained"); setConnectionBusy(false); setHydrated(true); return;
          }
          const saved = await saveWorkspace(project.id, 0, workspace);
          if (cancelled) return;
          lastSynced.current = workspaceKey;
          setWorkspaceAdmitted(true);
          setProject((current) => ({
            ...current,
            remoteRevision: saved.revision,
          }));
        }
        setHydrated(true);
        setWorkspaceAdmitted(true);
        void reconnect();
      } catch {
        if (!cancelled) {
          setRuntime("offline · retry");
          setConnectionBusy(false);
          setHydrated(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reconnect, admissionAttempt, project.id]);
  useEffect(() => {
    const handleOnline = () => { void reconnect(); setAdmissionAttempt(value => value + 1); };
    addEventListener("online", handleOnline);
    return () => removeEventListener("online", handleOnline);
  }, [reconnect]);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.storageArea !== localStorage || !event.key?.startsWith(`ynx-code-terminal:${project.id}:`) || event.newValue === null) return;
      if (knownTerminalPending.current.projectId !== project.id) return;
      try {
        for (const value of knownTerminalIdentities(localStorage, project.id)) knownTerminalPending.current.entries.set(JSON.stringify([value.runtimeId ?? null, value.sessionId]), value);
        setKnownTerminals([...knownTerminalPending.current.entries.values()].filter((value): value is { sessionId: string; runtimeId?: string | null } => value !== null));
      } catch { knownTerminalPending.current.entries.set('unreadable', null); }
      setKnownTerminalBlocked(knownTerminalPending.current.entries.size > 0);
    };
    addEventListener('storage', changed); return () => removeEventListener('storage', changed);
  }, [project.id]);
  useEffect(() => {
    if (!hydrated || nativeReadOnly || terminalActive || terminalSyncBlocked || runtimeStopBlocked || knownTerminalBlocked || packageBusy || collaborationSession || !editorPreferences.autoSave || workspaceKey === lastSynced.current) return;
    const visit = workspaceVisit;
    const currentVisit = () => workspaceProjectRef.current === project.id && workspaceVisitRef.current.generation === visit;
    const timer = setTimeout(() => {
      if (!currentVisit()) return;
      if (runtimeStopProtectionActive(project.id, runtimeStopPending.current) || knownTerminalPending.current.projectId !== project.id || knownTerminalPending.current.entries.size) return;
      const expected = project.remoteRevision;
      void settleProjectSave(project.id, () => workspaceProjectRef.current, () => saveWorkspace(project.id, expected, workspace),
        (saved) => {
          lastSynced.current = workspaceKey;
          setWorkspaceAdmitted(current => currentVisit() ? true : current);
          setProject((current) => currentVisit() && current.id === project.id ? { ...current, remoteRevision: saved.revision } : current);
        },
        (error) => { recordSaveIssue('remote', project); setRuntime(current => currentVisit() ? ((error as { code?: string })?.code === "revision_conflict" ? "save conflict" : "save unavailable") : current); }, currentVisit,
        () => recordSaveIssue('remote', project));
    }, editorPreferences.autoSaveDelay);
    return () => clearTimeout(timer);
  }, [nativeReadOnly, terminalActive, terminalSyncBlocked, runtimeStopBlocked, knownTerminalBlocked, packageBusy, collaborationSession, editorPreferences.autoSave, editorPreferences.autoSaveDelay, hydrated, project.id, workspaceVisit, project.remoteRevision, workspace, workspaceKey]);
  const collaborationReadOnly = nativeReadOnly || Boolean(collaborationRole && !["owner", "editor"].includes(collaborationRole));
  const activeContent = project.files[project.active] ?? "";
  const second = project.open.find((path) => path !== project.active);
  const testCandidates = useMemo(
    () => Object.entries(project.files).filter(([path, content]) => /(?:\.(?:test|spec)\.(?:js|mjs|cjs)|(?:^|\/)(?:test_.+|.+_test)\.py|_test\.go|(?:^|\/)(?:test|tests)\/.+\.(?:c|cpp|cc|cxx)|(?:^|\/)src\/test\/java\/.+(?:Test|Tests)\.java)$/i.test(path) || (path.endsWith(".rs") && /#\s*\[\s*test\s*\]/.test(content) && Object.hasOwn(project.files, "Cargo.toml")) || (/(?:^|\/)contracts\/.+\.t\.sol$/i.test(path) && /\bfunction\s+test[A-Za-z0-9_]*\s*\(/.test(content))).map(([path]) => path).sort(),
    [project.files],
  );
  const packageManifestReview = useMemo(() => {
    const source = project.files["package.json"];
    if (!source) return { valid: true, items: [] as string[], error: "" };
    try {
      const value = JSON.parse(source), fields = [value?.dependencies, value?.devDependencies], items: string[] = [];
      for (const field of fields) {
        if (field === undefined) continue;
        if (!field || typeof field !== "object" || Array.isArray(field)) return { valid: false, items, error: "Dependency fields must be objects." };
        for (const [name, version] of Object.entries(field)) {
          if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) return { valid: false, items, error: `${name} must use an exact version before reviewed Web installation.` };
          items.push(`${name}@${version}`);
        }
      }
      return items.length > 64 ? { valid: false, items, error: "The direct dependency plan exceeds 64 packages." } : { valid: true, items: items.sort(), error: "" };
    } catch {
      return { valid: false, items: [] as string[], error: "package.json must contain valid JSON." };
    }
  }, [project.files]);
  const problems = useMemo(
    () =>
      Object.entries(problemsByPath)
        .filter(([path, entry]) => project.files[path] === entry.content)
        .flatMap(([path, entry]) => entry.items.map((item) => ({ path, ...item })))
        .sort((a, b) => ({ error: 0, warning: 1, info: 2 })[a.severity] - ({ error: 0, warning: 1, info: 2 })[b.severity] || a.path.localeCompare(b.path) || a.line - b.line),
    [problemsByPath, project.files],
  );
  const receiveDiagnostics = useCallback((path: string, content: string, items: EditorProblem[]) => {
    setProblemsByPath((current) => ({ ...current, [path]: { content, items } }));
  }, []);
  const open = useCallback(
    (path: string) =>
      setProject((current) => ({
        ...current,
        active: path,
        open: current.open.includes(path) ? current.open : [...current.open, path],
      })),
    [],
  );
  const navigateToLocation = useCallback((path: string, line: number, column: number) => {
    open(path);
    setEditorLocation({ path, line, column, nonce: Date.now() });
  }, [open]);
  const updateFile = (path: string, value: string | undefined) => {
    if (collaborationReadOnly || packageBusy || projectSourceRef.current.id !== project.id || !Object.hasOwn(projectSourceRef.current.files, path)) return;
    const content = value ?? "";
    stageEditorContent(pendingEditorContent.current, project.id, path, content);
    setProject((current) => applyEditorContent(current, project.id, path, content));
    setDirty((current) => new Set(current).add(path));
  };
  const update = (value: string | undefined) => updateFile(project.active, value);
  const checkSaveRecovery = async () => {
    const projectId = project.id, generation = ++saveRecoveryGeneration.current;
    setSaveRecoveryBusy(true);
    try {
      const result = await saveCoordinator.recover();
      if (workspaceProjectRef.current === projectId && saveRecoveryGeneration.current === generation) setSaveRecovery({ projectId, result });
    } finally { if (saveRecoveryGeneration.current === generation) setSaveRecoveryBusy(false); }
  };
  const acceptRecoveredSave = async () => {
    const recovery = saveRecovery;
    if (!recovery || recovery.projectId !== project.id || recovery.result.state !== 'recovered') return;
    const generation = ++saveRecoveryGeneration.current;
    setSaveRecoveryBusy(true);
    try {
      const adopted = await adoptRecoveredWorkspace(recovery.result, () => mergePendingEditorContent(projectSourceRef.current, pendingEditorContent.current), saveProject, saveCoordinator.confirmSaved);
      if (workspaceProjectRef.current !== adopted.projectId || saveRecoveryGeneration.current !== generation) return;
      if (projectSourceRef.current.remoteRevision <= adopted.revision) {
        lastSynced.current = adopted.baseline;
        setProject(current => current.id === adopted.projectId && current.remoteRevision <= adopted.revision ? { ...current, remoteRevision: adopted.revision } : current);
      }
      setSaveRecovery(undefined);
      setRuntime('Recovered save confirmed · local edits retained');
    } catch { if (workspaceProjectRef.current === recovery.projectId && saveRecoveryGeneration.current === generation) setRuntime('Recovery not confirmed · local edits retained'); }
    finally { if (saveRecoveryGeneration.current === generation) setSaveRecoveryBusy(false); }
  };
  const save = async () => {
    const visit = workspaceVisit;
    const currentVisit = () => workspaceProjectRef.current === project.id && workspaceVisitRef.current.generation === visit;
    const hasPendingEdits = () => pendingEditorContent.current.projectId === project.id && pendingEditorContent.current.files.size > 0;
    if (!currentVisit()) return { saved: false, localSaved: false, remoteSaved: false };
    if (hasPendingEdits()) return { saved: false, localSaved: false, remoteSaved: false };
    try { await saveProject(project); }
    catch (error) { recordSaveIssue(localSaveIssueKind(error), project); if (currentVisit()) setRuntime(current => currentVisit() ? "Workspace recovery save not confirmed" : current); return { saved: false, localSaved: false, remoteSaved: false }; }
    if (!currentVisit() || hasPendingEdits() || !savedWorkspaceIsCurrent(project.id, workspaceKey, workspaceProjectRef.current, workspaceKeyRef.current)) return { saved: false, localSaved: true, remoteSaved: false };
    if (terminalSyncBlocked || runtimeStopBlocked || knownTerminalBlocked || runtimeStopProtectionActive(project.id, runtimeStopPending.current) || knownTerminalPending.current.projectId !== project.id || knownTerminalPending.current.entries.size) return { saved: false, localSaved: true, remoteSaved: false };
    const clearSavedDirty = () => setDirty(current => dirtyAfterSavedWorkspace(current, currentVisit(), hasPendingEdits(), project.id, workspaceKey, workspaceProjectRef.current, workspaceKeyRef.current));
    if (hydrated && !terminalActive && !packageBusy && !collaborationSession && workspaceKey !== lastSynced.current) {
      try {
        const saved = await saveWorkspace(project.id, project.remoteRevision, workspace);
        if (!currentVisit()) return { saved: false, localSaved: true, remoteSaved: true };
        lastSynced.current = workspaceKey;
        setWorkspaceAdmitted(current => currentVisit() ? true : current);
        setProject((current) => currentVisit() && current.id === project.id ? { ...current, remoteRevision: saved.revision } : current);
        const unchanged = !hasPendingEdits() && savedWorkspaceIsCurrent(project.id, workspaceKey, workspaceProjectRef.current, workspaceKeyRef.current);
        if (unchanged) clearSavedDirty();
        return { saved: unchanged, localSaved: true, remoteSaved: true };
      } catch (error) { recordSaveIssue('remote', project); if (currentVisit()) setRuntime(current => currentVisit() ? ((error as {code?:string})?.code === "revision_conflict" ? "save conflict" : "save unavailable") : current); return { saved: false, localSaved: true, remoteSaved: false }; }
    }
    clearSavedDirty();
    return { saved: true, localSaved: true, remoteSaved: workspaceKey === lastSynced.current };
  };
  const create = (path: string, kind: "file" | "folder") => {
    if (collaborationReadOnly) return "Your collaboration role is read-only.";
    if (!validPath(path)) return "Use a safe workspace-relative path.";
    if (project.files[path] !== undefined || project.folders.includes(path)) return "That path already exists.";
    setProject((current) =>
      kind === "folder"
        ? {
            ...current,
            revision: current.revision + 1,
            folders: [...current.folders, path].sort(),
          }
        : {
            ...current,
            revision: current.revision + 1,
            files: { ...current.files, [path]: "" },
            active: path,
            open: [...current.open, path],
            folders: [
              ...new Set([
                ...current.folders,
                ...path
                  .split("/")
                  .slice(0, -1)
                  .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
              ]),
            ].sort(),
          },
    );
    return null;
  };
  const applyImportedProject = (candidate: ImportedProject, outcome?: (accepted: boolean) => void) => {
    if (collaborationReadOnly) return "Your collaboration role is read-only.";
    let imported: ImportedProject;
    try {
      imported = validateImportedProject({ schemaVersion: PROJECT_TRANSFER_SCHEMA, ...candidate });
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    if (!window.confirm(`Replace the current project with ${Object.keys(imported.files).length} imported UTF-8 text files? The import becomes recoverable in Workspace History after save.`)) { outcome?.(false); return null; }
    outcome?.(true);
    const paths = Object.keys(imported.files).sort(),
      active = paths[0] || "";
    setProject((current) => ({
      ...current,
      name: imported.name,
      files: imported.files,
      folders: foldersFromFiles(paths),
      open: active ? [active] : [],
      active,
      revision: current.revision + 1,
    }));
    setDirty(new Set(paths));
    return null;
  };
  const importProject = async (file: File, outcome?: (accepted: boolean) => void) => {
    if (file.size > PROJECT_BYTE_LIMIT + 256 * 1024) return "Project JSON exceeds its bounded import envelope.";
    try {
      return applyImportedProject(validateImportedProject(JSON.parse(await file.text())), outcome);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  const openFiles = async (selected: File[]) => {
    if (collaborationReadOnly) return "Your workspace is read-only.";
    const expected = workspaceKeyRef.current;
    try {
      const additions = await readOpenedFiles(selected, project.files);
      if (workspaceProjectRef.current !== project.id || workspaceKeyRef.current !== expected) return "The workspace changed while opening files. Existing edits are retained; select the files again.";
      const paths = Object.keys(additions);
      setProject(current => ({ ...current, files: { ...current.files, ...additions }, open: [...new Set([...current.open, ...paths])], active: paths.at(-1) || current.active, revision: current.revision + 1 }));
      setDirty(current => new Set([...current, ...paths]));
      return null;
    } catch (error) { return error instanceof Error ? error.message : String(error); }
  };
  const importFolder = async (selected: File[]) => {
    if (!selected.length) return "The selected folder contains no files.";
    if (selected.length > PROJECT_FILE_LIMIT) return `Folder import exceeds the ${PROJECT_FILE_LIMIT}-file limit.`;
    if (selected.reduce((total, file) => total + file.size, 0) > PROJECT_BYTE_LIMIT) return "Folder import exceeds the 2 MiB text-workspace limit.";
    const rawPaths = selected.map((file) => file.webkitRelativePath || file.name),
      root = rawPaths[0]?.split("/")[0] || "Imported project",
      stripRoot = rawPaths.every((path) => path.startsWith(`${root}/`)),
      files: Record<string, string> = Object.create(null),
      decoder = new TextDecoder("utf-8", { fatal: true });
    try {
      for (let index = 0; index < selected.length; index += 1) {
        const path = stripRoot ? rawPaths[index].slice(root.length + 1) : rawPaths[index];
        if (Object.hasOwn(files, path)) return `Folder import contains a duplicate path: ${path}`;
        files[path] = decoder.decode(await selected[index].arrayBuffer());
      }
    } catch {
      return "Folder import supports valid UTF-8 text files only; binary or differently encoded files were rejected.";
    }
    return applyImportedProject({ name: root, files });
  };
  const exportProject = () => {
    const filename = `${project.name.replace(/[^A-Za-z0-9._-]+/g, "-") || "ynx-project"}.ynx-code.json`;
    if (window.ynxDesktopWorkspace) {
      void window.ynxDesktopWorkspace.exportProject(filename, projectExportJSON(project.name, project.files)).catch(() => setRuntime("Project export could not be saved"));
      return;
    }
    const blob = new Blob([projectExportJSON(project.name, project.files)], { type: "application/json" }),
      href = URL.createObjectURL(blob),
      anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(href);
  };
  const addGeneratedFile = (path: string, content: string) => {
    if (collaborationReadOnly) return;
    if (!validPath(path)) return;
    if (project.files[path] !== undefined && !confirm(`Replace ${path} with the reviewed template?`)) return;
    setProject((current) => ({
      ...current,
      revision: current.revision + 1,
      files: { ...current.files, [path]: content },
      active: path,
      open: current.open.includes(path) ? current.open : [...current.open, path],
      folders: [
        ...new Set([
          ...current.folders,
          ...path
            .split("/")
            .slice(0, -1)
            .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
        ]),
      ].sort(),
    }));
    setDirty((current) => new Set(current).add(path));
  };
  const rename = (from: string, to: string, kind: "file" | "folder") => {
    if (collaborationReadOnly) return "Your collaboration role is read-only.";
    if (!validPath(to)) return "Use a safe workspace-relative path.";
    if (project.files[to] !== undefined || project.folders.includes(to)) return "That path already exists.";
    setProject((current) => {
      if (kind === "file") {
        const files = { ...current.files, [to]: current.files[from] };
        delete files[from];
        return {
          ...current,
          revision: current.revision + 1,
          files,
          active: current.active === from ? to : current.active,
          open: current.open.map((path) => (path === from ? to : path)),
        };
      }
      const rewrite = (path: string) => (path === from || path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : path);
      return {
        ...current,
        revision: current.revision + 1,
        folders: current.folders.map(rewrite),
        files: Object.fromEntries(Object.entries(current.files).map(([path, content]) => [rewrite(path), content])),
        active: rewrite(current.active),
        open: current.open.map(rewrite),
      };
    });
    return null;
  };
  const remove = (path: string, kind: "file" | "folder") => {
    if (collaborationReadOnly) return;
    if (!confirm(`Move ${path} ${kind} to workspace trash?`)) return;
    setProject((current) => {
      const removed = (item: string) => item === path || (kind === "folder" && item.startsWith(`${path}/`));
      const files = Object.fromEntries(Object.entries(current.files).filter(([item]) => !removed(item)));
      const folders = current.folders.filter((item) => !removed(item));
      const open = current.open.filter((item) => !removed(item));
      const active = removed(current.active) ? open[0] || Object.keys(files)[0] || "" : current.active;
      return {
        ...current,
        revision: current.revision + 1,
        files,
        folders,
        open,
        active,
      };
    });
  };
  const close = (path: string) =>
    setProject((current) => {
      const index = current.open.indexOf(path);
      const open = current.open.filter((item) => item !== path);
      return {
        ...current,
        open,
        active: current.active === path ? open[Math.min(index, open.length - 1)] || "" : current.active,
      };
    });
  const toggleBreakpoint = (line: number) =>
    setBreakpoints((current) => {
      const lines = current[project.active] || [],
        next = lines.includes(line) ? lines.filter((value) => value !== line) : [...lines, line].sort((a, b) => a - b);
      return { ...current, [project.active]: next };
    });
  const execute = async () => {
    const captured=captureTaskSource(project), generation=++taskGeneration.current.value;
    const currentTask=()=>taskGeneration.current.value===generation&&workspaceProjectRef.current===captured.id;
    setRunReview(false);
    setRunning(true);
    setBottom("task");
    setOutput((current) => `${current}\n$ ynx task run ${project.active}\n`);
    try {
      if (selectedRuntime?.startsWith("ssh-")) throw new Error("Remote SSH is open as an editable terminal workspace. Start this task in the remote terminal; one-click remote task execution has not been approved yet.");
      const result = selectedRuntime
        ? await runContainerActive(selectedRuntime, captured.id, project.active, captured.files)
        : await runActive(captured.id, project.active, captured.files, (event) => {
            if (!currentTask()) return;
            if (event.type === "phase" && event.status === "started") setOutput((current) => `${current}${event.phase}> `);
            if (event.type === "output") setOutput((current) => `${current}${event.data}`);
          });
      if (!currentTask()) return;
      if (selectedRuntime) setOutput((current) => `${current}${result.output}`);
      setOutput((current) => `${current}\n[exit ${result.code}] ${result.compiler.executable} · ${result.durationMs} ms · ${result.sandbox.kind}\n`);
      if (result.ok && result.artifacts?.length) {
        const materialized = await verifiedBuildArtifacts(result.artifacts);
        const sourceDigests = Object.fromEntries(
          await Promise.all(
            Object.entries(captured.files)
              .filter(([path]) => path.endsWith(".sol"))
              .map(async ([path, content]) => [path, await sha256Text(content)]),
          ),
        );
        materialized[".ynx-build/manifest.json"] = `${JSON.stringify({ protocolVersion: "ynx-code-artifact/v1", taskId: result.taskId, language: result.language, compiler: result.compiler, sourceDigests, artifacts: result.artifacts.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })) }, null, 2)}\n`;
        const candidate = { ...captured.files, ...materialized },
          candidateBytes = Object.values(candidate).reduce((total, content) => total + new TextEncoder().encode(content).byteLength, 0);
        if (Object.keys(candidate).length > 256 || candidateBytes > 2 * 1024 * 1024) throw new Error("Verified artifacts exceed the persistent workspace's 256-file or 2 MiB boundary. The build remains successful, but the artifacts were not saved.");
        if (!currentTask() || !ownsTaskSource(projectSourceRef.current,captured)) return;
        setProject((current) => {
          if (!currentTask() || !ownsTaskSource(current,captured)) return current;
          const files = { ...current.files, ...materialized },
            paths = Object.keys(materialized),
            folders = [...new Set([...current.folders, ...foldersFromFiles(paths)])].sort();
          return { ...current, revision: current.revision + 1, files, folders };
        });
        setDirty((current) => new Set([...current, ...Object.keys(materialized)]));
        setOutput((current) => `${current}[artifacts] verified for this source ${Object.keys(materialized).length} file(s) under .ynx-build\n`);
      }
    } catch (error) {
      if (!currentTask()) return;
      setOutput((current) => `${current}\x1b[31m${error instanceof Error ? error.message : String(error)}\x1b[0m\n`);
    } finally {
      if (currentTask()) setRunning(false);
    }
  };
  const executeTests = async () => {
    const captured=captureTaskSource(project), generation=++taskGeneration.current.value;
    const currentTask=()=>taskGeneration.current.value===generation&&workspaceProjectRef.current===captured.id;
    setTestReview(false);
    setRunning(true);
    setBottom("task");
    setOutput((current) => `${current}\n$ ynx task test-project · ${testCandidates.length} discovered files\n`);
    try {
      if (selectedRuntime) throw new Error("Project test execution is currently approved only for the authenticated local workspace sandbox. Deselect the remote runtime or run tests explicitly in its terminal.");
      const result = await runProjectTests(captured.id, captured.files, (event) => {
        if (!currentTask()) return;
        if (event.type === "phase" && event.status === "started") setOutput((current) => `${current}${event.phase}> `);
        if (event.type === "output") setOutput((current) => `${current}${event.data}`);
      });
      if (!currentTask()) return;
      setOutput((current) => `${current}\n[exit ${result.code}] ${result.compiler.executable} · ${result.durationMs} ms · ${result.sandbox.kind}\n`);
    } catch (error) {
      if (!currentTask()) return;
      setOutput((current) => `${current}\x1b[31m${error instanceof Error ? error.message : String(error)}\x1b[0m\n`);
    } finally {
      if (currentTask()) setRunning(false);
    }
  };
  const installDependency = async () => {
    const valid = packageEcosystem === "npm" ? exactPackageSpec.test(packageSpec) && packageManifestReview.valid : exactPythonPackageSpec.test(packageSpec);
    if (!selectedRuntime || selectedRuntime.startsWith("ssh-") || !valid || collaborationReadOnly || packageSequence.current) return;
    if (runtimeStopBlocked || knownTerminalBlocked || runtimeStopProtectionActive(project.id, runtimeStopPending.current) || knownTerminalPending.current.projectId !== project.id || knownTerminalPending.current.entries.size) { setOutput(current => `${current}\nResolve the original terminal stop before installing packages.\n`); return; }
    setPackageReview(false);
    packageSequence.current = true;
    setOutput((current) => `${current}\n$ ynx package install --ecosystem ${packageEcosystem} ${packageSpec}\n`);
    try {
      if (!lastSynced.current) throw new Error("Save the workspace before installing packages.");
      await stopSelectedTerminals(selectedRuntime, () => loadTerminalSessions(project.id), async sessionId => {
        const original = { sessionId, runtimeId: selectedRuntime };
        await prepareRuntimeTerminalStop(project.id, original, () => assertRuntimeTerminalStopPrepared(sessionStorage, project.id, original));
        await stopRuntimeTerminal(sessionStorage, project.id, { sessionId, runtimeId: selectedRuntime }, updateRuntimeStopPending,
          stopTerminalSession, () => loadWorkspace(project.id), refreshTerminalWorkspace, completeRuntimeTerminalStop);
        return { protocolVersion: "ynx-code-terminal-v1", stopped: sessionId };
      });
      setPackageBusy(true);
      setBottom("task");
      setTerminalActive(false);
      const localKey = workspaceKeyRef.current, base = JSON.parse(lastSynced.current || "null");
      if (!base) throw new Error("Save the workspace before installing packages.");
      const remote = await loadWorkspace(project.id);
      if (!remote) throw new Error("Workspace admission is unavailable; retry after saving.");
      if (workspaceKeyRef.current !== localKey) throw new Error("The editor changed while stopping the terminal. Edits are retained; review the package request again.");
      const local = JSON.parse(localKey), files = mergeTerminalFiles(base.files, local.files, remote.files);
      const synchronized = { ...local, files, open: local.open.filter((path: string) => Object.hasOwn(files, path)), active: Object.hasOwn(files, local.active) ? local.active : Object.keys(files)[0] || "" };
      const saved = await persistTerminalWorkspace(localKey, () => workspaceKeyRef.current, () => saveWorkspace(project.id, remote.revision, synchronized));
      lastSynced.current = JSON.stringify(synchronized);
      setProject(current => JSON.stringify({ name: current.name, folders: current.folders, files: current.files, open: current.open, active: current.active }) === localKey ? { ...current, ...synchronized, remoteRevision: saved.revision } : current);
      setWorkspaceAdmitted(true);
      const retainMetadata = (value: unknown) => { const recovery = JSON.stringify(value); try { localStorage.setItem(`ynx-code-package-recovery:${project.id}:${crypto.randomUUID()}`, recovery); } catch { setOutput(current => `${current}\n[package metadata recovery] ${recovery}\n`); } };
      if (packageEcosystem === "npm") {
        const result = await installContainerPackage(selectedRuntime, project.id, packageSpec, files);
        if (!result.ok || result.scripts !== false || result.network.restored !== true) throw new Error("Package service returned an invalid npm installation envelope.");
        retainMetadata({ packageSpec, packageJson: result.packageJson, packageLock: result.packageLock });
        setPackageMetadataResult({ expected: files, updates: { "package.json": result.packageJson, "package-lock.json": result.packageLock } });
        setProject(current => { const next = applyPackageMetadata(current.files, files, { "package.json": result.packageJson, "package-lock.json": result.packageLock }); return next ? { ...current, revision: current.revision + 1, files: next } : current; });
        setDirty((current) => new Set([...current, "package.json", "package-lock.json"]));
        setOutput((current) => `${current}${result.output}\n[installed] ${result.packageSpec} · ${result.bytes} bytes · lifecycle scripts disabled · temporary network removed · ${result.durationMs} ms\n`);
      } else {
        const result = await installContainerPythonPackage(selectedRuntime, project.id, packageSpec, files);
        if (!result.ok || result.buildScripts !== false || result.binaryOnly !== true || result.network.restored !== true) throw new Error("Package service returned an invalid Python installation envelope.");
        retainMetadata({ packageSpec, requirementsLock: result.requirementsLock });
        setPackageMetadataResult({ expected: files, updates: { "requirements.ynx.lock": result.requirementsLock } });
        setProject(current => { const next = applyPackageMetadata(current.files, files, { "requirements.ynx.lock": result.requirementsLock }); return next ? { ...current, revision: current.revision + 1, files: next } : current; });
        setDirty((current) => new Set([...current, "requirements.ynx.lock"]));
        setOutput((current) => `${current}${result.output}\n[installed] ${result.packageSpec} · ${result.bytes} bytes · binary wheels only · temporary network removed · ${result.durationMs} ms\n`);
      }
      setPackageSpec("");
    } catch (error) {
      setRuntime(error instanceof Error ? error.message : String(error));
      setOutput((current) => `${current}\x1b[31m${error instanceof Error ? error.message : String(error)}\x1b[0m\n`);
    } finally {
      packageSequence.current = false;
      setPackageBusy(false);
    }
  };
  const refreshWorkspace = useCallback(
    async (revision: number) => {
      if (workspaceVisitRef.current.generation !== workspaceVisit || packageSequence.current || terminalSyncInFlight.current) return;
      const remote = await readForCurrentProject(project.id, () => workspaceProjectRef.current, () => loadWorkspace(project.id));
      if (remote === undefined || workspaceVisitRef.current.generation !== workspaceVisit || terminalSyncInFlight.current) return;
      if (!remote || remote.revision !== revision) return;
      if (workspaceKeyRef.current !== lastSynced.current || (pendingEditorContent.current.projectId === project.id && pendingEditorContent.current.files.size)) { setRuntime("Terminal changes saved · local edits retained"); return; }
      const originalKey = workspaceKeyRef.current, originalRevision = projectSourceRef.current.remoteRevision;
      if (remote.revision < originalRevision) return;
      const remoteKey = terminalWorkspaceKey(remote);
      setProject((current) => workspaceVisitRef.current.generation !== workspaceVisit || current.id !== project.id || current.remoteRevision !== originalRevision || lastSynced.current !== originalKey || terminalWorkspaceKey(mergePendingEditorContent(current, pendingEditorContent.current)) !== originalKey ? current : ({
        ...current,
        name: remote.name,
        folders: remote.folders,
        files: remote.files,
        open: remote.open,
        active: remote.active,
        remoteRevision: remote.revision,
        revision: current.revision + 1,
      }));
      setWorkspaceBaselineCommit({ projectId: project.id, revision: remote.revision, appliedKey: remoteKey, baselineKey: remoteKey, terminal: false });
    },
    [project.id, workspaceVisit],
  );
  const refreshTerminalWorkspace = useCallback((revision: number): Promise<void> => {
    if (workspaceProjectRef.current !== project.id) return Promise.reject(new Error("The project changed; original terminal recovery is retained."));
    const existing = terminalSyncInFlight.current;
    if (existing) return existing.projectId === project.id && existing.revision === revision ? existing.promise : Promise.reject(new Error("Another terminal synchronization is still pending."));
    const work = (async () => {
      setTerminalSyncBlocked(true);
      try {
      const remote = await readForCurrentProject(project.id, () => workspaceProjectRef.current, () => loadWorkspace(project.id));
      if (remote === undefined || baselineProject.current !== project.id) throw new Error("The project changed; original terminal recovery is retained.");
      if (!remote || remote.revision !== revision || !lastSynced.current) throw new Error("Terminal synchronization could not establish the saved common base. Both copies are retained.");
      const current = mergePendingEditorContent(projectSourceRef.current, pendingEditorContent.current);
      const local = { name: current.name, folders: current.folders, files: current.files, open: current.open, active: current.active }, localKey = terminalWorkspaceKey(local), originalRevision = current.remoteRevision, baseKey = lastSynced.current, base = JSON.parse(baseKey);
      if (remote.revision < originalRevision) throw new Error("A newer workspace revision is already known. Local and terminal copies are retained.");
      const merged = mergeStoppedTerminalWorkspace(base, local, remote);
      const remoteKey = terminalWorkspaceKey(remote), mergedKey = terminalWorkspaceKey(merged);
      // Publish the merged model and its actual server revision together before
      // autosave resumes. Tab navigation is local UI state, not a file conflict.
      await new Promise<void>((resolve, reject) => {
        setProject(current => current.id === project.id && current.remoteRevision === originalRevision && lastSynced.current === baseKey && terminalWorkspaceKey(mergePendingEditorContent(current, pendingEditorContent.current)) === localKey ? { ...current, ...merged, remoteRevision: remote.revision, revision: current.revision + 1 } : current);
        setWorkspaceBaselineCommit({ projectId: project.id, revision: remote.revision, appliedKey: mergedKey, baselineKey: remoteKey, terminal: true, resolve, reject });
      });
      } catch (error) {
        if (workspaceProjectRef.current === project.id) { setRuntime(error instanceof Error ? error.message : "Terminal synchronization failed. Both copies are retained."); setWorkspaceAdmitted(false); }
        throw error;
      }
    })();
    const tracked = work.finally(() => { if (terminalSyncInFlight.current?.promise === tracked) terminalSyncInFlight.current = null; });
    terminalSyncInFlight.current = { projectId: project.id, revision, promise: tracked };
    return tracked;
  }, [project.id]);
  const updateRuntimeStopPending = useCallback((sessionId: string, pending: boolean) => {
    if (workspaceProjectRef.current !== project.id) return;
    if (runtimeStopPending.current.projectId !== project.id) runtimeStopPending.current = { projectId: project.id, ids: new Set() };
    if (pending) runtimeStopPending.current.ids.add(sessionId); else runtimeStopPending.current.ids.delete(sessionId);
    setRuntimeStopBlocked(runtimeStopPending.current.ids.size > 0);
  }, [project.id]);
  const releaseKnownTerminal = useCallback((session: { sessionId: string; runtimeId?: string | null }) => {
    if (workspaceProjectRef.current !== project.id || knownTerminalPending.current.projectId !== project.id) throw new Error("The project changed; original terminal recovery is retained.");
    try {
      for (const value of knownTerminalIdentities(localStorage, project.id)) knownTerminalPending.current.entries.set(JSON.stringify([value.runtimeId ?? null, value.sessionId]), value);
    } catch { knownTerminalPending.current.entries.set('unreadable', null); setKnownTerminalBlocked(true); throw new Error("Terminal identities are unavailable; recovery is retained."); }
    knownTerminalPending.current.entries.delete(JSON.stringify([session.runtimeId ?? null, session.sessionId]));
    setKnownTerminals([...knownTerminalPending.current.entries.values()].filter((value): value is { sessionId: string; runtimeId?: string | null } => value !== null));
    setKnownTerminalBlocked(knownTerminalPending.current.entries.size > 0);
  }, [project.id]);
  const completeRuntimeTerminalStop = useCallback((session: { sessionId: string; runtimeId?: string | null }, receipt: unknown) => {
    if (workspaceProjectRef.current !== project.id) throw new Error("The project changed; original terminal recovery is retained.");
    assertStoredTerminalInputHandoff(sessionStorage, `ynx-code-terminal:${project.id}:${session.runtimeId || "local"}`, session.sessionId);
    assertStoredTerminalInputSeal(sessionStorage, `ynx-code-terminal:${project.id}:${session.runtimeId || "local"}`, session.sessionId, receipt);
    const matched = completeSynchronizedRuntimeTerminal(localStorage, project.id, session, terminalCompletedSession);
    releaseKnownTerminal(session);
    if (matched && (session.runtimeId || undefined) === selectedRuntimeRef.current) setTerminalActive(false);
  }, [project.id, releaseKnownTerminal]);
  const verifiedInteractiveStop = useCallback((sessionId: string, runtimeId?: string) => releaseKnownTerminal({ sessionId, runtimeId }), [releaseKnownTerminal]);
  const applyCollaborativeFiles = useCallback((files: Record<string, string>, base: Record<string, string> | null): boolean => {
    if (workspaceProjectRef.current !== project.id || workspaceVisitRef.current.generation !== workspaceVisit) return false;
    const local = mergePendingEditorContent(projectSourceRef.current, pendingEditorContent.current);
    const merged = mergeCollaborationUpdate(base, local.files, files);
    if (!merged) return false;
    // Commit the received model before another browser input event can stage
    // edits based on the previous editor contents.
    flushSync(() => setProject(current => workspaceVisitRef.current.generation === workspaceVisit ? updateCollaborationFiles(current, project.id, merged, foldersFromFiles) : current));
    return true;
  }, [project.id, workspaceVisit]);
  const leaveCollaboration = useCallback(async () => {
    const visit = workspaceVisitRef.current.generation;
    const remote = await readForCurrentProject(project.id, () => workspaceProjectRef.current, () => loadWorkspace(project.id));
    if (!remote || workspaceVisitRef.current.generation !== visit) throw new Error("The collaboration checkpoint is unavailable or the project changed; local edits are retained.");
    if (projectSourceRef.current.remoteRevision > remote.revision) throw new Error("The collaboration checkpoint is older than the current workspace; local edits are retained.");
    const local = mergePendingEditorContent(projectSourceRef.current, pendingEditorContent.current);
    if (!collaborationCheckpointMatches(local, remote)) throw new Error("Local edits differ from the collaboration checkpoint. Create a checkpoint and reconcile the changes before leaving; both copies are retained.");
    lastSynced.current = JSON.stringify({
      name: remote.name,
      folders: remote.folders,
      files: remote.files,
      open: remote.open,
      active: remote.active,
    });
    // Do not replace the editor model: input can arrive while the checkpoint
    // is loading. Newer input remains local and will synchronize normally.
    setProject(current => workspaceVisitRef.current.generation === visit ? retainLocalCheckpoint(current, project.id, remote.revision) : current);
  }, [project.id]);
  const results = useMemo(() => {
    const query = matchCase ? search : search.toLocaleLowerCase();
    if (!query) return [];
    return Object.entries(project.files)
      .flatMap(([path, content]) =>
        content
          .split("\n")
          .map((line, index) => ({ path, line, index: index + 1 }))
          .filter((item) => (matchCase ? item.line : item.line.toLocaleLowerCase()).includes(query)),
      )
      .slice(0, 200);
  }, [matchCase, project.files, search]);
  const replacementPlan = useMemo(() => buildLiteralReplacement(project.files, search, replacement, matchCase), [matchCase, project.files, replacement, search]);
  const replaceAll = () => {
    if (!replacementPlan.matches || collaborationReadOnly) return;
    if (!window.confirm(`Replace ${replacementPlan.matches} literal match${replacementPlan.matches === 1 ? "" : "es"} across ${replacementPlan.changedPaths.length} file${replacementPlan.changedPaths.length === 1 ? "" : "s"}? The changed files will remain recoverable in Workspace History.`)) return;
    const changed = new Set(replacementPlan.changedPaths);
    setProject((current) => ({
      ...current,
      revision: current.revision + 1,
      files: replacementPlan.files,
    }));
    setDirty((current) => new Set([...current, ...changed]));
  };
  const hostStateRef = useRef({ project, dirty, collaborationReadOnly, hydrated });
  hostStateRef.current = { project, dirty, collaborationReadOnly, hydrated };
  const hostActionsRef = useRef({ save, create, importProject });
  hostActionsRef.current = { save, create, importProject };
  useEffect(() => {
    const waitForRevision = async (revision: number, matches: () => boolean) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (hostStateRef.current.project.revision !== revision && matches()) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error("The editor did not acknowledge the workspace change.");
    };
    return installHostCommands(window, {
      state: () => {
        const value = hostStateRef.current;
        return { projectId: value.project.id, revision: value.project.revision, activePath: value.project.active,
          dirtyPaths: [...value.dirty], editorReady: desktopEditorReady(), workspaceReady: value.hydrated, readOnly: value.collaborationReadOnly };
      },
      save: () => hostActionsRef.current.save(),
      newFile: async (path) => {
        const revision = hostStateRef.current.project.revision;
        const error = hostActionsRef.current.create(path, "file");
        if (!error) await waitForRevision(revision, () => Object.hasOwn(hostStateRef.current.project.files, path));
        return error;
      },
      importProject: async (filename, content) => {
        const revision = hostStateRef.current.project.revision;
        let accepted: boolean | undefined;
        const error = await hostActionsRef.current.importProject(new File([content], filename, { type: "application/json" }), (value) => { accepted = value; });
        if (!error && accepted) {
          const expected = JSON.parse(content).files;
          await waitForRevision(revision, () => JSON.stringify(hostStateRef.current.project.files) === JSON.stringify(expected));
        }
        return { cancelled: accepted === false, error };
      },
      exportProject: () => {
        const value = hostStateRef.current.project;
        return { filename: `${value.name.replace(/[^A-Za-z0-9._-]+/g, "-") || "ynx-project"}.ynx-code.json`, content: projectExportJSON(value.name, value.files) };
      },
    });
  }, []);
  useEffect(() => {
    const nativeCommand = (event: Event) => {
      if (!window.ynxDesktopWorkspace) return;
      const detail = (event as CustomEvent).detail;
      if (detail?.command === "save") void save();
      else if (detail?.command === "export-project") exportProject();
      else if (detail?.command === "new-file") {
        if (collaborationReadOnly) { window.alert("Your collaboration role is read-only."); return; }
        const path = window.prompt("New workspace-relative file path", "");
        if (!path) return;
        const error = create(path, "file");
        if (error) window.alert(error);
        else setView("files");
      } else if (detail?.command === "import-project" && typeof detail.content === "string" && typeof detail.filename === "string") {
        void importProject(new File([detail.content], detail.filename, { type: "application/json" })).then((error) => { if (error) window.alert(error); });
      }
    };
    addEventListener("ynx-desktop-command", nativeCommand);
    return () => removeEventListener("ynx-desktop-command", nativeCommand);
  });
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setQuickOpen(false);
        setPalette(true);
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setPalette(false);
        setQuickOpen(true);
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        save();
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        setRunReview(true);
      }
    };
    addEventListener("keydown", handler);
    return () => removeEventListener("keydown", handler);
  });
  const commands = [
    {
      label: "File: Quick Open",
      run: () => setQuickOpen(true),
    },
    {
      label: "File: New File",
      run: () => {
        setView("files");
        setPalette(false);
      },
    },
    {
      label: "File: Save",
      run: () => {
        save();
        setPalette(false);
      },
    },
    {
      label: "View: Toggle Split Editor",
      run: () => {
        setSplit((value) => !value);
        setPalette(false);
      },
    },
    {
      label: "Task: Build and Run Active File",
      run: () => {
        setRunReview(true);
        setPalette(false);
      },
    },
    {
      label: "Task: Test Project",
      run: () => {
        setTestReview(true);
        setPalette(false);
      },
    },
    {
      label: "View: Toggle Color Theme",
      run: () => {
        setTheme((value) => (value === "dark" ? "light" : "dark"));
        setPalette(false);
      },
    },
    {
      label: "Search: Find in Files",
      run: () => {
        setView("search");
        setPalette(false);
      },
    },
  ];
  let requiredOriginalSession: string | undefined;
  if (knownTerminalBlocked && knownTerminalPending.current.projectId === project.id) {
    try {
      const id = localStorage.getItem(`ynx-code-terminal:${project.id}:${selectedRuntime || 'local'}`);
      if (id && knownTerminals.some(value => (value.runtimeId || undefined) === selectedRuntime && value.sessionId === id)) requiredOriginalSession = id;
    } catch { /* A missing identity never authorizes a new terminal. */ }
  }
  const terminalAdmitted = workspaceAdmitted && !packageBusy && !runtimeStopBlocked && (!knownTerminalBlocked || Boolean(requiredOriginalSession));
  const terminalRetained = retainTerminalDock(terminalActive, terminalOwner.current, { projectId: project.id, runtimeId: selectedRuntime }, !workspaceAdmitted || packageBusy || runtimeStopBlocked || (knownTerminalBlocked && !requiredOriginalSession));
  const terminalMounted = (bottom === "terminal" && terminalAdmitted) || terminalRetained;
  return (
    <div className="workbench">
      <header className="titlebar">
        <div className="brand">
          <img className="brand-logo" src="/brand/ynx-logo.png" alt="YNX" />
          <strong>YNX Developer</strong>
          <span className="edition">TESTNET</span>
        </div>
        <nav>
          <button onClick={() => { setPalette(false); setQuickOpen(true); }} title="Quick Open (⌘P / Ctrl+P)">Open file…</button>
          <button onClick={() => { setQuickOpen(false); setPalette(true); }}>Commands</button>
          <button onClick={() => setTheme((value) => (value === "dark" ? "light" : "dark"))}>{theme === "dark" ? "Light" : "Dark"} theme</button>
        </nav>
        <div className="runtime-state" role="status" aria-live="polite">
          <span className={`status-dot ${runtime.startsWith("connected") ? "ready" : ""}`} />
          <span className="runtime-label">{runtimeStopBlocked || knownTerminalBlocked ? "Terminal recovery pending · remote save paused" : runtime}</span>
          <button type="button" disabled={saveRecoveryBusy} onClick={() => void checkSaveRecovery()}>Check save recovery</button>
          <button type="button" disabled={connectionBusy} onClick={() => { void reconnect(); if (!workspaceAdmitted) setAdmissionAttempt(value => value + 1); }}>
            {connectionBusy ? "Connecting" : "Reconnect"}
          </button>
        </div>
        {staleSaveIssues.map(issue => <div role="alert" className="save-recovery-status" key={`${issue.projectId}:${issue.kind}`}>
          {issue.kind === 'local-unconfirmed' ? `A native recovery save for ${issue.name} is unconfirmed. Later recovery saves are paused; keep this window open to preserve its current edits.` : issue.kind === 'local' ? `A local recovery save for ${issue.name} could not be confirmed. Its edits may not be saved.` : `A remote save for ${issue.name} failed. Review that project's sync state.`}
          {issue.kind !== 'local-unconfirmed' && <button type="button" onClick={() => setStaleSaveIssues(current => current.filter(value => value.projectId !== issue.projectId || value.kind !== issue.kind))}>Dismiss</button>}
        </div>)}
        {saveRecovery?.projectId === project.id && <div role="status" className="save-recovery-status">
        {saveRecovery.result.state === 'idle' ? 'No current save record was found. Older unresolved saves cannot be ruled out.' :
          saveRecovery.result.state === 'recovered' ? 'An earlier save completed. Current local edits are retained.' :
          saveRecovery.result.state === 'rejected' ? 'An earlier save conflicted. Local edits and the original record are retained.' :
          'The earlier save could not be confirmed. Local edits and the original record are retained.'}
        {saveRecovery.result.state === 'recovered' && <button type="button" disabled={saveRecoveryBusy} onClick={() => void acceptRecoveredSave()}>Confirm recovered save</button>}
        <button type="button" disabled={saveRecoveryBusy} onClick={() => setSaveRecovery(undefined)}>Dismiss</button>
        </div>}
      </header>
      <aside className="activity" aria-label="Primary activity bar">
        {activity.map(([id, icon, label]) => (
          <button
            key={id}
            className={view === id ? "active" : ""}
            onClick={() => {
              setView(id);
              if (id === "collaboration") setCollaborationMounted(true);
            }}
            title={label}
            aria-label={label}
          >
            {icon}
          </button>
        ))}
        <button className="settings" title="Settings" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
          <Settings />
        </button>
      </aside>
      <aside className="sidebar">
        {view === "files" && <FileExplorer files={project.files} folders={project.folders} active={project.active} onOpen={open} onCreate={create} onRename={rename} onDelete={remove} onImportFiles={openFiles} onImportFolder={importFolder} onImportProject={importProject} onExportProject={exportProject} />}{" "}
        {view === "outline" && <OutlinePanel projectId={project.id} runtimeId={selectedRuntime?.startsWith("ssh-") ? undefined : selectedRuntime} files={project.files} activePath={project.active} language={languageOf(project.active)} onNavigate={navigateToLocation} />}
        {view === "native" && <NativeIDEPanel projectId={project.id} projectName={project.name} revision={project.remoteRevision} admitted={workspaceAdmitted && !packageBusy} onOwnershipChange={setNativeReadOnly} />}
        {view === "search" && (
          <section className="side-section">
            <header>
              <strong>SEARCH</strong>
            </header>
            <input autoFocus className="search-input" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search files" />
            <div className="replace-controls">
              <input value={replacement} onChange={(event) => setReplacement(event.target.value)} placeholder="Replace with" aria-label="Replace with" />
              <label><input type="checkbox" checked={matchCase} onChange={(event) => setMatchCase(event.target.checked)} /> Match case</label>
              <button type="button" disabled={!replacementPlan.matches || collaborationReadOnly} onClick={replaceAll}>Replace all</button>
              <small>{search ? `${replacementPlan.matches} literal matches in ${replacementPlan.changedPaths.length} files` : "Enter text to preview replacements"}</small>
            </div>
            <div className="search-results">
              {results.map((item) => (
                <button key={`${item.path}:${item.index}`} onClick={() => open(item.path)}>
                  <strong>
                    {item.path}:{item.index}
                  </strong>
                  <span>{item.line.trim()}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {view === "source" && <SourceControlPanel projectId={project.id} revision={project.remoteRevision} onWorkspaceChanged={refreshWorkspace} />}
        {view === "run" && <DebugPanel projectId={project.id} runtimeId={selectedRuntime?.startsWith("ssh-") ? undefined : selectedRuntime} activePath={project.active} breakpoints={breakpoints[project.active] || []} onStoppedLine={(line, path) => setDebugLocation(line && path ? { line, path } : undefined)} />}
        {view === "extensions" && <ExtensionPanel extensions={extensions} onChange={setExtensions} onApplyTheme={setExtensionTheme} />}
        {view === "agent" && <AgentPanel projectId={project.id} revision={project.remoteRevision} activePath={project.active} onApplied={refreshWorkspace} />}
        {collaborationMounted && (
          <div hidden={view !== "collaboration"} className="collaboration-host">
            <Suspense fallback={<div className="editor-loading">Loading collaboration engine…</div>}>
              <CollaborationPanel key={`${project.id}:${workspaceVisit}`} projectId={project.id} files={project.files} cursor={collaborationCursor} onRemoteFiles={applyCollaborativeFiles} onCheckpoint={refreshWorkspace} onAccessChange={role => { if (workspaceProjectRef.current === project.id && workspaceVisitRef.current.generation === workspaceVisit) setCollaborationRole(role); }} onSessionChange={active => { if (workspaceProjectRef.current === project.id && workspaceVisitRef.current.generation === workspaceVisit) setCollaborationSession(active); }} onLeave={leaveCollaboration} />
            </Suspense>
          </div>
        )}
        {view === "remote" && (
          <Suspense fallback={<div className="editor-loading">Loading runtime control plane…</div>}>
            <RuntimePanel projectId={project.id} selected={selectedRuntime} onSelect={setSelectedRuntime} onWorkspaceSync={refreshTerminalWorkspace} onTerminalStopPending={updateRuntimeStopPending} onTerminalStopComplete={completeRuntimeTerminalStop} knownTerminals={knownTerminalPending.current.projectId === project.id ? knownTerminals : []} />
          </Suspense>
        )}
        {view === "history" && <WorkspaceHistoryPanel projectId={project.id} currentRevision={project.remoteRevision} onRestored={refreshWorkspace} />}
        {view === "chain" && (
          <Suspense fallback={<div className="editor-loading">Connecting to YNX Testnet…</div>}>
            <ChainPanel files={project.files} onAddFile={addGeneratedFile} />
          </Suspense>
        )}
      </aside>
      <main className="main">
        <div className="editor-tabs">
          <EditorTabs paths={project.open} active={project.active} dirty={dirty} onOpen={open} onClose={close} />
          <div className="editor-actions">
            <Button variant="ghost" title="Save" onClick={save}>
              <Save size={14} />
            </Button>
            <Button variant="ghost" title="Toggle split editor" onClick={() => setSplit((value) => !value)}>
              <SplitSquareHorizontal size={14} />
            </Button>
            <Button variant="default" onClick={() => setRunReview(true)} disabled={!project.active || running}>
              <Play size={13} /> Run
            </Button>
            <Button variant="ghost" title={testCandidates.length ? `Review ${testCandidates.length} discovered project test files` : "No supported project tests discovered"} onClick={() => setTestReview(true)} disabled={!testCandidates.length || running}>
              <TestTube2 size={13} /> Test
            </Button>
            <Button variant="ghost" title={!selectedRuntime ? "Select an isolated cloud workspace to install packages" : selectedRuntime.startsWith("ssh-") ? "Use the reviewed SSH terminal for remote package installation" : "Review one exact npm or Python package installation"} onClick={() => setPackageReview(true)} disabled={!selectedRuntime || selectedRuntime.startsWith("ssh-") || packageBusy || collaborationReadOnly}>
              <PackagePlus size={13} /> Package
            </Button>
            <Button variant="ghost" title={!selectedRuntime ? "Select an isolated cloud workspace to preview a listening port" : selectedRuntime.startsWith("ssh-") ? "Remote SSH port forwarding is not enabled on this tier" : "Review a short-lived container loopback preview"} onClick={() => setPreviewOpen(true)} disabled={!selectedRuntime || selectedRuntime.startsWith("ssh-") || collaborationReadOnly}>
              <Link2 size={13} /> Preview
            </Button>
          </div>
        </div>
        <nav className="breadcrumbs" aria-label="Editor breadcrumbs">
          <button type="button" onClick={() => setView("files")}>{project.name}</button>
          {project.active.split("/").filter(Boolean).map((segment, index, segments) => (
            <span key={`${segment}:${index}`}>
              <ChevronRight size={12} />
              <button type="button" aria-current={index === segments.length - 1 ? "page" : undefined} onClick={() => index === segments.length - 1 ? open(project.active) : setView("files")}>{segment}</button>
            </span>
          ))}
        </nav>
        <section className={`editors ${split && second ? "split" : ""}`}>
          <Suspense fallback={<div className="editor-loading">Loading Monaco editor engine…</div>}>
            <CodeEditor
              projectId={project.id}
              runtimeId={selectedRuntime?.startsWith("ssh-") ? undefined : selectedRuntime}
              files={project.files}
              activePath={project.active}
              activeContent={activeContent}
              language={languageOf(project.active)}
              theme={theme}
              extensions={extensions.filter((extension) => extension.enabled)}
              extensionTheme={extensionTheme}
              onChange={update}
              onCursorChange={(path, anchor, head) => setCollaborationCursor({ path, anchor, head })}
              readOnly={collaborationReadOnly || packageBusy}
              breakpoints={breakpoints[project.active] || []}
              debugLine={debugLocation?.path === project.active ? debugLocation.line : undefined}
              onToggleBreakpoint={toggleBreakpoint}
              splitPath={split ? second : undefined}
              splitContent={second ? project.files[second] : undefined}
              splitLanguage={second ? languageOf(second) : undefined}
              onSplitChange={(value) => { if (second) updateFile(second, value); }}
              diffBase={diff?.base}
              fontSize={editorPreferences.fontSize}
              minimap={editorPreferences.minimap}
              wordWrap={editorPreferences.wordWrap}
              onDiagnostics={receiveDiagnostics}
              revealLocation={editorLocation}
            />
          </Suspense>
        </section>
        <section className="bottom">
          <div className="bottom-tabs">
            <button className={bottom === "problems" ? "active" : ""} onClick={() => setBottom("problems")}>
              PROBLEMS <span>{problems.length}</span>
            </button>
            <button className={bottom === "task" ? "active" : ""} onClick={() => setBottom("task")}>
              TASK OUTPUT
            </button>
            <button className={bottom === "terminal" ? "active" : ""} onClick={() => setBottom("terminal")}>
              <TerminalSquare size={13} /> TERMINAL
            </button>
            <span className="spacer" />
            {bottom === "task" && <button onClick={() => setOutput("YNX Code task output\n")}>Clear</button>}
          </div>
          <div className="bottom-body">
            {bottom === "task" && <TerminalPanel output={output} running={running} />}
            {bottom === "problems" && (problems.length ? <div className="problems-list" role="list" aria-label="Language server problems">{problems.map((problem, index) => <button type="button" role="listitem" key={`${problem.path}:${problem.line}:${problem.column}:${problem.code}:${index}`} onClick={() => open(problem.path)}>{problem.severity === "error" ? <CircleAlert className="problem-error" size={13} /> : problem.severity === "warning" ? <TriangleAlert className="problem-warning" size={13} /> : <Info className="problem-info" size={13} />}<span><strong>{problem.message}</strong><small>{problem.path}:{problem.line}:{problem.column} · {problem.source}{problem.code ? ` · ${problem.code}` : ""}</small></span></button>)}</div> : <div className="empty-state">No current language-server problems for opened files. Diagnostics are requested after edits and may be unavailable when that language server is not installed.</div>)}
            {terminalMounted && <div hidden={bottom !== "terminal"} className="h-full min-h-0 w-full"><InteractiveTerminal projectId={project.id} runtimeId={selectedRuntime} requiredOriginalSession={requiredOriginalSession} onWorkspaceSync={refreshTerminalWorkspace} onActive={updateTerminalActive} onVerifiedStopped={verifiedInteractiveStop} completedSession={terminalCompletedSession} /></div>}
            {bottom === "terminal" && !terminalMounted && <div className="empty-state">{runtimeStopBlocked || knownTerminalBlocked ? "Resolve the original terminal recovery in Remote Explorer before opening a new terminal." : packageBusy ? "Stopping and synchronizing the terminal before package installation…" : "Save or retry the workspace connection before opening a terminal."}</div>}
          </div>
        </section>
        <footer className="statusbar">
          <span>
            <GitBranch size={12} /> main*
          </span>
          <span>{languageOf(project.active)}</span>
          <span>UTF-8</span>
          <span>Spaces: 2</span>
          <span className="grow" />
          <span>YNX Testnet · 6423</span>
        </footer>
      </main>
      {palette && <QuickPicker title="Command Palette" placeholder="Type a command…"
        items={commands.map(command => ({ id: command.label, ...command }))} onClose={() => setPalette(false)} />}
      {quickOpen && <QuickPicker title="Quick Open" placeholder="Search files by name or path…"
        items={Object.keys(project.files).sort((a, b) => Number(b === project.active) - Number(a === project.active) || a.localeCompare(b)).map(path => ({
          id: path, label: path.split('/').pop() || path, description: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : undefined,
          search: path, run: () => open(path),
        }))} onClose={() => setQuickOpen(false)} />}
      <Dialog.Root open={settingsOpen} onOpenChange={setSettingsOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="settings-dialog">
            <Dialog.Title>Workbench settings</Dialog.Title>
            <Dialog.Description>These device-local preferences apply immediately and persist across restarts.</Dialog.Description>
            <label>
              <span>Application text size</span>
              <select value={editorPreferences.uiSize} onChange={(event) => setEditorPreferences((current) => ({ ...current, uiSize: event.target.value === "compact" ? "compact" : event.target.value === "large" ? "large" : "standard" }))}>
                <option value="compact">Compact</option>
                <option value="standard">Standard</option>
                <option value="large">Larger</option>
              </select>
            </label>
            <label>
              <span>Editor font size</span>
              <output>{editorPreferences.fontSize}px</output>
              <input type="range" min="10" max="24" step="1" value={editorPreferences.fontSize} onChange={(event) => setEditorPreferences((current) => ({ ...current, fontSize: Number(event.target.value) }))} />
            </label>
            <label className="settings-toggle">
              <span>Minimap</span>
              <input type="checkbox" checked={editorPreferences.minimap} onChange={(event) => setEditorPreferences((current) => ({ ...current, minimap: event.target.checked }))} />
            </label>
            <label>
              <span>Word wrap</span>
              <select value={editorPreferences.wordWrap} onChange={(event) => setEditorPreferences((current) => ({ ...current, wordWrap: event.target.value === "on" ? "on" : "off" }))}>
                <option value="off">Off</option>
                <option value="on">On</option>
              </select>
            </label>
            <label className="settings-toggle">
              <span>Auto save to workspace service</span>
              <input type="checkbox" checked={editorPreferences.autoSave} onChange={(event) => setEditorPreferences((current) => ({ ...current, autoSave: event.target.checked }))} />
            </label>
            <label>
              <span>Auto-save delay</span>
              <output>{editorPreferences.autoSaveDelay}ms</output>
              <input type="range" min="300" max="5000" step="100" disabled={!editorPreferences.autoSave} value={editorPreferences.autoSaveDelay} onChange={(event) => setEditorPreferences((current) => ({ ...current, autoSaveDelay: Number(event.target.value) }))} />
            </label>
            <div>
              <Button onClick={() => setEditorPreferences(defaultEditorPreferences)}>Reset defaults</Button>
              <Button variant="default" onClick={() => setSettingsOpen(false)}>Done</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={runReview} onOpenChange={setRunReview}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="run-dialog">
            <Dialog.Title>Build and run active file</Dialog.Title>
            <Dialog.Description>Review the exact one-time execution request. Network stays disabled and only this workspace is writable. Successful compiler artifacts are digest-verified before being saved under .ynx-build.</Dialog.Description>
            <pre>
              {JSON.stringify(
                {
                  task: "build-run-active",
                  path: project.active,
                  language: languageOf(project.active),
                  files: Object.keys(project.files).length,
                  approval: "execute-once",
                  network: false,
                },
                null,
                2,
              )}
            </pre>
            <div>
              <Button onClick={() => setRunReview(false)}>Cancel</Button>
              <Button variant="default" onClick={execute}>
                Approve and run once
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={testReview} onOpenChange={setTestReview}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="run-dialog">
            <Dialog.Title>Test project</Dialog.Title>
            <Dialog.Description>Review the exact discovered test files. The server selects reviewed JavaScript, Python, Go, standalone C/C++, dependency-free Cargo, pinned JUnit or pinned Hardhat Solidity runners, disables network access and enforces output, phase, time, process and memory bounds.</Dialog.Description>
            <pre>{JSON.stringify({ task: "test-project", files: testCandidates, approval: "test-once", network: false, maximumFiles: 32, maximumPhases: 20 }, null, 2)}</pre>
            <div>
              <Button onClick={() => setTestReview(false)}>Cancel</Button>
              <Button variant="default" onClick={executeTests}>Approve tests once</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={packageReview} onOpenChange={setPackageReview}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="run-dialog package-dialog">
            <Dialog.Title>Install an exact dependency</Dialog.Title>
            <Dialog.Description>The selected LXD workspace installs one exact npm version or one exact Python wheel plan. npm lifecycle scripts and Python source builds stay disabled; each Python wheel is SHA-256-bound in the returned lock. Outbound network is attached only for this approved install and must be removed before success is returned.</Dialog.Description>
            <label>
              Ecosystem
              <select value={packageEcosystem} onChange={(event) => { setPackageEcosystem(event.target.value as "npm" | "python"); setPackageSpec(""); }} aria-label="Package ecosystem">
                <option value="npm">npm</option>
                <option value="python">Python / pip</option>
              </select>
            </label>
            <label>
              Exact package and version
              <input autoFocus value={packageSpec} onChange={(event) => setPackageSpec(event.target.value.trim())} placeholder={packageEcosystem === "npm" ? "kleur@4.1.5" : "colorama==0.4.6"} aria-label={`Exact ${packageEcosystem} package and version`} />
            </label>
            <pre>{JSON.stringify({ task: "install-package", ecosystem: packageEcosystem, runtime: selectedRuntime, package: packageSpec || (packageEcosystem === "npm" ? "<name>@<major>.<minor>.<patch>" : "<name>==<major>.<minor>.<patch>"), approval: "install-package-once", command: packageSpec ? packageEcosystem === "npm" ? ["npm", "install", "--ignore-scripts", "--save-exact", "--no-audit", "--no-fund", packageSpec] : ["python", "-m", "pip", "install", "--only-binary=:all:", "--disable-pip-version-check", "--no-input", "--report", "<ephemeral-integrity-report>", packageSpec] : [], existingExactDependencies: packageEcosystem === "npm" ? packageManifestReview.items : (project.files["requirements.ynx.lock"] || "").split(/\r?\n/).filter(Boolean), maximumDirectDependencies: 64, maximumStoreBytes: 512 * 1024 * 1024, network: "temporary install egress; fail closed unless removed" }, null, 2)}</pre>
            {packageEcosystem === "npm" && packageManifestReview.error && <div className="collab-error">{packageManifestReview.error}</div>}
            <div>
              <Button onClick={() => setPackageReview(false)}>Cancel</Button>
              <Button variant="default" disabled={(packageEcosystem === "npm" ? !exactPackageSpec.test(packageSpec) || !packageManifestReview.valid : !exactPythonPackageSpec.test(packageSpec)) || packageBusy} onClick={installDependency}>Approve one install</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {previewOpen && selectedRuntime && !selectedRuntime.startsWith("ssh-") && <PortPreviewDialog open={previewOpen} runtimeId={selectedRuntime} projectId={project.id} onOpenChange={setPreviewOpen} />}
    </div>
  );
}
