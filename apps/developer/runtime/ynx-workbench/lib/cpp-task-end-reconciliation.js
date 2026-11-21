'use strict';
const { fileURLToPath } = require('node:url');
const { createCppTaskIntent } = require('./cpp-task-intent.cjs');
const installed = new WeakSet();

// The backend observes its own Task's exit before notifying plugin hosts. If a
// host has disappeared, this is still the original task's terminal event; it
// is not an inference from a missing task or a persisted process id.
function install(prototype, options = {}) {
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const original = prototype.fireTaskExitedEvent, env = options.env || process.env;
  const root = env.YNX_WORKSPACE_MODE === 'local' ? env.YNX_LOCAL_WORKSPACE : env.YNX_CORE_WORKSPACE;
  const journal = createCppTaskIntent(env);
  prototype.fireTaskExitedEvent = function (event, task) {
    try {
      const config = event?.config, request = config?.__ynxExecutionRequest;
      if (typeof request === 'string' && typeof config?._scope === 'string' && fileURLToPath(config._scope) === root) journal.finish(request);
    } catch (error) { this.logger?.error?.('C/C++ original task exit could not be persisted; the record remains blocked.', error); }
    return original.call(this, event, task);
  };
}
module.exports = { install };
