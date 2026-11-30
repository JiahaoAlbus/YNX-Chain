'use strict';
const { fileURLToPath } = require('node:url');
const { randomUUID } = require('node:crypto');
const { createCppTaskIntent } = require('./cpp-task-intent.cjs');
const installed = new WeakSet();
function reportFailure(server, message, error) {
  // Logging must not replace the original launch failure or prevent its
  // terminal event from reaching clients. Theia loggers may reject later.
  try { void Promise.resolve(server.logger?.error?.(message, error)).catch(() => {}); } catch (_) {}
}

// The backend observes its own Task's exit before notifying plugin hosts. If a
// host has disappeared, this is still the original task's terminal event; it
// is not an inference from a missing task or a persisted process id.
function install(prototype, options = {}) {
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const original = prototype.fireTaskExitedEvent, originalRun = prototype.run, env = options.env || process.env;
  const root = env.YNX_WORKSPACE_MODE === 'local' ? env.YNX_LOCAL_WORKSPACE : env.YNX_CORE_WORKSPACE;
  const journal = createCppTaskIntent(env), sessions = new WeakMap();
  prototype.killOriginal = async function (id, request) {
    if (!Number.isSafeInteger(id) || id < 0 || typeof request !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(request))
      throw Error('Original C/C++ task identity is unavailable.');
    const task = this.taskManager?.get?.(id), config = task?.options?.config;
    let scope;
    try { scope = typeof config?._scope === 'string' ? fileURLToPath(config._scope) : undefined; } catch {}
    if (typeof root !== 'string' || scope !== root || config?.__ynxExecutionRequest !== request ||
        config.__ynxCppSupervision !== 1 && config.__ynxCppCustomWitness !== 1 || typeof task.kill !== 'function')
      throw Error('Original C/C++ task identity is unavailable.');
    // Capture and invoke the exact current task without an intervening await.
    return task.kill();
  };
  prototype.killOriginalGo = async function (id, runId, stage, execution) {
    if (!Number.isSafeInteger(id) || id < 0 || typeof runId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(runId) || !['build', 'run', 'test'].includes(stage) || typeof execution !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(execution))
      throw Error('Original Go task identity is unavailable.');
    const task = this.taskManager?.get?.(id), config = task?.options?.config;
    let scope;
    try { scope = typeof config?._scope === 'string' ? fileURLToPath(config._scope) : undefined; } catch {}
    if (typeof root !== 'string' || scope !== root || config?.type !== 'ynx-go' || config._source !== 'YNX Go' || config.runId !== runId || config.stage !== stage || config.__ynxGoExecution !== execution || typeof task.kill !== 'function')
      throw Error('Original Go task identity is unavailable.');
    return task.kill();
  };
  function state(server, request) {
    let requests = sessions.get(server); if (!requests) { requests = new Map(); sessions.set(server, requests); }
    let entry = requests.get(request); if (!entry) { entry = { pending: 0, ended: new Set(), launched: new Set(), failed: false }; requests.set(request, entry); }
    return entry;
  }
  function finalize(server, request, entry) {
    const running = server.taskManager?.getTasks?.();
    if (!entry.ended.size || entry.pending || entry.failed || [...entry.launched].some(id => !entry.ended.has(id)) || !Array.isArray(running) || running.some(other => other.options?.config?.__ynxExecutionRequest === request)) return;
    if (journal.finish(request)) sessions.get(server)?.delete(request);
  }
  if (typeof originalRun === 'function') prototype.run = async function (config, ...args) {
    if (config?.type === 'ynx-go-menu' && config._source === 'YNX Go Build') {
      let scope;
      try { scope = typeof config._scope === 'string' ? fileURLToPath(config._scope) : undefined; } catch {}
      if (Object.hasOwn(config, '__ynxGoMenuExecution') || typeof root !== 'string' || scope !== root ||
          typeof config.runId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(config.runId))
        throw Error('Original Go task controller identity is unavailable.');
      return originalRun.call(this, { ...config, __ynxGoMenuExecution: randomUUID() }, ...args);
    }
    if (config?.type === 'ynx-go' && config._source === 'YNX Go') {
      let scope;
      try { scope = typeof config._scope === 'string' ? fileURLToPath(config._scope) : undefined; } catch {}
      if (Object.hasOwn(config, '__ynxGoExecution') || typeof root !== 'string' || scope !== root ||
          typeof config.runId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(config.runId) || !['build', 'run', 'test'].includes(config.stage))
        throw Error('Original Go task identity is unavailable.');
      // This is an ephemeral event correlation marker, not a durable receipt.
      return originalRun.call(this, { ...config, __ynxGoExecution: randomUUID() }, ...args);
    }
    const request = config?.__ynxExecutionRequest;
    if (typeof request !== 'string') return originalRun.call(this, config, ...args);
    if (config.__ynxCppSupervision === 1 || config.__ynxCppCustomWitness === 1) {
      try { return await originalRun.call(this, config, ...args); }
      catch (error) { try { if (typeof config._scope === 'string' && fileURLToPath(config._scope) === root) journal.recordBackendFailure(request, error); } catch (failure) { reportFailure(this, 'C/C++ backend launch failure could not be persisted; the original record remains blocked.', failure); } throw error; }
    }
    const entry = state(this, request); entry.pending++;
    try { const result = await originalRun.call(this, config, ...args); if (Number.isSafeInteger(result?.taskId)) entry.launched.add(result.taskId); else entry.failed = true; return result; }
    catch (error) {
      entry.failed = true;
      try { if (typeof config?._scope === 'string' && fileURLToPath(config._scope) === root) journal.recordBackendFailure(request, error); }
      catch (failure) { reportFailure(this, 'C/C++ backend launch failure could not be persisted; the original record remains blocked.', failure); }
      throw error;
    }
    finally { entry.pending--; try { finalize(this, request, entry); } catch (error) { reportFailure(this, 'C/C++ original task exit could not be persisted; the record remains blocked.', error); } }
  };
  prototype.fireTaskExitedEvent = function (event, task) {
    try {
      const config = event?.config, request = config?.__ynxExecutionRequest;
      if (config?.__ynxCppSupervision !== 1 && config?.__ynxCppCustomWitness !== 1 && typeof request === 'string' && typeof config?._scope === 'string' && fileURLToPath(config._scope) === root && Number.isSafeInteger(event.taskId)) { const entry = state(this, request); entry.ended.add(event.taskId); finalize(this, request, entry); }
    } catch (error) { reportFailure(this, 'C/C++ original task exit could not be persisted; the record remains blocked.', error); }
    return original.call(this, event, task);
  };
}
module.exports = { install };
