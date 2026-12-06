'use strict';
const fs = require('node:fs');
const { join, isAbsolute } = require('node:path');
const { fileURLToPath } = require('node:url');
const { randomBytes } = require('node:crypto');
const { createCppTaskIntent } = require('./cpp-task-intent.cjs');
const { createBackendLiveness } = require('./cpp-task-liveness');
const { createWindowsTaskChannel } = require('./cpp-windows-task-channel.cjs');
const installed = new WeakSet();
const cancellationInstalled = new WeakSet();
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function install(prototype, options = {}) {
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const original = prototype.getResolvedCommand, originalRun = prototype.run, display = prototype.getCommand, originals = new WeakMap(), leases = new WeakMap();
  const env = options.env || process.env, executable = options.node || process.execPath;
  const script = options.script || join(env.THEIA_APP_PROJECT_PATH || '', 'lib/backend/cpp-task-supervisor.cjs');
  const windowsProxy = options.windowsProxy || join(env.THEIA_APP_PROJECT_PATH || '', 'lib/backend/cpp-windows-task-proxy.cjs');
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
    const selected = platform === 'win32' ? windowsProxy : script;
    if (!UUID.test(config.__ynxExecutionRequest || '') || typeof config._scope !== 'string' || fileURLToPath(config._scope) !== root || !isAbsolute(executable) || !isAbsolute(selected)) throw Error('C/C++ task supervision is unavailable for this project.');
    const stat = fs.lstatSync(selected), actual = fs.realpathSync(selected);
    if (!stat.isFile() || stat.isSymbolicLink() || (platform === 'win32' ? actual.toLowerCase() !== selected.toLowerCase() : actual !== selected)) throw Error('C/C++ task supervisor is not a verified runtime file.');
    if (resolved.commandLine && platform !== 'win32' || typeof resolved.command !== 'string' || !Array.isArray(resolved.args) || resolved.args.some(value => typeof value !== 'string') || platform === 'win32' && resolved.commandLine !== undefined && (typeof resolved.commandLine !== 'string' || resolved.commandLine.includes('\0'))) throw Error('C/C++ task command cannot be supervised.');
    const lease = reconnectable ? leases.get(config) || options.liveness : undefined;
    if (reconnectable && !lease) throw Error('C/C++ backend liveness is unavailable.');
    const targetEnv = { ...(resolved.options?.env || process.env) }, nodeEnvironment = {};
    for (const key of Object.keys(targetEnv)) if (platform === 'win32' ? /^NODE_/i.test(key) : key.startsWith('NODE_')) { nodeEnvironment[key] = targetEnv[key]; delete targetEnv[key]; }
    // The product build's supervisor and any trusted system interpreter it
    // launches must not load caller-supplied code before validating output.
    // Do not change the environment of user-defined supervised tasks.
    if (platform === 'darwin' && config.type === 'ynx-cpp-build-v1')
      for (const key of Object.keys(targetEnv)) if (/^(?:DYLD_|PYTHON)/.test(key)) delete targetEnv[key];
    for (const key of Object.keys(targetEnv)) if (/^YNX_WINDOWS_(?:PROJECT|TASK)_PIPE$/i.test(key)) delete targetEnv[key];
    if (platform === 'win32') {
      createWindowsTaskChannel(env); // Validate the trusted owner binding before dispatch.
      for (const key of Object.keys(targetEnv)) if (/^YNX_CPP_OWNER_(?:PIPE|CAPABILITY)$/i.test(key)) delete targetEnv[key];
      targetEnv.YNX_CPP_OWNER_PIPE = env.YNX_CPP_OWNER_PIPE; targetEnv.YNX_CPP_OWNER_CAPABILITY = env.YNX_CPP_OWNER_CAPABILITY;
      let windowsKey; do { windowsKey = 'YNX_CPP_WINDOWS_' + randomBytes(16).toString('hex').toUpperCase(); } while (Object.keys(targetEnv).some(key => key.toUpperCase() === windowsKey));
      targetEnv[windowsKey] = JSON.stringify({ node: nodeEnvironment, ...(resolved.commandLine !== undefined ? { commandLine: resolved.commandLine } : {}) });
      const wrapped = { ...resolved, command: executable, args: [selected, windowsKey, config.__ynxExecutionRequest, resolved.command, ...resolved.args], options: { ...resolved.options, env: targetEnv } };
      originals.set(wrapped, resolved); return wrapped;
    }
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
  const original = prototype.kill, platform = options.platform || process.platform, env = options.env || process.env, pending = new WeakMap(), owners = new WeakMap();
  prototype.kill = function () {
    if (pending.has(this)) {
      if (this.options?.config?.__ynxCppSupervision !== 1 || platform === 'win32' && this.options?.config?.__ynxExecutionRequest !== owners.get(this)) return Promise.reject(Error('Original task cancellation identity changed.'));
      return pending.get(this);
    }
    // Local macOS already has an identity-checked descendant cleanup helper.
    if (this.options?.config?.__ynxCppSupervision !== 1 || platform === 'darwin' && env.YNX_WORKSPACE_MODE === 'local') return original.call(this);
    const processHandle = this.process;
    const originalRequest = this.options?.config?.__ynxExecutionRequest;
    if (platform === 'win32') owners.set(this, originalRequest);
    if (!processHandle || typeof processHandle.onClose !== 'function' || platform !== 'win32' && typeof processHandle.kill !== 'function') return Promise.reject(Error('C/C++ supervised task cancellation is unavailable.'));
    const operation = new Promise((resolve, reject) => {
      let settled = false, subscription, timer;
      const finish = (error, failed = false) => { if (settled) return; settled = true; clearTimeout(timer); if (!failed) subscription?.dispose(); failed ? reject(error) : resolve(); };
      subscription = processHandle.onClose(() => {
        if (platform === 'win32' && (this.options?.config?.__ynxCppSupervision !== 1 || this.options?.config?.__ynxExecutionRequest !== originalRequest)) {
          if (!settled) finish(Error('Original task cancellation identity changed.'), true);
          return;
        }
        if (!settled) { finish(); return; }
        // A failed receipt is not permission to resend cancellation. A later
        // close from this exact process reconciles the retained operation.
        subscription?.dispose(); pending.set(this, Promise.resolve());
      });
      if (settled) { subscription?.dispose(); return; }
      timer = setTimeout(() => finish(Error('C/C++ task exit was not confirmed after cancellation.'), true), options.timeoutMs || 6000);
      if (platform === 'win32') {
        const request = originalRequest;
        if (!UUID.test(request || '')) return finish(Error('Original task cancellation identity is unavailable.'), true);
        try {
          const channel = options.channel || (env.YNX_WINDOWS_TASK_PIPE === '10' ? require('./cpp-windows-task-relay-channel.cjs').inheritedTaskRelay(env) : createWindowsTaskChannel(env));
          const send = async () => { for (let attempt = 0;; attempt++) { if (settled) return; try { return await channel.call({ op: 'cancel', request }); } catch (error) { if (settled) return; if (error?.sent !== false || attempt >= 9) throw error; await new Promise(resolve => setTimeout(resolve, 75)); } } };
          send().then(reply => { if (!settled && (reply?.op !== 'control-accepted' || reply.request !== request)) finish(Error('Original task cancellation is unknown.'), true); }, error => finish(error, true));
        } catch (error) { finish(error, true); }
      } else try { processHandle.kill('SIGTERM'); } catch (error) { finish(error, true); }
    });
    pending.set(this, operation); return operation;
  };
}
module.exports = { install, installCancellation };
