import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { composedTreeDigest } from '../../../services/codeoss-service/src/composed-runtime.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const { TestingExtImpl } = require('@theia/plugin-ext/lib/plugin/tests');
const { RPCProtocolImpl } = require('@theia/plugin-ext/lib/common/rpc-protocol');
const { MAIN_RPC_CONTEXT, PLUGIN_RPC_CONTEXT } = require('@theia/plugin-ext/lib/common/plugin-api-rpc');
const { BasicChannel } = require('@theia/core/lib/common/message-rpc/channel');
const { Uint8ArrayReadBuffer, Uint8ArrayWriteBuffer } = require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer');
const { CancellationTokenSource } = require('@theia/core/lib/common/cancellation');
const { adaptApi } = require('../ynx-workbench/lib/plugin-vscode-init-adapter');
const { installOn: installProfileSelection, installIdentityOn, setNotification } = require('../ynx-workbench/lib/test-profile-selection');

// The provider subprocess is real; the small handler below is a test bridge,
// not the installed extension host or a GUI acceptance test.
test('pinned Python provider results pass through the actual Theia run lifecycle', { timeout: 60000 }, async t => {
  const input = process.env.YNX_TEST_PYTHON_PROVIDER, python = process.env.YNX_TEST_PYTHON_INTERPRETER;
  if (!input || !python) return t.skip('Set approved Python provider and interpreter inputs.');
  const provider = await realpath(input), digest = '183f26880d4cfc406a2efe35623a25ccced2386c4c358d754df5a3959fe3d8e6';
  assert.equal(provider, resolve(input)); assert.equal(await composedTreeDigest(provider), digest);
  const metadata = JSON.parse(await readFile(join(provider, 'package.json'), 'utf8'));
  assert.equal(`${metadata.publisher}.${metadata.name}@${metadata.version}`, 'ms-python.python@2026.6.0');
  const root = await mkdtemp(join(tmpdir(), 'ynx-python-run-lifecycle-')); t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project'); await mkdir(project);
  await writeFile(join(project, 'test_sample.py'), 'import unittest\nclass Sample(unittest.TestCase):\n def test_pass(self): self.assertEqual(2+2,4)\n def test_fail(self): self.assertEqual(2+2,5)\n');
  const scripts = join(provider, 'python_files'), notifications = [], sent = []; let ended, deltaArrived, frontendMain, forwardDeltas = false;
  const proxy = new Proxy({}, { get: (_, name) => (...args) => {
    notifications.push({ name, args });
    if (name === '$notifyDelta') { if (forwardDeltas) frontendMain?.$notifyDelta(...args); deltaArrived?.(); }
    if (name === '$notifyTestStateChanged') frontendMain?.$notifyTestStateChanged(...args);
    if (name === '$notifyTestRunEnded') { frontendMain?.$notifyTestRunEnded(...args); ended?.(); }
  } });
  let left, right;
  const channel = receiver => new BasicChannel(() => { const writer = new Uint8ArrayWriteBuffer(); writer.onCommit(bytes => receiver().onMessageEmitter.fire(() => new Uint8ArrayReadBuffer(bytes))); return writer; });
  left = channel(() => right); right = channel(() => left);
  const mainRpc = new RPCProtocolImpl(left), extRpc = new RPCProtocolImpl(right);
  t.after(() => { mainRpc.dispose(); extRpc.dispose(); left.close(); right.close(); });
  class Host extends TestingExtImpl { $onRunControllerTests(requests) { sent.push(...requests); return super.$onRunControllerTests(requests); } }
  mainRpc.set(PLUGIN_RPC_CONTEXT.TESTING_MAIN, proxy);
  const testingHost = new Host(extRpc, { registerArgumentProcessor() {} });
  extRpc.set(MAIN_RPC_CONTEXT.TESTING_EXT, testingHost);
  const errors = []; let errorArrived;
  const api = adaptApi({ CancellationTokenSource, tests: { createTestController: testingHost.createTestController.bind(testingHost) }, window: { showErrorMessage(message) { errors.push(message); errorArrived?.(); } } });
  const controller = api.tests.createTestController('python', 'Python'), ids = ['test_sample.Sample.test_pass', 'test_sample.Sample.test_fail'];
  const items = ids.map(id => { const item = controller.createTestItem(id, id); controller.items.add(item); return item; });
  t.after(() => controller.dispose());
  let execution = 0, pauseRun, runBegan;
  const profile = controller.createRunProfile('Run', 1, async request => {
    const run = controller.createTestRun(request), item = request.include[0], index = ++execution;
    run.started(item);
    if (pauseRun) { runBegan?.(); await pauseRun; }
    const selected = join(root, `selected-${index}`), output = join(root, `output-${index}`);
    await writeFile(selected, item.id + '\n');
    const env = { ...process.env, PYTHONPATH: scripts, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', TMPDIR: root, TEST_RUN_PIPE: output, RUN_TEST_IDS_PIPE: selected };
    for (const key of ['MANAGE_PY_PATH', 'PROJECT_ROOT_PATH', 'COVERAGE_ENABLED']) delete env[key];
    const child = spawnSync(python, [join(scripts, 'unittestadapter', 'execution.py'), '--udiscovery', '-s', project, '-p', 'test_*.py'], { cwd: project, env, encoding: 'utf8', timeout: 15000 });
    if (child.error || child.status !== 0) throw child.error || Error(child.stderr);
    const wire = await readFile(output, 'utf8'), split = wire.indexOf('\r\n\r\n'); assert.notEqual(split, -1);
    const body = wire.slice(split + 4), length = Number(/^content-length:\s*(\d+)/i.exec(wire)?.[1]); assert.equal(Buffer.byteLength(body), length);
    const response = JSON.parse(body).params; assert.deepEqual(Object.keys(response.result), [item.id]);
    // Exercise Theia's synchronous flush path after a delayed event loop.
    run.changeBatcher.startTime = Date.now() - 1000;
    run.appendOutput('Python provider output\n', undefined, item);
    if (response.result[item.id].outcome === 'success') run.passed(item);
    else if (response.result[item.id].outcome === 'failure') run.failed(item, { message: 'Python unittest assertion failed' });
    else throw Error(`Unexpected Python result: ${response.result[item.id].outcome}`);
    run.end();
  }, true);
  // Use retained Theia frontend, RPC and plugin-host classes. The provider
  // handler is a test bridge, not the installed extension activation.
  const serviceSource = readFileSync(require.resolve('@theia/test/lib/browser/test-service'), 'utf8');
  const serviceStart = serviceSource.indexOf('let DefaultTestService = class DefaultTestService');
  const serviceEnd = serviceSource.indexOf('exports.DefaultTestService = DefaultTestService;', serviceStart) + 'exports.DefaultTestService = DefaultTestService;'.length;
  class Emitter { constructor() { this.event = () => ({ dispose() {} }); } fire() {} }
  const serviceContext = { exports: {}, common_1: { Emitter } }; vm.runInNewContext(serviceSource.slice(serviceStart, serviceEnd), serviceContext);
  const Service = serviceContext.exports.DefaultTestService; installProfileSelection(Service.prototype, () => 'Pick a test profile');
  const mainSource = readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/test-main'), 'utf8');
  const itemStart = mainSource.indexOf('class TestItemCollection '), itemEnd = mainSource.indexOf('exports.TestItemImpl = TestItemImpl;', itemStart) + 'exports.TestItemImpl = TestItemImpl;'.length;
  const itemContext = { exports: {}, collections_1: require('@theia/test/lib/common/collections') }; vm.runInNewContext(mainSource.slice(itemStart, itemEnd), itemContext);
  const TestItemImpl = itemContext.exports.TestItemImpl;
  const profileStart = mainSource.indexOf('function itemToPath(item) {'), profileEnd = mainSource.indexOf('class TestRunImpl {', profileStart);
  const profileContext = { TestItemImpl }; vm.runInNewContext(mainSource.slice(profileStart, profileEnd) + '\nthis.Profile = TestRunProfileImpl;', profileContext);
  const mainProxy = mainRpc.getProxy(MAIN_RPC_CONTEXT.TESTING_EXT);
  const frontendProfile = new profileContext.Profile(mainProxy, 'python', profile.profileId, 1, 'Run', true);
  const frontendController = { id: 'python', tests: [], testRunProfiles: [frontendProfile] }; frontendController.controller = frontendController;
  const frontendItems = items.map(item => { const frontend = new TestItemImpl(undefined, item.id); frontend.realParent = frontendController; return frontend; });
  frontendController.tests.push(...frontendItems);
  frontendController.findItem = path => path.length === 1 ? frontendItems.find(item => item.id === path[0]) : undefined;
  const visible = [], notices = [];
  class Main { withController() { return frontendController; } $notifyDelta() {} $notifyTestStateChanged(_id, _run, states, output) { visible.push({ states, output }); } $notifyTestRunEnded() {} }
  installIdentityOn(Main.prototype); const main = frontendMain = new Main(); setNotification(reason => notices.push(reason)); t.after(() => setNotification());
  const deltaReceived = new Promise(done => { deltaArrived = done; }); let deltaTimer; controller.deltaBuilder.flush();
  try { await Promise.race([deltaReceived, new Promise((_, reject) => { deltaTimer = setTimeout(() => reject(Error('Original test delta was not received.')), 10000); })]); }
  finally { clearTimeout(deltaTimer); deltaArrived = undefined; }
  assert.ok(notifications.filter(value => value.name === '$notifyDelta').some(value => value.args[1].some(delta => delta.__ynxTestProtocol === 1)));
  for (const notification of notifications.filter(value => value.name === '$notifyDelta')) main.$notifyDelta(...notification.args);
  forwardDeltas = true;
  const service = new Service(); service.controllers.set(frontendController.id, frontendController);
  for (const item of frontendItems) {
    const completion = new Promise(done => { ended = done; }); let timer;
    await service.runTestForController(frontendController, 1, [item]);
    try { await Promise.race([completion, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Original Python test run did not end.')), 20000); })]); }
    finally { clearTimeout(timer); ended = undefined; }
  }
  assert.equal(execution, 2); assert.equal(sent.length, 2); assert.equal(notifications.filter(n => n.name === '$notifyTestRunEnded').length, 2);
  assert.deepEqual(sent.map(request => request.includedTests[0][0]), ids);
  assert.ok(sent.every(request => typeof request.includedTests[0][1]?.__ynxTestItemV1 === 'string'));
  const states = notifications.filter(n => n.name === '$notifyTestStateChanged').flatMap(n => n.args[2]);
  assert.deepEqual([...new Map(states.map(state => [state.itemPath[0], state.state]))], [[ids[0], 3], [ids[1], 4]]);
  assert.ok(states.every(state => typeof state.__ynxTestItemV1 === 'string'));
  // The extension replaces an item before the frontend receives its delta.
  // Its old receipt must never authorize a run of the replacement.
  forwardDeltas = false;
  const nextDelta = new Promise(done => { deltaArrived = done; });
  const replacement = controller.createTestItem(ids[0], ids[0]); controller.items.add(replacement); controller.deltaBuilder.flush();
  const errorReceived = new Promise(done => { errorArrived = done; }); let errorTimer;
  await service.runTestForController(frontendController, 1, [frontendItems[0]]);
  try { await Promise.race([errorReceived, new Promise((_, reject) => { errorTimer = setTimeout(() => reject(Error('Original selection refusal was not received.')), 10000); })]); }
  finally { clearTimeout(errorTimer); errorArrived = undefined; }
  assert.equal(sent.length, 3); assert.equal(execution, 2); assert.equal(errors.length, 1); assert.match(errors[0], /selection.*changed/i);
  // Now deliver the replacement delta, start that test, then replace it again
  // while the same original run is in progress.
  await nextDelta; deltaArrived = undefined;
  main.$notifyDelta(...notifications.filter(value => value.name === '$notifyDelta').at(-1).args); forwardDeltas = true;
  let releaseRun; pauseRun = new Promise(done => { releaseRun = done; });
  const began = new Promise(done => { runBegan = done; }), thirdEnded = new Promise(done => { ended = done; });
  const before = visible.length; await service.runTestForController(frontendController, 1, [frontendItems[0]]); await began; runBegan = undefined;
  const replacementDelta = new Promise(done => { deltaArrived = done; }); controller.items.add(controller.createTestItem(ids[0], ids[0])); controller.deltaBuilder.flush();
  await replacementDelta; deltaArrived = undefined; pauseRun = undefined; releaseRun(); await thirdEnded; ended = undefined;
  const late = visible.slice(before); assert.ok(late.length);
  assert.equal(late.flatMap(value => value.states).length, 0);
  const preserved = late.flatMap(value => value.output).find(value => value.output === 'Python provider output\n');
  assert.ok(preserved); assert.equal(preserved.itemPath, undefined); assert.deepEqual(notices, ['result-stale']);
  assert.equal(execution, 3); assert.equal(sent.length, 4);
  // Also exercise a provider-created run that does not use the frontend's
  // runTestsForUI request, while retaining the same real provider subprocess.
  const standaloneDone = new Promise(done => { ended = done; }), standaloneBefore = visible.length;
  await profile.runHandler({ include: [controller.items.find([ids[0]])], exclude: [], preserveFocus: true }); await standaloneDone; ended = undefined;
  const standalone = visible.slice(standaloneBefore);
  assert.equal(execution, 4); assert.equal(sent.length, 4);
  assert.ok(standalone.flatMap(value => value.states).some(state => state.state === 3 && typeof state.__ynxTestItemV1 === 'string'));
  assert.ok(standalone.flatMap(value => value.output).some(value => value.output === 'Python provider output\n' && value.itemPath?.[0] === ids[0]));
  let releaseStandalone; pauseRun = new Promise(done => { releaseStandalone = done; });
  const standaloneBegan = new Promise(done => { runBegan = done; }), staleStandaloneDone = new Promise(done => { ended = done; });
  const staleBefore = visible.length, pendingStandalone = profile.runHandler({ include: [controller.items.find([ids[0]])], exclude: [], preserveFocus: true });
  await standaloneBegan; runBegan = undefined;
  const standaloneDelta = new Promise(done => { deltaArrived = done; }); controller.items.add(controller.createTestItem(ids[0], ids[0])); controller.deltaBuilder.flush();
  await standaloneDelta; deltaArrived = undefined; pauseRun = undefined; releaseStandalone(); await pendingStandalone; await staleStandaloneDone; ended = undefined;
  const staleStandalone = visible.slice(staleBefore);
  assert.equal(staleStandalone.flatMap(value => value.states).length, 0);
  assert.ok(staleStandalone.flatMap(value => value.output).some(value => value.output === 'Python provider output\n' && value.itemPath === undefined));
  assert.deepEqual(notices, ['result-stale', 'result-stale']); assert.equal(execution, 5);
  assert.equal(controller.activeRuns.size, 0); assert.equal(await composedTreeDigest(provider), digest);
});
