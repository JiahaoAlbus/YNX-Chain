import assert from "node:assert/strict";
import test from "node:test";
import { applyPackageMetadata, assertTerminalIdentity, completeSynchronizedRuntimeTerminal, createTerminalSyncTracker, forgetSynchronizedTerminal, knownTerminalIdentities, mergeTerminalFiles, mergeStoppedTerminalWorkspace, pendingRuntimeTerminalStops, persistTerminalWorkspace, readForCurrentProject, recordUnconfirmedTerminalStop, retainUnconfirmedTerminalRecovery, runtimeStopProtectionActive, stopAndSynchronizeTerminal, stopRuntimeTerminal, stopSelectedTerminals, terminalCommitMatches, terminalCommonBase, terminalStopEvidence, terminalWorkspaceKey } from "../src/terminal/admission.ts";
import { mergePendingEditorContent, stageEditorContent } from "../src/editor/editor-content.ts";
import { assertRuntimeTerminalStopPrepared, assertStoredTerminalInputHandoff, assertStoredTerminalInputSeal, createInputReceiptStore, recordTerminalInputSeal } from "../src/terminal/input-receipts.ts";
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

test('durable terminal stop requires its recorded workspace revision or a newer one', async () => {
  let loaded = 0, synced = 0, forgotten = 0;
  const receipt = revision => ({ protocolVersion: 'ynx-code-terminal-v1', stopped: 'session-a', durable: true, workspaceRevision: revision });
  const run = (value, revision) => stopAndSynchronizeTerminal('session-a', async () => value, async () => { loaded++; return { revision }; }, async () => { synced++; }, () => { forgotten++; });
  await assert.rejects(run(receipt(0), 2), /revision is unconfirmed/); assert.equal(loaded, 0);
  await assert.rejects(run(receipt(4), 3), /predates/); assert.equal(synced, 0); assert.equal(forgotten, 0);
  await run(receipt(4), 5); assert.equal(synced, 1); assert.equal(forgotten, 1);
});

