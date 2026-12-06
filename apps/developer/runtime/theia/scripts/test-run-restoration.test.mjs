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
 const tree = new Tree(),controllers=[]; tree.refreshes = []; let changed; tree.testService = { getControllers: () => controllers, onControllersChanged(fn) { changed = fn; } }; tree.init();
 const existing = controller('python'); controllers.push(existing.value);changed({ added: [existing.value] }); assert.equal(tree.runs.has(existing.run), true); assert.ok(tree.refreshes.includes(tree.ROOT));
});
test('a late old-provider registration cannot replace the current result listener',()=>{
 const tree=new Tree(),old=controller('python'),current=controller('python'),controllers=[],oldListeners=new Set(),currentListeners=new Set();let changed;
 old.value.onRunsChanged=fn=>{oldListeners.add(fn);return{dispose:()=>oldListeners.delete(fn)};};current.value.onRunsChanged=fn=>{currentListeners.add(fn);return{dispose:()=>currentListeners.delete(fn)};};
 tree.refreshes=[];tree.testService={getControllers:()=>controllers,onControllersChanged:fn=>{changed=fn;}};tree.init();
 controllers.push(current.value);changed({added:[current.value]});changed({added:[old.value]});
 assert.equal(currentListeners.size,1);assert.equal(oldListeners.size,0);assert.equal(tree.runs.has(current.run),true);assert.equal(tree.runs.has(old.run),false);
});
test('disposing a results tree retires provider and run listeners without deleting history',()=>{
 const {Emitter}=require('@theia/core/lib/common/event'),{DisposableCollection}=require('@theia/core/lib/common/disposable'),changes=new Emitter(),states=new Emitter(),properties=new Emitter();
 const original=controller('python');original.value.onRunsChanged=changes.event;original.run.onDidChangeTestState=states.event;original.run.onDidChangeProperty=properties.event;
 const tree=new Tree(),serviceEvents=new Emitter(),controllers=[original.value];tree.toDispose=new DisposableCollection();tree.refreshes=[];tree.testService={getControllers:()=>controllers,onControllersChanged:serviceEvents.event};tree.init();
 assert.equal(tree.runs.has(original.run),true);tree.toDispose.dispose();
 const late=controller('new');controllers.push(late.value);serviceEvents.fire({added:[late.value]});changes.fire({added:[late.run]});
 assert.equal(tree.runs.has(late.run),false);assert.deepEqual(original.value.testRuns,[original.run]);assert.equal(tree.controllerListeners.size,0);assert.equal(tree.runs.size,0);
});
test('real Theia test service restores results when a disposed results tree reopens',async()=>{
 await import('./python-terminal-test-fixture.mjs');
 const {TestRunTree}=require('@theia/test/lib/browser/view/test-run-widget'),{DefaultTestService}=require('@theia/test/lib/browser/test-service'),{Emitter}=require('@theia/core/lib/common/event');
 require('../ynx-workbench/lib/test-controller-lifecycle').installControllerLifecycle(TestRunTree.prototype,{results:true});require('../ynx-workbench/lib/test-run-restoration').installOn(TestRunTree.prototype);
 const service=new DefaultTestService(),changes=new Emitter(),states=new Emitter(),properties=new Emitter(),item={id:'test'},controller={id:'python',testRuns:[],onRunsChanged:changes.event};
 const run={controller,items:[item],getTestState:()=>({state:3}),onDidChangeTestState:states.event,onDidChangeProperty:properties.event};controller.testRuns.push(run);
 const registration=service.registerTestController(controller),first=new TestRunTree();first.logger={debug(){},error(){}};first.testService=service;first.init();
 try{await new Promise(resolve=>setImmediate(resolve));assert.equal(first.runs.has(run),true);first.dispose();assert.equal(first.runs.size,0);assert.equal(controller.testRuns[0],run);
  const second=new TestRunTree();second.logger={debug(){},error(){}};second.testService=service;second.init();try{const nodes=await second.resolveChildren(second.ROOT);assert.equal(nodes.length,1);assert.equal(nodes[0].run,run);assert.equal((await second.resolveChildren(nodes[0]))[0].item,item);
   const next={...run};controller.testRuns.push(next);changes.fire({added:[next]});await new Promise(resolve=>setImmediate(resolve));assert.equal(second.runs.has(next),true);assert.equal(first.runs.size,0);
  }finally{second.dispose();}
 }finally{registration.dispose();changes.dispose();states.dispose();properties.dispose();}
});
test('reconnecting the same provider keeps its existing run and single result listener',async()=>{
 const tree=new Tree(),existing=controller('python'),states=new Set(),properties=new Set(),changes=new Set(),controllers=[];let changed;
 existing.value.onRunsChanged=fn=>{changes.add(fn);return{dispose:()=>changes.delete(fn)};};
 existing.run.onDidChangeTestState=fn=>{states.add(fn);return{dispose:()=>states.delete(fn)};};
 existing.run.onDidChangeProperty=fn=>{properties.add(fn);return{dispose:()=>properties.delete(fn)};};
 tree.refreshes=[];tree.testService={getControllers:()=>controllers,onControllersChanged:fn=>{changed=fn;}};tree.init();
 controllers.push(existing.value);changed({added:[existing.value]});const original=tree.runs.get(existing.run).node;
 controllers.length=0;changed({removed:[existing.value.id]});controllers.push(existing.value);changed({added:[existing.value]});
 assert.equal(tree.runs.get(existing.run).node,original);assert.equal(states.size,1);assert.equal(properties.size,1);
 assert.equal(changes.size,1);existing.value.testRuns=[];for(const notify of changes)notify({removed:[existing.run]});
 assert.equal(tree.runs.has(existing.run),false);assert.equal(states.size,0);assert.equal(properties.size,0);
});

test('queued-only restored runs expand when their first result arrives', async () => {
 const existing = controller('python'), tree = new Tree(); let changed;
 existing.run.getTestState = () => ({ state: 1 }); existing.run.onDidChangeTestState = callback => { changed = callback; return { dispose() {} }; };
 tree.refreshes = []; tree.onDidUpdateEmitter = { fire() {} }; tree.testService = { getControllers: () => [existing.value], onControllersChanged() {} }; tree.init();
 const [node] = await tree.initial; assert.equal(node.expanded, undefined); assert.equal((await tree.resolveChildren(node)).length, 0);
 changed([{ test: existing.item, newState: { state: 3 } }]); assert.equal(node.expanded, true);
 assert.equal((await tree.resolveChildren(node))[0].item, existing.item); assert.ok(tree.refreshes.includes(node));
});
