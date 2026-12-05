'use strict';
const installed = Symbol.for('ynx.test-active-run');
function installOn(prototype, isFailure) {
  if (prototype[installed]) return;
  const add = prototype.addController, remove = prototype.removeController, set = prototype.doSetActiveRun;
  const selection = Object.getOwnPropertyDescriptor(prototype, 'selectedTestState');
  if (typeof add !== 'function' || typeof remove !== 'function' || typeof set !== 'function' || !selection?.get || !selection?.set || typeof isFailure !== 'function')
    throw Error('Review the test run state contract.');
  prototype.addController = function (controller) {
    const result = add.call(this, controller);
    const current = controller.testRuns.at(-1);
    if (current && current.controller === controller) this.doSetActiveRun(controller, current);
    return result;
  };
  prototype.doSetActiveRun = function (controller, run) {
    if (this.activeRuns.get(controller.id)?.run === run) return;
    return set.call(this, controller, run);
  };
  prototype.removeController = function (id) {
    const previous = this.activeRuns.get(id);
    previous?.toDispose.dispose();
    const result = remove.call(this, id);
    this.controllerListeners.delete(id);
    if (previous) this.onDidChangeActiveTestRunEmitter.fire({ activeRun: undefined, controller: previous.run.controller });
    return result;
  };
  Object.defineProperty(prototype, 'selectedTestState', { ...selection, set(value) {
    if (value === this._selectedTestState) return;
    this._selectedTestState = value;
    const context = isFailure(value) ? value.messages[0]?.contextValue : undefined;
    if (context !== undefined) this.testContextKeys.contextValue.set(context);
    else this.testContextKeys.contextValue.reset();
    this.onDidChangeSelectedTestStateEmitter.fire(value);
  } });
  Object.defineProperty(prototype, installed, { value: true });
}
function install() {
  const { TestOutputUIModel } = require('@theia/test/lib/browser/view/test-output-ui-model');
  const { TestFailure } = require('@theia/test/lib/browser/test-service');
  installOn(TestOutputUIModel.prototype, TestFailure.is);
}
module.exports = { install, installOn };
