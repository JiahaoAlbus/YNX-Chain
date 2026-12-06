import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const { installTestTreeState } = require('../../ynx-workbench/lib/test-tree-state');
// Exercise the installed framework's actual node/path methods, isolating DOM/DI.
const source = readFileSync(require.resolve('@theia/test/lib/browser/view/test-tree-widget'), 'utf8');
const start = source.indexOf('let TestTree = class TestTree extends');
const end = source.indexOf('exports.TestTree = TestTree;', start) + 'exports.TestTree = TestTree;'.length;
const context = { core_1: { DisposableCollection: class { constructor() { this.items=[]; } push(item) { this.items.push(item); } dispose() { for (const item of this.items) item.dispose(); } } }, exports: {}, tree_delta_1: { DeltaKind: { ADDED: 1, REMOVED: 2, CHANGED: 3 } }, tree_1: {
  TreeImpl: class { constructor() { this.nodes = new Map(); } getNode(id) { return this.nodes.get(id); } },
  ExpandableTreeNode: { is: n => !!n && typeof n.expanded === 'boolean' },
} };
vm.runInNewContext(source.slice(start, end), context);
const TestTree = context.exports.TestTree;
installTestTreeState(TestTree.prototype);

test('discovery refresh preserves full-path expansion and selection across controllers', () => {
  const tree = new TestTree();
  const controller = { id: 'python-tests', label: 'Python Tests' };
  const parent = { id: controller.id };
  const suite = { id: '/project/test_wallet.py', label: 'WalletTests', tests: [], canResolveChildren: true };
  const leaf = { id: 'test_balance', label: 'test_balance', tests: [], canResolveChildren: false, parent: suite };
  suite.tests.push(leaf);
  const before = tree.createTestNode(controller, parent, suite);
  before.expanded = true; before.selected = true;
  before.children[0].selected = true;
  for (const node of [before, ...before.children]) tree.nodes.set(node.id, node);
  const after = tree.createTestNode(controller, parent, suite);
  assert.equal(after.expanded, true);
  assert.equal(after.selected, true);
  assert.equal(after.children[0].selected, true);
  assert.equal('expanded' in after.children[0], false);
  const other = tree.createTestNode({ ...controller, id: 'other-tests' }, parent, suite);
  assert.equal(other.selected, false);
  assert.equal(other.expanded, undefined);
  before.expanded = false;
  assert.equal(tree.createTestNode(controller, parent, suite).expanded, false);
});

test('controller refresh preserves state and adapter installs once', () => {
  const tree = new TestTree(), controller = { id: 'python-tests', label: 'Python Tests' };
  const before = tree.createControllerNode({}, controller);
  before.expanded = true; before.selected = true; tree.nodes.set(before.id, before);
  const after = tree.createControllerNode({}, controller);
  assert.equal(after.expanded, true); assert.equal(after.selected, true);
  const method = TestTree.prototype.createTestNode;
  installTestTreeState(TestTree.prototype);
  assert.equal(TestTree.prototype.createTestNode, method);
});


test('controller IDs with slashes refresh the correct test tree on additions and removals', () => {
  const tree = new TestTree(), controller = { id: 'extension/python', label: 'Python', tests: [] };
  const node = tree.createControllerNode({}, controller); tree.nodes.set(node.id, node);
  const refreshed = [], warnings = []; tree.refresh = item => refreshed.push(item); tree.logger = { warn: message => warnings.push(message) };
  tree.processDelta(controller, controller, { type: 1, path: ['test_a'] });
  tree.processDelta(controller, controller, { type: 2, path: ['test_b'] });
  assert.deepEqual(refreshed, [node, node]); assert.deepEqual(warnings, []);
});

test('nested deltas retain framework targeting and missing controllers still warn', () => {
  const tree = new TestTree(), suite = { id: 'suite', tests: [] }, controller = { id: 'extension/python', tests: [suite] };
  const suiteNode = tree.createTestNode(controller, {}, { ...suite, label: 'Suite', canResolveChildren: true });
  tree.nodes.set(suiteNode.id, suiteNode);
  const refreshed = [], warnings = []; tree.refresh = node => refreshed.push(node); tree.logger = { warn: message => warnings.push(message) };
  tree.processDelta(controller, controller, { type: 1, path: ['suite', 'new'] });
  assert.deepEqual(refreshed, [suiteNode]);
  tree.processDelta(controller, controller, { type: 2, path: ['missing'] });
  assert.equal(warnings.length, 1);
});

test('a colliding item ID is never refreshed as a controller', () => {
  const tree = new TestTree(), controller = { id: 'extension/python', tests: [] };
  const other = { id: tree.createControllerNode({}, controller).id, controller: { id: 'python' }, testItem: { id: 'extension' } };
  tree.nodes.set(other.id, other); let refreshed = 0, warnings = 0;
  tree.refresh = () => refreshed++; tree.logger = { warn() { warnings++; } };
  tree.processDelta(controller, controller, { type: 1, path: ['new'] });
  assert.equal(refreshed, 0); assert.equal(warnings, 1);
});

test('path-like test IDs stay distinct from nested tests and controller IDs', () => {
  const tree = new TestTree(), controller = { id: 'controller', label: 'Controller' };
  const direct = { id: 'a/b/c', label: 'direct', tests: [], canResolveChildren: false };
  const parent = { id: 'c', label: 'parent', tests: [], canResolveChildren: true };
  const nested = { id: 'a/b', label: 'nested', parent, tests: [], canResolveChildren: false };
  const directNode = tree.createTestNode(controller, {}, direct), nestedNode = tree.createTestNode(controller, {}, nested);
  assert.notEqual(directNode.id, nestedNode.id);
  const collidingController = { id: directNode.id, label: 'Other controller' };
  assert.notEqual(tree.createControllerNode({}, collidingController).id, directNode.id);
});

