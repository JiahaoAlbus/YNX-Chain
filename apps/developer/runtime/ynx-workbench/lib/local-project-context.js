'use strict';
const { pathToFileURL } = require('node:url');

function localProjectContext(env, platform) {
  if(env.YNX_WORKSPACE_MODE!=='local')return {mode:'hosted'};
  return {mode:'local',platform,workspace:env.YNX_LOCAL_WORKSPACE,
    workspaceUri:pathToFileURL(env.YNX_LOCAL_WORKSPACE).href,
    ...(env.YNX_LOCAL_PROJECT_ID ? {projectId:env.YNX_LOCAL_PROJECT_ID} : {}),
    pythonDefault:env.YNX_IDE_PYTHON_ENTRY};
}
module.exports={localProjectContext};
