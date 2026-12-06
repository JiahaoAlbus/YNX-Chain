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
    const service = this, records = new Map(), changed = new Set(), started = new Set(), earlyExits = new Map(), descriptor = Object.getOwnPropertyDescriptor(this, 'getRunningTasks'), getRunningTasks = this.getRunningTasks;
    if (typeof getRunningTasks !== 'function') throw Error('Review the original task snapshot contract.');
    let snapshot, snapshotContext, result, snapshotPending = true, snapshotOverloaded = false;
    const noteChange = id => {
      if (!snapshotPending || snapshotOverloaded || !Number.isSafeInteger(id)) return;
      if (changed.size >= 4096 && !changed.has(id)) { snapshotOverloaded = true; changed.clear(); started.clear(); earlyExits.clear(); return; }
      changed.add(id);
    };
    const finish = (id, waiter, code, signal) => {
      waiter.exitCode.resolve(code); waiter.terminateSignal.resolve(signal);
      const timer = setTimeout(() => { if (service.runningTasks.get(id) === waiter) service.runningTasks.delete(id); }, 60000);
      timer.unref?.();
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
      if (snapshotPending && !snapshotOverloaded && Number.isSafeInteger(event?.taskId)) started.add(event.taskId);
      const key = identity(event), waiter = service.runningTasks.get(event.taskId);
      if (key && service.isEventForThisClient(event.ctx) && waiter) records.set(event.taskId, { key, waiter });
    });
    service.taskWatcher.onTaskExit(event => {
      noteChange(event?.taskId);
      const record = records.get(event?.taskId);
      const key = identity(event), known = Number.isInteger(event?.code) || Number.isInteger(event?.signal) || typeof event?.signal === 'string' && !!event.signal;
      if (!record) {
        if (snapshotPending && !snapshotOverloaded && Number.isSafeInteger(event?.taskId) && !started.has(event.taskId)) {
          const valid = key && known && event.ctx === snapshotContext && Number.isSafeInteger(event.terminalId) && event.terminalId >= 0 && Number.isSafeInteger(event.processId) && event.processId >= 0;
          const receipt = valid ? {key,terminalId:event.terminalId,processId:event.processId,code:event.code,signal:event.signal,handled:service.isEventForThisClient(event.ctx)} : null;
          if (!earlyExits.has(event.taskId)) earlyExits.set(event.taskId, receipt);
          else if (JSON.stringify(earlyExits.get(event.taskId)) !== JSON.stringify(receipt)) earlyExits.set(event.taskId, null);
        }
        return;
      }
      if (key !== record.key || service.runningTasks.get(event.taskId) !== record.waiter || !known) return;
      records.delete(event.taskId);
      if (service.isEventForThisClient(event.ctx)) return;
      finish(event.taskId, record.waiter, event.code, event.signal);
    });
    if (snapshot && typeof snapshotContext === 'string' && snapshotContext) void Promise.resolve(snapshot).then(tasks => {
      if (snapshotOverloaded || !Array.isArray(tasks)) return;
      for (const task of tasks) {
        if (task?.ctx !== snapshotContext || records.has(task.taskId)) continue;
        const key = identity(task), waiter = service.runningTasks.get(task.taskId);
        if (!key || !waiter) continue;
        if (changed.has(task.taskId)) {
          const early = earlyExits.get(task.taskId);
          if (!started.has(task.taskId) && early && early.key === key && early.terminalId === task.terminalId && early.processId === task.processId && !early.handled)
            finish(task.taskId, waiter, early.code, early.signal);
          continue;
        }
        records.set(task.taskId, {key, waiter});
      }
    }).catch(() => {}).finally(() => { snapshotPending = false; changed.clear(); started.clear(); earlyExits.clear(); });
    else { snapshotPending = false; changed.clear(); started.clear(); earlyExits.clear(); }
    return result;
  };
}
function install() { installOn(require('@theia/task/lib/browser/task-service').TaskService.prototype); }
module.exports = { install, installOn, identity };
