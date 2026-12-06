import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const require = createRequire(new URL('../package.json', import.meta.url));
const source = readFileSync(require.resolve('@theia/test/lib/browser/view/test-result-widget'), 'utf8');
const start = source.indexOf('    init() {'), end = source.indexOf('    onAfterAttach(', start);
const isFailure = state => !!state && (state.state === 4 || state.state === 6) && Array.isArray(state.messages);
const init = vm.runInNewContext('({' + source.slice(start, end) + '}).init', { core_1: { Disposable: { create: dispose => ({ dispose }) } }, test_service_1: { TestFailure: { is: isFailure } } });
class Widget { constructor(model) { this.uiModel = model; this.toDispose = { pushAll() {}, push() {} }; this.toDisposeOnRender = { dispose() {} }; this.input = []; } setInput(value) { this.input = value; } }
Widget.prototype.init = init;
require('../ynx-workbench/lib/test-result-selection').installOn(Widget.prototype, isFailure);
const listeners = []; const model = { selectedTestState: undefined, onDidChangeSelectedTestState(listener) { listeners.push(listener); return { dispose() {} }; } };
test('passing or clearing selection removes the previous test failure message', () => {
  const widget = new Widget(model); widget.init();
  const emit = state => { model.selectedTestState = state; for (const listener of listeners) listener(state); };
  emit({ state: 4, messages: [{ message: 'failure A' }] }); assert.equal(widget.input[0].message, 'failure A');
  emit({ state: 3 }); assert.deepEqual(Array.from(widget.input), []);
  emit({ state: 4, messages: [{ message: 'failure B' }] }); assert.equal(widget.input[0].message, 'failure B');
  emit(undefined); assert.deepEqual(Array.from(widget.input), []);
});

test('selecting a run, controller or unrun test clears stale failure state', () => {
  const { installSelectionOn } = require('../ynx-workbench/lib/test-result-selection');
  class SelectionWidget { init() {} }
  installSelectionOn(SelectionWidget.prototype);
  let listener, activeRun; const controller = {};
  const model = { selectedNodes: [], onSelectionChanged(fn) { listener = fn; return { dispose() {} }; } };
  const uiModel = { selectedTestState: undefined, getActiveTestRun() { return activeRun; } };
  const widget = new SelectionWidget(); Object.assign(widget, { model, uiModel, toDispose: { push() {} } }); widget.init();
  const select = node => { uiModel.selectedTestState = { state: 4 }; model.selectedNodes = node ? [node] : []; listener(); return uiModel.selectedTestState; };
  assert.equal(select({ controller, testItem: {} }), undefined);
  assert.equal(select({ controller }), undefined);
  assert.equal(select({ run: {} }), undefined);
  activeRun = {}; assert.equal(select({ controller, testItem: {} }).state, 4);
  assert.equal(select({ item: {}, parent: { run: {} } }).state, 4);
  assert.equal(select(undefined).state, 4);
});

test('selected test tree follows its active run without taking another view selection',()=>{
 const {installTreeSelectionRefresh}=require('../ynx-workbench/lib/test-result-selection');class Emitter{constructor(){this.listeners=new Set();this.event=fn=>{this.listeners.add(fn);return{dispose:()=>this.listeners.delete(fn)};};}fire(value){for(const fn of [...this.listeners])fn(value);}}
 const text=readFileSync(require.resolve('@theia/test/lib/browser/view/test-tree-widget'),'utf8'),start=text.indexOf('    init() {',text.indexOf('let TestTreeWidget = class')),end=text.indexOf('    renderTree(model) {',start),init=text.slice(start,end);
 const Event={map:(event,map)=>fn=>event(value=>fn(map(value)))},Tree=vm.runInNewContext(`(class extends Base { ${init} })`,{Base:class{init(){}},ROOT_ID:'root',TestItemNode:{is:node=>!!node?.testItem},core_1:{Event}});installTreeSelectionRefresh(Tree.prototype,Event);
 const selection=new Emitter(),activeRun=new Emitter(),activeState=new Emitter(),item={},controller={},firstOutput=new Emitter(),secondOutput=new Emitter();let currentRun,firstState={state:2},secondState={state:2};
 const first={controller,getTestState:()=>firstState,getOutput:()=>['first'],onDidChangeTestOutput:firstOutput.event},second={controller,getTestState:()=>secondState,getOutput:()=>['second'],onDidChangeTestOutput:secondOutput.event},ui={onDidChangeActiveTestRun:activeRun.event,onDidChangeActiveTestState:activeState.event,getActiveTestRun:()=>currentRun},node={controller,testItem:item};
 const tree=Object.assign(new Tree(),{addClass(){},update(){},toDispose:{push(){}},model:{selectedNodes:[node],onSelectionChanged:selection.event},uiModel:ui});ui.selectedTestState={state:4};ui.selectedOutputSource={output:['stale']};tree.init();selection.fire();assert.equal(ui.selectedTestState,undefined);assert.equal(ui.selectedOutputSource,undefined);
 currentRun=first;activeRun.fire({controller,activeRun:first});assert.equal(ui.selectedTestState,firstState);const firstSource=ui.selectedOutputSource;
 firstState={state:4,messages:[{message:'failed'}]};activeState.fire({controller,testRun:first,statedDelta:[{test:item,newState:firstState}]});assert.equal(ui.selectedTestState,firstState);
 currentRun=second;activeRun.fire({controller,activeRun:second});assert.equal(ui.selectedTestState,secondState);assert.notEqual(ui.selectedOutputSource,firstSource);assert.deepEqual(ui.selectedOutputSource.output,['second']);
 const activeSource=ui.selectedOutputSource,received=[];activeSource.onDidAddTestOutput(values=>received.push(...values));secondOutput.fire([[item,'owned'],[{},'other']]);assert.deepEqual(received,['owned']);
 const foreignState={state:4,messages:[]};ui.selectedTestState=foreignState;activeState.fire({controller,testRun:second,statedDelta:[{test:item,newState:{state:3}}]});assert.equal(ui.selectedTestState,foreignState);ui.selectedTestState=secondState;
 const otherView={output:['other view']};ui.selectedOutputSource=otherView;secondState={state:3};activeState.fire({controller,testRun:second,statedDelta:[{test:item,newState:secondState}]});assert.notEqual(ui.selectedTestState,secondState);assert.equal(ui.selectedOutputSource,otherView);
 ui.selectedOutputSource=activeSource;currentRun=undefined;activeRun.fire({controller,activeRun:undefined});assert.equal(ui.selectedTestState,undefined);assert.equal(ui.selectedOutputSource,undefined);
});
