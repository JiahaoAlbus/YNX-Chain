'use strict';

// The task-list terminal is only a controller. The real build keeps its own
// task identity and terminal, and its result determines this task's result.
function createGoMenuTerminal(api, run, cancel) {
  const output = new api.EventEmitter(), ended = new api.EventEmitter();
  let started = false, settled = false, cancelled = false;
  return {
    onDidWrite: output.event,
    onDidClose: ended.event,
    open() {
      if (started) return;
      started = true;
      Promise.resolve().then(() => cancelled ? { cancelled: true } : run()).then(result => {
        if (result?.unknown) output.fire('Go build result is unconfirmed. Check the original task terminal.\r\n');
        else if (result?.cancelled) { settled = true; ended.fire(130); }
        else if (Number.isInteger(result?.exitCode)) { if(result.error)output.fire(result.error+'\r\n'); settled = true; ended.fire(result.exitCode); }
        else { settled = true; output.fire('Go build did not start. Check the project configuration.\r\n'); ended.fire(1); }
      }, error => {
        output.fire((error?.message || 'Go build could not be confirmed.') + '\r\n');
        // A rejection can arrive after dispatch. It is not proof of an end.
      });
    },
    close() {
      if (settled || cancelled) return;
      cancelled = true;
      if (started) cancel();
    },
  };
}
module.exports = { createGoMenuTerminal };
