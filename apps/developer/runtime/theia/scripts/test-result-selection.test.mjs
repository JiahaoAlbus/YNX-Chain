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

test('actual Theia run updates the selected test tree and streams only its output',()=>{
 const core=require('@theia/core/lib/common/event'),{installOn:installActive}=require('../ynx-workbench/lib/test-active-run'),{installTreeSelectionRefresh}=require('../ynx-workbench/lib/test-result-selection');
 const runSource=readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/test-main'),'utf8'),runStart=runSource.indexOf('class TestRunImpl {'),runEnd=runSource.indexOf('\ntslib_1.__decorate([',runStart),Run=vm.runInNewContext(`(${runSource.slice(runStart,runEnd)})`,{vscode_languageserver_protocol_1:{Emitter:core.Emitter},test_types_1:{TestExecutionState:{Running:2}},convertLocation:()=>undefined});
 const uiSource=readFileSync(require.resolve('@theia/test/lib/browser/view/test-output-ui-model'),'utf8'),uiStart=uiSource.indexOf('let TestOutputUIModel = class TestOutputUIModel'),uiEnd=uiSource.indexOf('exports.TestOutputUIModel = TestOutputUIModel;',uiStart)+'exports.TestOutputUIModel = TestOutputUIModel;'.length,uiContext={exports:{},core_1:{Emitter:core.Emitter},test_service_1:{TestFailure:{is:isFailure}}};vm.runInNewContext(uiSource.slice(uiStart,uiEnd),uiContext);const UI=uiContext.exports.TestOutputUIModel;installActive(UI.prototype,isFailure);
 const text=readFileSync(require.resolve('@theia/test/lib/browser/view/test-tree-widget'),'utf8'),start=text.indexOf('    init() {',text.indexOf('let TestTreeWidget = class')),end=text.indexOf('    renderTree(model) {',start),Tree=vm.runInNewContext(`(class extends Base { ${text.slice(start,end)} })`,{Base:class{init(){}},ROOT_ID:'root',TestItemNode:{is:node=>!!node?.testItem},core_1:{Event:core.Event}});installTreeSelectionRefresh(Tree.prototype,core.Event);
 const changes=new core.Emitter(),selection=new core.Emitter(),item={id:'chosen'},other={id:'other'},controller={id:'real-controller',testRuns:[],onRunsChanged:changes.event,findItem:path=>path[0]==='chosen'?item:other},ui=new UI();ui.testContextKeys={contextValue:{set(){},reset(){}}};ui.testService={getControllers:()=>[controller],onControllersChanged:()=>({dispose(){}})};ui.init();
 const tree=Object.assign(new Tree(),{addClass(){},update(){},toDispose:{push(){}},model:{selectedNodes:[{controller,testItem:item}],onSelectionChanged:selection.event},uiModel:ui}),resultWidget=new Widget(ui);resultWidget.init();tree.init();selection.fire();const run=new Run(controller,{},'original','first');controller.testRuns.push(run);changes.fire({added:[run]});
 const received=[];ui.selectedOutputSource.onDidAddTestOutput(values=>received.push(...values.map(value=>value.output)));run.applyChanges([{itemPath:['chosen'],state:4,messages:[{message:'actual failure'}]}],[{itemPath:['chosen'],output:'chosen output'},{itemPath:['other'],output:'other output'}]);assert.equal(ui.selectedTestState.state,4);assert.equal(ui.selectedTestState.messages[0].message,'actual failure');assert.equal(resultWidget.input[0].message,'actual failure');assert.deepEqual(received,['chosen output']);assert.deepEqual(Array.from(ui.selectedOutputSource.output,value=>value.output),['chosen output']);
 const outputSource=readFileSync(require.resolve('@theia/test/lib/browser/view/test-output-widget'),'utf8'),outputStart=outputSource.indexOf('    setInput(selectedOutputSource) {'),outputEnd=outputSource.indexOf('    onAfterAttach(',outputStart),{DisposableCollection}=require('@theia/core/lib/common/disposable'),Output=vm.runInNewContext(`(class { ${outputSource.slice(outputStart,outputEnd)} })`,{core_1:{DisposableCollection}}),lines=[];
 const output=Object.assign(new Output(),{disposeOnSetInput:new DisposableCollection(),term:{clear(){lines.length=0;},writeln(value){lines.push(value);},scrollToBottom(){}}});output.setInput(ui.selectedOutputSource);assert.deepEqual(lines,['chosen output']);output.disposeOnSetInput.dispose();
 selection.fire();run.applyChanges([],[{itemPath:['chosen'],output:'after reselection'}]);assert.deepEqual(Array.from(ui.selectedOutputSource.output,value=>value.output),['chosen output','after reselection']);
 const next=new Run(controller,{},'second','second');controller.testRuns.push(next);changes.fire({added:[next]});assert.equal(ui.selectedTestState,undefined);assert.deepEqual(resultWidget.input,[]);next.applyChanges([{itemPath:['chosen'],state:3}],[]);assert.equal(ui.selectedTestState.state,3);run.applyChanges([{itemPath:['chosen'],state:4,messages:[{message:'late failure'}]}],[]);assert.equal(ui.selectedTestState.state,3);assert.deepEqual(resultWidget.input,[]);
});
