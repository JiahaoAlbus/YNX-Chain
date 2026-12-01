import assert from "node:assert/strict";
import test from "node:test";
import { applyPackageMetadata, createTerminalSyncTracker, forgetSynchronizedTerminal, mergeTerminalFiles, mergeStoppedTerminalWorkspace, persistTerminalWorkspace, readForCurrentProject, stopAndSynchronizeTerminal, stopSelectedTerminals, terminalCommitMatches, terminalCommonBase, terminalWorkspaceKey } from "../src/terminal/admission.ts";
import { mergePendingEditorContent, stageEditorContent } from "../src/editor/editor-content.ts";
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('terminal exit requires a successful observed workspace commit', async () => {
  const missing = createTerminalSyncTracker(async () => {});
  await assert.rejects(missing.finish(), /unconfirmed/);
  const failed = createTerminalSyncTracker(async () => { throw Error('merge conflict'); });
  failed.record(2); await assert.rejects(failed.finish(), /merge conflict/);
  const conflicted = createTerminalSyncTracker(async () => {});
  conflicted.record(2); conflicted.conflict(); await assert.rejects(conflicted.finish(), /unconfirmed/);
  const commit = deferred(), tracker = createTerminalSyncTracker(() => commit.promise); let finished = false;
  tracker.record(2); const completing = tracker.finish().then(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(finished, false);
  commit.resolve(); await completing; assert.equal(finished, true);
});

test('terminal stop retains its identity until the exact workspace sync succeeds', async () => {
  const events = [], commit = deferred();
  const stopping = stopAndSynchronizeTerminal('session-a', async id => { events.push(`stop:${id}`); return { protocolVersion: 'ynx-code-terminal-v1', stopped: id }; }, async () => ({ revision: 2 }), async revision => { events.push(`sync:${revision}`); await commit.promise; }, id => events.push(`forget:${id}`));
  await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(events, ['stop:session-a', 'sync:2']);
  commit.resolve(); await stopping; assert.deepEqual(events, ['stop:session-a', 'sync:2', 'forget:session-a']);
  let forgotten = false;
  await assert.rejects(stopAndSynchronizeTerminal('session-b', async () => ({ protocolVersion: 'ynx-code-terminal-v1', stopped: 'session-b' }), async () => null, async () => {}, () => { forgotten = true; }), /unconfirmed/);
  await assert.rejects(stopAndSynchronizeTerminal('session-b', async () => ({ protocolVersion: 'ynx-code-terminal-v1', stopped: 'session-b' }), async () => ({ revision: 3 }), async () => { throw Error('merge conflict'); }, () => { forgotten = true; }), /merge conflict/);
  assert.equal(forgotten, false);
});

test('terminal stop needs an exact original-session receipt before loading or forgetting', async () => {
  for (const receipt of [undefined, null, { error: 'invalid response' }, { stopped: false },
    { protocolVersion: 'ynx-code-terminal-v1', stopped: 'other-session' },
    { protocolVersion: 'different-protocol', stopped: 'session-a' }]) {
    let loaded = false, forgotten = false;
    await assert.rejects(stopAndSynchronizeTerminal('session-a', async () => receipt, async () => { loaded = true; return { revision: 2 }; }, async () => {}, () => { forgotten = true; }), /unconfirmed/);
    assert.equal(loaded, false); assert.equal(forgotten, false);
  }
});

test('duplicate completion is harmless but cannot forget a replacement terminal', () => {
  let value = 'session-a'; const completed = { current: null }, storage = { getItem: () => value, removeItem: () => { value = null; } };
  forgetSynchronizedTerminal(storage, 'key', 'session-a', completed);
  assert.equal(value, null);
  assert.doesNotThrow(() => forgetSynchronizedTerminal(storage, 'key', 'session-a', completed));
  value = 'session-b';
  assert.throws(() => forgetSynchronizedTerminal(storage, 'key', 'session-a', completed), /identity changed/);
  assert.equal(value, 'session-b');
});

test('late terminal snapshot cannot be used for a different project', async () => {
  let projectId = 'one'; const pending = deferred();
  const request = readForCurrentProject('one', () => projectId, () => pending.promise);
  projectId = 'two'; pending.resolve({ revision: 3, files: { 'a.ts': 'remote' } });
  assert.equal(await request, undefined);
  assert.equal(await readForCurrentProject('two', () => projectId, async () => null), null);
});

test('terminal merge retains an editor event not yet committed to React state', () => {
  const base = { name: 'project', files: { 'a.ts': 'before', 'b.ts': 'before' }, folders: [], open: ['a.ts'], active: 'a.ts' };
  const project = { ...base, id: 'one', revision: 1 }, pending = { projectId: 'one', files: new Map() };
  stageEditorContent(pending, 'one', 'a.ts', 'latest local input');
  const local = mergePendingEditorContent(project, pending), remote = { ...base, files: { ...base.files, 'b.ts': 'terminal output' } };
  const merged = mergeStoppedTerminalWorkspace(base, local, remote);
  assert.equal(merged.files['a.ts'], 'latest local input');
  assert.equal(merged.files['b.ts'], 'terminal output');
  assert.equal(project.files['a.ts'], 'before');
});

test('a remote baseline is accepted only after the matching project state commits', () => {
  const applied = { name: 'project', files: { 'a.ts': 'merged' }, folders: [], open: ['a.ts'], active: 'a.ts' };
  const receipt = { projectId: 'one', revision: 4, appliedKey: terminalWorkspaceKey(applied) };
  assert.equal(terminalCommitMatches(receipt, 'one', 4, terminalWorkspaceKey(applied), false), true);
  assert.equal(terminalCommitMatches(receipt, 'two', 4, terminalWorkspaceKey(applied), false), false);
  assert.equal(terminalCommitMatches(receipt, 'one', 5, terminalWorkspaceKey(applied), false), false);
  assert.equal(terminalCommitMatches(receipt, 'one', 4, terminalWorkspaceKey({ ...applied, files: { 'a.ts': 'later edit' } }), false), false);
  assert.equal(terminalCommitMatches(receipt, 'one', 4, terminalWorkspaceKey(applied), true), false);
});

test("selected terminal stop and synchronization completes before package admission", async () => {
  const events = [], stopped = deferred(); let live = true;
  const work = stopSelectedTerminals("ours", async () => live ? [{ sessionId: "a", runtimeId: "ours" }, { sessionId: "b", runtimeId: "other" }] : [{ sessionId: "b", runtimeId: "other" }], async id => { events.push(`stop:${id}`); await stopped.promise; live = false; events.push("synced"); });
  await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(events, ["stop:a"]);
  stopped.resolve(); await work; events.push("install"); assert.deepEqual(events, ["stop:a", "synced", "install"]);
});
test("failed Stop and retained terminal prohibit package admission", async () => {
  const list = async () => [{ sessionId: "a", runtimeId: "ours" }];
  await assert.rejects(stopSelectedTerminals("ours", list, async () => { throw new Error("Remote child remains"); }), /child remains/);
  await assert.rejects(stopSelectedTerminals("ours", list, async () => {}), /still active/);
});
test("edits arriving during the real async save boundary are retained and stop installation", async () => {
  let editor = "original"; const saving = deferred(); let install = false;
  const operation = persistTerminalWorkspace(editor, () => editor, () => saving.promise).then(() => { install = true; });
  editor = "new local edits"; saving.resolve({ revision: 2 });
  await assert.rejects(operation, /Edits made during/); assert.equal(editor, "new local edits"); assert.equal(install, false);
});
test("metadata arriving after local package edits cannot overwrite them", async () => {
  const expected = { "package.json": "before", "package-lock.json": "lock1", "main.js": "source" }, installation = deferred();
  let local = { ...expected };
  const operation = installation.promise.then(updates => ({ updates, next: applyPackageMetadata(local, expected, updates) }));
  local["package.json"] = "new user manifest"; installation.resolve({ "package.json": "installed manifest", "package-lock.json": "lock2" });
  const result = await operation; assert.equal(result.next, null); assert.equal(local["package.json"], "new user manifest"); assert.equal(result.updates["package-lock.json"], "lock2");
});
test("online admission keeps the original common base when remote revision advances", () => {
  const base = JSON.stringify({ files: { "a.js": "base" } }), remote = JSON.stringify({ files: { "a.js": "remote edit" } });
  assert.equal(terminalCommonBase(base, remote, 1, 2), base);
  assert.equal(terminalCommonBase("", remote, 1, 2), "");
  assert.throws(() => mergeTerminalFiles(JSON.parse(base).files, { "a.js": "local edit" }, JSON.parse(remote).files), /conflict/);
});
test("disjoint edits merge while delete/edit conflicts retain both inputs", () => {
  assert.deepEqual(mergeTerminalFiles({ a: "1", b: "1" }, { a: "2", b: "1" }, { a: "1", b: "3" }), { a: "2", b: "3" });
  const ours = {}, theirs = { a: "changed" }; assert.throws(() => mergeTerminalFiles({ a: "before" }, ours, theirs), /conflict/); assert.deepEqual(theirs, { a: "changed" }); assert.deepEqual(ours, {});
});
test("terminal-created files and local tab navigation survive stop together", () => {
  const base = { name: "project", files: { "main.cpp": "compiled", "README.md": "readme" }, folders: [], open: ["main.cpp"], active: "main.cpp" };
  const local = { ...base, open: ["main.cpp", "README.md"], active: "README.md" };
  const remote = { ...base, files: { ...base.files, "native-qa-note.txt": "PTY marker\n" } };
  const merged = mergeStoppedTerminalWorkspace(base, local, remote);
  assert.equal(merged.files["native-qa-note.txt"], "PTY marker\n");
  assert.equal(merged.active, "README.md"); assert.deepEqual(merged.open, local.open);
});
test("stop merges disjoint unsaved edits and refuses same-file or project-name conflicts", () => {
  const base = { name: "project", files: { a: "base", b: "base" }, folders: [], open: ["a"], active: "a" };
  const local = { ...base, files: { ...base.files, a: "unsaved" } };
  const remote = { ...base, files: { ...base.files, b: "terminal" } };
  assert.deepEqual(mergeStoppedTerminalWorkspace(base, local, remote).files, { a: "unsaved", b: "terminal" });
  assert.throws(() => mergeStoppedTerminalWorkspace(base, local, { ...remote, files: { ...remote.files, a: "terminal edit" } }), /conflict/);
  assert.throws(() => mergeStoppedTerminalWorkspace(base, { ...local, name: "ours" }, { ...remote, name: "theirs" }), /names conflict/);
  assert.equal(local.files.a, "unsaved"); assert.equal(remote.files.b, "terminal");
});

test('terminal merge rejects file-directory collisions and deletion versus new descendants', () => {
  const base = { name: 'project', files: {}, folders: [], open: [], active: '' };
  const local = { ...base, files: { src: 'local file' } };
  const remote = { ...base, folders: ['src'], files: { 'src/remote.ts': 'remote file' } };
  assert.throws(() => mergeStoppedTerminalWorkspace(base, local, remote), /conflict/i);
  assert.throws(() => mergeStoppedTerminalWorkspace(base, local, { ...base, files: { 'src/remote.ts': 'remote file' } }), /conflict/i);
  const ancestor = { ...base, folders: ['src'], files: { 'src/old.ts': 'old' } };
  const deleted = { ...base };
  const added = { ...ancestor, files: { ...ancestor.files, 'src/new.ts': 'new' } };
  assert.throws(() => mergeStoppedTerminalWorkspace(ancestor, deleted, added), /conflict/i);
  assert.throws(() => mergeStoppedTerminalWorkspace(ancestor, added, deleted), /conflict/i);
  assert.equal(added.files['src/new.ts'], 'new');
});

test('terminal merge preserves an own __proto__ filename without prototype substitution', () => {
  const local = JSON.parse('{"__proto__":"local content"}');
  const merged = mergeTerminalFiles({}, local, {});
  assert.equal(Object.hasOwn(merged, '__proto__'), true);
  assert.equal(merged['__proto__'], 'local content');
  assert.equal(Object.getPrototypeOf(merged), Object.prototype);
});

test('terminal merge refuses combined workspaces beyond the saved project limits', () => {
  const base = { name: 'project', files: {}, folders: [], open: [], active: '' };
  const localFiles = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`local-${i}.txt`, 'x']));
  const remoteFiles = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`remote-${i}.txt`, 'x']));
  assert.throws(() => mergeStoppedTerminalWorkspace(base, { ...base, files: localFiles }, { ...base, files: remoteFiles }), /limit/i);
  const localLarge = { 'local.txt': 'a'.repeat(1_100_000) }, remoteLarge = { 'remote.txt': 'b'.repeat(1_100_000) };
  assert.throws(() => mergeStoppedTerminalWorkspace(base, { ...base, files: localLarge }, { ...base, files: remoteLarge }), /limit/i);
  assert.equal(localLarge['local.txt'].length, 1_100_000); assert.equal(remoteLarge['remote.txt'].length, 1_100_000);
});
