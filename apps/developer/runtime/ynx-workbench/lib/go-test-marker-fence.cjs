'use strict';
// Owned test markers are applied synchronously, without TaskService's async
// task-list lookup crossing a workspace change. Other task events pass through.
function install(watcher,workspace,problems,URI,documents,files,options={}){
 const created=watcher?.onTaskCreatedEmitter,output=watcher?.onOutputProcessedEmitter,exited=watcher?.onTaskExitEmitter;
 if(!created || !output || !exited || typeof workspace?.onWorkspaceChanged!=='function' || typeof documents?.onDidChangeTextDocument!=='function' || typeof files?.onDidFilesChange!=='function' || typeof problems?.setMarkers!=='function')throw Error('Go test marker fence contract is unavailable.');
 const oldCreated=created.fire,oldOutput=output.fire,oldExited=exited.fire,tasks=new Map(),owners=new Set(),latestCompiler=new Map(),retired=new Map(),ambiguous=new Map();let epoch=0,disposed=false;
 const identity=(scope,target,runId,stage,execution)=>JSON.stringify([scope,target,runId,stage,execution]);
 const rememberRetired=(id,signature)=>{let values=retired.get(id);if(!values){values=new Set();retired.set(id,values);}values.add(signature);};
 const root=()=>{const roots=workspace.tryGetRoots?.();return Array.isArray(roots)&&roots.length===1?roots[0].resource?.toString():undefined;};
 const current=()=>workspace.workspace?.resource?.toString();
 const stalePrefix='[YNX] A file change was observed; verify this location. ';
 const stale=marker=>({...marker,message:typeof marker.message==='string'&&marker.message.startsWith(stalePrefix)?marker.message:stalePrefix+String(marker.message||'')});
 const inProject=uri=>{try{const scope=root();return !!scope&&new URI(scope).isEqualOrParent(uri);}catch{return false;}};
 function clear(owner){for(const item of problems.findMarkers({owner}))problems.setMarkers(new URI(item.uri),owner,[]);}
 const changed=workspace.onWorkspaceChanged(()=>{epoch++;tasks.clear();latestCompiler.clear();for(const owner of owners)clear(owner);owners.clear();});
 const edited=documents.onDidChangeTextDocument(event=>{
  let uri;try{const value=event?.model?.uri;uri=typeof value==='string'?value:value?.toString();}catch{return;}
  if(typeof uri!=='string'||!uri)return;let resource;try{resource=new URI(uri);}catch{return;}if(!inProject(resource))return;
  for(const task of tasks.values()){task.edited.add(uri);task.projectChanged=true;}
  for(const owner of owners){const existing=problems.findMarkers({owner}),uris=new Set(existing.map(item=>item.uri));
   for(const value of uris)problems.setMarkers(new URI(value),owner,value===uri?[]:existing.filter(item=>item.uri===value).map(item=>stale(item.data)));
  }
 });
 const diskChanged=files.onDidFilesChange(event=>{
  if(!Array.isArray(event?.changes))return;
  const changes=event.changes.filter(change=>change?.resource?.scheme==='file' && (inProject(change.resource) || change.type===2 && root() && change.resource.isEqualOrParent(new URI(root()))));
  if(!changes.length)return;
  for(const task of tasks.values())task.projectChanged=true;
  for(const owner of owners){
   const existing=problems.findMarkers({owner}),uris=new Set(existing.map(item=>item.uri));
   for(const value of uris)problems.setMarkers(new URI(value),owner,existing.filter(item=>item.uri===value).map(item=>stale(item.data)));
  }
 });
 function onCreated(event){
  if(event?.config?.type==='ynx-go'&&['build','test'].includes(event.config.stage)&&event.ctx===current()&&event.config._scope===root()){
   const target=event.config.target,signature=identity(event.config._scope,target,event.config.runId,event.config.stage,event.config.__ynxGoExecution),previous=tasks.get(event.taskId),key=JSON.stringify([event.config._scope,event.taskId]);
   if(retired.get(event.taskId)?.has(signature)||previous?.signature===signature)return oldCreated.call(this,event);
   const pending=ambiguous.get(key);if(pending){pending.add(signature);return oldCreated.call(this,event);}
   if(previous){tasks.delete(event.taskId);ambiguous.set(key,new Set([previous.signature,signature]));try{Promise.resolve(options.onAmbiguous?.()).catch(()=>{});}catch{}return oldCreated.call(this,event);}
   tasks.set(event.taskId,{epoch,ctx:event.ctx,scope:event.config._scope,target,runId:event.config.runId,stage:event.config.stage,execution:event.config.__ynxGoExecution,signature,edited:new Set(),projectChanged:false});
   if(typeof target==='string')latestCompiler.set(JSON.stringify([event.config._scope,target]),event.taskId);
  }
  return oldCreated.call(this,event);
 }
 function onOutput(event){
  const rows=event?.problems;
  if(!Array.isArray(rows)||!rows.length)return oldOutput.call(this,event);
  const owned=[],other=[];for(const row of rows){const owner=row?.description?.owner;(typeof owner==='string'&&(owner.startsWith('ynx-go-test:')||owner.startsWith('ynx-go:'))?owned:other).push(row);}
  if(!owned.length)return oldOutput.call(this,event);
  if(other.length)oldOutput.call(this,{...event,problems:other});
  const task=tasks.get(event.taskId);if(disposed||!task||task.epoch!==epoch||task.ctx!==event.ctx||current()!==task.ctx||root()!==task.scope)return;
  const config=event.config;
  if(typeof task.runId!=='string'||!task.runId||config?.type!=='ynx-go'||config?.runId!==task.runId||config?.stage!==task.stage||config?.target!==task.target||config?._scope!==task.scope||config?.__ynxGoExecution!==task.execution)return;
  const base=new URI(task.scope).path.toString();
  for(const item of owned){const owner=item.description.owner;
   if(owner.startsWith('ynx-go:')&&(owner!=='ynx-go:'+JSON.stringify([task.scope,task.target])||latestCompiler.get(JSON.stringify([task.scope,task.target]))!==event.taskId))continue;
   if(!item.marker){clear(owner);owners.delete(owner);continue;}
   const resource=item.resource, value=resource?.path?.toString();
   if(resource?.scheme!=='file'||typeof value!=='string'||!value.startsWith(base.endsWith('/')?base:base+'/'))continue;
   const document=documents.getTextDocument?.(resource.toString());
   if(task.edited.has(resource.toString())||document?.dirty)continue;
   if(item.description.applyTo===1&&!document||item.description.applyTo===2&&document)continue;
   const existing=problems.findMarkers({owner}).filter(entry=>entry.uri===resource.toString()).map(entry=>entry.data);
   problems.setMarkers(resource,owner,[...existing,task.projectChanged?stale(item.marker):item.marker]);owners.add(owner);
  }
 }
 function onExited(event){
  const config=event?.config,id=event?.taskId,task=tasks.get(id);
  const outcome=Number.isInteger(event?.code)||Number.isInteger(event?.signal)||typeof event?.signal==='string'&&event.signal.length>0;
  if(outcome&&config?.type==='ynx-go'&&typeof config.runId==='string'&&config.runId&&event.ctx===config._scope){
   const key=JSON.stringify([config._scope,id]),pending=ambiguous.get(key),signature=identity(config._scope,config.target,config.runId,config.stage,config.__ynxGoExecution);
   if(pending?.has(signature)){pending.delete(signature);rememberRetired(id,signature);if(!pending.size){ambiguous.delete(key);try{Promise.resolve(options.onResolved?.()).catch(()=>{});}catch{}}}
  }
  if(!task?.runId||event?.ctx===task.ctx&&config?.type==='ynx-go'&&config?.runId===task.runId&&config?.stage===task.stage&&config?.target===task.target&&config?._scope===task.scope&&config?.__ynxGoExecution===task.execution){if(task?.runId)rememberRetired(id,task.signature);tasks.delete(id);}
  return oldExited.call(this,event);
 }
 created.fire=onCreated;output.fire=onOutput;exited.fire=onExited;
 return ()=>{if(disposed)return;disposed=true;changed.dispose();edited.dispose();diskChanged.dispose();if(created.fire===onCreated)created.fire=oldCreated;if(output.fire===onOutput)output.fire=oldOutput;if(exited.fire===onExited)exited.fire=oldExited;tasks.clear();latestCompiler.clear();retired.clear();ambiguous.clear();};
}
module.exports={install};
