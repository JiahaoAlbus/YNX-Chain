import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(new URL('../package.json', import.meta.url));
const source = readFileSync(require.resolve('@theia/test/lib/browser/view/test-run-widget'), 'utf8');
const begin = source.indexOf('class TestRunNode {'), end = source.indexOf('exports.TestRunTree = TestRunTree;', begin) + 'exports.TestRunTree = TestRunTree;'.length;
class BaseTree { set root(value) { this._root = value; this.initial = this.resolveChildren(value); } get root() { return this._root; } refresh(value) { this.refreshes.push(value); } }
class DisposableCollection { constructor() { this.items = []; } push(value) { this.items.push(value); } dispose() { for (const item of this.items) item.dispose(); } }
const context = { exports: {}, tree_1: { TreeImpl: BaseTree }, core_1: { DisposableCollection }, test_service_1: { TestExecutionState: { Queued: 1 } } };
vm.runInNewContext(source.slice(begin, end), context); const Tree = context.exports.TestRunTree;
require('../ynx-workbench/lib/test-controller-lifecycle').installControllerLifecycle(Tree.prototype, { results: true });
require('../ynx-workbench/lib/test-run-restoration').installOn(Tree.prototype);
function controller(id) {
 const listeners = []; const value = { id, testRuns: [], onRunsChanged(fn) { listeners.push(fn); return { dispose() {} }; } };
 const item = { id: 'test_pass' }, run = { controller: value, items: [item], getTestState: () => ({ state: 3 }), onDidChangeTestState: () => ({ dispose() {} }), onDidChangeProperty: () => ({ dispose() {} }) };
 value.testRuns.push(run); return { value, run, item };
}
test('existing results appear and expand when the results tree starts', async () => {
 const existing = controller('python'), tree = new Tree(); tree.refreshes = []; tree.testService = { getControllers: () => [existing.value], onControllersChanged() {} }; tree.init();
 const initial = await tree.initial; assert.equal(initial.length, 1); assert.equal(initial[0].run, existing.run); assert.equal(initial[0].expanded, true);
 const children = await tree.resolveChildren(initial[0]); assert.equal(children.length, 1); assert.equal(children[0].item, existing.item);
});
test('a newly attached controller with existing results refreshes the root', () => {
 const tree = new Tree(); tree.refreshes = []; let changed; tree.testService = { getControllers: () => [], onControllersChanged(fn) { changed = fn; } }; tree.init();
 const existing = controller('python'); changed({ added: [existing.value] }); assert.equal(tree.runs.has(existing.run), true); assert.ok(tree.refreshes.includes(tree.ROOT));
});

test('queued-only restored runs expand when their first result arrives', async () => {
 const existing = controller('python'), tree = new Tree(); let changed;
 existing.run.getTestState = () => ({ state: 1 }); existing.run.onDidChangeTestState = callback => { changed = callback; return { dispose() {} }; };
 tree.refreshes = []; tree.onDidUpdateEmitter = { fire() {} }; tree.testService = { getControllers: () => [existing.value], onControllersChanged() {} }; tree.init();
 const [node] = await tree.initial; assert.equal(node.expanded, undefined); assert.equal((await tree.resolveChildren(node)).length, 0);
 changed([{ test: existing.item, newState: { state: 3 } }]); assert.equal(node.expanded, true);
 assert.equal((await tree.resolveChildren(node))[0].item, existing.item); assert.ok(tree.refreshes.includes(node));
});
