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
const { CancellationTokenSource } = require('@theia/core/lib/common/cancellation');
const { adaptApi } = require('../ynx-workbench/lib/plugin-vscode-init-adapter');
const { installOn: installProfileSelection } = require('../ynx-workbench/lib/test-profile-selection');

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
  const scripts = join(provider, 'python_files'), notifications = []; let ended;
  const proxy = new Proxy({}, { get: (_, name) => (...args) => { notifications.push({ name, args }); if (name === '$notifyTestRunEnded') ended?.(); } });
  const testingHost = new TestingExtImpl({ getProxy: () => proxy }, { registerArgumentProcessor() {} });
  const api = adaptApi({ CancellationTokenSource, tests: { createTestController: testingHost.createTestController.bind(testingHost) } });
  const controller = api.tests.createTestController('python', 'Python'), ids = ['test_sample.Sample.test_pass', 'test_sample.Sample.test_fail'];
  const items = ids.map(id => { const item = controller.createTestItem(id, id); controller.items.add(item); return item; });
  t.after(() => controller.dispose());
  let execution = 0;
  const profile = controller.createRunProfile('Run', 1, async request => {
    const run = controller.createTestRun(request), item = request.include[0], index = ++execution;
    run.started(item);
    const selected = join(root, `selected-${index}`), output = join(root, `output-${index}`);
    await writeFile(selected, item.id + '\n');
    const env = { ...process.env, PYTHONPATH: scripts, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', TMPDIR: root, TEST_RUN_PIPE: output, RUN_TEST_IDS_PIPE: selected };
    for (const key of ['MANAGE_PY_PATH', 'PROJECT_ROOT_PATH', 'COVERAGE_ENABLED']) delete env[key];
    const child = spawnSync(python, [join(scripts, 'unittestadapter', 'execution.py'), '--udiscovery', '-s', project, '-p', 'test_*.py'], { cwd: project, env, encoding: 'utf8', timeout: 15000 });
    if (child.error || child.status !== 0) throw child.error || Error(child.stderr);
    const wire = await readFile(output, 'utf8'), split = wire.indexOf('\r\n\r\n'); assert.notEqual(split, -1);
    const body = wire.slice(split + 4), length = Number(/^content-length:\s*(\d+)/i.exec(wire)?.[1]); assert.equal(Buffer.byteLength(body), length);
    const response = JSON.parse(body).params; assert.deepEqual(Object.keys(response.result), [item.id]);
    if (response.result[item.id].outcome === 'success') run.passed(item);
    else if (response.result[item.id].outcome === 'failure') run.failed(item, { message: 'Python unittest assertion failed' });
    else throw Error(`Unexpected Python result: ${response.result[item.id].outcome}`);
    run.end();
  }, true);
  // Use retained Theia frontend and plugin-host classes; only the RPC and
  // provider handler are bridged in-process by this test.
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
  const sent = [], mainProxy = {
    $onDidChangeDefault() {},
    $onRunControllerTests(requests) {
      sent.push(...requests);
      testingHost.$onRunControllerTests(requests);
      return Promise.resolve();
    },
  };
  const frontendProfile = new profileContext.Profile(mainProxy, 'python', profile.profileId, 1, 'Run', true);
  const frontendController = { id: 'python', tests: [], testRunProfiles: [frontendProfile] }; frontendController.controller = frontendController;
  const frontendItems = items.map(item => { const frontend = new TestItemImpl(undefined, item.id); frontend.realParent = frontendController; return frontend; });
  frontendController.tests.push(...frontendItems);
  const service = new Service(); service.controllers.set(frontendController.id, frontendController);
  for (const item of frontendItems) {
    const completion = new Promise(done => { ended = done; }); let timer;
    await service.runTestForController(frontendController, 1, [item]);
    try { await Promise.race([completion, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Original Python test run did not end.')), 20000); })]); }
    finally { clearTimeout(timer); ended = undefined; }
  }
  assert.equal(execution, 2); assert.equal(sent.length, 2); assert.equal(notifications.filter(n => n.name === '$notifyTestRunEnded').length, 2);
  assert.deepEqual(sent.map(request => Array.from(request.includedTests[0])), ids.map(id => [id]));
  const states = notifications.filter(n => n.name === '$notifyTestStateChanged').flatMap(n => n.args[2]);
  assert.deepEqual([...new Map(states.map(state => [state.itemPath[0], state.state]))], [[ids[0], 3], [ids[1], 4]]);
  assert.equal(controller.activeRuns.size, 0); assert.equal(await composedTreeDigest(provider), digest);
});