test('removing a test controller detaches its discovery listener', () => {
  const tree = new TestTree(); let changed, handler, disposed = 0;
  const controller = { id: 'python', onItemsChanged(fn) { handler = fn; return { dispose() { disposed++; handler = undefined; } }; } };
  tree.testService = { getControllers: () => [controller], onControllersChanged(fn) { changed = fn; return { dispose() {} }; } };
  tree.refresh = () => {}; tree.root = {}; tree.init(); assert.equal(typeof handler, 'function');
  changed({ removed: [controller] }); assert.equal(disposed, 1); assert.equal(handler, undefined);
});
test('disposing a discovery tree retires provider listeners without altering tests',()=>{
  const {Emitter}=require('@theia/core/lib/common/event'),{DisposableCollection}=require('@theia/core/lib/common/disposable'),serviceEvents=new Emitter(),itemEvents=new Emitter(),tree=new TestTree(),controller={id:'python',tests:[{id:'test'}],onItemsChanged:itemEvents.event},controllers=[controller];let refreshes=0;
  tree.toDispose=new DisposableCollection();tree.testService={getControllers:()=>controllers,onControllersChanged:serviceEvents.event};tree.refresh=()=>refreshes++;tree.root={};tree.init();
  tree.toDispose.dispose();const count=refreshes;serviceEvents.fire({added:[controller]});itemEvents.fire({added:[{id:'late'}]});
  assert.equal(tree.controllerListeners.size,0);assert.equal(refreshes,count);assert.equal(controller.tests[0].id,'test');
});

test('removing and replacing a controller detaches only its original results listener', () => {
  const runSource = readFileSync(require.resolve('@theia/test/lib/browser/view/test-run-widget'), 'utf8');
  const begin = runSource.indexOf('class TestRunNode {'), end = runSource.indexOf('exports.TestRunTree = TestRunTree;', begin) + 'exports.TestRunTree = TestRunTree;'.length;
  const runContext = { exports: {}, tree_1: context.tree_1, core_1: context.core_1, test_service_1: { TestExecutionState: { Queued: 1 } } };
  vm.runInNewContext(runSource.slice(begin, end), runContext);
  const { installControllerLifecycle } = require('../../ynx-workbench/lib/test-controller-lifecycle');
  const Tree = runContext.exports.TestRunTree; installControllerLifecycle(Tree.prototype, { results: true });
  function source(id) { let callback; return { id, testRuns: [], onRunsChanged(fn) { callback = fn; return { dispose() { callback = undefined; } }; }, fire(delta) { callback?.(delta); }, get listening() { return !!callback; } }; }
  function run(controller) { return { controller, items: [], onDidChangeTestState() { return { dispose() {} }; }, onDidChangeProperty() { return { dispose() {} }; } }; }
  const tree = new Tree(), old = source('python'), fresh = source('python'); let changed, controllers = [old];
  tree.testService = { getControllers: () => controllers, onControllersChanged(fn) { changed = fn; } }; tree.refresh = () => {}; tree.init();
  const historical = run(old); old.fire({ added: [historical] }); assert.equal(tree.runs.has(historical), true);
  controllers = [fresh];changed({ removed: [old], added: [fresh] }); assert.equal(old.listening, false); assert.equal(fresh.listening, true);
  changed({ removed: [old] }); assert.equal(fresh.listening, true);
  const replacement = run(fresh); fresh.fire({ added: [replacement] });
  assert.equal(tree.runs.has(historical), true); assert.equal(tree.runs.has(replacement), true);
});

test('the actual DefaultTestService removal event retires discovery listeners', () => {
  const serviceSource = readFileSync(require.resolve('@theia/test/lib/browser/test-service'), 'utf8');
  const start = serviceSource.indexOf('let DefaultTestService = class DefaultTestService');
  const end = serviceSource.indexOf('exports.DefaultTestService = DefaultTestService;', start) + 'exports.DefaultTestService = DefaultTestService;'.length;
  class Emitter { constructor() { this.listeners = []; this.event = callback => { this.listeners.push(callback); return { dispose: () => { this.listeners = this.listeners.filter(item => item !== callback); } }; }; } fire(value) { for (const listener of [...this.listeners]) listener(value); } }
  const serviceContext = { exports: {}, common_1: { Emitter, Disposable: { create: dispose => ({ dispose }) } } };
  vm.runInNewContext(serviceSource.slice(start, end), serviceContext);
  const service = new serviceContext.exports.DefaultTestService(), tree = new TestTree();
  let disposed = 0; const controller = { id: 'python', onItemsChanged() { return { dispose() { disposed++; } }; } };
  tree.testService = service; tree.refresh = () => {}; tree.root = {}; tree.init();
  const registration = service.registerTestController(controller);
  service.onControllersChangedEmitter.fire({ removed: [controller.id] }); assert.equal(disposed, 0);
  registration.dispose();
  assert.equal(disposed, 1); assert.equal(tree.controllerListeners.has(controller.id), false);
});

