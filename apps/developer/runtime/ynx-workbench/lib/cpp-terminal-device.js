'use strict';
const { realpath } = require('node:fs/promises');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
// Read only the genuine PTY of this backend's dedicated C++ holder. The
// correlation marker supplies no authority beyond the existing project sandbox.
function createCppTerminalInspection(processManager, TerminalProcess, env = process.env) {
  return async (id, request, workspace) => {
    if (process.platform !== 'darwin' || env.YNX_WORKSPACE_MODE !== 'local' || !UUID.test(request || '') || !Number.isSafeInteger(id) || id < 0 || workspace !== env.YNX_LOCAL_WORKSPACE)
      throw Error('C/C++ terminal scope is invalid');
    const terminal = processManager.get(id), options = terminal?.options, native = terminal?.terminal, pid = terminal?.pid, device = native?.ptsName;
    const owned = () => terminal instanceof TerminalProcess && terminal.options === options && !options?.isPseudo && options?.command === '/usr/bin/tail' &&
      JSON.stringify(options.args) === '["-f","/dev/null"]' && options.options?.env?.YNX_CPP_DEBUG_TERMINAL === request && options.options.cwd === workspace;
    if (!owned() || await realpath(workspace) !== workspace)
      throw Error('C/C++ terminal is not owned by this request');
    if (!owned() || processManager.get(id) !== terminal || !Number.isSafeInteger(pid) || pid <= 1 || terminal.pid !== pid || terminal.terminal !== native || native?.ptsName !== device || !/^\/dev\/ttys[0-9]+$/.test(device || ''))
      throw Error('C/C++ terminal has changed or ended');
    return { terminal, native, pid, device, owned };
  };
}
function createCppTerminalDevice(processManager, TerminalProcess, env = process.env) {
  const inspect = createCppTerminalInspection(processManager, TerminalProcess, env);
  return async (...args) => ({ device: (await inspect(...args)).device });
}
// The receipt belongs to this backend's exact TerminalProcess object. A lost
// RPC or backend restart is unknown; neither authorizes a second kill.
function createCppTerminalTerminator(processManager, TerminalProcess, env = process.env) {
  const inspect = createCppTerminalInspection(processManager, TerminalProcess, env), operations = new Map();
  return (id, request, workspace) => {
    if (process.platform !== 'darwin' || env.YNX_WORKSPACE_MODE !== 'local' || !UUID.test(request || '') || !Number.isSafeInteger(id) || id < 0 || workspace !== env.YNX_LOCAL_WORKSPACE)
      return Promise.reject(Error('C/C++ terminal scope is invalid'));
    const previous = operations.get(request);
    if (previous) {
      if (previous.id !== id || previous.workspace !== workspace) return Promise.reject(Error('C/C++ terminal close identity changed'));
      try {
        const current = processManager.get(id);
        if (previous.original && current && (current !== previous.original.terminal || current.terminal !== previous.original.native || current.pid !== previous.original.pid))
          return Promise.reject(Error('C/C++ terminal close identity changed'));
      } catch { return Promise.reject(Error('C/C++ terminal close identity changed')); }
      return previous.result;
    }
    if (operations.size >= 1024) return Promise.reject(Error('C/C++ terminal close inventory is full'));
    const entry = { id, workspace };
    entry.result = Promise.resolve().then(async () => {
      const original = await inspect(id, request, workspace), terminal = original.terminal;
      entry.original = original;
      if (processManager.get(id) !== terminal || !original.owned() || terminal.pid !== original.pid || terminal.terminal !== original.native || original.native?.ptsName !== original.device)
        throw Error('C/C++ terminal identity changed before close');
      if (typeof terminal.onExit !== 'function' || typeof terminal.kill !== 'function') throw Error('C/C++ terminal exit evidence is unavailable');
      return new Promise((resolve, reject) => {
        let subscription, exited = false;
        const current = () => {
          try { return processManager.get(id) === terminal && original.owned() && terminal.pid === original.pid && terminal.terminal === original.native && original.native?.ptsName === original.device; }
          catch { return false; }
        };
        try {
          subscription = terminal.onExit(() => {
            exited = true; subscription?.dispose();
            if (!current()) reject(Error('C/C++ terminal identity changed before exit')); else resolve({ exited: true, request });
          });
          if (exited) { subscription?.dispose(); return; }
          if (!current())
            throw Error('C/C++ terminal identity changed before close');
          terminal.kill();
        } catch (error) { subscription?.dispose(); reject(error); }
      });
    });
    // Preserve the operation, including a rejected or unresolved outcome.
    operations.set(request, entry); return entry.result;
  };
}
module.exports = { createCppTerminalDevice, createCppTerminalTerminator, UUID };
