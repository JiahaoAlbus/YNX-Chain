import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import vm from 'node:vm';
const require=createRequire(import.meta.url);require('reflect-metadata');
const {Task,ProcessExecution}=require('@theia/plugin-ext/lib/plugin/types-impl');
const {TasksExtImpl}=require('@theia/plugin-ext/lib/plugin/tasks/tasks');
const source=readFileSync(new URL('../../../native/ynx-cpp/src/cpp-run.cjs',import.meta.url),'utf8');
const start=source.indexOf('async function executeAndWait('),end=source.indexOf('\nfunction terminalLaunchConfiguration(',start);
assert.ok(start>=0&&end>start);const executeAndWait=vm.runInNewContext('('+source.slice(start,end)+')',{randomUUID});
function emitter(){const listeners=new Set();return{event:fn=>(listeners.add(fn),{dispose:()=>listeners.delete(fn)}),fire:value=>listeners.forEach(fn=>fn(value))};}
test('an acknowledged prepared task is abandoned once when cancelled before dispatch',async()=>{
 let release,entered,dispatches=0,abandons=0;const admitted=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>entered=resolve),ext=new TasksExtImpl({getProxy:()=>({async $executeTask(){dispatches++;}})},{}),cancelled=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancelled.event};
 const task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]),pending=executeAndWait({Task,tasks:ext},task,token,undefined,undefined,undefined,()=>{entered();return admitted;},undefined,undefined,async()=>{abandons++;});
 await ready;token.isCancellationRequested=true;release();assert.equal(await pending,undefined);assert.equal(dispatches,0);assert.equal(abandons,1);
});
test('a lost prepare acknowledgement stays unknown and is not abandoned or replayed',async()=>{
 let dispatches=0,abandons=0,unknown=0,prepares=0;const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(){dispatches++;}})},{}),cancelled=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancelled.event},task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 await assert.rejects(executeAndWait({Task,tasks:ext},task,token,()=>{unknown++;},undefined,undefined,async()=>{prepares++;throw Error('reply lost');},undefined,undefined,async()=>{abandons++;}),/admission is unknown/);assert.deepEqual({prepares,dispatches,abandons,unknown},{prepares:1,dispatches:0,abandons:0,unknown:1});
});
test('an undismissed UNKNOWN notification cannot hold the failed admission open',async()=>{
 const failure=Error('prepare reply lost'),cancelled=emitter(),task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);let request,notice,dispatches=0;
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(){dispatches++;}})},{});
 const result=executeAndWait({Task,tasks:ext},task,{isCancellationRequested:false,onCancellationRequested:cancelled.event},(error,id)=>{notice={error,id};return new Promise(()=>{});},id=>{request=id;},undefined,async()=>{throw failure;}).then(()=>null,error=>error);
 let timer;try {
  const outcome=await Promise.race([result,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('admission waited for notification dismissal')),100);})]);
  assert.equal(outcome.cause,failure);assert.equal(notice.id,request);assert.equal(notice.error,failure);assert.equal(dispatches,0);
 } finally {clearTimeout(timer);}
});
test('a synchronous partial journal write reports UNKNOWN for the original request without dispatch',async()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const {createCppTaskIntent}=require('../../../native/ynx-cpp/src/cpp-task-intent.cjs');
 const helperStart=source.indexOf('function prepareOriginal(');assert.ok(helperStart>=0);
 const prepareOriginal=vm.runInNewContext('('+source.slice(helperStart,source.indexOf('\n// Subscribe before executeTask',helperStart))+')');
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ynx-cpp-prepare-'))),root=path.join(base,'workspace'),profile=path.join(base,'profile'),id=randomUUID();
 fs.mkdirSync(root,{mode:0o700});fs.mkdirSync(profile,{mode:0o700});fs.writeFileSync(path.join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace:root,profile,projectId:id}),{mode:0o600});
 const journal=createCppTaskIntent({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:id,THEIA_CONFIG_DIR:profile});
 const original=fs.writeFileSync,failure=Error('original journal write failure');let request,notice,dispatches=0;
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(){dispatches++;}})},{}),cancelled=emitter(),task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 try {
  fs.writeFileSync=function(file,data,...args){const result=original.call(this,file,data,...args);if(typeof data==='string'&&data.includes(request))throw failure;return result;};
  await assert.rejects(executeAndWait({Task,tasks:ext},task,{isCancellationRequested:false,onCancellationRequested:cancelled.event},(error,id)=>{notice={error,id};},id=>{request=id;},undefined,id=>prepareOriginal({restoration:{assertCurrent(){}}},id,journal)),error=>error.cause===failure&&/admission is unknown/.test(error.message));
  assert.equal(notice.id,request);assert.equal(notice.error,failure);assert.equal(dispatches,0);
  assert.throws(()=>journal.assertClear(),/unresolved/);assert.equal(JSON.parse(fs.readFileSync(path.join(profile,'ynx-cpp-task-intent-v1','active','intent.json'),'utf8')).request,request);
 } finally {fs.writeFileSync=original;fs.rmSync(base,{recursive:true,force:true});}
});
test('project validation failure before journal preparation is not marked UNKNOWN',async()=>{
 const helperStart=source.indexOf('function prepareOriginal('),prepareOriginal=vm.runInNewContext('('+source.slice(helperStart,source.indexOf('\n// Subscribe before executeTask',helperStart))+')');
 const failure=Error('project is no longer current');let prepares=0,unknown=0,dispatches=0;
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(){dispatches++;}})},{}),cancelled=emitter(),task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 await assert.rejects(executeAndWait({Task,tasks:ext},task,{isCancellationRequested:false,onCancellationRequested:cancelled.event},()=>{unknown++;},undefined,undefined,id=>prepareOriginal({restoration:{assertCurrent(){throw failure;}}},id,{prepare(){prepares++;}})),error=>error===failure);
 assert.equal(prepares,0);assert.equal(unknown,0);assert.equal(dispatches,0);
});
for(const change of ['cancel','project'])test('lost abandonment acknowledgement retains the original '+change+' and UNKNOWN identity',async()=>{
 let release,entered,request,notified,dispatches=0,abandons=0;const primary=Error('project changed'),lost=Error('original abandon reply lost');
 const admitted=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>entered=resolve);
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(){dispatches++;}})},{}),cancelled=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancelled.event};
 const task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeAndWait({Task,tasks:ext},task,token,(error,id)=>{notified={error,id};},id=>{request=id;},undefined,()=>{entered();return admitted;},undefined,undefined,async()=>{abandons++;throw lost;},()=>{if(change==='project')throw primary;});
 await ready;if(change==='cancel')token.isCancellationRequested=true;release();
 await assert.rejects(pending,error=>{assert.match(error.message,/admission remains unknown/);assert.equal(error.cause,lost);if(change==='project')assert.equal(error.originalFailure,primary);return true;});
 assert.equal(notified.error,lost);assert.equal(notified.id,request);assert.equal(abandons,1);assert.equal(dispatches,0);
});
test('real TasksExt retains an observed C++ task through lost launch reply until its matching end',async()=>{
 let terminalId,terminations=0;const failure=Error('launch reply lost');
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(dto){terminalId=71;await ext.$onDidStartTask({id:terminalId,task:dto},terminalId);throw failure;},$terminateTask(){terminations++;}})},{});
 const cancelled=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancelled.event};
 const task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);let settled=false;
 const pending=executeAndWait({Task,tasks:ext},task,token).then(()=>({ok:true}),error=>({error})).then(value=>(settled=true,value));
 await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);assert.equal(ext.taskExecutions.length,1);assert.equal(terminations,0);
 token.isCancellationRequested=true;cancelled.fire();assert.equal(terminations,1);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 ext.$onDidEndTask(terminalId);const outcome=await pending;assert.equal(outcome.error,failure);assert.equal(ext.taskExecutions.length,0);
});
test('real TasksExt honors cancellation before the matching task-start event',async()=>{
 let publish,rejectLaunch,terminations=0;const failure=Error('late launch reply');
 const ext=new TasksExtImpl({getProxy:()=>({$executeTask(dto){return new Promise((_resolve,reject)=>{rejectLaunch=reject;publish=()=>ext.$onDidStartTask({id:72,task:dto},72);});},$terminateTask(){terminations++;}})},{});
 const cancelled=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancelled.event};
 const task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeAndWait({Task,tasks:ext},task,token).then(()=>({ok:true}),error=>({error}));
 token.isCancellationRequested=true;cancelled.fire();await publish();assert.equal(terminations,1);cancelled.fire();assert.equal(terminations,1);
 rejectLaunch(failure);await new Promise(resolve=>setImmediate(resolve));ext.$onDidEndTask(72);const outcome=await pending;assert.equal(outcome.error,failure);
});
test('failed cancellation keeps the original task until its real end and preserves its cause',async()=>{
 let dto,terminations=0,notice,registered;const failure=Error('original terminate transport failed');
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(value){dto=value;await ext.$onDidStartTask({id:76,task:value},76);return {id:76,task:value};},$terminateTask(){terminations++;throw failure;}})},{});
 const cancelled=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancelled.event},task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 let settled=false;const pending=executeAndWait({Task,tasks:ext},task,token,(error,id)=>{notice={error,id};},id=>{registered=id;}).then(value=>(settled=true,{value}),error=>(settled=true,{error}));
 await new Promise(resolve=>setImmediate(resolve));token.isCancellationRequested=true;cancelled.fire();cancelled.fire();
 assert.equal(terminations,1);assert.equal(notice.error,failure);assert.equal(notice.id,registered);assert.equal(dto.__ynxExecutionRequest,registered);assert.equal(settled,false);
 ext.$onDidEndTask(76);assert.equal((await pending).error,failure);
});
test('legacy C++ termination without an acknowledgement remains unconfirmed until original end',async()=>{
 let dto,terminations=0,notice,request,settled=false;
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(value){dto=value;await ext.$onDidStartTask({id:77,task:value},77);return{id:77,task:value};},$terminateTask(){terminations++;}})},{});
 const cancelled=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancelled.event},task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeAndWait({Task,tasks:ext},task,token,(error,id)=>{notice={error,id};},id=>{request=id;}).then(value=>(settled=true,{value}),error=>(settled=true,{error}));
 await new Promise(resolve=>setImmediate(resolve));token.isCancellationRequested=true;cancelled.fire();cancelled.fire();
 assert.match(notice?.error?.message||'',/acknowledgement is unavailable/);assert.equal(notice.id,request);assert.equal(terminations,1);assert.equal(settled,false);assert.equal(dto.__ynxExecutionRequest,request);
 ext.$onDidEndTask(77);assert.match((await pending).error.message,/acknowledgement is unavailable/);
});
test('lost reply before start event retains original task owner, reports unknown and accepts only its later end',async()=>{
 let dto,unknown=0,unknownDetails,terminations=0;const failure=Error('lost acknowledgement');
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(value){dto=value;throw failure;},$terminateTask(){terminations++;}})},{});
 const cancelled=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancelled.event};
 const task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);let settled=false;
 const pending=executeAndWait({Task,tasks:ext},task,token,(error,request)=>{unknown++;unknownDetails={error,request};}).then(()=>({ok:true}),error=>({error})).then(value=>(settled=true,value));
 await new Promise(resolve=>setImmediate(resolve));assert.equal(unknown,1);assert.equal(unknownDetails.error,failure);assert.equal(unknownDetails.request,dto.__ynxExecutionRequest);assert.equal(settled,false);
 await ext.$onDidStartTask({id:75,task:{...dto,__ynxExecutionRequest:'unrelated'}},75);ext.$onDidEndTask(75);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 token.isCancellationRequested=true;cancelled.fire();assert.equal(terminations,0);
 await ext.$onDidStartTask({id:73,task:dto},73);assert.equal(terminations,1);assert.equal(settled,false);
 ext.$onDidEndTask(73);const outcome=await pending;assert.equal(outcome.error,failure);
});
test('a failed pre-dispatch project check never sends a task or reports an unknown launch',async()=>{
 let dispatched=0,unknown=0,registered;const failure=Error('project changed before dispatch');
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(){dispatched++;}})},{}),cancelled=emitter();
 const task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 const outcome=await executeAndWait({Task,tasks:ext},task,{isCancellationRequested:false,onCancellationRequested:cancelled.event},()=>unknown++,id=>{registered=id;},async()=>{throw failure;}).then(()=>({ok:true}),error=>({error}));
 assert.equal(outcome.error,failure);assert.ok(registered);assert.equal(dispatched,0);assert.equal(unknown,0);
});
test('lost start notification can reconcile on the exact original task-end event',async()=>{
 let dto;const failure=Error('original response lost'),ext=new TasksExtImpl({getProxy:()=>({async $executeTask(value){dto=value;throw failure;}})},{});
 const cancelled=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancelled.event},task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 let notices=0,settled=false;const pending=executeAndWait({Task,tasks:ext},task,token,()=>notices++).then(()=>({ok:true}),error=>({error})).then(x=>(settled=true,x));
 await new Promise(resolve=>setImmediate(resolve));assert.equal(notices,1);assert.equal(settled,false);
 ext.$onDidStartTaskProcess(123,{id:74,task:dto});ext.$onDidEndTask(74);const outcome=await pending;assert.equal(outcome.error,failure);
});
test('a final synchronous task-state change aborts before the original launcher is called',async()=>{
 let dispatched=0,unknown=0;const failure=Error('task state changed');
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(){dispatched++;}})},{}),cancelled=emitter(),task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 const outcome=await executeAndWait({Task,tasks:ext},task,{isCancellationRequested:false,onCancellationRequested:cancelled.event},()=>unknown++,()=>{},async()=>{},()=>{throw failure;}).then(()=>({ok:true}),error=>({error}));
 assert.equal(outcome.error,failure);assert.equal(dispatched,0);assert.equal(unknown,0);
});
