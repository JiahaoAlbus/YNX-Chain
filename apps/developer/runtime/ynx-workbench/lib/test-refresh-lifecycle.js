'use strict';
const installed = Symbol.for('ynx.test-refresh-lifecycle');
let notify = () => {};
function setNotification(callback) { notify = typeof callback === 'function' ? callback : () => {}; }
function reportFailure(errors) { try { Promise.resolve(notify(errors)).catch(() => {}); } catch {} }
function failureMessage(errors, locale) {
  const chinese = String(locale || '').startsWith('zh');
  if (errors.some(error => error?.code === 'TEST_DISCOVERY_ORIGINAL_UNCONFIRMED'))
    return chinese ? '部分测试发现的原请求尚未回复，请等待后再刷新；如仍未完成，请检查测试提供器。' : 'Some original test discovery requests have not replied. Wait before refreshing; check the test provider if discovery remains incomplete.';
  return chinese ? '测试发现未完成，请检查测试提供器后重试。' : 'Test discovery did not complete. Check the test provider and try again.';
}
function installOn(prototype, CancellationTokenSource) {
  if (prototype[installed]) return;
  if (typeof prototype.refresh !== 'function' || typeof CancellationTokenSource !== 'function') throw Error('Review the test refresh contract.');
  const unresolvedRetired = new WeakMap();
  prototype.refresh = function () {
    const source = new CancellationTokenSource();
    this.refreshing.add(source);
    if (this.refreshing.size === 1) this.onDidChangeIsRefreshingEmitter.fire();
    if (!this.refreshing.has(source)) return;
    let tasks, controllers, observer, cancellationObserver; const retired = new Set(), pendingRetirement = new Map();
    const disposeObservers = () => {
      const failures = [];
      for (const listener of [observer, cancellationObserver]) try { listener?.dispose(); } catch (error) { failures.push(error); }
      observer = undefined; cancellationObserver = undefined; return failures;
    };
    try {
      controllers = this.getControllers();
      observer = this.onControllersChanged(delta => {
        for (const removed of delta.removed || []) for (const controller of controllers)
          if (removed === controller || typeof removed === 'string' && removed === controller.id) {
            retired.add(controller);
            const pending = pendingRetirement.get(controller);
            if (pending) { pending.markUnknown(); pending.retire(); }
          }
      });
      cancellationObserver = source.token.onCancellationRequested(() => { for (const pending of pendingRetirement.values()) { pending.markUnknown(); pending.retire(); } disposeObservers(); });
      tasks = controllers.map(controller => {
        if (!this.refreshing.has(source)) return Promise.resolve();
        try {
          if (retired.has(controller) || !this.getControllers().includes(controller)) throw Error('A test provider changed before discovery started.');
          if (!this.refreshing.has(source)) return Promise.resolve();
          if (unresolvedRetired.get(controller)?.size) throw Object.assign(Error('The original test discovery is unconfirmed; wait for its reply before refreshing this provider again.'), { code: 'TEST_DISCOVERY_ORIGINAL_UNCONFIRMED' });
          let retire; const retirement = new Promise(resolve => { retire = resolve; });
          let originalPending = true;
          const record = { retire, markUnknown() {
            if (!originalPending) return;
            let pending = unresolvedRetired.get(controller);
            if (!pending) { pending = new Set(); unresolvedRetired.set(controller, pending); }
            pending.add(record);
          } };
          pendingRetirement.set(controller, record);
          const original = Promise.resolve(controller.refreshTests(source.token));
          const settleOriginal = () => {
            originalPending = false;
            const pending = unresolvedRetired.get(controller);
            if (pending) { pending.delete(record); if (!pending.size) unresolvedRetired.delete(controller); }
          };
          original.then(settleOriginal, settleOriginal);
          const operation = original.then(value => {
            if (retired.has(controller) || !this.getControllers().includes(controller)) throw Error('A test provider changed during discovery.');
            return value;
          });
          return Promise.race([operation, retirement.then(() => { throw Error('A test provider changed during discovery; its original request is unconfirmed.'); })]).finally(() => pendingRetirement.delete(controller));
        }
        catch (error) { pendingRetirement.delete(controller); return Promise.reject(error); }
      });
    } catch (error) { tasks = [Promise.reject(error)]; }
    void Promise.allSettled(tasks).then(results => {
      const cleanupFailures = disposeObservers();
      // A cancelled refresh has already been retired by cancelRefresh().
      if (!this.refreshing.delete(source)) return;
      if (this.refreshing.size === 0) this.onDidChangeIsRefreshingEmitter.fire();
      const errors = [...results.filter(result => result.status === 'rejected').map(result => result.reason), ...cleanupFailures];
      try {
        const current = this.getControllers();
        results.forEach((result, index) => {
          const controller = controllers?.[index];
          if (result.status === 'fulfilled' && controller && (retired.has(controller) || !current.includes(controller))) errors.push(Error('A test provider changed during discovery.'));
        });
      } catch (error) { errors.push(error); }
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
module.exports = { install, installOn, setNotification, failureMessage };