test('actual test service sends each selected controller only its own tests', async () => {
  const serviceSource = readFileSync(require.resolve('@theia/test/lib/browser/test-service'), 'utf8');
  const start = serviceSource.indexOf('let DefaultTestService = class DefaultTestService');
  const end = serviceSource.indexOf('exports.DefaultTestService = DefaultTestService;', start) + 'exports.DefaultTestService = DefaultTestService;'.length;
  class Emitter { constructor() { this.event = () => ({ dispose() {} }); } fire() {} }
  const serviceContext = { exports: {}, common_1: { Emitter, nls: { localizeByDefault: value => value } }, collections_1: require('@theia/test/lib/common/collections') };
  vm.runInNewContext(serviceSource.slice(start, end), serviceContext);
  require('../../ynx-workbench/lib/test-profile-selection').installOn(serviceContext.exports.DefaultTestService.prototype, () => 'Pick a test profile to use');
  const service = new serviceContext.exports.DefaultTestService(); const calls = [];
  const first = { id: 'first' }, second = { id: 'second' };
  first.testRunProfiles = [{ run: (_name, items) => calls.push(['first', items]) }];
  second.testRunProfiles = [{ run: (_name, items) => calls.push(['second', items]) }];
  const a = { id: 'a', controller: first }, b = { id: 'b', controller: second };
  first.tests = [a]; second.tests = [b];
  service.controllers.set(first.id, first); service.controllers.set(second.id, second);
  service.pickProfile = async profiles => profiles[0]; service.runTestsWithProfile([a, b]); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2); assert.deepEqual(Array.from(calls[0][1]), [a]); assert.deepEqual(Array.from(calls[1][1]), [b]);
});

test('multiple controllers do not replace each other’s profile picker', async () => {
  const source = readFileSync(require.resolve('@theia/test/lib/browser/test-service'), 'utf8');
  const start = source.indexOf('let DefaultTestService = class DefaultTestService');
  const end = source.indexOf('exports.DefaultTestService = DefaultTestService;', start) + 'exports.DefaultTestService = DefaultTestService;'.length;
  class Emitter { constructor() { this.event = () => ({ dispose() {} }); } fire() {} }
  const context = { exports: {}, common_1: { Emitter } }; vm.runInNewContext(source.slice(start, end), context);
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  selection.installOn(context.exports.DefaultTestService.prototype, () => 'Pick profile');
  const service = new context.exports.DefaultTestService(), calls = []; let pending, opened = 0;
  function make(label) {
    const profile = { run(_name, tests) { calls.push([label, tests]); } }, controller = { testRunProfiles: [profile], tests: [] }, item = { controller, tests: [] };
    controller.tests.push(item); service.controllers.set(label, controller); return { profile, item };
  }
  const a = make('a'), b = make('b');
  // Monaco shows one quick input: a later show hides the previous one.
  service.pickProfile = profiles => new Promise(resolve => { if (pending) pending(undefined); opened++; pending = choice => { pending = undefined; resolve(choice); }; });
  service.runTestsWithProfile([a.item, b.item]);
  assert.equal(opened, 1); pending(a.profile); await new Promise(resolve => setImmediate(resolve));
  assert.equal(opened, 2); pending(b.profile); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['a', [a.item]], ['b', [b.item]]]);
});

test('a queued picker does not open for a removed test provider', async () => {
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } onControllersChanged() { return { dispose() {} }; } }
  selection.installOn(Service.prototype, () => 'Pick profile');
  const service = new Service(), notices = []; let choose, opened = 0, runs = 0;
  const make = () => { const profile = { run() { runs++; } }, controller = { tests: [], testRunProfiles: [profile] }, item = { controller }; controller.tests.push(item); service.controllers.push(controller); return { profile, controller, item }; };
  const a = make(), b = make(); selection.setNotification(() => notices.push('changed'));
  try {
    service.pickProfile = () => { opened++; return new Promise(resolve => { choose = resolve; }); };
    service.runTestsWithProfile([a.item, b.item]); service.controllers = [a.controller]; choose(a.profile);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(runs, 1); assert.equal(opened, 1); assert.deepEqual(notices, ['changed']);
  } finally { selection.setNotification(); }
});

test('a failed picker reports the failure and releases the next controller', async () => {
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } onControllersChanged() { return { dispose() {} }; } }
  selection.installOn(Service.prototype, () => 'Pick profile');
  const service = new Service(), notices = []; let opened = 0, runs = 0;
  const make = () => { const profile = { kind: 1, run() { runs++; } }, other = { kind: 1, run() {} }, controller = { tests: [], testRunProfiles: [profile, other] }, item = { controller }; controller.tests.push(item); service.controllers.push(controller); return { profile, controller, item }; };
  const a = make(), b = make(); selection.setNotification(reason => notices.push(reason));
  try {
    service.pickProfile = profiles => ++opened === 1 ? Promise.reject(Error('picker unavailable')) : Promise.resolve(profiles[0]);
    await Promise.all([service.runTestForController(a.controller, 1, [a.item]), service.runTestForController(b.controller, 1, [b.item])]);
    assert.equal(opened, 2); assert.equal(runs, 1); assert.deepEqual(notices, ['picker']);
  } finally { selection.setNotification(); }
});

test('a rejected original Theia test-run request is reported as unconfirmed without replay', async () => {
  const source = readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/test-main'), 'utf8');
  const start = source.indexOf('class TestRunProfileImpl {'), end = source.indexOf('class TestRunImpl {', start);
  const context = { itemToPath: item => item.path }; vm.runInNewContext(source.slice(start, end) + '\nthis.Profile = TestRunProfileImpl;', context);
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } }
  selection.installOn(Service.prototype, () => 'Pick profile');
  let calls = 0; const proxy = { $onDidChangeDefault() {}, $onRunControllerTests() { calls++; return Promise.reject(Error('connection lost')); } };
  const profile = new context.Profile(proxy, 'python', 7, 1, 'Run', true), controller = { id: 'python', tests: [], testRunProfiles: [profile] }, item = { controller, path: ['test'], tests: [] }; controller.tests.push(item);
  const service = new Service(), notices = []; service.controllers.push(controller); selection.setNotification(reason => notices.push(reason));
  try {
    await service.runTestForController(controller, 1, [item]); await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1); assert.deepEqual(notices, ['run-unknown']);
  } finally { selection.setNotification(); }
});

