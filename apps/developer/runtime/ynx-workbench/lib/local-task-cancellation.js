'use strict';
const { execFile } = require('node:child_process');
const { join } = require('node:path');
const installed = new WeakSet();

// Keep Theia's actual ProcessTask exit events/state. Only its local macOS kill
// operation needs the existing sandbox-compatible, identity-checked tree helper.
function install(prototype, options = {}) {
  const platform = options.platform ?? process.platform;
  const mode = options.mode ?? process.env.YNX_WORKSPACE_MODE;
  if (platform !== 'darwin' || mode !== 'local' || installed.has(prototype)) return;
  installed.add(prototype);
  const pending = new WeakMap(), ended = new WeakSet(), lateCloseEligible = new WeakSet(), fireTaskExited = prototype.fireTaskExited;
  if (typeof fireTaskExited === 'function') prototype.fireTaskExited = function (...args) {
    // ProcessTask emits this only after its original process close callback.
    ended.add(this); return fireTaskExited.apply(this, args);
  };
  prototype.kill = function () {
    // A close-only wait never dispatched a helper; a later original task exit
    // can resolve that specific UNKNOWN without retrying any side effect.
    if (ended.has(this) && lateCloseEligible.has(this)) { pending.delete(this); return Promise.resolve(); }
    if (pending.has(this)) return pending.get(this);
    if (ended.has(this)) return Promise.resolve();
    const task = this, taskProcess = this.process;
    const wasKilled = taskProcess.killed;
    const pid = wasKilled ? undefined : taskProcess.pid;
    const app = options.applicationPath ?? process.env.THEIA_APP_PROJECT_PATH;
    if (!wasKilled && (!Number.isSafeInteger(pid) || pid <= 1 || !app))
      return Promise.reject(Error('Task cancellation has no live owned process or runtime path.'));
    let failedBeforeSpawn = false;
    const operation = new Promise((resolve, reject) => {
      let closed = false, helperDone = false, settled = false, ready = false, closeWaitTimedOut = false, timer;
      const subscriptions = [];
      function finish(error) {
        if (!ready || settled || (!error && (!closed || !helperDone))) return;
        settled = true; clearTimeout(timer);
        let cleanupFailed = false;
        for (const subscription of subscriptions) try { subscription.dispose(); } catch (cleanup) { cleanupFailed = true; error = error ? new AggregateError([error, cleanup], 'Task cancellation and listener cleanup failed.', { cause: error }) : cleanup; }
        if (closeWaitTimedOut && !cleanupFailed) lateCloseEligible.add(task);
        if (error) reject(error); else resolve();
      }
      try {
        subscriptions.push(taskProcess.onClose(() => { if (settled) return; ended.add(this); closed = true; finish(); }));
        if (typeof this.onExit === 'function') subscriptions.push(this.onExit(() => { if (settled || this.process !== taskProcess) return; ended.add(this); closed = true; finish(); }));
      } catch (error) { failedBeforeSpawn = true; ready = true; finish(error); return; }
      ready = true;
      // No await between checking the live task and starting the helper. Never
      // reuse a persisted PID; the helper captures/checks UID and birth identity.
      if (wasKilled || closed || ended.has(this) || taskProcess.killed) {
        helperDone = true;
        if (ended.has(this)) closed = true;
        if (!closed) timer = setTimeout(() => { closeWaitTimedOut = true; finish(Error('Task process exit was not confirmed after cancellation.')); }, options.timeoutMs ?? 6000);
        finish(); return;
      }
      try {
        if (this.process !== taskProcess || taskProcess.pid !== pid) throw Error('Original task process identity is unavailable.');
      } catch (error) { failedBeforeSpawn = true; finish(error); return; }
      timer = setTimeout(() => finish(Error('Task process exit was not confirmed after cancellation.')), options.timeoutMs ?? 6000);
      try {
        execFile(join(app, 'lib/backend/ynx-process-tree'), [String(pid), '--force'],
          { timeout: options.helperTimeoutMs ?? 4000, maxBuffer: 65536 }, (error, stdout, stderr) => {
            if (error) {
              // ENOENT from spawn proves that the helper never ran. A helper
              // exit, timeout or lost result may follow a partial tree kill.
              failedBeforeSpawn = error.code === 'ENOENT' && typeof error.syscall === 'string' && error.syscall.startsWith('spawn ');
              finish(Error(`Task process cleanup failed: ${stderr.trim() || error.message}`)); return;
            }
            helperDone = true; finish();
          });
      } catch (error) { failedBeforeSpawn = true; finish(error); }
    });
    pending.set(this, operation);
    operation.then(() => pending.delete(this), error => {
      if (failedBeforeSpawn) pending.delete(this);
      try { void Promise.resolve(this.logger?.error?.('Task cancellation failed; process exit is not confirmed.', error)).catch(() => {}); } catch (_) {}
    });
    return operation;
  };
}
module.exports = { install };
