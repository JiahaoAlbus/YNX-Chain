'use strict';
const { realpath } = require('node:fs/promises');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
// Read only the genuine PTY of this backend's dedicated C++ holder. The
// correlation marker supplies no authority beyond the existing project sandbox.
function createCppTerminalDevice(processManager, TerminalProcess, env = process.env) {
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
    return { device };
  };
}
module.exports = { createCppTerminalDevice, UUID };
