'use strict';
const { randomUUID } = require('node:crypto');
const { fileURLToPath } = require('node:url');
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

// Generated TypeScript tasks inherit the host environment; they do not supply
// task-specific variables or platform-specific process overrides.
function validTsExecutionOptions(config) {
  if (config.executionType !== undefined && config.executionType !== 'process') return false;
  if (['windows', 'osx', 'linux'].some(key => config[key] !== undefined)) return false;
  const options = config.options;
  if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options))) return false;
  const overrides = options?.env;
  if (overrides === undefined) return true;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return false;
  for (const key in overrides) return false;
  return true;
}

// This backend-owned witness lives only as long as the original task server.
// A missing record or backend restart is never evidence of non-execution.
// Only the server's own pre-dispatch refusal or Task exit is conclusive.
function createTaskWitness(env, { type, requestKey, markerKey, label, exclusive = false }) {
  const entries = new Map(), boundTasks = new WeakSet();
  const root = env.YNX_WORKSPACE_MODE === 'local' ? env.YNX_LOCAL_WORKSPACE : env.YNX_CORE_WORKSPACE;
  function sameProcess(entry,task) {
    try { return !!entry.process && task?.process===entry.process && entry.process.pid===entry.pid && entry.process.id===entry.terminal; }
    catch { return false; }
  }
  function admit(config) {
    let scope;try { scope = typeof config?._scope === 'string' ? fileURLToPath(config._scope) : undefined; } catch {}
    const request=config?.[requestKey];
    if(typeof root!=='string' || scope!==root || config?._source!=='YNX' || !uuid(request) || Object.hasOwn(config,markerKey) || entries.has(request) || entries.size>=8192)
      throw Error(`Original ${label} task identity is unavailable.`);
    if(type==='ynx-typescript' && !validTsExecutionOptions(config)) {
      // This exact request was refused synchronously before calling the
      // original task server. A restart loses this proof and returns unknown.
      entries.set(request,{state:'not-started',reason:'invalid-execution'});
      throw Error('Original TypeScript task execution environment is unavailable.');
    }
    // Reservation is synchronous and precedes the original server dispatch.
    // A pending reservation remains busy until the exact owned task exits.
    if(exclusive && [...entries.values()].some(entry=>entry.state==='pending' || entry.state==='running' || entry.state==='ended' && entry.managerBound && (!entry.runSettled || !sameProcess(entry,entry.task)))) {
      entries.set(request,{state:'not-started',reason:'busy'});
      throw Error(`An ${label} task is already running or awaiting confirmation.`);
    }
    const marker=randomUUID();entries.set(request,{marker,state:'pending',scope:config._scope});
    return {...config,[markerKey]:marker};
  }
  function observe(event,task,ended,server) {
    const config=task?.options?.config,request=config?.[requestKey],entry=entries.get(request);
    if(!entry || config?.type!==type || config._source!=='YNX' || config._scope!==entry.scope || config[markerKey]!==entry.marker || !Number.isSafeInteger(task?.id) || event?.taskId!==task.id || entry.task && (entry.task!==task || entry.config!==config || entry.manager!==server?.taskManager) || entry.managerBound && !sameProcess(entry,task)) return;
    if(exclusive && !entry.managerBound)return;
    // RPC callers can serialize lookalike event objects. Only the exact task
    // object already owned by the original task manager may establish a start;
    // an exit is proof only after that exact object has been observed.
    if(!entry.task && (ended || server?.taskManager?.get?.(task.id)!==task)) return;
    entry.task=task;entry.taskId=task.id;entry.config=config;entry.manager ||= server?.taskManager;
    if(ended) { entry.state='ended'; entry.exitEvent=event; } else if(entry.state!=='ended') entry.state='running';
  }
  function query(request) {
    if(!uuid(request)) throw Error(`Invalid ${label} task identity.`);
    const entry=entries.get(request);
    if(!entry || entry.state==='pending' || entry.state==='ended' && entry.managerBound && (!entry.runSettled || !sameProcess(entry,entry.task))) return {request,status:'unknown'};
    if(entry.state==='running' && (exclusive || entry.managerBound)) {
      try {
        const task=entry.task,config=entry.config;
        if(!entry.managerBound || entry.manager?.get?.(entry.taskId)!==task || task?.id!==entry.taskId || !sameProcess(entry,task) || task?.options?.config!==config || config?.type!==type || config._source!=='YNX' || config._scope!==entry.scope || config[requestKey]!==request || config[markerKey]!==entry.marker) return {request,status:'unknown'};
      } catch { return {request,status:'unknown'}; }
    }
    if(entry.state==='not-started') return {request,status:'not-started',reason:entry.reason};
    return {request,status:entry.state,taskId:entry.taskId};
  }
  function bindManagerTask(manager,task,id) {
    const config=task?.options?.config,entry=entries.get(config?.[requestKey]);
    if(!entry || config?.type!==type || config._source!=='YNX' || config[markerKey]!==entry.marker || !Number.isSafeInteger(id) || id<0 || task.id!==id || manager?.get?.(id)!==task || boundTasks.has(task) || typeof task.onExit!=='function')return;
    const process=task.process,pid=process?.pid,terminal=process?.id;
    if(!process || typeof process!=='object' || !Number.isSafeInteger(pid) || pid<=1 || !Number.isSafeInteger(terminal) || terminal<0)return;
    entry.process=process; entry.pid=pid; entry.terminal=terminal;
    if(exclusive) {
      try {
        if(typeof process.onExit!=='function') throw Error('Original process exit observation is unavailable.');
        entry.processExitSubscription=process.onExit(()=>{entry.processExited=true;});
        if(!entry.processExitSubscription || typeof entry.processExitSubscription.dispose!=='function')throw Error('Original process exit observation is unavailable.');
        if(process.killed===true)entry.processExited=true;
      } catch(error) { entry.exitObserverUnavailable=true;entry.exitObserverError=error; }
    }
    boundTasks.add(task);entry.managerBound=true;observe({taskId:id},task,false,{taskManager:manager});
    let subscription;subscription=task.onExit(event=>{try{observe(event,task,true,{taskManager:manager});}finally{try{subscription?.dispose();}finally{try{entry.processExitSubscription?.dispose();}catch(error){entry.exitObserverError ||= error;}}}});
  }
  function noteForwarded(event,task) {
    const entry=entries.get(task?.options?.config?.[requestKey]);
    if(entry?.state==='ended' && entry.task===task && event?.taskId===entry.taskId && (!entry.managerBound || sameProcess(entry,task)))entry.forwarded=true;
  }
  async function cancel(request) {
    if(!exclusive || !uuid(request))throw Error(`Original ${label} task identity is unavailable.`);
    const entry=entries.get(request);if(entry?.cancelPromise)return entry.cancelPromise;
    const task=entry?.task,manager=entry?.manager,id=entry?.taskId,kill=task?.kill;
    const current=()=>entry?.state==='running' && !entry.processExited && !entry.exitObserverUnavailable && Number.isSafeInteger(id) && id>=0 && task?.id===id && manager?.get?.(id)===task && task?.process===entry.process && entry.process?.killed!==true && entry.process?.pid===entry.pid && entry.process?.id===entry.terminal && Number.isSafeInteger(entry.pid) && entry.pid>1 && Number.isSafeInteger(entry.terminal) && entry.terminal>=0 && task?.options?.config===entry.config && entry.config?.type===type && entry.config._source==='YNX' && entry.config._scope===entry.scope && entry.config[requestKey]===request && entry.config[markerKey]===entry.marker && task.kill===kill && typeof kill==='function';
    if(!current())throw Error(`Original ${label} task identity is unavailable.`);
    let dispatched=false;
    const attempt=Promise.resolve().then(()=>{if(!current())throw Error(`Original ${label} task identity is unavailable.`);dispatched=true;const result=kill.call(task);if(!result || typeof result.then!=='function')throw Error(`Original ${label} cancellation acknowledgement is unavailable.`);return result;}).then(()=>({request,status:'requested'})).catch(error=>{if(!dispatched && entry.cancelPromise===attempt)entry.cancelPromise=undefined;throw error;});
    entry.cancelPromise=attempt;return attempt;
  }
  function afterRun(server,request,result) {
    const entry=entries.get(request),event=entry?.exitEvent,task=entry?.task;
    if(!entry || result?.taskId!==entry.taskId)return;
    if(entry.state!=='ended') { entry.runSettled=true; return; }
    if(entry.forwarded) { entry.runSettled=true; return; }
    if(entry.replaying || !event || event.taskId!==entry.taskId || server.taskManager!==entry.manager || server.taskManager?.get?.(entry.taskId)!==task || entry.managerBound && !sameProcess(entry,task))return;
    // The runner returned after the original Task had already emitted exit,
    // before TaskServer subscribed. Replay that exact event only after the
    // server's normal created event, and retire only its still-owned object.
    entry.replaying=true;server.taskManager.delete(task);server.fireTaskExitedEvent(event,task);
    server.removedCachedProblemCollector?.(event.ctx || '',event.taskId);server.disposeByTaskId?.(event.taskId);entry.runSettled=true;
  }
  return {admit,observe,query,cancel,bindManagerTask,noteForwarded,afterRun};
}
function createTsTaskWitness(env=process.env) { return createTaskWitness(env,{type:'ynx-typescript',requestKey:'ynxTsRequest',markerKey:'__ynxTsWitness',label:'TypeScript'}); }
function createEvmTaskWitness(env=process.env) { return createTaskWitness(env,{type:'ynx-evm',requestKey:'ynxEvmRequest',markerKey:'__ynxEvmWitness',label:'EVM',exclusive:true}); }
function install(prototype,witness,type='ynx-typescript') {
  const run=prototype.run,created=prototype.fireTaskCreatedEvent,exited=prototype.fireTaskExitedEvent;
  prototype.run=async function(config,...args){if(config?.type!==type)return run.call(this,config,...args);const admitted=witness.admit(config),result=await run.call(this,admitted,...args);witness.afterRun(this,admitted[type==='ynx-evm'?'ynxEvmRequest':'ynxTsRequest'],result);return result;};
  prototype.fireTaskCreatedEvent=function(event,task){witness.observe(event,task,false,this);return created.call(this,event,task);};
  prototype.fireTaskExitedEvent=function(event,task){witness.observe(event,task,true,this);witness.noteForwarded(event,task);return exited.call(this,event,task);};
}
function installManager(prototype,witness,type) {
  const register=prototype.register;
  prototype.register=function(task,...args) {
    const id=register.call(this,task,...args),manager=this;
    if(task?.options?.config?.type===type) queueMicrotask(()=>{try{witness.bindManagerTask(manager,task,id);}catch{/* Unconfirmed remains UNKNOWN. */}});
    return id;
  };
}
module.exports={createTsTaskWitness,createEvmTaskWitness,install,installManager};
