import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { cppCustomTaskFetchPlugin, transformCustomTaskFetch } from './cpp-custom-task-fetch-build.mjs';
const require=createRequire(import.meta.url);require('reflect-metadata');
const {Task,CustomExecution}=require('@theia/plugin-ext/lib/plugin/types-impl');
const {TasksExtImpl}=require('@theia/plugin-ext/lib/plugin/tasks/tasks');
const {createCppTaskIntent}=require('../../../native/ynx-cpp/src/cpp-task-intent.cjs');
const {witnessCustomExecution}=require('../../../native/ynx-cpp/src/cpp-custom-task-witness.cjs');
const runSource=await readFile(new URL('../../../native/ynx-cpp/src/cpp-run.cjs',import.meta.url),'utf8'),runStart=runSource.indexOf('async function executeAndWait('),runEnd=runSource.indexOf('\nfunction terminalLaunchConfiguration(',runStart);assert.ok(runStart>=0&&runEnd>runStart);const executeAndWait=vm.runInNewContext('('+runSource.slice(runStart,runEnd)+')',{randomUUID});
function emitter(){const listeners=new Set();return{event:fn=>(listeners.add(fn),{dispose:()=>listeners.delete(fn)}),fire:value=>{for(const fn of [...listeners])fn(value);}};}
async function fixture(t){const base=await realpath(await mkdtemp(join(tmpdir(),'ynx-cpp-custom-witness-'))),workspace=join(base,'workspace'),profile=join(base,'profile'),projectId=randomUUID();await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});t.after(()=>rm(base,{recursive:true,force:true}));const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile};return{base,workspace,profile,env,journal:createCppTaskIntent(env)};}

test('the original custom terminal records its close after the real Theia task backend dies', {timeout:30000},async t=>{
 const f=await fixture(t),request=randomUUID(),closed=emitter();f.journal.prepare(request);let calls=0,attached=0,dto;
 const original=new CustomExecution(async()=>{calls++;return{onDidClose:closed.event,open(){},close(){}};});const wrapped=witnessCustomExecution({CustomExecution},original,request,f.journal);let resolveStarted;
 const started=new Promise(resolve=>resolveStarted=resolve);
 const modules={server:require.resolve('@theia/task/lib/node/task-server'),manager:require.resolve('@theia/task/lib/node/task-manager'),runner:require.resolve('@theia/task/lib/node/custom/custom-task-runner'),task:require.resolve('@theia/task/lib/node/custom/custom-task'),hook:require.resolve('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'),reflect:require.resolve('reflect-metadata')};
 const code=`require(${JSON.stringify(modules.reflect)});const {TaskServerImpl}=require(${JSON.stringify(modules.server)}),{TaskManager}=require(${JSON.stringify(modules.manager)}),{CustomTaskRunner}=require(${JSON.stringify(modules.runner)}),{CustomTask}=require(${JSON.stringify(modules.task)});require(${JSON.stringify(modules.hook)}).install(TaskServerImpl.prototype,{env:process.env});const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),runner=new CustomTaskRunner(),server=new TaskServerImpl();runner.logger=logger;runner.terminalProcessFactory=()=>({id:77});runner.taskFactory=options=>new CustomTask(manager,logger,options);server.logger=logger;server.taskManager=manager;server.runnerRegistry={getRunner:()=>runner};server.clients=[{onTaskCreated(info){process.send({op:'created',info});},onTaskExit(){}}];process.on('message',async config=>{try{await server.run(config,'test');}catch(error){process.send({op:'error',message:error.stack});}});`;
 const backend=spawn(process.execPath,['-e',code],{cwd:f.workspace,env:{...process.env,...f.env},stdio:['ignore','pipe','pipe','ipc']});let stderr='';backend.stderr.on('data',v=>stderr+=v);const ended=new Promise(resolve=>backend.once('exit',resolve));
 const ext=new TasksExtImpl({getProxy:()=>({$executeTask(value){dto=value;backend.send(value);return new Promise(()=>{});},$customExecutionComplete(){throw Error('backend is gone');}})},{attachPtyToTerminal(){attached++;}});
 backend.on('message',async message=>{try{if(message.op==='error')throw Error(message.message);if(message.op==='created'){await ext.$onDidStartTask({id:message.info.taskId,task:dto},message.info.terminalId);resolveStarted();}}catch(error){resolveStarted(Promise.reject(error));}});
 const task=new Task({type:'customExecution',__ynxExecutionRequest:request,__ynxCppCustomWitness:1},2,'original','Workspace',wrapped,[]);void ext.executeTask(task).catch(()=>{});
 try{
  await started;assert.equal(attached,1);assert.equal(calls,1);assert.throws(()=>f.journal.assertClear(),/unresolved/);await assert.rejects(wrapped.callback({}),/already has a supervisor/);assert.equal(calls,1);
  backend.kill('SIGKILL');await ended;assert.throws(()=>f.journal.assertClear(),/unresolved/);
  // The backend's original RPC now fails. The owner's listener runs first and
  // persists the same task's terminal close independently of that lost RPC.
  try{closed.fire(0);}catch(error){assert.match(error.message,/backend is gone/);}f.journal.assertClear();
  const history=JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json'),'utf8'));assert.equal(history.request,request);assert.equal(history.outcome,'ended');assert.equal(calls,1);
  await assert.rejects(wrapped.callback({}),/already has a supervisor|ENOENT/);assert.equal(calls,1);
 }finally{if(backend.exitCode===null&&backend.signalCode===null){backend.kill('SIGKILL');await ended;}if(stderr) t.diagnostic(stderr);}
});

