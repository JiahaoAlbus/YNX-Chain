'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { fileURLToPath } = require('node:url');
const { randomUUID } = require('node:crypto');
const { createGoTestJsonStream } = require('./go-test-events.cjs');
const sessions = new WeakMap(), marker = Symbol('ynxGoTestOriginal'), installed = new WeakSet();
function eligible(config, env) {
  if (env.YNX_WORKSPACE_MODE !== 'local' || !/^go version go1\.25\.7 (?:darwin|linux|windows)\/(?:arm64|amd64)$/.test(env.YNX_IDE_GO_VERSION||'') || config?.type !== 'ynx-go' || config.stage !== 'test' || config._source !== 'YNX Go' || config.executionType !== 'process' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(config.runId||'')) return false;
  const root = env.YNX_LOCAL_WORKSPACE, target = config.target;
  if (typeof root !== 'string' || !path.isAbsolute(root) || typeof target !== 'string' || (target !== '.' && (path.isAbsolute(target) || /[\\:\u0000-\u001f\u007f]/.test(target) || target.split('/').some(x => !x || x === '.' || x === '..')))) return false;
  try { if (fileURLToPath(config._scope) !== root) return false; } catch { return false; }
  if (!env.YNX_IDE_GO_ENTRY || config.command !== env.YNX_IDE_GO_ENTRY || config.options?.cwd !== path.join(root, target)) return false;
  const args = config.args;
  return Array.isArray(args) && (JSON.stringify(args) === JSON.stringify(['test','-count=1','-v','.']) || JSON.stringify(args) === JSON.stringify(['test','-mod=readonly','-count=1','-v','.']));
}
function installTerminal(prototype) {
  if(installed.has(prototype))return;
  const original=prototype.createPseudoTerminal;if(typeof original!=='function')throw Error('Go test PTY contract is unavailable.');
  prototype.createPseudoTerminal=function(command,options,ring){
    const session=options?.[marker];if(!session)return original.call(this,command,options,ring);
    if(!ring || typeof ring.enq!=='function')throw Error('Go test output buffer is unavailable.');
    const enqueue=ring.enq,decoder=createGoTestJsonStream();let raw=false, outputEndsInCR=false;
    const terminalText=text=>{
      const result=session.lineEnding==='\r\n' ? text.replace(/\n/g,(_match,index)=> (index ? text[index-1]==='\r' : outputEndsInCR) ? '\n' : '\r\n') : text;
      if(text.length)outputEndsInCR=text.endsWith('\r');
      return result;
    };
    const reportIncomplete=()=>{if(session.degraded&&!session.warned){session.warned=true;enqueue.call(ring,'\r\n[YNX] Go test diagnostics incomplete. Check the original task terminal output.\r\n');}};
    session.reportIncomplete=reportIncomplete;
    ring.enq=function(data,...rest){
      if(typeof data==='string' && /^\x1b\]133;[^\x07]*\x07$/.test(data))return enqueue.call(this,data,...rest);
      if(raw || typeof data!=='string'){session.degraded=true;const result=enqueue.call(this,data,...rest);reportIncomplete();return result;}
      if(data.includes('\r\n')||(session.trailingCR&&data.startsWith('\n')))session.lineEnding='\r\n';
      else if(data.includes('\n')&&!session.lineEnding)session.lineEnding='\n';
      session.trailingCR=data.endsWith('\r');
      let part;try{part=decoder.write(data);}catch{raw=true;session.degraded=true;const result=enqueue.call(this,data,...rest);reportIncomplete();return result;}
      session.degraded ||= part.degraded;
      if(session.diagnostics.length+part.diagnostics.length<=1024){session.diagnostics.push(...part.diagnostics);session.pending.push(...part.diagnostics);try{session.flush?.();}catch{session.degraded=true;}}else session.degraded=true;
      if(part.output)enqueue.call(this,terminalText(part.output),...rest);
      reportIncomplete();
    };
    const spawned=original.call(this,command,options,ring);
    spawned.terminal?.onExit(()=>{if(!raw){const tail=decoder.finish();session.degraded ||= tail.degraded;if(tail.output)enqueue.call(ring,tail.output);reportIncomplete();}session.closed=true;});
    return spawned;
  };
  installed.add(prototype);
}
function createRunner(delegate, env = process.env) {
  const completed = new Map(), latest = new Map();
  return { async run(config, ctx) {
    if (!eligible(config, env)) return delegate.run(config, ctx);
    const root=env.YNX_LOCAL_WORKSPACE,project=env.YNX_LOCAL_PROJECT_ID,entry=env.YNX_IDE_GO_ENTRY,version=env.YNX_IDE_GO_VERSION;
    let realRoot,rootStat;try{realRoot=fs.realpathSync(root);rootStat=fs.statSync(realRoot,{bigint:true});if(!rootStat.isDirectory())return delegate.run(config,ctx);}catch{return delegate.run(config,ctx);}
    const snapshot=()=>JSON.stringify([config.type,config.stage,config._source,config.executionType,config._scope,config.runId,config.target,config.command,config.args,config.options?.cwd,config.options?.env]);
    const identity=snapshot();
    const same=()=>{try{const current=fs.statSync(root,{bigint:true});return env.YNX_WORKSPACE_MODE==='local'&&env.YNX_LOCAL_WORKSPACE===root&&env.YNX_LOCAL_PROJECT_ID===project&&env.YNX_IDE_GO_ENTRY===entry&&env.YNX_IDE_GO_VERSION===version&&identity===snapshot()&&current.dev===rootStat.dev&&current.ino===rootStat.ino&&fs.realpathSync(root)===realRoot;}catch{return false;}};
    const modified = {...config, args:[...config.args.slice(0,-1).map(x => x === '-v' ? '-json' : x),'-fullpath',config.args.at(-1)],options:{...config.options,env:{...config.options.env}}};
    const session = { diagnostics:[], pending:[], degraded:false, original:config, modified, ctx, root, realRoot, project, same, completed, latest, closed:false, cancelled:false, owner:'ynx-go-test:'+randomUUID() };
    session.generation = { owner: session.owner, didPublish: false };
    const runner = Object.create(delegate);
    runner.getResolvedCommand=function(taskConfig){if(!same())throw Error('The original Go task changed.');const options=delegate.getResolvedCommand.call(this,taskConfig);Object.defineProperty(options,marker,{value:session});return options;};
    runner.taskFactory=function(options){
      const task=delegate.taskFactory(options),process=task.process,terminalId=process?.id,pid=process?.pid;
      session.task=task;session.process=process;session.terminalId=terminalId;session.pid=pid;
      task.onExit(event=>{if(task.process===process&&process?.id===terminalId&&process?.pid===pid&&event?.taskId===task.id&&event.ctx===ctx&&event.config===modified&&event.processId===terminalId)session.exitEvidence=event;});
      return task;
    };
    const task = await delegate.run.call(runner, modified, ctx);
    const kill=task.kill;
    if(typeof kill==='function')task.kill=function(...args){session.cancelled=true;session.pending.length=0;return kill.apply(this,args);};
    sessions.set(task, session); return task;
  }};
}
function getSession(task) { return sessions.get(task); }
function installServer(prototype, URI) {
  const created=prototype.fireTaskCreatedEvent,run=prototype.run,exited=prototype.fireTaskExitedEvent;
  prototype.fireTaskExitedEvent=function(event,task){const session=sessions.get(task);if(session&&event?.taskId===task.id)session.forwarded=true;return exited.call(this,event,task);};
  prototype.run=async function(...args){
    const info=await run.apply(this,args),task=this.taskManager?.get(info?.taskId),session=sessions.get(task),e=session?.exitEvidence;
    if(session&&!session.forwarded&&e&&session.task===task&&task.process===session.process&&e.taskId===info.taskId&&e.ctx===session.ctx&&e.config===session.modified&&e.processId===session.terminalId){
      this.taskManager.delete(task);this.fireTaskExitedEvent(e,task);this.removedCachedProblemCollector?.(e.ctx||'',e.taskId);this.disposeByTaskId?.(e.taskId);session.complete?.();
    }
    return info;
  };
  prototype.fireTaskCreatedEvent=function(event,task) {
    const result=created.call(this,event,task), session=sessions.get(task);
    if (!session || !session.same() || task.id!==event?.taskId || task.options?.config!==session.modified || task.context!==session.ctx || this.taskManager?.get(task.id)!==task) return result;
    // A test run covers one configured package, not every package in the
    // project. Only a later run of that same target retires its old markers.
    const root=path.resolve(session.original.options.cwd), server=this, key=JSON.stringify([session.root,session.project,session.ctx,session.original.target]);
    const old=session.completed.get(key)||[];session.completed.delete(key);
    const previous=session.latest.get(key);session.latest.set(key,session.generation);
    if(previous?.didPublish)old.push(previous.owner);
    for(const owner of new Set(old))server.fireTaskOutputProcessedEvent({taskId:task.id,ctx:session.ctx,config:session.original,problems:[{description:{owner,applyTo:0}}]});
    let done=false;const remember=()=>{if(session.generation.didPublish&&session.latest.get(key)===session.generation){const list=session.completed.get(key)||[];if(!list.includes(session.owner))list.push(session.owner);session.completed.set(key,list);}};
    session.complete=()=>{if(done)return;done=true;remember();};
    task.onExit(session.complete);
    session.flush=()=>{
      if(!session.same()||session.latest.get(key)!==session.generation){session.pending.length=0;return;}
      const incomplete=()=>{session.degraded=true;session.reportIncomplete?.();};
      while(session.pending.length && (!session.closed || !!session.exitEvidence) && !session.cancelled && server.taskManager?.get(task.id)===task) {
        const item=session.pending.shift();if(typeof item.file!=='string'||!path.isAbsolute(item.file)){incomplete();continue;}
        const file=path.resolve(item.file);
        let actual;try{actual=fs.realpathSync(file);if(!fs.statSync(actual).isFile()){incomplete();continue;}}catch{incomplete();continue;}
        const within=path.relative(session.realRoot,actual);if(!session.same()){session.pending.length=0;return;}
        if(!within||within==='..'||within.startsWith('..'+path.sep)||path.isAbsolute(within)){incomplete();continue;}
        const problem={resource:URI.fromFilePath(file),description:{owner:session.owner,applyTo:0},marker:{severity:1,source:'Go test',message:`${item.test}: ${item.message}`,range:{start:{line:item.line-1,character:0},end:{line:item.line-1,character:2147483647}}}};
        session.generation.didPublish=true;server.fireTaskOutputProcessedEvent({taskId:task.id,ctx:session.ctx,config:session.original,problems:[problem]});if(done)remember();
      }
    };
    session.flush();return result;
  };
}
module.exports = { createRunner, getSession, eligible, installServer, installTerminal };