test('observing the original Theia request retains its target and successful dispatch', async () => {
  const source = readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/test-main'), 'utf8');
  const start = source.indexOf('class TestRunProfileImpl {'), end = source.indexOf('class TestRunImpl {', start);
  const context = { itemToPath: item => item.path }; vm.runInNewContext(source.slice(start, end) + '\nthis.Profile = TestRunProfileImpl;', context);
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } }
  selection.installOn(Service.prototype, () => 'Pick profile');
  const requests = [], notices = [], proxy = { $onDidChangeDefault() {}, $onRunControllerTests(value) { assert.equal(this, proxy); requests.push(value); return Promise.resolve(); } };
  const profile = new context.Profile(proxy, 'python', 7, 1, 'Run', true), controller = { id: 'python', tests: [], testRunProfiles: [profile] }, item = { controller, path: ['suite', 'test'], tests: [] }; controller.tests.push(item);
  const service = new Service(); service.controllers.push(controller); selection.setNotification(reason => notices.push(reason));
  try {
    await service.runTestForController(controller, 1, [item]); await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 1); assert.equal(requests[0][0].controllerId, 'python'); assert.equal(requests[0][0].profileId, 7);
    assert.deepEqual(Array.from(requests[0][0].includedTests[0]), ['suite', 'test']); assert.equal(profile.proxy, proxy); assert.deepEqual(notices, []);
  } finally { selection.setNotification(); }
});

test('a test request without a reply warns once without retrying, including after a late rejection', async () => {
  const source = readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/test-main'), 'utf8');
  const start = source.indexOf('class TestRunProfileImpl {'), end = source.indexOf('class TestRunImpl {', start);
  const context = { itemToPath: item => item.path }; vm.runInNewContext(source.slice(start, end) + '\nthis.Profile = TestRunProfileImpl;', context);
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } }
  let timeout, rejectOriginal, calls = 0; const timers = { setTimeout(callback, ms) { assert.equal(ms, 15000); timeout = callback; return 1; }, clearTimeout() {} };
  selection.installOn(Service.prototype, () => 'Pick profile', timers);
  const proxy = { $onDidChangeDefault() {}, $onRunControllerTests() { calls++; return new Promise((_, reject) => { rejectOriginal = reject; }); } };
  const profile = new context.Profile(proxy, 'python', 7, 1, 'Run', true), controller = { id: 'python', tests: [], testRunProfiles: [profile] }, item = { controller, path: ['test'] }; controller.tests.push(item);
  const service = new Service(), notices = []; service.controllers.push(controller); selection.setNotification(reason => notices.push(reason));
  try {
    await service.runTestForController(controller, 1, [item]); assert.equal(typeof timeout, 'function'); timeout();
    assert.equal(calls, 1); assert.deepEqual(notices, ['run-unknown']); rejectOriginal(Error('late original failure')); await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1); assert.deepEqual(notices, ['run-unknown']);
  } finally { selection.setNotification(); }
});

test('a timely test request reply clears its timer and a late reply does not retract uncertainty', async () => {
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } }
  let timeout, clears = 0, resolveOriginal, calls = 0;
  const timers = { setTimeout(callback) { timeout = callback; return 1; }, clearTimeout() { clears++; } };
  selection.installOn(Service.prototype, () => 'Pick profile', timers);
  const profile = { kind: 1, run() { calls++; return new Promise(resolve => { resolveOriginal = resolve; }); } }, controller = { tests: [], testRunProfiles: [profile] }, item = { controller }; controller.tests.push(item);
  const service = new Service(), notices = []; service.controllers.push(controller); selection.setNotification(reason => notices.push(reason));
  try {
    await service.runTestForController(controller, 1, [item]); resolveOriginal(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(clears, 1); assert.deepEqual(notices, []);
    await service.runTestForController(controller, 1, [item]); timeout(); resolveOriginal(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 2); assert.equal(clears, 2); assert.deepEqual(notices, ['run-unknown']);
  } finally { selection.setNotification(); }
});

