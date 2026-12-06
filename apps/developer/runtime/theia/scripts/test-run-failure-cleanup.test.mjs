import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const require = createRequire(import.meta.url);
const { TestControllerImpl } = require('@theia/plugin-ext/lib/plugin/tests');
const { CancellationTokenSource } = require('@theia/core/lib/common/cancellation');
const { DebugExtImpl } = require('@theia/plugin-ext/lib/plugin/debug/debug-ext');
const { PluginDebugAdapterSession } = require('@theia/plugin-ext/lib/plugin/debug/plugin-debug-adapter-session');
const { ProcessDebugAdapter } = require('@theia/debug/lib/node/stream-debug-adapter');
const { Emitter } = require('@theia/core/lib/common/event');
const { adaptApi } = require('../../ynx-workbench/lib/plugin-vscode-init-adapter');
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const notifications = [];
  const proxy = new Proxy({}, { get: (_, name) => (...args) => notifications.push({ name, args }) });
  const nativeDebug = new DebugExtImpl();
  const starts = [];
  nativeDebug.proxy = { $startDebugging(...args) { starts.push(args); return true; } };
  const debug = {
    startDebugging: nativeDebug.startDebugging.bind(nativeDebug),
    registerDebugAdapterTrackerFactory: nativeDebug.registerDebugAdapterTrackerFactory.bind(nativeDebug),
  };
  const api = adaptApi({ CancellationTokenSource, debug, tests: {
    createTestController: () => new TestControllerImpl(() => {}, proxy, 'actual-tests', 'Tests'),
  }, window: { showErrorMessage(message) { notifications.push({ name: 'windowError', message }); return Promise.resolve(); } } });
  const controller = api.tests.createTestController();
  const items = ['pending', 'passed', 'failed', 'skipped', 'queued'].map(id => {
    const item = controller.createTestItem(id, id); controller.items.add(item); return item;
  });
  function run(handler) {
    const profile = controller.createRunProfile('Run', 1, handler, true);
    controller.runTestsForUI(profile.profileId, '', items.map(item => item.path), [], false);
  }
  return { api, nativeDebug, starts, controller, items, notifications, run,
    states: () => notifications.filter(n => n.name === '$notifyTestStateChanged').flatMap(n => n.args[2]),
  };
}
function stateRun(f, request) {
  const run = f.controller.createTestRun(request);
  run.started(f.items[0]); run.passed(f.items[1]);
  run.failed(f.items[2], { message: 'real assertion failed' }); run.skipped(f.items[3]); run.enqueued(f.items[4]);
  return run;
}
test('rejected actual profile ends live run and preserves completed results', async () => {
  const f = fixture(); let run, token;
  f.run(async (request, cancellation) => { token = cancellation; run = stateRun(f, request); throw new Error('adapter crashed'); });
  await tick();
  assert.equal(run.ended, true); assert.equal(token.isCancellationRequested, true); assert.equal(run.token.isCancellationRequested, true);
  assert.equal(f.controller.activeRuns.size, 0);
  assert.deepEqual(f.states().map(s => s.state), [6, 3, 4, 5, 6]);
  assert.equal(f.states()[0].messages[0].message.value, 'adapter crashed');
  assert.equal(f.notifications.filter(n => n.name === '$notifyTestRunEnded').length, 1);
  assert.equal(f.notifications.filter(n => n.name === 'windowError').length, 0);
  f.controller.dispose();
});
test('falsy rejected values still mark unfinished tests as errors', async () => {
  for (const value of [undefined, null, false, 0, '']) {
    const f = fixture(); let run;
    f.run(async request => { run = stateRun(f, request); throw value; }); await tick();
    assert.equal(run.ended, true); assert.deepEqual(f.states().map(state => state.state), [6, 3, 4, 5, 6]);
    assert.equal(f.states()[0].messages[0].message.value, String(value)); f.controller.dispose();
  }
});
test('a provider failing before creating a run informs the user without inventing a result', async () => {
  const f = fixture(); let calls = 0;
  f.run(async () => { calls++; throw Error('provider startup failed'); }); await tick();
  assert.equal(calls, 1); assert.equal(f.controller.activeRuns.size, 0);
  assert.equal(f.notifications.filter(n => n.name === '$notifyTestRunCreated').length, 0);
  const errors = f.notifications.filter(n => n.name === 'windowError');
  assert.equal(errors.length, 1); assert.match(errors[0].message, /provider startup failed/); assert.match(errors[0].message, /check.*original/i);
  f.controller.dispose();
});
test('a changed test selection is not silently dispatched as a partial run', async () => {
  const f = fixture(); let calls = 0;
  const profile = f.controller.createRunProfile('Run', 1, () => { calls++; }, true);
  const paths = f.items.slice(0, 2).map(item => item.path); f.controller.items.delete(f.items[1].id);
  f.controller.runTestsForUI(profile.profileId, '', paths, [], false); await tick();
  assert.equal(calls, 0); assert.equal(f.controller.activeRuns.size, 0);
  const errors = f.notifications.filter(n => n.name === 'windowError'); assert.equal(errors.length, 1); assert.match(errors[0].message, /selection.*changed/i);
  f.controller.dispose();
});
test('a test identity receipt rejects replacement at the same path', async () => {
  const f = fixture(), original = f.items[0]; let calls = 0, received;
  f.controller.deltaBuilder.flush();
  const deltas = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]);
  const token = deltas.find(delta => delta.value?.id === original.id)?.value?.__ynxTestItemV1;
  assert.match(token, /^[0-9a-f-]{36}$/);
  const profile = f.controller.createRunProfile('Run', 1, request => { calls++; received = request.include[0]; }, true);
  const tagged = [...original.path, { __ynxTestItemV1: token }];
  f.controller.runTestsForUI(profile.profileId, '', [tagged], [], false);
  assert.equal(calls, 1); assert.equal(received, original);
  const replacement = f.controller.createTestItem(original.id, 'replacement'); f.controller.items.add(replacement);
  f.controller.runTestsForUI(profile.profileId, '', [tagged], [], false); await tick();
  assert.equal(calls, 1); assert.equal(f.notifications.filter(n => n.name === 'windowError').length, 1);
  f.controller.dispose();
});
test('selected test state and output retain their original identity through a replacement', () => {
  const f = fixture(), original = f.items[0]; let run;
  f.controller.deltaBuilder.flush();
  const token = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]).find(delta => delta.value?.id === original.id).value.__ynxTestItemV1;
  const profile = f.controller.createRunProfile('Run', 1, request => { run = f.controller.createTestRun(request); run.started(original); }, true);
  f.controller.runTestsForUI(profile.profileId, '', [[...original.path, { __ynxTestItemV1: token }]], [], false);
  f.controller.items.add(f.controller.createTestItem(original.id, 'replacement'));
  run.appendOutput('original output', undefined, original); run.passed(original); run.end();
  const change = f.notifications.filter(n => n.name === '$notifyTestStateChanged').at(-1);
  assert.equal(change.args[2][0].__ynxTestItemV1, token); assert.equal(change.args[3][0].__ynxTestItemV1, token);
  assert.equal(change.args[3][0].output, 'original output'); f.controller.dispose();
});
test('an extension-created run retains the original selected test identity', () => {
  const f = fixture(), original = f.items[0]; f.controller.deltaBuilder.flush();
  const token = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]).find(delta => delta.value?.id === original.id).value.__ynxTestItemV1;
  const run = f.controller.createTestRun({ include: [original], exclude: [], preserveFocus: true });
  f.controller.items.add(f.controller.createTestItem(original.id, 'replacement'));
  run.started(original); run.appendOutput('original output', undefined, original); run.end();
  const change = f.notifications.filter(n => n.name === '$notifyTestStateChanged').at(-1);
  assert.equal(change.args[2][0].__ynxTestItemV1, token); assert.equal(change.args[3][0].__ynxTestItemV1, token);
  f.controller.dispose();
});
test('legacy path requests retain the dispatched test identity for later results', () => {
  const f = fixture(), original = f.items[0]; let run;
  f.controller.deltaBuilder.flush();
  const token = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]).find(delta => delta.value?.id === original.id).value.__ynxTestItemV1;
  const profile = f.controller.createRunProfile('Run', 1, request => { run = f.controller.createTestRun(request); }, true);
  f.controller.runTestsForUI(profile.profileId, '', [original.path], [], false);
  f.controller.items.add(f.controller.createTestItem(original.id, 'replacement'));
  run.passed(original); run.appendOutput('legacy output', undefined, original); run.end();
  const change = f.notifications.filter(n => n.name === '$notifyTestStateChanged').at(-1);
  assert.equal(change.args[2][0].__ynxTestItemV1, token); assert.equal(change.args[3][0].__ynxTestItemV1, token);
  f.controller.dispose();
});
test('extension-created runs bind newly discovered tests before their results are sent', () => {
  const f = fixture(), run = f.controller.createTestRun({ include: undefined, exclude: [], preserveFocus: true });
  const discovered = f.controller.createTestItem('discovered', 'discovered'); f.controller.items.add(discovered);
  run.passed(discovered); run.end();
  const deltas = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]);
  const token = deltas.find(delta => delta.value?.id === 'discovered')?.value?.__ynxTestItemV1;
  const change = f.notifications.filter(n => n.name === '$notifyTestStateChanged').at(-1);
  assert.match(token, /^[0-9a-f-]{36}$/); assert.equal(change.args[2][0].__ynxTestItemV1, token); f.controller.dispose();
});
test('synchronously flushed test output carries its original identity', () => {
  const f = fixture(), original = f.items[0]; let run;
  f.controller.deltaBuilder.flush();
  const token = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]).find(delta => delta.value?.id === original.id).value.__ynxTestItemV1;
  const profile = f.controller.createRunProfile('Run', 1, request => { run = f.controller.createTestRun(request); }, true);
  f.controller.runTestsForUI(profile.profileId, '', [[...original.path, { __ynxTestItemV1: token }]], [], false);
  const originalChange = run.changeBatcher.changeOccurred; run.changeBatcher.startTime = Date.now() - 1000;
  run.appendOutput('original output', undefined, original);
  assert.equal(run.changeBatcher.changeOccurred, originalChange);
  const change = f.notifications.filter(n => n.name === '$notifyTestStateChanged').at(-1);
  assert.equal(change.args[3][0].output, 'original output'); assert.equal(change.args[3][0].__ynxTestItemV1, token);
  run.end(); f.controller.dispose();
});
test('selected suites bind existing and dynamically discovered child results to their original objects', () => {
  const f = fixture(), parent = f.controller.createTestItem('suite', 'suite'), child = f.controller.createTestItem('child', 'child'); let run;
  parent.children.add(child); f.controller.items.add(parent); f.controller.deltaBuilder.flush();
  const data = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]).find(delta => delta.value?.id === 'suite').value;
  const parentToken = data.__ynxTestItemV1, childToken = data.children[0].__ynxTestItemV1;
  const profile = f.controller.createRunProfile('Run', 1, request => { run = f.controller.createTestRun(request); }, true);
  f.controller.runTestsForUI(profile.profileId, '', [[...parent.path, { __ynxTestItemV1: parentToken }]], [], false);
  parent.children.add(f.controller.createTestItem('child', 'replacement')); run.started(child);
  const dynamic = f.controller.createTestItem('dynamic', 'dynamic'); parent.children.add(dynamic); run.passed(dynamic); run.end();
  const deltas = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]);
  const dynamicDelta = deltas.flatMap(delta => delta.childDeltas || []).find(delta => delta.value?.id === 'dynamic');
  const states = f.states(); assert.equal(states.find(state => state.itemPath.at(-1) === 'child').__ynxTestItemV1, childToken);
  assert.equal(states.find(state => state.itemPath.at(-1) === 'dynamic').__ynxTestItemV1, dynamicDelta.value.__ynxTestItemV1);
  f.controller.dispose();
});
test('nested test identities remain distinct and an old client still uses plain paths', async () => {
  const f = fixture(); let calls = 0, received;
  const parent = f.controller.createTestItem('suite', 'suite'), child = f.controller.createTestItem('child', 'child');
  parent.children.add(child); f.controller.items.add(parent); f.controller.deltaBuilder.flush();
  const deltas = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]);
  const data = deltas.find(delta => delta.value?.id === 'suite')?.value, parentId = data?.__ynxTestItemV1, childId = data?.children?.[0]?.__ynxTestItemV1;
  assert.match(parentId, /^[0-9a-f-]{36}$/); assert.match(childId, /^[0-9a-f-]{36}$/); assert.notEqual(parentId, childId);
  const profile = f.controller.createRunProfile('Run', 1, request => { calls++; received = request.include[0]; }, true);
  f.controller.runTestsForUI(profile.profileId, '', [child.path], [], false); assert.equal(calls, 1); assert.equal(received, child);
  const tagged = [...child.path, { __ynxTestItemV1: childId }]; parent.children.add(f.controller.createTestItem('child', 'new child'));
  f.controller.runTestsForUI(profile.profileId, '', [tagged], [], false); await tick();
  assert.equal(calls, 1); assert.equal(f.notifications.filter(n => n.name === 'windowError').length, 1); f.controller.dispose();
});
test('removing and re-adding the same test object retires its old receipt', async () => {
  const f = fixture(), original = f.items[0]; let calls = 0;
  f.controller.deltaBuilder.flush();
  const first = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]).find(delta => delta.value?.id === original.id).value.__ynxTestItemV1;
  const profile = f.controller.createRunProfile('Run', 1, () => { calls++; }, true), path = original.path;
  f.controller.items.delete(original.id); f.controller.items.add(original);
  f.controller.runTestsForUI(profile.profileId, '', [[...path, { __ynxTestItemV1: first }]], [], false); await tick();
  assert.equal(calls, 0); assert.equal(f.notifications.filter(n => n.name === 'windowError').length, 1);
  f.controller.deltaBuilder.flush();
  const updates = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]);
  const latest = updates.filter(delta => delta.value?.id === original.id).at(-1).value.__ynxTestItemV1;
  assert.notEqual(latest, first);
  f.controller.runTestsForUI(profile.profileId, '', [[...path, { __ynxTestItemV1: latest }]], [], false);
  assert.equal(calls, 1); f.controller.dispose();
});
test('refreshing an unchanged registered test preserves its receipt', () => {
  const f = fixture(), original = f.items[0]; let calls = 0;
  f.controller.deltaBuilder.flush();
  const first = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]).find(delta => delta.value?.id === original.id).value.__ynxTestItemV1;
  const profile = f.controller.createRunProfile('Run', 1, () => { calls++; }, true), path = original.path;
  f.controller.items.add(original); f.controller.deltaBuilder.flush();
  const updates = f.notifications.filter(n => n.name === '$notifyDelta').flatMap(n => n.args[1]);
  const latest = updates.filter(delta => delta.value?.id === original.id).at(-1).value.__ynxTestItemV1;
  assert.equal(latest, first);
  f.controller.runTestsForUI(profile.profileId, '', [[...path, { __ynxTestItemV1: first }]], [], false); assert.equal(calls, 1); f.controller.dispose();
});
test('a stale exclusion cannot silently broaden a selected test run', async () => {
  const f = fixture(); let calls = 0;
  const parent = f.controller.createTestItem('suite', 'suite'), child = f.controller.createTestItem('child', 'child');
  f.controller.items.add(parent); parent.children.add(child);
  const included = [parent.path], excluded = [child.path], profile = f.controller.createRunProfile('Run', 1, () => { calls++; }, true);
  parent.children.delete(child.id); f.controller.runTestsForUI(profile.profileId, '', included, excluded, false); await tick();
  assert.equal(calls, 0); assert.equal(f.controller.activeRuns.size, 0);
  const errors = f.notifications.filter(n => n.name === 'windowError'); assert.equal(errors.length, 1); assert.match(errors[0].message, /selection.*changed/i);
  f.controller.dispose();
});
test('a removed profile reports that the test request was not dispatched', async () => {
  const f = fixture();
  f.controller.runTestsForUI('999999', '', [f.items[0].path], [], false); await tick();
  assert.equal(f.controller.activeRuns.size, 0);
  const errors = f.notifications.filter(n => n.name === 'windowError'); assert.equal(errors.length, 1); assert.match(errors[0].message, /profile changed/i);
  f.controller.dispose();
});
test('a provider failing after run creation but before any state marks the selected tests errored', async () => {
  const f = fixture(); let run;
  f.run(async request => { run = f.controller.createTestRun(request); throw Error('test tool unavailable'); }); await tick();
  assert.equal(run.ended, true); assert.equal(f.controller.activeRuns.size, 0);
  assert.deepEqual(f.states().map(state => state.state), [6, 6, 6, 6, 6]);
  assert.ok(f.states().every(state => state.messages[0].message.value === 'test tool unavailable'));
  assert.equal(f.notifications.filter(n => n.name === '$notifyTestRunEnded').length, 1); f.controller.dispose();
});
test('provider startup errors do not mark excluded or removed original tests', async () => {
  const f = fixture(); let run;
  const profile = f.controller.createRunProfile('Run', 1, async request => {
    run = f.controller.createTestRun(request); f.controller.items.delete(f.items[1].id); throw Error('startup failed');
  }, true);
  f.controller.runTestsForUI(profile.profileId, '', f.items.map(item => item.path), [f.items[0].path], false); await tick();
  assert.equal(run.ended, true); assert.deepEqual(f.states().map(state => state.itemPath[0]), f.items.slice(2).map(item => item.id));
  assert.ok(f.states().every(state => state.state === 6)); f.controller.dispose();
});
test('provider failure retains completed tests and reports unreported selected tests', async () => {
  const f = fixture(); let run;
  f.run(async request => {
    run = f.controller.createTestRun(request); run.passed(f.items[0]); run.started(f.items[1]); throw Error('provider stopped');
  }); await tick();
  assert.equal(run.ended, true); assert.deepEqual(f.states().map(state => state.state), [3, 6, 6, 6, 6]);
  assert.ok(f.states().slice(1).every(state => state.messages[0].message.value === 'provider stopped')); f.controller.dispose();
});
test('multiple runs sharing a request do not invent missing results in either run', async () => {
  const f = fixture(); let first, second;
  f.run(async request => {
    first = f.controller.createTestRun(request); second = f.controller.createTestRun(request);
    first.passed(f.items[0]); second.started(f.items[1]); throw Error('provider stopped');
  }); await tick();
  assert.equal(first.ended, true); assert.equal(second.ended, true);
  assert.deepEqual(f.states().map(state => state.state), [3, 6]); f.controller.dispose();
});
test('a cancelled provider does not report its later failure as a new launch error', async () => {
  const f = fixture(); let reject;
  f.run(() => new Promise((_, fail) => { reject = fail; })); f.controller.cancelRun();
  reject(Error('late failure after cancellation')); await tick();
  assert.equal(f.notifications.filter(n => n.name === 'windowError').length, 0); assert.equal(f.controller.activeRuns.size, 0);
  f.controller.dispose();
});
test('synchronous handler throw cleans a native run and rethrows the original error', () => {
  const f = fixture(); let run; const error = new Error('launch denied');
  assert.throws(() => f.run(request => { run = stateRun(f, request); throw error; }), value => value === error);
  assert.equal(run.ended, true); assert.equal(f.controller.activeRuns.size, 0); f.controller.dispose();
});
test('cancel seals an uncooperative run; late output and state cannot resurrect it', () => {
  const f = fixture(); let run;
  f.run(request => { run = stateRun(f, request); }); f.controller.cancelRun(run.id);
  assert.equal(run.ended, true); assert.equal(f.controller.activeRuns.size, 0);
  const before = f.notifications.length;
  run.appendOutput('late output'); run.passed(f.items[0]); run.end();
  assert.equal(f.notifications.length, before);
  assert.deepEqual(f.states().map(s => s.state), [2, 3, 4, 5, 1]); f.controller.dispose();
});
test('cancel before creation and controller disposal cancel late-created native runs', async () => {
  for (const action of ['cancel', 'dispose']) {
    const f = fixture(); let resume, run, token; const gate = new Promise(resolve => { resume = resolve; });
    f.run(async (request, cancellation) => { token = cancellation; await gate; run = f.controller.createTestRun(request); });
    if (action === 'cancel') f.controller.cancelRun(); else f.controller.dispose();
    resume(); await tick();
    assert.equal(token.isCancellationRequested, true); assert.equal(run.ended, true); assert.equal(run.token.isCancellationRequested, true);
    assert.equal(f.controller.activeRuns.size, 0); if (action === 'cancel') f.controller.dispose();
  }
});
test('multiple runs per request end once and selective cancellation leaves other requests live', () => {
  const f = fixture(); const runs = [];
  f.run(request => { runs.push(f.controller.createTestRun(request), f.controller.createTestRun(request)); });
  f.run(request => { runs.push(f.controller.createTestRun(request)); });
  f.controller.cancelRun(runs[0].id);
  assert.equal(runs[0].ended, true); assert.equal(runs[1].ended, true); assert.equal(runs[2].ended, undefined);
  assert.equal(f.controller.activeRuns.size, 1); runs[2].end(); assert.equal(f.controller.activeRuns.size, 0); f.controller.dispose();
});
test('a successfully returned handler keeps its legitimate async run alive', async () => {
  const f = fixture(); let run;
  f.run(async request => { run = f.controller.createTestRun(request); run.started(f.items[0]); });
  await tick(); assert.equal(run.ended, undefined); assert.equal(f.controller.activeRuns.size, 1); run.end(); f.controller.dispose();
});
function startRun(f) { let run; f.run(request => { run = stateRun(f, request); }); return run; }
async function tracker(f) { return f.nativeDebug.createDebugAdapterTracker({ type: 'debugpy', configuration: f.starts.at(-1)[1] }); }
test('normal debugger API/config/options remain unchanged', async () => {
  const f = fixture(); const config = { type: 'debugpy', request: 'launch' }, options = {};
  assert.equal(await f.api.debug.startDebugging(undefined, config, options), true);
  assert.equal(f.starts[0][1], config); assert.equal(f.nativeDebug.trackerFactories.length, 0); f.controller.dispose();
});
test('false/rejected/synchronous start failure cleans only the associated test run and tracker', async () => {
  for (const behavior of [() => false, () => Promise.reject(new Error('start rejected')), () => { throw new Error('start threw'); }]) {
    const f = fixture(), run = startRun(f), unrelated = startRun(f);
    f.nativeDebug.proxy.$startDebugging = behavior;
    try { await f.api.debug.startDebugging(undefined, { type: 'debugpy' }, { testRun: run }); } catch {}
    assert.equal(run.ended, true); assert.equal(unrelated.ended, undefined); assert.equal(f.nativeDebug.trackerFactories.length, 0);
    assert.equal(f.controller.activeRuns.size, 1); f.controller.dispose();
  }
});
test('actual tracker failure DAP response seals unresolved tests; late responses do not replace results', async () => {
  const f = fixture(), run = startRun(f); const config = { type: 'debugpy', request: 'launch' };
  await f.api.debug.startDebugging(undefined, config, { testRun: run });
  assert.equal(config.__ynxTestAdapterRequest, undefined);
  const nativeTracker = await tracker(f);
  nativeTracker.onDidSendMessage({ type: 'response', command: 'initialize', success: false, message: 'Permission denied' });
  assert.equal(run.ended, true); assert.deepEqual(f.states().map(s => s.state), [6,3,4,5,6]);
  nativeTracker.onExit(); assert.equal(f.nativeDebug.trackerFactories.length, 0); f.controller.dispose();
});
test('successful launch preserves test result drain on native undefined-code exit', async () => {
  const f = fixture(), run = startRun(f);
  await f.api.debug.startDebugging(undefined, { type: 'debugpy' }, { testRun: run });
  const nativeTracker = await tracker(f);
  nativeTracker.onDidSendMessage({ type: 'response', command: 'launch', success: true }); nativeTracker.onExit(undefined, undefined);
  assert.equal(run.ended, undefined); assert.equal(f.nativeDebug.trackerFactories.length, 0);
  run.passed(f.items[0]); run.passed(f.items[4]); run.end();
  assert.equal(f.states().at(-1).state, 3); assert.equal(f.controller.activeRuns.size, 0); f.controller.dispose();
});
test('real child adapter early exit travels through actual stream/session/tracker and ends test', async () => {
  const f = fixture(), run = startRun(f);
  await f.api.debug.startDebugging(undefined, { type: 'debugpy' }, { testRun: run });
  const child = spawn(process.execPath, ['-e', 'process.exit(17)'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  const adapter = new ProcessDebugAdapter(child);
  const session = new PluginDebugAdapterSession(adapter, await tracker(f), { id: 'real-child-exit', type: 'debugpy', configuration: f.starts[0][1] });
  const message = new Emitter(), close = new Emitter(); let channelClosed = 0;
  await session.start({ onMessage: message.event, onClose: close.event, send() {}, close() { channelClosed++; close.fire(); } });
  const [code] = await closed;
  assert.equal(code, 17); assert.equal(session.isClosed, true); assert.equal(channelClosed, 1);
  assert.equal(run.ended, true); assert.equal(f.controller.activeRuns.size, 0);
  assert.equal(f.nativeDebug.trackerFactories.length, 0);
  assert.match(f.states()[0].messages[0].message.value, /connection closed before launch/);
  f.controller.dispose(); message.dispose(); close.dispose();
});
test('tracker error cancels a settled profile and run token before listeners are released', async () => {
  const f = fixture(); let run, profileCancelled = 0, runCancelled = 0;
  f.run((request, token) => {
    run = stateRun(f, request);
    token.onCancellationRequested(() => profileCancelled++);
    run.token.onCancellationRequested(() => runCancelled++);
  });
  await f.api.debug.startDebugging(undefined, { type: 'debugpy' }, { testRun: run });
  const nativeTracker = await tracker(f); nativeTracker.onError(new Error('adapter transport failed'));
  assert.equal(profileCancelled, 1); assert.equal(runCancelled, 1); assert.equal(run.ended, true);
  assert.equal(f.nativeDebug.trackerFactories.length, 0); assert.equal(f.controller.activeRuns.size, 0);
  f.controller.dispose();
});
test('failed request with no run does not invent results and a late-created run is ended', async () => {
  const f = fixture(); let request;
  f.run(async value => { request = value; throw new Error('preparation failed'); });
  await tick();
  assert.equal(f.notifications.filter(n => n.name === '$notifyTestRunCreated').length, 0);
  const late = f.controller.createTestRun(request);
  assert.equal(late.ended, true); assert.equal(late.token.isCancellationRequested, true);
  assert.equal(f.states().length, 0); assert.equal(f.controller.activeRuns.size, 0); f.controller.dispose();
});
test('end removes only its own request while an intermediate run leaves the latest active', () => {
  const f = fixture(); let first, latest;
  f.run(request => { first = f.controller.createTestRun(request); latest = f.controller.createTestRun(request); });
  first.end(); assert.equal(f.controller.activeRuns.size, 1); assert.equal([...f.controller.activeRuns.values()][0], latest);
  f.controller.cancelRun(latest.id); assert.equal(latest.ended, true); assert.equal(f.controller.activeRuns.size, 0); f.controller.dispose();
});
test('cancellation before delayed debug start resolves false cannot turn it into failure', async () => {
  const f = fixture(), run = startRun(f); let resume;
  f.nativeDebug.proxy.$startDebugging = () => new Promise(resolve => { resume = resolve; });
  const pending = f.api.debug.startDebugging(undefined, { type: 'debugpy' }, { testRun: run });
  f.controller.cancelRun(run.id); resume(false); assert.equal(await pending, false);
  assert.deepEqual(f.states().map(s => s.state), [2,3,4,5,1]);
  assert.equal(f.nativeDebug.trackerFactories.length, 0); f.controller.dispose();
});
test('tracker registration failure seals the run without changing a separate native run', () => {
  const f = fixture(), run = startRun(f), other = startRun(f);
  f.api.debug.registerDebugAdapterTrackerFactory = () => { throw new Error('tracker unavailable'); };
  assert.throws(() => f.api.debug.startDebugging(undefined, { type: 'debugpy' }, { testRun: run }), /tracker unavailable/);
  assert.equal(run.ended, true); assert.equal(other.ended, undefined); f.controller.dispose();
});
test('explicit transport error after launch remains an error and cancels only its associated run', async () => {
  const f = fixture(), run = startRun(f), other = startRun(f);
  await f.api.debug.startDebugging(undefined, { type: 'debugpy' }, { testRun: run });
  const nativeTracker = await tracker(f);
  nativeTracker.onDidSendMessage({ type: 'response', command: 'attach', success: true });
  nativeTracker.onError(new Error('transport lost'));
  assert.equal(run.ended, true); assert.equal(other.ended, undefined);
  assert.equal(f.nativeDebug.trackerFactories.length, 0); f.controller.dispose();
});
