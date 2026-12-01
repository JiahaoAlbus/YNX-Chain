import { useState, type ReactNode } from "react";
import { backupRecoveryAndStartNew, nativeRecoverySnapshot, restoreProject, workspaceRecoveryProblem } from "../state/workspace";

export function WorkspaceRecoveryGate({ children }: { children: ReactNode }) {
  const [problem, setProblem] = useState(workspaceRecoveryProblem);
  const [error, setError] = useState("");
  if (!problem) return children;
  const appWorkspace = nativeRecoverySnapshot(), hasAppWorkspace = Boolean(appWorkspace);
  const browserWorkspace = problem.kind === 'conflict' ? restoreProject(JSON.parse(problem.raw)) : null;
  const differences = appWorkspace && browserWorkspace ? [...new Set([...Object.keys(appWorkspace.files), ...Object.keys(browserWorkspace.files)])].filter(path => appWorkspace.files[path] !== browserWorkspace.files[path]).sort() : [];
  const download = async () => {
    if (problem.raw === null) return;
    try {
      if (window.ynxDesktopWorkspace) {
        await window.ynxDesktopWorkspace.exportProject("ynx-workspace-recovery.json", problem.raw);
      } else {
        const href = URL.createObjectURL(new Blob([problem.raw], { type: "application/json" }));
        const anchor = document.createElement("a");
        anchor.href = href;
        anchor.download = "ynx-workspace-recovery.json";
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
      }
    } catch { setError("The download could not be saved. Your original data is still stored."); }
  };
  const startNew = () => {
    if (problem.raw === null) return;
    try {
      backupRecoveryAndStartNew(problem.raw);
      setError("");
      setProblem(workspaceRecoveryProblem());
    } catch (value) {
      setError(value instanceof Error ? value.message : "The backup could not be saved. Your original data is unchanged.");
    }
  };
  return <main className="workspace-recovery" aria-labelledby="workspace-recovery-title">
    <section>
      <header className="workspace-recovery-brand"><img src="/brand/ynx-logo.png" alt="YNX" /><strong>YNX Developer</strong></header>
      <p className="edition">YNX CODE</p>
      <h1 id="workspace-recovery-title">Your saved workspace needs recovery</h1>
      <p>{problem.kind === "conflict"
        ? "The app and browser contain different workspace snapshots. This workbench has not changed either copy, and automatic saving is paused."
        : problem.kind === "unreadable"
        ? "Browser storage could not be read. Restore access and retry to open your saved workspace."
        : "Your saved data could not be opened within this version's workspace limits. It has been kept unchanged, and automatic saving is paused."}</p>
      {problem.kind === "invalid" && <p>Download the original data before recovering it elsewhere. Continuing keeps a separate copy in this browser's storage.{hasAppWorkspace ? " Your saved app workspace will then open." : " You can then start a new workspace."}</p>}
      {problem.kind === 'conflict' && appWorkspace && browserWorkspace && <div>
        <p>App project: {appWorkspace.name} ({appWorkspace.id}, revision {appWorkspace.revision}) · Browser project: {browserWorkspace.name} ({browserWorkspace.id}, revision {browserWorkspace.revision})</p>
        <p>App folders: {appWorkspace.folders.join(', ') || '(none)'} · Browser folders: {browserWorkspace.folders.join(', ') || '(none)'}</p>
        {differences.map(path => <details key={path}><summary>{path}</summary><h3>App copy</h3><pre>{appWorkspace.files[path] ?? '(file absent)'}</pre><h3>Browser copy</h3><pre>{browserWorkspace.files[path] ?? '(file absent)'}</pre></details>)}
      </div>}
      <div className="workspace-recovery-actions">
        {problem.kind === 'invalid' && <button type="button" onClick={() => void download()}>Download saved data</button>}
        <button type="button" onClick={() => { setError(""); setProblem(workspaceRecoveryProblem()); }}>Retry recovery</button>
        {problem.kind === 'invalid' && <button type="button" onClick={startNew}>{hasAppWorkspace ? "Keep backup and open app workspace" : "Keep backup and start new workspace"}</button>}
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  </main>;
}