test('actual service and tree methods connect discovery, selected run and result updates', async () => {
  const serviceSource = readFileSync(require.resolve('@theia/test/lib/browser/test-service'), 'utf8');
  const serviceStart = serviceSource.indexOf('let DefaultTestService = class DefaultTestService');
  const serviceEnd = serviceSource.indexOf('exports.DefaultTestService = DefaultTestService;', serviceStart) + 'exports.DefaultTestService = DefaultTestService;'.length;
  class Emitter { constructor() { this.listeners = []; this.event = callback => { this.listeners.push(callback); return { dispose: () => { this.listeners = this.listeners.filter(item => item !== callback); } }; }; } fire(value) { for (const listener of [...this.listeners]) listener(value); } }
  const svcContext = { exports: {}, common_1: { Emitter, Disposable: { create: dispose => ({ dispose }) } } };
  vm.runInNewContext(serviceSource.slice(serviceStart, serviceEnd), svcContext);
  const { installOn } = require('../../ynx-workbench/lib/test-profile-selection'); installOn(svcContext.exports.DefaultTestService.prototype, () => 'Pick profile');
  const runSource = readFileSync(require.resolve('@theia/test/lib/browser/view/test-run-widget'), 'utf8');
  const runStart = runSource.indexOf('class TestRunNode {'), runEnd = runSource.indexOf('exports.TestRunTree = TestRunTree;', runStart) + 'exports.TestRunTree = TestRunTree;'.length;
  const runContext = { exports: {}, tree_1: context.tree_1, core_1: context.core_1, test_service_1: { TestExecutionState: { Queued: 1 } } };
  vm.runInNewContext(runSource.slice(runStart, runEnd), runContext);
  require('../../ynx-workbench/lib/test-controller-lifecycle').installControllerLifecycle(runContext.exports.TestRunTree.prototype, { results: true });
  const service = new svcContext.exports.DefaultTestService(), discovery = new TestTree(), results = new runContext.exports.TestRunTree();
  discovery.testService = results.testService = service; discovery.root = {}; discovery.refresh = () => {}; results.refresh = () => {}; results.onDidUpdateEmitter = { fire() {} }; discovery.init(); results.init();
  const itemsChanged = new Emitter(), runsChanged = new Emitter(), stateChanged = new Emitter(), propertyChanged = new Emitter();
  const controller = { id: 'language/python', label: 'Python', tests: [], testRuns: [], onItemsChanged: itemsChanged.event, onRunsChanged: runsChanged.event };
  const item = { id: 'tests/sample.py', label: 'test_sample', tests: [], controller, canResolveChildren: false }; controller.tests.push(item);
  const states = new Map(); const run = { controller, items: [item], getTestState: test => states.get(test), onDidChangeTestState: stateChanged.event, onDidChangeProperty: propertyChanged.event };
  controller.testRunProfiles = [{ run(_name, selected) { assert.deepEqual(Array.from(selected), [item]); controller.testRuns.push(run); runsChanged.fire({ added: [run] }); } }];
  service.registerTestController(controller); const discovered = discovery.createTestNode(controller, {}, item); assert.equal(discovered.testItem, item);
  service.pickProfile = async profiles => profiles[0]; service.runTestsWithProfile([discovered.testItem]); await new Promise(resolve => setImmediate(resolve));
  states.set(item, { state: 3 }); stateChanged.fire([{ test: item, newState: { state: 3 } }]);
  const runs = await results.resolveChildren(results.ROOT), entries = await results.resolveChildren(runs[0]);
  assert.equal(runs.length, 1); assert.equal(entries.length, 1); assert.equal(entries[0].item, item); assert.equal(run.getTestState(item).state, 3);
});

test('a delayed test profile choice cannot run after its controller or profile is removed', async () => {
  const serviceSource = readFileSync(require.resolve('@theia/test/lib/browser/test-service'), 'utf8');
  const start = serviceSource.indexOf('let DefaultTestService = class DefaultTestService');
  const end = serviceSource.indexOf('exports.DefaultTestService = DefaultTestService;', start) + 'exports.DefaultTestService = DefaultTestService;'.length;
  class Emitter { constructor() { this.event = () => ({ dispose() {} }); } fire() {} }
  const serviceContext = { exports: {}, common_1: { Emitter } };
  vm.runInNewContext(serviceSource.slice(start, end), serviceContext);
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  const notices = []; selection.setNotification(() => notices.push('changed'));
  selection.installOn(serviceContext.exports.DefaultTestService.prototype, () => 'Pick profile');
  const service = new serviceContext.exports.DefaultTestService(); let resolveChoice, runs = 0;
  const profile = { run() { runs++; } }, controller = { id: 'python', testRunProfiles: [profile], tests: [] }, item = { controller }; controller.tests.push(item);
  service.controllers.set(controller.id, controller); service.pickProfile = () => new Promise(resolve => { resolveChoice = resolve; });
  service.runTestsWithProfile([item]); service.controllers.delete(controller.id); resolveChoice(profile); await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs, 0);
  service.controllers.set(controller.id, controller); service.runTestsWithProfile([item]); controller.testRunProfiles = []; resolveChoice(profile); await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs, 0); assert.deepEqual(notices, ['changed', 'changed']); selection.setNotification();
});

