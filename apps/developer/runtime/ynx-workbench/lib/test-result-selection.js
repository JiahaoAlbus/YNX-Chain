'use strict';
const installed = Symbol.for('ynx.test-result-selection');
const selectionInstalled = Symbol.for('ynx.test-result-source-selection');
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
function install() {
  const { TestResultWidget } = require('@theia/test/lib/browser/view/test-result-widget');
  const { TestTreeWidget } = require('@theia/test/lib/browser/view/test-tree-widget');
  const { TestRunTreeWidget } = require('@theia/test/lib/browser/view/test-run-widget');
  const { TestFailure } = require('@theia/test/lib/browser/test-service');
  installOn(TestResultWidget.prototype, TestFailure.is);
  installSelectionOn(TestTreeWidget.prototype);
  installSelectionOn(TestRunTreeWidget.prototype);
}
module.exports = { install, installOn, installSelectionOn };
