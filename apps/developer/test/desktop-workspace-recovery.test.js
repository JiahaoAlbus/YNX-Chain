import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { mergePendingEditorContent, stageEditorContent } from '../frontend/src/editor/editor-content.ts';

// Resolve the real dependency graph, including trusted identity activity. A
// stripped data-URL module cannot resolve relative imports after that addition.
const compiled=await build({entryPoints:[fileURLToPath(new URL("../frontend/src/state/workspace.ts",import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser',target:'es2022'});
const source=compiled.outputFiles[0].text;
let sequence = 0;
const loadModule = () => import(`data:text/javascript;base64,${Buffer.from(`${source}\n// context ${sequence++}`).toString("base64")}`);
const browserStorage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
};
const snapshot = () => ({ id: "same-project-id", name: "Restart proof", revision: 7, remoteRevision: 2,
  files: { "src/proof.cpp": "// content survives a changed loopback origin\n" }, folders: ["src"], open: ["src/proof.cpp"], active: "src/proof.cpp" });

test('native snapshot writes preserve invocation order across project switches', async () => {
  globalThis.localStorage = browserStorage();
  let finishFirst, disk; const started = [], firstGate = new Promise(resolve => { finishFirst = resolve; });
  globalThis.window = { ynxDesktopWorkspace: { initialProject: null, saveProject: async value => {
    started.push(value.id);
    if (value.id === 'first') await firstGate;
    disk = structuredClone(value);
  } } };
  const workspace = await loadModule(), first = { ...snapshot(), id: 'first' }, second = { ...snapshot(), id: 'second' };
  const firstSave = workspace.saveProject(first), secondSave = workspace.saveProject(second);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, ['first']);
  } finally { finishFirst(); }
  await Promise.all([firstSave, secondSave]);
  assert.deepEqual(started, ['first', 'second']);
  assert.equal(disk.id, 'second');
  assert.equal(JSON.parse(localStorage.getItem('ynx-code-project-v1')).id, 'second');
});

test('lost native save reply retains the original operation and blocks later dispatch', async () => {
  globalThis.localStorage = browserStorage();
  let calls = 0, disk;
  globalThis.window = { ynxDesktopWorkspace: { initialProject: null, saveProject: async value => {
    calls++;
    disk = structuredClone(value);
    throw new Error('reply lost');
  } } };
  const workspace = await loadModule();
  const first = workspace.saveProject({ ...snapshot(), id: 'first' });
  const second = workspace.saveProject({ ...snapshot(), id: 'second' });
  await assert.rejects(first, error => error.code === 'native_save_unconfirmed' && /reply lost/.test(error.cause.message));
  await assert.rejects(second, error => error.code === 'native_save_unconfirmed' && /unconfirmed/i.test(error.message));
  assert.equal(calls, 1);
  assert.equal(disk.id, 'first');
  assert.equal(localStorage.getItem('ynx-code-project-v1'), null);
  let replacementCalls = 0;
  window.ynxDesktopWorkspace = { initialProject: null, saveProject: async () => { replacementCalls++; } };
  await assert.rejects(workspace.saveProject({ ...snapshot(), id: 'third' }), /unconfirmed/i);
  assert.equal(replacementCalls, 0);
});

test('close flush saves the latest project and does not remove a newer handler', async () => {
  globalThis.localStorage = browserStorage();
  let disk, current = { ...snapshot(), id: 'first' };
  globalThis.window = { ynxDesktopWorkspace: { initialProject: null, saveProject: async value => { disk = structuredClone(value); } } };
  const workspace = await loadModule();
  const dispose = workspace.installWorkspaceFlush(window, () => current);
  current = { ...snapshot(), id: 'second', revision: 8 };
  await window.__ynxFlushWorkspace();
  assert.equal(disk.id, 'second');
  assert.equal(disk.revision, 8);
  const replacement = () => Promise.resolve();
  window.__ynxFlushWorkspace = replacement;
  dispose();
  assert.equal(window.__ynxFlushWorkspace, replacement);
});

test('close waits for the pending final editor input to reach the native save bridge', async () => {
  globalThis.localStorage = browserStorage();
  let release, disk; const gate = new Promise(resolve => { release = resolve; });
  globalThis.window = { ynxDesktopWorkspace: { initialProject: null, saveProject: async value => { await gate; disk = structuredClone(value); } } };
  const workspace = await loadModule(), project = snapshot(), pending = { projectId: project.id, files: new Map() };
  stageEditorContent(pending, project.id, 'src/proof.cpp', 'last character!');
  const dispose = workspace.installWorkspaceFlush(window, () => mergePendingEditorContent(project, pending));
  let complete = false;
  const flush = window.__ynxFlushWorkspace().then(() => { complete = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(complete, false);
  assert.equal(disk, undefined);
  release(); await flush;
  assert.equal(disk.files['src/proof.cpp'], 'last character!');
  assert.equal(JSON.parse(localStorage.getItem('ynx-code-project-v1')).files['src/proof.cpp'], 'last character!');
  dispose();
});

test('close flush saves edits that arrive while the native write is pending', async () => {
  globalThis.localStorage = browserStorage();
  let release, disk; const started = [], gate = new Promise(resolve => { release = resolve; });
  globalThis.window = { ynxDesktopWorkspace: { initialProject: null, saveProject: async value => {
    started.push(structuredClone(value));
    if (started.length === 1) await gate;
    disk = structuredClone(value);
  } } };
  const workspace = await loadModule(), project = snapshot(), pending = { projectId: project.id, files: new Map() };
  stageEditorContent(pending, project.id, 'src/proof.cpp', 'first edit');
  const dispose = workspace.installWorkspaceFlush(window, () => mergePendingEditorContent(project, pending));
  const flush = window.__ynxFlushWorkspace();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started.length, 1);
  stageEditorContent(pending, project.id, 'src/proof.cpp', 'later edit');
  release(); await flush;
  assert.equal(started.length, 2);
  assert.equal(disk.files['src/proof.cpp'], 'later edit');
  dispose();
});

test('native close requires a workspace flush function before confirming save', async () => {
  const native = await readFile(new URL('../desktop/macos/main.m', import.meta.url), 'utf8');
  assert.match(native, /typeof window\.__ynxFlushWorkspace!==\x27function\x27\)throw new Error\(\x27Workspace is not ready to save\x27\)/);
});

test("native relaunch restores the same project and edits with a completely empty new-origin localStorage", async () => {
  let disk = null;
  globalThis.localStorage = browserStorage();
  globalThis.window = { ynxDesktopWorkspace: { initialProject: null, saveProject: async value => { disk = structuredClone(value); } } };
  const firstLaunch = await loadModule();
  await firstLaunch.saveProject(snapshot());
  globalThis.localStorage = browserStorage();
  globalThis.window = { ynxDesktopWorkspace: { initialProject: disk, saveProject: async value => { disk = structuredClone(value); } } };
  const secondLaunch = await loadModule();
  assert.deepEqual(secondLaunch.loadProject(), snapshot());
});

test("same-origin reload keeps acknowledged newer edits and retains an unrelated cache conflict", async () => {
  const stored = snapshot(); let disk = stored;
  globalThis.localStorage = browserStorage();
  globalThis.window = { ynxDesktopWorkspace: { initialProject: stored, saveProject: async value => { disk = structuredClone(value); } } };
  const workspace = await loadModule();
  const edited = { ...stored, revision: 8, files: { ...stored.files, "draft.txt": "offline edit" } };
  await workspace.saveProject(edited);
  assert.deepEqual(workspace.loadProject(), edited);
  globalThis.window = { ynxDesktopWorkspace: { initialProject: disk, saveProject: async value => { disk = structuredClone(value); } } };
  const reloaded = await loadModule();
  assert.equal(reloaded.workspaceRecoveryProblem(), null); assert.deepEqual(reloaded.loadProject(), edited);
  const unrelated = JSON.stringify({ ...edited, id: "unrelated-port-cache", revision: 100 });
  localStorage.setItem("ynx-code-project-v1", unrelated);
  assert.deepEqual(reloaded.workspaceRecoveryProblem(), { kind: 'conflict', raw: unrelated });
  assert.throws(() => reloaded.loadProject(), /conflict/i);
  assert.equal(localStorage.getItem('ynx-code-project-v1'), unrelated); assert.deepEqual(disk, edited);
});

test('divergent snapshots at different revisions require recovery without writing either', async () => {
  const native = snapshot();
  for (const revision of [native.revision - 1, native.revision + 1]) {
    const browser = { ...native, revision, files: { ...native.files, 'src/proof.cpp': `branch at ${revision}` } }, raw = JSON.stringify(browser);
    let writes = 0; globalThis.localStorage = browserStorage(); localStorage.setItem('ynx-code-project-v1', raw);
    globalThis.window = { ynxDesktopWorkspace: { initialProject: native, saveProject: async () => { writes++; } } };
    const workspace = await loadModule();
    assert.deepEqual(workspace.workspaceRecoveryProblem(), { kind: 'conflict', raw });
    assert.throws(() => workspace.loadProject(), /conflict/i);
    await assert.rejects(workspace.saveProject(browser), /recovery/i);
    assert.equal(writes, 0); assert.equal(localStorage.getItem('ynx-code-project-v1'), raw);
  }
});

test('divergent native and browser snapshots at the same revision remain untouched', async () => {
  const native = snapshot(), browser = { ...native, files: { ...native.files, 'src/proof.cpp': 'different local content' } };
  const raw = JSON.stringify(browser); let writes = 0;
  globalThis.localStorage = browserStorage(); localStorage.setItem('ynx-code-project-v1', raw);
  globalThis.window = { ynxDesktopWorkspace: { initialProject: native, saveProject: async () => { writes++; } } };
  const workspace = await loadModule();
  assert.deepEqual(workspace.workspaceRecoveryProblem(), { kind: 'conflict', raw });
  assert.throws(() => workspace.loadProject(), /conflict/i);
  await assert.rejects(workspace.saveProject(browser), /recovery/i);
  assert.equal(writes, 0); assert.equal(localStorage.getItem('ynx-code-project-v1'), raw);
  assert.equal(window.ynxDesktopWorkspace.initialProject.files['src/proof.cpp'], native.files['src/proof.cpp']);
});

test('same content with different editor layout does not create a content conflict', async () => {
  const base = snapshot(), native = { ...base, folders: ['src', 'docs'], files: { ...base.files, 'docs/note.txt': 'same content' } };
  const browser = { ...native, files: Object.fromEntries(Object.entries(native.files).reverse()), folders: [...native.folders].reverse(), open: [], active: '', remoteRevision: native.remoteRevision + 1 };
  globalThis.localStorage = browserStorage(); localStorage.setItem('ynx-code-project-v1', JSON.stringify(browser));
  globalThis.window = { ynxDesktopWorkspace: { initialProject: native, saveProject: async () => {} } };
  const workspace = await loadModule();
  assert.equal(workspace.workspaceRecoveryProblem(), null);
  assert.deepEqual(workspace.loadProject(), browser);
});

test("native persistence failure rejects save, and persisted snapshots exclude unrelated credentials", async () => {
  globalThis.localStorage = browserStorage();
  let written;
  globalThis.window = { ynxDesktopWorkspace: { initialProject: null, saveProject: async value => { written = value; } } };
  const workspace = await loadModule();
  await workspace.saveProject({ ...snapshot(), walletSession: "must-not-persist", collaborationCredential: "must-not-persist" });
  assert.deepEqual(written, snapshot());
  window.ynxDesktopWorkspace.saveProject = async () => { throw new Error("disk unavailable"); };
  await assert.rejects(workspace.saveProject(snapshot()), /disk unavailable/);
});

test("browser-only projects and empty native workspaces still recover, and malformed records are not accepted", async () => {
  globalThis.localStorage = browserStorage();
  globalThis.window = {};
  const workspace = await loadModule();
  await workspace.saveProject(snapshot());
  assert.deepEqual(workspace.loadProject(), snapshot());
  const empty = { ...snapshot(), files: {}, folders: [], open: [], active: "" };
  assert.deepEqual(workspace.restoreProject(empty), empty);
  assert.equal(workspace.restoreProject({ ...snapshot(), id: "../escape" }), null);
  assert.equal(workspace.restoreProject({ ...snapshot(), files: { "../escape": "bad" } }), null);
  assert.equal(workspace.restoreProject({ ...snapshot(), files: { "src/proof.cpp": 42 } }), null);
  assert.equal(workspace.restoreProject({ ...snapshot(), files: { "src/proof.cpp": "x".repeat(2 * 1024 * 1024) } }), null);
});

test("native menu actions reach current Workbench handlers and expose import/export dialog delegates", async () => {
  const [native, workbench] = await Promise.all([
    readFile(new URL("../desktop/macos/main.m", import.meta.url), "utf8"),
    readFile(new URL("../frontend/src/app/Workbench.tsx", import.meta.url), "utf8"),
  ]);
  for (const command of ["new-file", "save", "import-project", "export-project"]) {
    assert.ok(native.includes(`@"command":@"${command}"`));
    assert.ok(workbench.includes(`detail?.command === "${command}"`));
  }
  assert.doesNotMatch(native, /#create-project|#import-project|#export-project|#editor/);
  for (const method of ["runOpenPanelWithParameters", "runJavaScriptConfirmPanelWithMessage", "runJavaScriptTextInputPanelWithPrompt", "NSSavePanel", "@selector(paste:)"]) assert.ok(native.includes(method));
  assert.match(native, /YNXTrustedMessage\(message,_webView,_port\)/);
  assert.match(native, /frame\.mainFrame/);
  assert.match(native, /origin\.port==port/);
});