test('a removed test is not dispatched after the profile picker closes', async () => {
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } }
  selection.installOn(Service.prototype, () => 'Pick profile');
  const service = new Service(), notices = []; let resolveChoice, runs = 0;
  const profile = { run() { runs++; } }, controller = { testRunProfiles: [profile], tests: [] };
  const item = { id: 'original', controller, parent: undefined, tests: [] }; controller.tests.push(item); service.controllers.push(controller);
  selection.setNotification(() => notices.push('changed'));
  try {
    service.pickProfile = () => new Promise(resolve => { resolveChoice = resolve; });
    service.runTestsWithProfile([item]); controller.tests = []; resolveChoice(profile);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(runs, 0); assert.deepEqual(notices, ['changed']);
  } finally { selection.setNotification(); }
});
test('test identity changes during profile selection do not dispatch the replacement', async () => {
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } onControllersChanged() { return { dispose() {} }; } }
  class Main { $notifyDelta() {} withController() { return controller; } }
  selection.installOn(Service.prototype, () => 'Pick profile'); selection.installIdentityOn(Main.prototype);
  const first = '12345678-1234-4123-8123-123456789abc', second = 'abcdef12-1234-4123-8123-123456789abc';
  let choose, calls = 0; const notices = [], profile = { kind: 1, run() { calls++; } }, other = { kind: 1, run() {} };
  const controller = { tests: [], testRunProfiles: [profile, other], findItem: path => path[0] === 'test' ? item : undefined }, item = { id: 'test', controller, path: ['test'] }; controller.tests.push(item);
  const main = new Main(), service = new Service(); service.controllers.push(controller); service.pickProfile = () => new Promise(resolve => { choose = resolve; });
  selection.setNotification(reason => notices.push(reason));
  try {
    main.$notifyDelta('provider', [{ path: ['test'], value: { id: 'test', __ynxTestItemV1: first } }]);
    let pending = service.runTestForController(controller, 1, [item]);
    main.$notifyDelta('provider', [{ path: ['test'], value: { id: 'test', __ynxTestItemV1: second } }]); choose(profile); await pending;
    assert.equal(calls, 0); assert.deepEqual(notices, ['changed']);
    pending = service.runTestForController(controller, 1, [item]);
    main.$notifyDelta('provider', [{ path: ['test'], value: { id: 'test' } }]); choose(profile); await pending;
    assert.equal(calls, 0); assert.deepEqual(notices, ['changed', 'changed']);
  } finally { selection.setNotification(); }
});
test('an identity-capable provider cannot silently fall back when a test receipt is missing', async () => {
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } }
  class Main { $notifyDelta() {} withController() { return controller; } }
  selection.installOn(Service.prototype, () => 'Pick profile'); selection.installIdentityOn(Main.prototype);
  let calls = 0; const notices = [], profile = { kind: 1, run() { calls++; } }, controller = { tests: [], testRunProfiles: [profile], findItem: () => item }, item = { id: 'test', controller, path: ['test'] };
  controller.tests.push(item); const service = new Service(); service.controllers.push(controller); selection.setNotification(reason => notices.push(reason));
  try {
    new Main().$notifyDelta('provider', [{ type: 1, path: ['test'], __ynxTestProtocol: 1, value: { id: 'test' } }]);
    await service.runTestForController(controller, 1, [item]); assert.equal(calls, 0); assert.deepEqual(notices, ['changed']);
  } finally { selection.setNotification(); }
});
test('old test results cannot attach to a replacement while output remains visible', () => {
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  const old = '12345678-1234-4123-8123-123456789abc', current = 'abcdef12-1234-4123-8123-123456789abc';
  const item = {}, controller = { findItem: path => path[0] === 'test' ? item : undefined }, notices = [], seen = [];
  class Main { withController() { return controller; } $notifyDelta() {} $notifyTestStateChanged(_id, _run, states, output) { seen.push({ states, output }); } $notifyTestRunEnded() {} }
  selection.installIdentityOn(Main.prototype); const main = new Main(); selection.setNotification(reason => notices.push(reason));
  try {
    main.$notifyDelta('provider', [{ path: ['test'], value: { id: 'test', __ynxTestItemV1: current } }]);
    main.$notifyTestStateChanged('provider', 'run', [{ itemPath: ['test'], state: 3, __ynxTestItemV1: old }], [{ itemPath: ['test'], location: { uri: 'file:///old' }, output: 'original output', __ynxTestItemV1: old }]);
    assert.equal(seen[0].states.length, 0); assert.equal(seen[0].output[0].output, 'original output'); assert.equal(seen[0].output[0].itemPath, undefined); assert.equal(seen[0].output[0].location, undefined);
    assert.deepEqual(notices, ['result-stale']);
    main.$notifyTestStateChanged('provider', 'run', [{ itemPath: ['test'], state: 3, __ynxTestItemV1: current }, { itemPath: ['test'], state: 4 }], [{ itemPath: ['test'], output: 'current', __ynxTestItemV1: current }]);
    assert.equal(seen[1].states.length, 2); assert.deepEqual(seen[1].output[0].itemPath, ['test']); assert.deepEqual(notices, ['result-stale']);
    main.$notifyTestStateChanged('provider', 'run', [{ itemPath: ['test'], state: 3, __ynxTestItemV1: old }], []); assert.deepEqual(notices, ['result-stale']);
    main.$notifyTestRunEnded('provider', 'run'); main.$notifyTestStateChanged('provider', 'run', [{ itemPath: ['test'], state: 3, __ynxTestItemV1: old }], []);
    assert.deepEqual(notices, ['result-stale', 'result-stale']);
  } finally { selection.setNotification(); }
});
test('replacing a test item preserves old run results on the original frontend object', async () => {
  const source = readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/test-main'), 'utf8'), collections = require('@theia/test/lib/common/collections');
  const itemStart = source.indexOf('class TestItemCollection '), itemEnd = source.indexOf('exports.TestItemImpl = TestItemImpl;', itemStart) + 'exports.TestItemImpl = TestItemImpl;'.length;
  const context = { exports: {}, collections_1: collections, tree_delta_1: require('@theia/test/lib/common/tree-delta'), core_1: { URI: { fromComponents: value => value } } };
  vm.runInNewContext(source.slice(itemStart, itemEnd) + '\nthis.TestItemCollection = TestItemCollection; this.TestItemImpl = TestItemImpl;', context);
  const controllerStart = source.indexOf('class TestControllerImpl {'), controllerEnd = source.indexOf('class TestingMainImpl {', controllerStart);
  vm.runInNewContext(source.slice(controllerStart, controllerEnd) + '\nthis.Controller = TestControllerImpl;', context);
  const controller = new context.Controller({}, 'provider', 'Provider');
  const runStart = source.indexOf('class TestRunImpl {'), runEnd = source.indexOf('tslib_1.__decorate([', runStart);
  context.vscode_languageserver_protocol_1 = require('@theia/core/shared/vscode-languageserver-protocol');
  vm.runInNewContext(source.slice(runStart, runEnd) + '\nthis.Run = TestRunImpl;', context);
  class Main { withController() { return controller; } $notifyDelta(_id, deltas) { controller.applyDelta(deltas); } }
  require('../../ynx-workbench/lib/test-profile-selection').installIdentityOn(Main.prototype); const main = new Main();
  const old = '12345678-1234-4123-8123-123456789abc', replacement = 'abcdef12-1234-4123-8123-123456789abc';
  main.$notifyDelta('provider', [{ type: 1, path: ['test'], value: { id: 'test', label: 'old', children: [], __ynxTestItemV1: old } }]);
  const original = controller.findItem(['test']), run = new context.Run(controller, {}, 'run', 'original run');
  // The retained, unpatched Theia run still accepts the added receipt field.
  run.applyChanges([{ itemPath: ['test'], state: 3, __ynxTestItemV1: old }], []); assert.equal(run.getTestState(original).state, 3);
  main.$notifyDelta('provider', [{ type: 3, path: ['test'], value: { label: 'renamed' } }]); assert.equal(controller.findItem(['test']), original);
  main.$notifyDelta('provider', [{ type: 3, path: ['test'], value: { id: 'test', label: 'new', children: [], __ynxTestItemV1: replacement } }]);
  const current = controller.findItem(['test']); assert.notEqual(current, original); assert.equal(current.label, 'new');
  assert.equal(run.getTestState(original).state, 3); assert.equal(run.getTestState(current), undefined);
  const treeSource = readFileSync(require.resolve('@theia/test/lib/browser/view/test-run-widget'), 'utf8');
  const treeStart = treeSource.indexOf('class TestRunNode {'), treeEnd = treeSource.indexOf('exports.TestRunTree = TestRunTree;', treeStart) + 'exports.TestRunTree = TestRunTree;'.length;
  class DisposableCollection { constructor() { this.items = []; } push(value) { this.items.push(value); } dispose() { for (const value of this.items) value.dispose(); } }
  const treeContext = { exports: {}, tree_1: { TreeImpl: class {} }, core_1: { DisposableCollection }, test_service_1: { TestExecutionState: { Queued: 1 } } };
  vm.runInNewContext(treeSource.slice(treeStart, treeEnd), treeContext); const tree = new treeContext.exports.TestRunTree(); tree.addRun(run);
  const [runNode] = await tree.resolveChildren(tree.ROOT), [resultNode] = await tree.resolveChildren(runNode);
  assert.equal(resultNode.item, original); assert.notEqual(resultNode.item, current);
  main.$notifyDelta('provider', [{ type: 1, path: ['suite'], value: { id: 'suite', children: [{ id: 'child', label: 'old child', children: [], __ynxTestItemV1: old }], __ynxTestItemV1: old } }]);
  const suite = controller.findItem(['suite']), oldChild = controller.findItem(['suite', 'child']);
  main.$notifyDelta('provider', [{ type: 0, path: ['suite'], childDeltas: [{ type: 3, path: ['child'], value: { id: 'child', label: 'new child', children: [], __ynxTestItemV1: replacement } }] }]);
  assert.equal(controller.findItem(['suite']), suite); assert.notEqual(controller.findItem(['suite', 'child']), oldChild);
  assert.equal(controller.findItem(['suite', 'child']).label, 'new child');
});

