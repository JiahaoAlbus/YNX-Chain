'use strict';
const { spawn } = require('node:child_process');
const { createCppTaskIntent } = require('./cpp-task-intent.cjs');

// This process, rather than the workbench backend, is the direct parent of the
// original command. Its inherited PTY is unchanged. It retains the task claim
// if it cannot prove that the exact child ended.
function supervise(argv, runtime = process, onClaim) {
  const [encodedBinding, request, nodeEnvironmentKey, command, ...args] = argv;
  if (!encodedBinding || !request || !/^YNX_CPP_SUPERVISOR_[A-F0-9]{32}$/.test(nodeEnvironmentKey || '') || !command || command.includes('\0') || args.some(value => typeof value !== 'string' || value.includes('\0'))) throw Error('Invalid C/C++ supervised task.');
  const binding = JSON.parse(Buffer.from(encodedBinding, 'base64url').toString('utf8'));
  const nodeEnvironment = JSON.parse(runtime.env[nodeEnvironmentKey] || 'null');
  if (!nodeEnvironment || typeof nodeEnvironment !== 'object' || Array.isArray(nodeEnvironment) || Object.entries(nodeEnvironment).some(([key, value]) => !/^NODE_/.test(key) || typeof value !== 'string')) throw Error('Invalid C/C++ task environment.');
  const targetEnv = { ...runtime.env, ...nodeEnvironment }; delete targetEnv[nodeEnvironmentKey];
  const journal = createCppTaskIntent(binding); journal.claimSupervisor(request); onClaim?.();
  const child = spawn(command, args, { cwd: runtime.cwd(), env: targetEnv, stdio: 'inherit', shell: false });
  // A lost terminal must not kill the witness before it has observed the
  // child. The original child retains the OS's own SIGHUP behaviour.
  const hangup = () => {}, relay = signal => () => { if (child.exitCode === null && child.signalCode === null) child.kill(signal); };
  // A terminal-generated Ctrl-C/Ctrl-\\ is already delivered to the whole
  // foreground process group. Relaying it again duplicates the user's signal.
  const terminate = relay('SIGTERM'), interrupt = runtime.stdin?.isTTY ? () => {} : relay('SIGINT'), quit = runtime.stdin?.isTTY ? () => {} : relay('SIGQUIT');
  runtime.on('SIGHUP', hangup); runtime.on('SIGTERM', terminate); runtime.on('SIGINT', interrupt); runtime.on('SIGQUIT', quit);
  let startError, identityError;
  child.once('spawn', () => {
    try { journal.recordSupervisedTarget(request, child.pid); }
    catch (error) { identityError = error; try { journal.recordBackendFailure(request, error); } catch {} }
  });
  child.once('error', error => { startError = error; });
  child.once('close', (code, signal) => {
    try {
      if (identityError) throw identityError;
      if (startError) journal.recordBackendFailure(request, startError);
      if (!journal.finish(request, { code: Number.isInteger(code) && code >= 0 && code <= 255 ? code : null, signal: typeof signal === 'string' ? signal : null, ...(startError ? { startFailed: true } : {}) })) throw Error('Original C/C++ task completion could not be recorded.');
    } catch (error) {
      try { runtime.stderr.write('C/C++ task recovery record retained: ' + error.message + '\n'); } catch {}
      runtime.exitCode = 1; return;
    } finally { runtime.removeListener('SIGHUP', hangup); runtime.removeListener('SIGTERM', terminate); runtime.removeListener('SIGINT', interrupt); runtime.removeListener('SIGQUIT', quit); }
    if (startError) { runtime.exitCode = 1; return; }
    if (signal) {
      try { runtime.kill(runtime.pid, signal); } catch { runtime.exitCode = 1; }
    } else runtime.exitCode = Number.isInteger(code) ? code : 1;
  });
  return child;
}
if (require.main === module) {
  let ownsClaim = false;
  try { supervise(process.argv.slice(2), process, () => { ownsClaim = true; }); }
  catch (error) {
    if (ownsClaim) try { const binding = JSON.parse(Buffer.from(process.argv[2] || '', 'base64url').toString('utf8')); createCppTaskIntent(binding).recordBackendFailure(process.argv[3], error); } catch {}
    try { process.stderr.write('C/C++ task supervision unavailable: ' + error.message + '\n'); } catch {} process.exitCode = 1;
  }
}
module.exports = { supervise };
