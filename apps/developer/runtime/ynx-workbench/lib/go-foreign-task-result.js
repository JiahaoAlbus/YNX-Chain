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
    const service = this, records = new Map(), changed = new Set(), descriptor = Object.getOwnPropertyDescriptor(this, 'getRunningTasks'), getRunningTasks = this.getRunningTasks;
    if (typeof getRunningTasks !== 'function') throw Error('Review the original task snapshot contract.');
    let snapshot, snapshotContext, result, snapshotPending = true, snapshotOverloaded = false;
    const noteChange = id => {
      if (!snapshotPending || snapshotOverloaded || !Number.isSafeInteger(id)) return;
      if (changed.size >= 4096 && !changed.has(id)) { snapshotOverloaded = true; changed.clear(); return; }
      changed.add(id);
    };
    // Reuse the framework's one initial query. Its own handler installs the
    // waiter before our later handler associates the observed task identity.
    Object.defineProperty(this, 'getRunningTasks', {configurable:true,writable:true,value:function (...values) {
      const context = this.getContext?.(), request = getRunningTasks.apply(this, values);
      if (!snapshot) { snapshot = request; snapshotContext = context; }
      return request;
    }});
    try { result = init.apply(this, args); }
    finally { if (descriptor) Object.defineProperty(this, 'getRunningTasks', descriptor); else delete this.getRunningTasks; }
    service.taskWatcher.onTaskCreated(event => {
      noteChange(event?.taskId);
      const key = identity(event), waiter = service.runningTasks.get(event.taskId);
      if (key && service.isEventForThisClient(event.ctx) && waiter) records.set(event.taskId, { key, waiter });
    });
    service.taskWatcher.onTaskExit(event => {
      noteChange(event?.taskId);
      const record = records.get(event?.taskId);
      if (!record || identity(event) !== record.key || service.runningTasks.get(event.taskId) !== record.waiter) return;
      if (!Number.isInteger(event.code) && !Number.isInteger(event.signal) && !(typeof event.signal === 'string' && event.signal)) return;
      records.delete(event.taskId);
      if (service.isEventForThisClient(event.ctx)) return;
      record.waiter.exitCode.resolve(event.code);
      record.waiter.terminateSignal.resolve(event.signal);
      const timer = setTimeout(() => { if (service.runningTasks.get(event.taskId) === record.waiter) service.runningTasks.delete(event.taskId); }, 60000);
      timer.unref?.();
    });
    if (snapshot && typeof snapshotContext === 'string' && snapshotContext) void Promise.resolve(snapshot).then(tasks => {
      if (snapshotOverloaded || !Array.isArray(tasks)) return;
      for (const task of tasks) {
        if (task?.ctx !== snapshotContext || changed.has(task.taskId) || records.has(task.taskId)) continue;
        const key = identity(task), waiter = service.runningTasks.get(task.taskId);
        if (key && waiter) records.set(task.taskId, {key, waiter});
      }
    }).catch(() => {}).finally(() => { snapshotPending = false; changed.clear(); });
    else { snapshotPending = false; changed.clear(); }
    return result;
  };
}
function install() { installOn(require('@theia/task/lib/browser/task-service').TaskService.prototype); }
module.exports = { install, installOn, identity };