test('normal C++ task dispatch records and returns the original custom terminal exit',async t=>{
 const f=await fixture(t),closed=emitter(),cancelled=emitter();let started,seenDto,done;const ready=new Promise(resolve=>started=resolve);
 const original=new CustomExecution(async()=>({onDidClose:closed.event,open(){},close(){}}));const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(dto){seenDto=dto;await ext.$onDidStartTask({id:87,task:dto},87);started();return{id:87,task:dto};},$customExecutionComplete(_id,code){done=code;}})},{attachPtyToTerminal(){}});
 const task=new Task({type:'customExecution'},2,'custom','Workspace',original,[]),token={isCancellationRequested:false,onCancellationRequested:cancelled.event};
 const pending=executeAndWait({Task,CustomExecution,tasks:ext},task,token,undefined,undefined,undefined,id=>f.journal.prepare(id),undefined,(execution,id,onClose)=>witnessCustomExecution({CustomExecution},execution,id,f.journal,undefined,onClose));
 await ready;assert.equal(seenDto.__ynxCppCustomWitness,1);closed.fire(0);assert.equal(await pending,0);assert.equal(done,0);f.journal.assertClear();
});

test('custom callback failure or missing close event retains the original request',async t=>{
 for(const mode of ['throw','no-close']){const f=await fixture(t),request=randomUUID();f.journal.prepare(request);const wrapped=witnessCustomExecution({CustomExecution},new CustomExecution(async()=>{if(mode==='throw')throw Error('original failure');return{open(){},close(){}};}),request,f.journal);if(mode==='throw')await assert.rejects(wrapped.callback({}),/original failure/);else await wrapped.callback({});assert.throws(()=>f.journal.assertClear(),/unresolved/);}
});

test('backend task exit cannot retire a witnessed custom task before its original terminal closes',async t=>{
 const f=await fixture(t),request=randomUUID(),closed=emitter();f.journal.prepare(request);const wrapped=witnessCustomExecution({CustomExecution},new CustomExecution(async()=>({onDidClose:closed.event,open(){},close(){}})),request,f.journal);await wrapped.callback({});
 const proto={async run(){return{taskId:17};},fireTaskExitedEvent(){},taskManager:{getTasks:()=>[]}};require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js').install(proto,{env:f.env});const config={__ynxExecutionRequest:request,__ynxCppCustomWitness:1,_scope:new URL('file://'+f.workspace).href};await proto.run(config);proto.fireTaskExitedEvent({taskId:17,config});assert.throws(()=>f.journal.assertClear(),/unresolved/);closed.fire(0);f.journal.assertClear();
});

test('an uncommitted original close is reported without inventing a recovery record',async()=>{
 const closed=emitter(),reports=[],results=[],journal={claimSupervisor(){},finish(){return false;}};const wrapped=witnessCustomExecution({CustomExecution},new CustomExecution(async()=>({onDidClose:closed.event})),randomUUID(),journal,error=>reports.push(error.message),code=>results.push(code));await wrapped.callback({});closed.fire(0);assert.deepEqual(results,[0]);assert.match(reports[0],/record remains unresolved/);
});

test('compiled Theia fetch restores only this host\'s registered original callback',async t=>{
 const f=await fixture(t),vendor=require.resolve('@theia/plugin-ext/lib/plugin/tasks/tasks'),source=await readFile(vendor,'utf8');assert.throws(()=>transformCustomTaskFetch(source+'\n'),/source changed/);
 const outfile=join(f.base,'compiled-tasks.cjs');await require('esbuild').build({entryPoints:[vendor],bundle:true,platform:'node',format:'cjs',outfile,logLevel:'silent',plugins:[cppCustomTaskFetchPlugin(),{name:'retained-dependencies',setup(build){build.onResolve({filter:/.*/},args=>{if(args.importer)return{path:createRequire(args.importer).resolve(args.path),external:true};});}}]});
 const {TasksExtImpl:CompiledTasks}=require(outfile);let dtos=[],calls=0,resolveReady;const closed=emitter(),cancelled=emitter(),ready=new Promise(resolve=>resolveReady=resolve);let ext;const proxy={async $fetchTasks(){return dtos;},async $executeTask(dto){await ext.$onDidStartTask({id:91,task:dto},91);resolveReady();return{id:91,task:dto};},$customExecutionComplete(){}};ext=new CompiledTasks({getProxy:()=>proxy},{attachPtyToTerminal(){}});const original=async()=>{calls++;return{onDidClose:closed.event,open(){},close(){}};},executionId=ext.addCustomExecution(original);
 dtos=[{type:'customExecution',executionType:'customExecution',executionId,label:'original',source:'fixture',scope:2},{type:'customExecution',executionType:'customExecution',executionId:'other-host',label:'unavailable',source:'fixture',scope:2},{type:'process',executionType:'process',command:'/usr/bin/true',args:[],label:'normal',source:'fixture',scope:2}];
 const tasks=await ext.fetchTasks();assert.equal(tasks[0].execution.callback,original);assert.equal(tasks[1].execution.callback,undefined);assert.equal(tasks[2].name,'normal');assert.equal(tasks[2].execution.callback,undefined);
 const pending=executeAndWait({Task,CustomExecution,tasks:ext},tasks[0],{isCancellationRequested:false,onCancellationRequested:cancelled.event},undefined,undefined,undefined,id=>f.journal.prepare(id),undefined,(execution,id,onClose)=>witnessCustomExecution({CustomExecution},execution,id,f.journal,undefined,onClose));await ready;assert.equal(calls,1);closed.fire(0);assert.equal(await pending,0);f.journal.assertClear();
});