test('profile selection snapshots selected tests and checks nested identity on both entry points', async () => {
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } onControllersChanged() { return { dispose() {} }; } }
  selection.installOn(Service.prototype, () => 'Pick profile');
  const service = new Service(), calls = [], notices = []; let choose;
  const first = { kind: 1, run(_name, items) { calls.push(items); } }, second = { kind: 1, run() {} };
  const controller = { testRunProfiles: [first, second], tests: [] }, parent = { controller, tests: [] }, item = { controller, parent, tests: [] };
  parent.tests.push(item); controller.tests.push(parent); service.controllers.push(controller);
  service.pickProfile = () => new Promise(resolve => { choose = resolve; }); selection.setNotification(() => notices.push('changed'));
  try {
    const items = [item], pending = service.runTestForController(controller, 1, items);
    items.push(parent); choose(first); await pending; assert.deepEqual(calls[0], [item]);
    service.runTestsWithProfile([item]); parent.tests = [{ controller, parent, tests: [] }]; choose(first);
    await new Promise(resolve => setImmediate(resolve)); assert.equal(calls.length, 1); assert.equal(notices.length, 1);
    parent.tests = [item]; const removed = service.runTestForController(controller, 1, [item]); controller.tests = []; choose(first); await removed;
    assert.equal(calls.length, 1); assert.equal(notices.length, 2);
    controller.tests = [parent]; service.runTestsWithProfile([item]); choose(first); await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls[1], [item]);
    parent.parent = item; item.tests = [parent]; const cycle = service.runTestForController(controller, 1, [item]); choose(first); await cycle;
    assert.equal(calls.length, 2); assert.equal(notices.length, 3);
  } finally { selection.setNotification(); }
});

test('running a large test suite checks the shared test collection once', async () => {
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } }
  selection.installOn(Service.prototype, () => 'Pick profile');
  const service = new Service(), items = []; let reads = 0, received;
  const profile = { kind: 1, run(_name, selected) { received = selected; } };
  const controller = { testRunProfiles: [profile], get tests() { reads++; return items; } };
  for (let i = 0; i < 1000; i++) items.push({ id: String(i), controller, tests: [] });
  service.controllers.push(controller); await service.runTestForController(controller, 1, items);
  assert.equal(received.length, items.length); assert.ok(reads <= 3, `shared collection read ${reads} times`);
});

