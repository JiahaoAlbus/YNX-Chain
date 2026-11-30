'use strict';
const { randomUUID } = require('node:crypto');
const { fileURLToPath } = require('node:url');
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

// This backend-owned witness lives only as long as the original task server.
// A missing record or backend restart is never evidence of non-execution.
// Only the server's own pre-dispatch refusal or Task exit is conclusive.
function createTaskWitness(env, { type, requestKey, markerKey, label, exclusive = false }) {
  const entries = new Map();
  const root = env.YNX_WORKSPACE_MODE === 'local' ? env.YNX_LOCAL_WORKSPACE : env.YNX_CORE_WORKSPACE;
  function admit(config) {
    let scope;try { scope = typeof config?._scope === 'string' ? fileURLToPath(config._scope) : undefined; } catch {}
    const request=config?.[requestKey];
    if(typeof root!=='string' || scope!==root || config?._source!=='YNX' || !uuid(request) || Object.hasOwn(config,markerKey) || entries.has(request) || entries.size>=8192)
      throw Error(`Original ${label} task identity is unavailable.`);
    // Reservation is synchronous and precedes the original server dispatch.
    // A pending reservation remains busy until the exact owned task exits.
    if(exclusive && [...entries.values()].some(entry=>entry.state==='pending' || entry.state==='running')) {
      entries.set(request,{state:'not-started',reason:'busy'});
      throw Error(`An ${label} task is already running or awaiting confirmation.`);
    }
    const marker=randomUUID();entries.set(request,{marker,state:'pending'});
    return {...config,[markerKey]:marker};
  }
  function observe(event,task,ended,server) {
    const config=task?.options?.config,request=config?.[requestKey],entry=entries.get(request);
    if(!entry || config?.type!==type || config._source!=='YNX' || config[markerKey]!==entry.marker || !Number.isSafeInteger(task?.id) || event?.taskId!==task.id || entry.task && entry.task!==task) return;
    // RPC callers can serialize lookalike event objects. Only the exact task
    // object already owned by the original task manager may establish a start;
    // an exit is proof only after that exact object has been observed.
    if(!entry.task && (ended || server?.taskManager?.get?.(task.id)!==task)) return;
    entry.task=task;entry.taskId=task.id;
    if(ended) entry.state='ended'; else if(entry.state!=='ended') entry.state='running';
  }
  function query(request) {
    if(!uuid(request)) throw Error(`Invalid ${label} task identity.`);
    const entry=entries.get(request);
    if(!entry || entry.state==='pending') return {request,status:'unknown'};
    if(entry.state==='not-started') return {request,status:'not-started',reason:entry.reason};
    return {request,status:entry.state,taskId:entry.taskId};
  }
  return {admit,observe,query};
}
function createTsTaskWitness(env=process.env) { return createTaskWitness(env,{type:'ynx-typescript',requestKey:'ynxTsRequest',markerKey:'__ynxTsWitness',label:'TypeScript'}); }
function createEvmTaskWitness(env=process.env) { return createTaskWitness(env,{type:'ynx-evm',requestKey:'ynxEvmRequest',markerKey:'__ynxEvmWitness',label:'EVM',exclusive:true}); }
function install(prototype,witness,type='ynx-typescript') {
  const run=prototype.run,created=prototype.fireTaskCreatedEvent,exited=prototype.fireTaskExitedEvent;
  prototype.run=async function(config,...args){return run.call(this,config?.type===type?witness.admit(config):config,...args);};
  prototype.fireTaskCreatedEvent=function(event,task){witness.observe(event,task,false,this);return created.call(this,event,task);};
  prototype.fireTaskExitedEvent=function(event,task){witness.observe(event,task,true,this);return exited.call(this,event,task);};
}
module.exports={createTsTaskWitness,createEvmTaskWitness,install};
