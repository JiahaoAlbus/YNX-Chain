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