test('cancelling a profile picker stays silent and notification failures do not dispatch', async () => {
  const selection = require('../../ynx-workbench/lib/test-profile-selection');
  class Service { constructor() { this.testRunCounter = 0; this.controllers = []; } getControllers() { return this.controllers; } }
  selection.installOn(Service.prototype, () => 'Pick profile');
  const service = new Service(), profile = { run() { assert.fail('stale selection dispatched'); } }, controller = { testRunProfiles: [profile], tests: [] }, item = { controller }; controller.tests.push(item);
  let notices = 0; selection.setNotification(() => { notices++; return Promise.reject(Error('notification unavailable')); });
  try {
    service.controllers = [controller]; service.pickProfile = async () => undefined;
    service.runTestsWithProfile([item]); await new Promise(resolve => setImmediate(resolve)); assert.equal(notices, 0);
    service.pickProfile = async () => profile; service.controllers = [];
    service.runTestsWithProfile([item]); await new Promise(resolve => setImmediate(resolve)); assert.equal(notices, 1);
  } finally { selection.setNotification(); }
});

test('running a test with no available profile reports the missing configuration',async()=>{
  const selection=require('../../ynx-workbench/lib/test-profile-selection'),notices=[];
  const source=readFileSync(require.resolve('@theia/test/lib/browser/test-service'),'utf8'),start=source.indexOf('let DefaultTestService = class DefaultTestService'),end=source.indexOf('exports.DefaultTestService = DefaultTestService;',start)+'exports.DefaultTestService = DefaultTestService;'.length;
  const actual={exports:{},common_1:require('@theia/core/lib/common')};vm.runInNewContext(source.slice(start,end),actual);const Service=actual.exports.DefaultTestService;
  selection.installOn(Service.prototype,()=> 'Pick profile');selection.setNotification(reason=>notices.push(reason));
  const service=new Service(),controller={id:'python',tests:[],testRunProfiles:[]},item={controller};controller.tests.push(item);service.controllers.set(controller.id,controller);let picks=0;service.pickProfile=async()=>{picks++;};
  try{await service.runTestForController(controller,1,[item]);service.runTestsWithProfile([item]);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(notices,['no-profile','no-profile']);assert.equal(picks,0);}
  finally{selection.setNotification();}
});

test('normal test run does not dispatch after its provider or profile changes during selection', async () => {
  const serviceSource = readFileSync(require.resolve('@theia/test/lib/browser/test-service'), 'utf8');
  const start = serviceSource.indexOf('let DefaultTestService = class DefaultTestService');
  const end = serviceSource.indexOf('exports.DefaultTestService = DefaultTestService;', start) + 'exports.DefaultTestService = DefaultTestService;'.length;
  class Emitter { constructor() { this.listeners = []; this.event = cb => { this.listeners.push(cb); return { dispose: () => { this.listeners = this.listeners.filter(item => item !== cb); } }; }; } fire(value) { for (const cb of [...this.listeners]) cb(value); } }
  const serviceContext = { exports: {}, common_1: { Emitter, nls: { localizeByDefault: value => value } }, collections_1: require('@theia/test/lib/common/collections') };
  vm.runInNewContext(serviceSource.slice(start, end), serviceContext);
  const selection = require('../../ynx-workbench/lib/test-profile-selection'), notices = [];
  selection.installOn(serviceContext.exports.DefaultTestService.prototype, () => 'Pick profile'); selection.setNotification(() => notices.push('changed'));
  try {
    const service = new serviceContext.exports.DefaultTestService(); let choose, runs = 0;
    const first = { kind: 1, run() { runs++; } }, second = { kind: 1, run() { runs++; } };
    const controller = { id: 'python', testRunProfiles: [first, second], tests: [] }, item = { controller }; controller.tests.push(item);
    service.controllers.set(controller.id, controller); service.pickProfile = () => new Promise(resolve => { choose = resolve; });
    let pending = service.runTestForController(controller, 1, [item]);
    service.controllers.delete(controller.id); service.onControllersChangedEmitter.fire({ removed: [controller.id] });
    service.controllers.set(controller.id, controller); service.onControllersChangedEmitter.fire({ added: [controller] }); choose(first); await pending;
    assert.equal(runs, 0); assert.equal(notices.length, 1);
    pending = service.runTestForController(controller, 1, [item]); controller.testRunProfiles = [second]; choose(first); await pending;
    assert.equal(runs, 0); assert.equal(notices.length, 2);
    await service.runTestForController(controller, 1, [item]); assert.equal(runs, 1);
    controller.testRunProfiles = [first, second];
    service.runTests(1, [item]); service.controllers.delete(controller.id); service.onControllersChangedEmitter.fire({ removed: [controller.id] }); choose(first);
    await new Promise(resolve => setImmediate(resolve)); assert.equal(runs, 1); assert.equal(notices.length, 3);
    service.controllers.set(controller.id, controller); service.runTestsWithProfile([item]);
    service.controllers.delete(controller.id); service.onControllersChangedEmitter.fire({ removed: [controller.id] }); service.controllers.set(controller.id, controller);
    choose(first); await new Promise(resolve => setImmediate(resolve)); assert.equal(runs, 1); assert.equal(notices.length, 4);
    assert.equal(service.onControllersChangedEmitter.listeners.length, 0);
  } finally { selection.setNotification(); }
});
