'use strict';
const { pathToFileURL } = require('node:url');

function localProjectContext(env, platform) {
  if(env.YNX_WORKSPACE_MODE!=='local')return {mode:'hosted'};
  return {mode:'local',platform,workspace:env.YNX_LOCAL_WORKSPACE,
    workspaceUri:pathToFileURL(env.YNX_LOCAL_WORKSPACE).href,
    ...(env.YNX_LOCAL_PROJECT_ID ? {projectId:env.YNX_LOCAL_PROJECT_ID} : {}),
    pythonDefault:env.YNX_IDE_PYTHON_ENTRY};
}
function createLocalProjectApi(processManager, TerminalProcess, env = process.env, platform = process.platform) {
  const instanceId = require('node:crypto').randomUUID();
  const { createCppTerminalDevice, createCppTerminalControl } = require('./cpp-terminal-device'), control = createCppTerminalControl(processManager, TerminalProcess, env);
  return Object.freeze({
    getContext: () => ({...localProjectContext(env, platform), instanceId}),
    getCppTerminalDevice: createCppTerminalDevice(processManager, TerminalProcess, env),
    armCppTerminalExit: control.arm,
    observeCppTerminalExit: control.observe,
    verifyCppTerminal: control.verify,
    terminateCppTerminal: control.terminate,
  });
}
module.exports={localProjectContext,createLocalProjectApi};
