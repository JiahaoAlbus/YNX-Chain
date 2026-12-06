import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(new URL('../package.json', import.meta.url));
const source = readFileSync(require.resolve('@theia/test/lib/browser/view/test-output-ui-model'), 'utf8');
const begin = source.indexOf('let TestOutputUIModel = class TestOutputUIModel'), end = source.indexOf('exports.TestOutputUIModel = TestOutputUIModel;', begin) + 'exports.TestOutputUIModel = TestOutputUIModel;'.length;
class Emitter { constructor() { this.listeners = new Set(); this.event = cb => { this.listeners.add(cb); return { dispose: () => this.listeners.delete(cb) }; }; } fire(value) { for (const cb of [...this.listeners]) cb(value); } }
const ctx = { exports: {}, core_1: { Emitter }, test_service_1: { TestFailure: { is: value => !!value && (value.state === 4 || value.state === 6) && Array.isArray(value.messages) } } };
vm.runInNewContext(source.slice(begin, end), ctx); const Model = ctx.exports.TestOutputUIModel;
require('../ynx-workbench/lib/test-active-run').installOn(Model.prototype, ctx.test_service_1.TestFailure.is);
function fixture(existing = false) {
 const changes = new Emitter(), states = new Emitter(); const controller = { id: 'python', testRuns: [], onRunsChanged: changes.event };
 const run = { controller, onDidChangeTestState: states.event }; if (existing) controller.testRuns.push(run);
 const model = new Model(); model.testService = { getControllers: () => [controller], onControllersChanged() {} }; model.init();
 return { model, controller, run, changes, states };
}
test('existing test run is restored when its provider is attached', () => {
 const f = fixture(true); assert.equal(f.model.getActiveTestRun(f.controller), f.run); assert.equal(f.states.listeners.size, 1);
});
test('reselecting the same active run does not replace listeners or emit duplicate changes', () => {
 const f = fixture(); let changes = 0; f.model.onDidChangeActiveTestRun(() => changes++);
 f.model.setActiveTestRun(f.run); f.model.setActiveTestRun(f.run);
 assert.equal(changes, 1); assert.equal(f.states.listeners.size, 1);
});
test('removing a provider retires its active run listener and reports the change', () => {
 const f = fixture(); const changes = []; f.model.onDidChangeActiveTestRun(value => changes.push(value));
 f.model.setActiveTestRun(f.run); f.model.removeController('python');
 assert.equal(f.states.listeners.size, 0); assert.equal(f.model.getActiveTestRun(f.controller), undefined);
 assert.equal(changes.length, 2); assert.equal(changes[1].activeRun, undefined);
});

test('selected failure publishes and clears its result context', () => {
 const f = fixture(), seen = []; f.model.testContextKeys = { contextValue: { set(value) { seen.push(value); }, reset() { seen.push('reset'); } } };
 f.model.selectedTestState = { state: 4, messages: [{ message: 'failed', contextValue: 'pythonFailure' }] };
 assert.equal(seen.at(-1), 'pythonFailure');
 f.model.selectedTestState = { state: 3 }; assert.equal(seen.at(-1), 'reset');
});

test('replacing a run ignores old progress while current progress remains visible', () => {
 const f = fixture(), nextStates = new Emitter(), next = { controller: f.controller, onDidChangeTestState: nextStates.event }, seen = [];
 f.model.onDidChangeActiveTestState(value => seen.push(value));
 f.model.setActiveTestRun(f.run); f.model.setActiveTestRun(next);
 f.states.fire(['old']); nextStates.fire(['new']); assert.equal(seen.length, 1); assert.equal(seen[0].testRun, next);
 f.model.removeController(f.controller.id); nextStates.fire(['late']); assert.equal(seen.length, 1);
});

test('failure without a context-bearing message resets rather than leaking an old context', () => {
 const f = fixture(), seen = []; f.model.testContextKeys = { contextValue: { set(value) { seen.push(value); }, reset() { seen.push('reset'); } } };
 f.model.selectedTestState = { state: 4, messages: [] }; assert.deepEqual(seen, ['reset']);
});
test('an old registration cannot remove a replacement test provider',()=>{
 const text=readFileSync(require.resolve('@theia/test/lib/browser/test-service'),'utf8'),start=text.indexOf('let DefaultTestService = class DefaultTestService'),end=text.indexOf('exports.DefaultTestService = DefaultTestService;',start)+'exports.DefaultTestService = DefaultTestService;'.length;
 const context={exports:{},common_1:{Emitter,Disposable:{create:dispose=>({dispose})}}};vm.runInNewContext(text.slice(start,end),context);require('../ynx-workbench/lib/test-controller-lifecycle').installControllerRegistration(context.exports.DefaultTestService.prototype);const service=new context.exports.DefaultTestService(),model=new Model();model.testService=service;model.init();
 const make=()=>{const changes=new Emitter(),states=new Emitter(),controller={id:'python',testRuns:[],onRunsChanged:changes.event},run={controller,onDidChangeTestState:states.event};controller.testRuns.push(run);return{controller,run,states};};
 const old=make(),registration=service.registerTestController(old.controller);registration.dispose();const next=make(),nextRegistration=service.registerTestController(next.controller);
 registration.dispose();assert.deepEqual(Array.from(service.getControllers()),[next.controller]);assert.equal(model.getActiveTestRun(next.controller),next.run);assert.equal(next.states.listeners.size,1);nextRegistration.dispose();
});
test('a provider replaced during its removal event retains its active run',()=>{
 const text=readFileSync(require.resolve('@theia/test/lib/browser/test-service'),'utf8'),start=text.indexOf('let DefaultTestService = class DefaultTestService'),end=text.indexOf('exports.DefaultTestService = DefaultTestService;',start)+'exports.DefaultTestService = DefaultTestService;'.length;
 const common=require('@theia/core/lib/common'),context={exports:{},common_1:common};vm.runInNewContext(text.slice(start,end),context);
 require('../ynx-workbench/lib/test-controller-lifecycle').installControllerRegistration(context.exports.DefaultTestService.prototype);
 const service=new context.exports.DefaultTestService();
 const make=()=>{const changes=new Emitter(),states=new Emitter(),controller={id:'python',testRuns:[],onRunsChanged:changes.event},run={controller,onDidChangeTestState:states.event};controller.testRuns.push(run);return{controller,run,states};};
 const old=make(),next=make();let nextRegistration;
 const listener=service.onControllersChanged(delta=>{if(delta.removed?.includes('python'))nextRegistration=service.registerTestController(next.controller);});
 const model=new Model();model.testService=service;model.init();const registration=service.registerTestController(old.controller);
 registration.dispose();
 assert.equal(model.getActiveTestRun(next.controller),next.run);assert.equal(next.states.listeners.size,1);
 listener.dispose();nextRegistration.dispose();
});