test('runtime panel stop retains its original identity until receipt and workspace synchronization', async () => {
  const values = new Map(), storage = { get length() { return values.size; }, key: index => [...values.keys()][index] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const session = { sessionId: '00000000-0000-4000-8000-000000000001', runtimeId: '0123456789abcdef01234567' }, events = [];
  const pending = (id, value) => events.push([id, value]);
  const receipt = async id => ({ protocolVersion: 'ynx-code-terminal-v1', stopped: id });
  await assert.rejects(stopRuntimeTerminal(storage, 'project', session, pending, async () => ({ stopped: 'other' }), async () => ({ revision: 2 }), async () => {}), /unconfirmed/);
  assert.equal(pendingRuntimeTerminalStops(storage, 'project')[0].sessionId, session.sessionId);
  await assert.rejects(stopRuntimeTerminal(storage, 'project', session, pending, receipt, async () => ({ revision: 2 }), async () => { throw Error('merge conflict'); }), /merge conflict/);
  assert.equal(pendingRuntimeTerminalStops(storage, 'project').length, 1);
  await assert.rejects(stopRuntimeTerminal(storage, 'project', session, pending, receipt, async () => ({ revision: 2 }), async () => {}, () => { throw Error('project changed'); }), /project changed/);
  assert.equal(pendingRuntimeTerminalStops(storage, 'project').length, 1);
  await stopRuntimeTerminal(storage, 'project', session, pending, receipt, async () => ({ revision: 2 }), async revision => events.push(['synced', revision]));
  assert.deepEqual(pendingRuntimeTerminalStops(storage, 'project'), []);
  assert.deepEqual(events.at(-2), ['synced', 2]); assert.deepEqual(events.at(-1), [session.sessionId, false]);
});

test('runtime stop keeps its original stop intent when input handoff is unconfirmed', async () => {
  const values = new Map(), storage = { get length() { return values.size; }, key: i => [...values.keys()][i] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const session = { sessionId: '00000000-0000-4000-8000-000000000001' }, terminalKey = 'ynx-code-terminal:project:local';
  const receipts = createInputReceiptStore(storage, `${terminalKey}:input:${session.sessionId}`, session.sessionId), initial = receipts.read();
  receipts.write({ ...initial, nextInputId: 2, pending: [1] }, initial);
  let released = false;
  await assert.rejects(stopRuntimeTerminal(storage, 'project', session, () => {}, async id => ({ protocolVersion: 'ynx-code-terminal-v1', stopped: id }), async () => ({ revision: 2 }), async () => {}, () => { assertStoredTerminalInputHandoff(storage, terminalKey, session.sessionId); released = true; }), /unconfirmed/);
  assert.equal(released, false);
  assert.equal(pendingRuntimeTerminalStops(storage, 'project')[0].sessionId, session.sessionId);
});

test('runtime stop retains its intent without the matching original input seal', async () => {
  const values = new Map(), storage = { get length() { return values.size; }, key: i => [...values.keys()][i] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const session = { sessionId: '00000000-0000-4000-8000-000000000001' }, terminalKey = 'ynx-code-terminal:project:local', seal = '10000000-0000-4000-8000-000000000001';
  const complete = (value, receipt) => assertStoredTerminalInputSeal(storage, terminalKey, value.sessionId, receipt);
  const run = inputSeal => stopRuntimeTerminal(storage, 'project', session, () => {}, async id => ({ protocolVersion: 'ynx-code-terminal-v1', stopped: id, inputSeal }), async () => ({ revision: 2 }), async () => {}, complete);
  await assert.rejects(run(seal), /unconfirmed/);
  assert.equal(pendingRuntimeTerminalStops(storage, 'project').length, 1);
  recordTerminalInputSeal(storage, terminalKey, session.sessionId, seal);
  await assert.rejects(run('20000000-0000-4000-8000-000000000001'), /does not match/);
  assert.equal(pendingRuntimeTerminalStops(storage, 'project').length, 1);
  await run(seal); assert.deepEqual(pendingRuntimeTerminalStops(storage, 'project'), []);
});

test('runtime stop is not dispatched or recorded until the original input is sealed', async () => {
  const values = new Map(), storage = { get length() { return values.size; }, key: i => [...values.keys()][i] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const session = { sessionId: '00000000-0000-4000-8000-000000000001' }, key = 'ynx-code-terminal:project:local', seal = '10000000-0000-4000-8000-000000000001'; let calls = 0;
  const run = async () => { assertRuntimeTerminalStopPrepared(storage, 'project', session); await stopRuntimeTerminal(storage, 'project', session, () => {}, async id => { calls++; return { protocolVersion: 'ynx-code-terminal-v1', stopped: id, inputSeal: seal }; }, async () => ({ revision: 2 }), async () => {}, (value, receipt) => assertStoredTerminalInputSeal(storage, key, value.sessionId, receipt)); };
  await assert.rejects(run(), /Open the original terminal/); assert.equal(calls, 0); assert.deepEqual(pendingRuntimeTerminalStops(storage, 'project'), []);
  const store = createInputReceiptStore(storage, `${key}:input:${session.sessionId}`, session.sessionId), initial = store.read(); store.write(initial, initial);
  await assert.rejects(run(), /input seal is unavailable/); assert.equal(calls, 0); assert.deepEqual(pendingRuntimeTerminalStops(storage, 'project'), []);
  recordTerminalInputSeal(storage, key, session.sessionId, seal); await run(); assert.equal(calls, 1);
});

test('explicit unverified stop synchronizes but retains the original recovery', async () => {
  const values = new Map(), storage = { get length() { return values.size; }, key: i => [...values.keys()][i] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const session = { sessionId: '00000000-0000-4000-8000-000000000001' }, events = [];
  storage.setItem('ynx-code-terminal:project:local', session.sessionId);
  await assert.rejects(stopRuntimeTerminal(storage, 'project', session, (id, pending) => events.push([id, pending]), async id => { events.push('stop'); return { protocolVersion: 'ynx-code-terminal-v1', stopped: id }; }, async () => ({ revision: 2 }), async () => { events.push('sync'); }, (original, receipt, revision) => { recordUnconfirmedTerminalStop(storage, 'project', original, receipt, revision); retainUnconfirmedTerminalRecovery(); }), /input handoff is unconfirmed/);
  assert.deepEqual(events, [[session.sessionId, true], 'stop', 'sync']);
  assert.equal(storage.getItem('ynx-code-terminal:project:local'), session.sessionId);
  assert.equal(pendingRuntimeTerminalStops(storage, 'project')[0].sessionId, session.sessionId);
  assert.deepEqual(terminalStopEvidence(storage, 'project', session), [{ version: 1, projectId: 'project', sessionId: session.sessionId, runtimeId: null, revision: 2, inputSeal: null, inputHandoff: 'unknown' }]);
});

test('stop evidence is append-only, scoped and cannot overwrite a conflicting record', () => {
  const values = new Map(), storage = { get length() { return values.size; }, key: i => [...values.keys()][i] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const session = { sessionId: '00000000-0000-4000-8000-000000000001' }, receipt = { protocolVersion: 'ynx-code-terminal-v1', stopped: session.sessionId };
  recordUnconfirmedTerminalStop(storage, 'project', session, receipt, 2); recordUnconfirmedTerminalStop(storage, 'project', session, receipt, 3);
  assert.deepEqual(terminalStopEvidence(storage, 'project', session).map(value => value.revision), [2, 3]);
  assert.deepEqual(terminalStopEvidence(storage, 'other', session), []);
  const key = `ynx-terminal-stop-evidence:project:${session.sessionId}:2`, original = storage.getItem(key);
  assert.throws(() => recordUnconfirmedTerminalStop(storage, 'project', session, { ...receipt, inputSeal: '10000000-0000-4000-8000-000000000001' }, 2), /conflicts/);
  assert.equal(storage.getItem(key), original);
  storage.setItem(key, '{'); assert.throws(() => terminalStopEvidence(storage, 'project', session), /invalid/); assert.equal(storage.getItem(key), '{');
});

test('failed durable stop evidence leaves the original stop intent intact', async () => {
  const values = new Map(), storage = { get length() { return values.size; }, key: i => [...values.keys()][i] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const unavailable = { ...storage, setItem() { throw Error('storage unavailable'); } }, session = { sessionId: '00000000-0000-4000-8000-000000000001' };
  await assert.rejects(stopRuntimeTerminal(storage, 'project', session, () => {}, async id => ({ protocolVersion: 'ynx-code-terminal-v1', stopped: id }), async () => ({ revision: 2 }), async () => {}, (original, receipt, revision) => recordUnconfirmedTerminalStop(unavailable, 'project', original, receipt, revision)), /storage unavailable/);
  assert.equal(pendingRuntimeTerminalStops(storage, 'project')[0].sessionId, session.sessionId);
});

test('runtime stop storage failure prevents dispatch and preserves conflicting records', async () => {
  const session = { sessionId: '00000000-0000-4000-8000-000000000001' }; let calls = 0;
  const storage = { length: 0, key: () => null, getItem: () => null, setItem: () => { throw Error('quota'); }, removeItem: () => {} };
  await assert.rejects(stopRuntimeTerminal(storage, 'project', session, () => {}, async () => { calls++; }, async () => null, async () => {}), /quota/);
  assert.equal(calls, 0);
});

test('a malformed runtime stop record is retained and blocks inventory recovery', () => {
  const key = 'ynx-runtime-terminal-stop:project:00000000-0000-4000-8000-000000000001', values = new Map([[key, '{']]);
  const storage = { get length() { return values.size; }, key: index => [...values.keys()][index] ?? null, getItem: item => values.get(item) ?? null, setItem: (item, value) => values.set(item, value), removeItem: item => values.delete(item) };
  assert.throws(() => pendingRuntimeTerminalStops(storage, 'project'), /invalid/);
  assert.equal(values.get(key), '{');
  assert.deepEqual(pendingRuntimeTerminalStops(storage, 'other-project'), []);
});

test('pending or wrong-project stop state blocks workspace admission after an async lookup', async () => {
  const lookup = deferred(), state = { projectId: 'project', ids: new Set() }; let writes = 0;
  const admission = (async () => { const remote = await lookup.promise; if (!remote && !runtimeStopProtectionActive('project', state)) writes++; })();
  state.ids.add('original-session'); lookup.resolve(null); await admission;
  assert.equal(writes, 0); assert.equal(runtimeStopProtectionActive('project', state), true);
  state.ids.clear(); assert.equal(runtimeStopProtectionActive('project', state), false);
  assert.equal(runtimeStopProtectionActive('other-project', state), true);
});

test('two local callers cannot dispatch the same original terminal stop concurrently', async () => {
  const values = new Map(), storage = { get length() { return values.size; }, key: index => [...values.keys()][index] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const session = { sessionId: '00000000-0000-4000-8000-000000000001' }, gate = deferred(); let calls = 0;
  const stop = async id => { calls++; await gate.promise; return { protocolVersion: 'ynx-code-terminal-v1', stopped: id }; };
  const run = () => stopRuntimeTerminal(storage, 'project', session, () => {}, stop, async () => ({ revision: 2 }), async () => {});
  const first = run();
  await assert.rejects(run(), /already in progress/); assert.equal(calls, 1);
  assert.equal(pendingRuntimeTerminalStops(storage, 'project').length, 1);
  gate.resolve(); await first; assert.deepEqual(pendingRuntimeTerminalStops(storage, 'project'), []);
});

test('independent terminal stops keep their own pending records', async () => {
  const values = new Map(), storage = { get length() { return values.size; }, key: index => [...values.keys()][index] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const gates = [deferred(), deferred()], pending = new Set(), calls = [];
  const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
  const run = index => stopRuntimeTerminal(storage, 'project', { sessionId: ids[index] }, (id, active) => active ? pending.add(id) : pending.delete(id), async id => { calls.push(id); await gates[index].promise; return { protocolVersion: 'ynx-code-terminal-v1', stopped: id }; }, async () => ({ revision: 2 }), async () => {});
  const first = run(0), second = run(1); assert.deepEqual(calls, ids); assert.equal(pending.size, 2);
  gates[0].resolve(); await first;
  assert.deepEqual([...pending], [ids[1]]); assert.equal(pendingRuntimeTerminalStops(storage, 'project')[0].sessionId, ids[1]);
  gates[1].resolve(); await second; assert.equal(pending.size, 0); assert.deepEqual(pendingRuntimeTerminalStops(storage, 'project'), []);
});

test('duplicate completion is harmless but cannot forget a replacement terminal', () => {
  let value = 'session-a'; const completed = { current: new Set() }, storage = { getItem: () => value, removeItem: () => { value = null; } };
  forgetSynchronizedTerminal(storage, 'key', 'session-a', completed);
  assert.equal(value, null);
  assert.doesNotThrow(() => forgetSynchronizedTerminal(storage, 'key', 'session-a', completed));
  value = 'session-b'; forgetSynchronizedTerminal(storage, 'other-key', 'session-b', completed);
  assert.doesNotThrow(() => forgetSynchronizedTerminal(storage, 'key', 'session-a', completed));
  value = 'session-b';
  assert.throws(() => forgetSynchronizedTerminal(storage, 'key', 'session-a', completed), /identity changed/);
  assert.equal(value, 'session-b');
});

test('runtime completion clears only the matching project and session identity', () => {
  const runtimeId = '0123456789abcdef01234567', sessionId = '00000000-0000-4000-8000-000000000001';
  const key = `ynx-code-terminal:project:${runtimeId}`, otherKey = `ynx-code-terminal:other:${runtimeId}`;
  const values = new Map([[key, sessionId], [otherKey, 'different-session']]);
  const storage = { getItem: item => values.get(item) ?? null, removeItem: item => values.delete(item) }, completed = { current: new Set() };
  assert.equal(completeSynchronizedRuntimeTerminal(storage, 'project', { sessionId, runtimeId }, completed), true);
  assert.equal(values.has(key), false); assert.equal(values.get(otherKey), 'different-session');
  assert.equal(completeSynchronizedRuntimeTerminal(storage, 'project', { sessionId, runtimeId }, completed), true);
  values.set(key, 'replacement-session');
  assert.equal(completeSynchronizedRuntimeTerminal(storage, 'project', { sessionId, runtimeId }, completed), false);
  assert.equal(values.get(key), 'replacement-session');
});

test('known terminal identities survive loss of tab-local stop records and remain project-scoped', () => {
  const id = '00000000-0000-4000-8000-000000000001', remote = '0123456789abcdef01234567';
  const values = new Map([[`ynx-code-terminal:project:${remote}`, id], ['ynx-code-terminal:other:local', '00000000-0000-4000-8000-000000000002']]);
  const storage = { get length() { return values.size; }, key: index => [...values.keys()][index] ?? null, getItem: key => values.get(key) ?? null };
  assert.deepEqual(knownTerminalIdentities(storage, 'project'), [{ sessionId: id, runtimeId: remote }]);
  values.set('ynx-code-terminal:project:local', 'invalid');
  assert.throws(() => knownTerminalIdentities(storage, 'project'), /invalid/i);
  assert.equal(values.get('ynx-code-terminal:project:local'), 'invalid');
  assert.equal(knownTerminalIdentities(storage, 'other')[0].runtimeId, null);
});

test('a replacement terminal in another tab is never treated as the stopped original or cleared for a new terminal', () => {
  const key = 'ynx-code-terminal:project:local', original = '00000000-0000-4000-8000-000000000001', replacement = '00000000-0000-4000-8000-000000000002';
  const values = new Map([[key, original]]), storage = { getItem: key => values.get(key) ?? null };
  assert.doesNotThrow(() => assertTerminalIdentity(storage, key, original));
  values.set(key, replacement);
  assert.throws(() => assertTerminalIdentity(storage, key, original), /identity changed/);
  assert.throws(() => assertTerminalIdentity(storage, key, null), /identity changed/);
  assert.equal(values.get(key), replacement);
  assert.throws(() => assertTerminalIdentity({ getItem() { throw Error('unavailable'); } }, key, null), /unavailable/);
  values.delete(key);
  assert.doesNotThrow(() => assertTerminalIdentity(storage, key, null));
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
  const work = stopSelectedTerminals("ours", async () => live ? [{ sessionId: "a", runtimeId: "ours" }, { sessionId: "b", runtimeId: "other" }] : [{ sessionId: "b", runtimeId: "other" }], async id => { events.push(`stop:${id}`); await stopped.promise; live = false; events.push("synced"); return { protocolVersion: 'ynx-code-terminal-v1', stopped: id }; });
  await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(events, ["stop:a"]);
  stopped.resolve(); await work; events.push("install"); assert.deepEqual(events, ["stop:a", "synced", "install"]);
});
test("package admission cannot treat an invalid stop reply and empty later inventory as proof", async () => {
  let listCalls = 0, install = false;
  const list = async () => ++listCalls === 1 ? [{ sessionId: 'a', runtimeId: 'ours' }] : [];
  await assert.rejects(stopSelectedTerminals('ours', list, async () => ({ protocolVersion: 'ynx-code-terminal-v1', stopped: 'other' })).then(() => { install = true; }), /unconfirmed/);
  assert.equal(listCalls, 1); assert.equal(install, false);
});
test('package admission retains the original stop intent when synchronization fails', async () => {
  const values = new Map(), storage = { get length() { return values.size; }, key: index => [...values.keys()][index] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const sessionId = '00000000-0000-4000-8000-000000000001', runtimeId = '0123456789abcdef01234567'; let install = false, calls = 0;
  await assert.rejects(stopSelectedTerminals(runtimeId, async () => [{ sessionId, runtimeId }], async id => {
    await stopRuntimeTerminal(storage, 'project', { sessionId: id, runtimeId }, () => {}, async original => { calls++; return { protocolVersion: 'ynx-code-terminal-v1', stopped: original }; }, async () => ({ revision: 2 }), async () => { throw Error('merge conflict'); });
    return { protocolVersion: 'ynx-code-terminal-v1', stopped: id };
  }).then(() => { install = true; }), /merge conflict/);
  assert.equal(calls, 1); assert.equal(install, false);
  assert.equal(pendingRuntimeTerminalStops(storage, 'project')[0].sessionId, sessionId);
});
test("failed Stop and retained terminal prohibit package admission", async () => {
  const list = async () => [{ sessionId: "a", runtimeId: "ours" }];
  await assert.rejects(stopSelectedTerminals("ours", list, async () => { throw new Error("Remote child remains"); }), /child remains/);
  await assert.rejects(stopSelectedTerminals("ours", list, async id => ({ protocolVersion: 'ynx-code-terminal-v1', stopped: id })), /still active/);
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
