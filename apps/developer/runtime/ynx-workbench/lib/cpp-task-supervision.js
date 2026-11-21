'use strict';
const fs = require('node:fs');
const { join, isAbsolute } = require('node:path');
const { fileURLToPath } = require('node:url');
const { randomBytes } = require('node:crypto');
const { createCppTaskIntent } = require('./cpp-task-intent.cjs');
const { createBackendLiveness } = require('./cpp-task-liveness');
const installed = new WeakSet();
const cancellationInstalled = new WeakSet();
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function install(prototype, options = {}) {
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const original = prototype.getResolvedCommand, originalRun = prototype.run, display = prototype.getCommand, originals = new WeakMap(), leases = new WeakMap();
  const env = options.env || process.env, executable = options.node || process.execPath;
  const script = options.script || join(env.THEIA_APP_PROJECT_PATH || '', 'lib/backend/cpp-task-supervisor.cjs');
  const platform = options.platform || process.platform;
  const keys = ['YNX_WORKSPACE_MODE', 'YNX_LOCAL_WORKSPACE', 'YNX_LOCAL_PROFILE', 'YNX_LOCAL_PROJECT_ID', 'YNX_CORE_WORKSPACE', 'YNX_CORE_SESSION_ID', 'THEIA_CONFIG_DIR', 'TMPDIR'];
  const binding = Object.fromEntries(keys.filter(key => typeof env[key] === 'string').map(key => [key, env[key]]));
  const root = binding.YNX_WORKSPACE_MODE === 'local' ? binding.YNX_LOCAL_WORKSPACE : binding.YNX_CORE_WORKSPACE;
  const ptyEntry = options.ptyEntry || join(env.THEIA_APP_PROJECT_PATH || '', 'lib/node-pty-js/index.js');
  const reconnectable = binding.YNX_WORKSPACE_MODE === 'local' && !!binding.TMPDIR && platform === 'darwin';
  if (typeof originalRun === 'function') prototype.run = async function (config, ...args) {
    if (config?.__ynxCppSupervision !== 1 || !reconnectable) return originalRun.call(this, config, ...args);
    const lease = await createBackendLiveness(createCppTaskIntent(binding), binding.TMPDIR); leases.set(config, lease);
    try {
      const task = await originalRun.call(this, config, ...args);
      if (typeof task?.onExit !== 'function') throw Error('C/C++ task lifetime is unavailable.');
      task.onExit(() => lease.close()); return task;
    } catch (error) { lease.close(); throw error; }
    finally { leases.delete(config); }
  };
  prototype.getResolvedCommand = function (config) {
    const resolved = original.call(this, config);
    if (config?.__ynxCppSupervision !== 1) return resolved;
    if (platform === 'win32' || !UUID.test(config.__ynxExecutionRequest || '') || typeof config._scope !== 'string' || fileURLToPath(config._scope) !== root || !isAbsolute(executable) || !isAbsolute(script)) throw Error('C/C++ task supervision is unavailable for this project.');
    const stat = fs.lstatSync(script);
    if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(script) !== script) throw Error('C/C++ task supervisor is not a verified runtime file.');
    if (resolved.commandLine || typeof resolved.command !== 'string' || !Array.isArray(resolved.args) || resolved.args.some(value => typeof value !== 'string')) throw Error('C/C++ task command cannot be supervised.');
    const lease = reconnectable ? leases.get(config) || options.liveness : undefined;
    if (reconnectable && !lease) throw Error('C/C++ backend liveness is unavailable.');
    const targetEnv = { ...(resolved.options?.env || process.env) }, nodeEnvironment = {};
    for (const key of Object.keys(targetEnv)) if (key.startsWith('NODE_')) { nodeEnvironment[key] = targetEnv[key]; delete targetEnv[key]; }
    let environmentKey; do { environmentKey = 'YNX_CPP_SUPERVISOR_' + randomBytes(16).toString('hex').toUpperCase(); } while (Object.hasOwn(targetEnv, environmentKey));
    targetEnv[environmentKey] = JSON.stringify({ node: nodeEnvironment, ...(lease ? { liveness: { socket: lease.socket, token: lease.token } } : {}) });
    const wrapped = { ...resolved, command: executable, args: [script, Buffer.from(JSON.stringify(binding)).toString('base64url'), config.__ynxExecutionRequest, environmentKey, ptyEntry, resolved.command, ...resolved.args], options: { ...resolved.options, env: targetEnv } };
    originals.set(wrapped, resolved); return wrapped;
  };
  prototype.getCommand = function (type, value) { return display.call(this, type, originals.get(value) || value); };
}
function installCancellation(prototype, options = {}) {
  if (cancellationInstalled.has(prototype)) return;
  cancellationInstalled.add(prototype);
  const original = prototype.kill, platform = options.platform || process.platform, env = options.env || process.env, pending = new WeakMap();
  prototype.kill = function () {
    // Local macOS already has an identity-checked descendant cleanup helper.
    if (this.options?.config?.__ynxCppSupervision !== 1 || platform === 'darwin' && env.YNX_WORKSPACE_MODE === 'local') return original.call(this);
    if (pending.has(this)) return pending.get(this);
    const processHandle = this.process;
    if (!processHandle || typeof processHandle.onClose !== 'function' || typeof processHandle.kill !== 'function') return Promise.reject(Error('C/C++ supervised task cancellation is unavailable.'));
    const operation = new Promise((resolve, reject) => {
      let settled = false, subscription, timer;
      const finish = error => { if (settled) return; settled = true; clearTimeout(timer); subscription?.dispose(); error ? reject(error) : resolve(); };
      subscription = processHandle.onClose(() => finish());
      if (settled) { subscription?.dispose(); return; }
      timer = setTimeout(() => finish(Error('C/C++ task exit was not confirmed after cancellation.')), options.timeoutMs || 6000);
      try { processHandle.kill('SIGTERM'); } catch (error) { finish(error); }
    });
    pending.set(this, operation); operation.then(() => pending.delete(this), () => pending.delete(this)); return operation;
  };
}
module.exports = { install, installCancellation };
