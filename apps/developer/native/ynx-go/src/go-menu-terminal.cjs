'use strict';

// The task-list terminal is only a controller. The real build keeps its own
// task identity and terminal, and its result determines this task's result.
function createGoMenuTerminal(api, run, cancel, t = text => text) {
  const output = new api.EventEmitter(), ended = new api.EventEmitter();
  let started = false, settled = false, cancelled = false, unconfirmed = false, exitObserved = false;
  const finishReconciled = () => { if (!settled && unconfirmed && exitObserved) { settled = true; ended.fire(1); } };
  return {
    onDidWrite: output.event,
    onDidClose: ended.event,
    open() {
      if (started) return;
      started = true;
      Promise.resolve().then(() => cancelled ? { cancelled: true } : run()).then(result => {
        if (result?.unknown) { output.fire(t('Go build result is unconfirmed. Check the original task terminal.')+'\r\n'); unconfirmed = true; finishReconciled(); }
        else if (result?.detached) {
          output.fire(t('The original project changed; this build result is not verified. Check the original task terminal.')+'\r\n');
          if(Number.isInteger(result.observedExitCode)) { output.fire(`${t('Go build process exit code:')} ${result.observedExitCode}\r\n`); settled=true; ended.fire(1); }
          else { unconfirmed=true; finishReconciled(); }
        }
        else if (result?.cancelled) { if(result.inputUnverified && Number.isInteger(result.observedExitCode))output.fire(`${t('Go build process exit code:')} ${result.observedExitCode}. ${t('Input verification was cancelled.')}\r\n`);settled = true; ended.fire(130); }
        else if (Number.isInteger(result?.exitCode)) { if(result.error)output.fire(result.error+'\r\n'); settled = true; ended.fire(result.exitCode); }
        else { settled = true; output.fire(t('Go build did not start. Check the project configuration.')+'\r\n'); ended.fire(1); }
      }, error => {
        output.fire((error?.message || t('Go build could not be confirmed.')) + '\r\n');
        // A rejection can arrive after dispatch. It is not proof of an end.
        unconfirmed = true; finishReconciled();
      });
    },
    confirmOriginalExit(code) { if (Number.isSafeInteger(code) && code >= 0 && code <= 0xffffffff) { exitObserved = true; finishReconciled(); } },
    close() {
      if (settled || cancelled) return;
      cancelled = true;
      if (started) cancel();
    },
  };
}
module.exports = { createGoMenuTerminal };
