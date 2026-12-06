'use strict';
const installed = Symbol.for('ynx.test-result-selection');
const selectionInstalled = Symbol.for('ynx.test-result-source-selection');
const treeRefreshInstalled = Symbol.for('ynx.test-tree-selected-run-refresh');
function installOn(prototype, isFailure) {
  if (prototype[installed]) return;
  const initialize = prototype.init;
  prototype.init = function () {
    const result = initialize.call(this);
    this.toDispose.push(this.uiModel.onDidChangeSelectedTestState(state => {
      if (!isFailure(state)) this.setInput([]);
    }));
    return result;
  };
  Object.defineProperty(prototype, installed, { value: true });
}
function installSelectionOn(prototype) {
  if (prototype[selectionInstalled]) return;
  const initialize = prototype.init;
  prototype.init = function () {
    const result = initialize.call(this);
    this.toDispose.push(this.model.onSelectionChanged(() => {
      const node = this.model.selectedNodes[0];
      if (!node) return; // Another view may own the shared output selection.
      if (node.run || (node.controller && (!node.testItem || !this.uiModel.getActiveTestRun(node.controller))))
        this.uiModel.selectedTestState = undefined;
    }));
    return result;
  };
  Object.defineProperty(prototype, selectionInstalled, { value: true });
}
function installTreeSelectionRefresh(prototype, Event) {
  if (prototype[treeRefreshInstalled]) return;
  if (typeof prototype.init !== 'function' || typeof Event?.map !== 'function') throw Error('Review the test tree selection contract.');
  const initialize = prototype.init;
  prototype.init = function () {
    const result = initialize.call(this); let owner;
    const selected = () => {
      const node = this.model.selectedNodes[0];
      return owner && node?.controller === owner.controller && node?.testItem === owner.item && this.uiModel.selectedOutputSource === owner.source && this.uiModel.selectedTestState === owner.state;
    };
    this.toDispose.push(this.model.onSelectionChanged(() => {
      const node = this.model.selectedNodes[0], run = node?.testItem && node?.controller && this.uiModel.getActiveTestRun(node.controller);
      if (!node?.testItem || !node?.controller) { owner = undefined; return; }
      if (run) {
        const previous = this.uiModel.selectedOutputSource, item = node.testItem;
        if (!previous) { owner = undefined; return; }
        // Theia's tree captures an output array at selection time. A panel
        // opened later must read output accumulated by this same run meanwhile.
        const source = { ...previous, get output() { return run.getOutput(item); } };
        owner = { controller: node.controller, item, run, source, state: this.uiModel.selectedTestState }; this.uiModel.selectedOutputSource = source; return;
      }
      // An explicit selection of an unrun test owns an empty output view and
      // must be able to follow the first run when the provider starts it.
      const candidate = owner = { controller: node.controller, item: node.testItem, run: undefined, source: this.uiModel.selectedOutputSource, state: undefined };
      this.uiModel.selectedTestState = undefined;
      if (owner !== candidate || !selected()) return;
      candidate.source = undefined; this.uiModel.selectedOutputSource = undefined;
    }));
    this.toDispose.push(this.uiModel.onDidChangeActiveTestState(event => {
      if (!selected() || event.controller !== owner.controller || event.testRun !== owner.run || this.uiModel.getActiveTestRun(owner.controller) !== owner.run || !event.statedDelta?.some(delta => delta.test === owner.item)) return;
      const state = owner.run.getTestState(owner.item); owner.state = state; this.uiModel.selectedTestState = state;
    }));
    this.toDispose.push(this.uiModel.onDidChangeActiveTestRun(event => {
      if (!selected() || event.controller !== owner.controller || this.uiModel.getActiveTestRun(owner.controller) !== event.activeRun) return;
      const run = event.activeRun;
      if (!run) { owner.state = undefined; this.uiModel.selectedTestState = undefined; if (selected()) this.uiModel.selectedOutputSource = undefined; owner = undefined; return; }
      const item = owner.item, source = { get output() { return run.getOutput(item); }, onDidAddTestOutput: Event.map(run.onDidChangeTestOutput, values => values.filter(value => value[0] === item).map(value => value[1])) };
      owner = { ...owner, run, source }; this.uiModel.selectedOutputSource = source;
      if (selected()) { const state = run.getTestState(owner.item); owner.state = state; this.uiModel.selectedTestState = state; }
    }));
    return result;
  };
  Object.defineProperty(prototype, treeRefreshInstalled, { value: true });
}
function install() {
  const { TestResultWidget } = require('@theia/test/lib/browser/view/test-result-widget');
  const { TestTreeWidget } = require('@theia/test/lib/browser/view/test-tree-widget');
  const { TestRunTreeWidget } = require('@theia/test/lib/browser/view/test-run-widget');
  const { TestFailure } = require('@theia/test/lib/browser/test-service');
  installOn(TestResultWidget.prototype, TestFailure.is);
  installSelectionOn(TestTreeWidget.prototype);
  installTreeSelectionRefresh(TestTreeWidget.prototype, require('@theia/core').Event);
  installSelectionOn(TestRunTreeWidget.prototype);
}
module.exports = { install, installOn, installSelectionOn, installTreeSelectionRefresh };
