'use strict';
const installed = Symbol.for('ynx.test-refresh-lifecycle');
let notify = () => {};
function setNotification(callback) { notify = typeof callback === 'function' ? callback : () => {}; }
function reportFailure(errors) { try { Promise.resolve(notify(errors)).catch(() => {}); } catch {} }
function installOn(prototype, CancellationTokenSource) {
  if (prototype[installed]) return;
  if (typeof prototype.refresh !== 'function' || typeof CancellationTokenSource !== 'function') throw Error('Review the test refresh contract.');
  prototype.refresh = function () {
    const source = new CancellationTokenSource();
    this.refreshing.add(source);
    if (this.refreshing.size === 1) this.onDidChangeIsRefreshingEmitter.fire();
    if (!this.refreshing.has(source)) return;
    let tasks;
    try {
      tasks = this.getControllers().map(controller => {
        if (!this.refreshing.has(source)) return Promise.resolve();
        try {
          if (!this.getControllers().includes(controller)) throw Error('A test provider changed before discovery started.');
          if (!this.refreshing.has(source)) return Promise.resolve();
          return Promise.resolve(controller.refreshTests(source.token));
        }
        catch (error) { return Promise.reject(error); }
      });
    } catch (error) { tasks = [Promise.reject(error)]; }
    void Promise.allSettled(tasks).then(results => {
      // A cancelled refresh has already been retired by cancelRefresh().
      if (!this.refreshing.delete(source)) return;
      if (this.refreshing.size === 0) this.onDidChangeIsRefreshingEmitter.fire();
      const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
      if (errors.length) reportFailure(errors);
    });
  };
  Object.defineProperty(prototype, installed, { value: true });
}
function install() {
  const { DefaultTestService } = require('@theia/test/lib/browser/test-service');
  const { CancellationTokenSource } = require('@theia/core/shared/vscode-languageserver-protocol');
  installOn(DefaultTestService.prototype, CancellationTokenSource);
}
module.exports = { install, installOn, setNotification };
