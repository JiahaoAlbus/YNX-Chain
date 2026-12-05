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

test('removing and replacing a controller detaches only its original results listener', () => {
  const runSource = readFileSync(require.resolve('@theia/test/lib/browser/view/test-run-widget'), 'utf8');
  const begin = runSource.indexOf('class TestRunNode {'), end = runSource.indexOf('exports.TestRunTree = TestRunTree;', begin) + 'exports.TestRunTree = TestRunTree;'.length;
  const runContext = { exports: {}, tree_1: context.tree_1, core_1: context.core_1, test_service_1: { TestExecutionState: { Queued: 1 } } };
  vm.runInNewContext(runSource.slice(begin, end), runContext);
  const { installControllerLifecycle } = require('../../ynx-workbench/lib/test-controller-lifecycle');
  const Tree = runContext.exports.TestRunTree; installControllerLifecycle(Tree.prototype, { results: true });
  function source(id) { let callback; return { id, testRuns: [], onRunsChanged(fn) { callback = fn; return { dispose() { callback = undefined; } }; }, fire(delta) { callback?.(delta); }, get listening() { return !!callback; } }; }
  function run(controller) { return { controller, items: [], onDidChangeTestState() { return { dispose() {} }; }, onDidChangeProperty() { return { dispose() {} }; } }; }
  const tree = new Tree(), old = source('python'), fresh = source('python'); let changed;
  tree.testService = { getControllers: () => [old], onControllersChanged(fn) { changed = fn; } }; tree.refresh = () => {}; tree.init();
  const historical = run(old); old.fire({ added: [historical] }); assert.equal(tree.runs.has(historical), true);
  changed({ removed: [old], added: [fresh] }); assert.equal(old.listening, false); assert.equal(fresh.listening, true);
  changed({ removed: [old] }); assert.equal(fresh.listening, true);
  const replacement = run(fresh); fresh.fire({ added: [replacement] });
  assert.equal(tree.runs.has(historical), true); assert.equal(tree.runs.has(replacement), true);
});
