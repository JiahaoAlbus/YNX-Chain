'use strict';
// Keep an already observed Go task's exit attached to its original waiter
// after the displayed workspace changes. Do not feed old-project diagnostics
// or notifications into the newly selected project.
const installed = new WeakSet();
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function identity(event) {
  const c = event?.config;
  if (!Number.isSafeInteger(event?.taskId) || event.taskId < 0 || typeof event.ctx !== 'string' || !event.ctx ||
      c?.type !== 'ynx-go' || c._source !== 'YNX Go' || !uuid.test(c.__ynxGoExecution || '') ||
      !uuid.test(c.runId || '') || !['build', 'test', 'run'].includes(c.stage) || typeof c.target !== 'string' || typeof c._scope !== 'string') return;
  return JSON.stringify([event.taskId, event.ctx, c.__ynxGoExecution, c.runId, c.stage, c.target, c._scope]);
}
function installOn(prototype) {
  if (installed.has(prototype)) return;
  const init = prototype.init;
  if (typeof init !== 'function') throw Error('Review the original task service contract.');
  installed.add(prototype);
  prototype.init = function (...args) {
    const result = init.apply(this, args), service = this, records = new Map();
    service.taskWatcher.onTaskCreated(event => {
      const key = identity(event), waiter = service.runningTasks.get(event.taskId);
      if (key && service.isEventForThisClient(event.ctx) && waiter) records.set(event.taskId, { key, waiter });
    });
    service.taskWatcher.onTaskExit(event => {
      const record = records.get(event?.taskId);
      if (!record || identity(event) !== record.key || service.runningTasks.get(event.taskId) !== record.waiter) return;
      records.delete(event.taskId);
      if (service.isEventForThisClient(event.ctx)) return;
      record.waiter.exitCode.resolve(event.code);
      record.waiter.terminateSignal.resolve(event.signal);
      const timer = setTimeout(() => { if (service.runningTasks.get(event.taskId) === record.waiter) service.runningTasks.delete(event.taskId); }, 60000);
      timer.unref?.();
    });
    return result;
  };
}
function install() { installOn(require('@theia/task/lib/browser/task-service').TaskService.prototype); }
module.exports = { install, installOn, identity };
