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
