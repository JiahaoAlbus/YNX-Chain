import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import {mkdtemp,realpath,writeFile,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
const require=createRequire(import.meta.url),{createTsTaskWitness,createEvmTaskWitness,install,installManager}=require('../../ynx-workbench/lib/ts-task-witness');
const root='/private/tmp/ynx-ts-witness-project',env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root};
const config=request=>({type:'ynx-typescript',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxTsRequest:request});
test('TypeScript task dispatch rejects environment and platform overrides before the runner',async()=>{
 const witness=createTsTaskWitness(env),{TaskServerImpl}=require('@theia/task/lib/node/task-server');
 const proto=Object.create(TaskServerImpl.prototype);install(proto,witness);const server=Object.create(proto);let launches=0;
 server.runnerRegistry={getRunner(){launches++;throw Error('unexpected runner');}};
 const overrides=[{options:{env:{YNX_WORKSPACE_MODE:'hosted'}}},{options:{env:'invalid'}},{options:{env:Object.create({NODE_OPTIONS:'invalid'})}},{osx:{options:{env:{YNX_WORKSPACE_MODE:'hosted'}}}},{windows:{command:'other'}},{linux:{command:'other'}},{executionType:'shell'}];
 for(const extra of overrides){const request=randomUUID();await assert.rejects(server.run({...config(request),...extra}),/environment|execution/i);assert.deepEqual(witness.query(request),{request,status:'not-started',reason:'invalid-execution'});await assert.rejects(server.run(config(request)),/identity is unavailable/);assert.equal(launches,0);assert.equal(createTsTaskWitness(env).query(request).status,'unknown');}
 const admitted=witness.admit({...config(randomUUID()),executionType:'process',options:{cwd:root,env:{}}});assert.equal(admitted.options.cwd,root);
});
test('backend witness records only the original task object and terminal event',async()=>{
 const witness=createTsTaskWitness(env),seen=[],proto={async run(value){seen.push(value);return value;},fireTaskCreatedEvent(){},fireTaskExitedEvent(){}};install(proto,witness);const server=Object.create(proto),request=randomUUID(),admitted=await server.run(config(request));
 assert.deepEqual(witness.query(request),{request,status:'unknown'});assert.notEqual(admitted.__ynxTsWitness,request);await assert.rejects(server.run(config(request)),/identity is unavailable/);
 const task={id:12,options:{config:admitted}},foreign={id:12,options:{config:{...admitted,__ynxTsWitness:randomUUID()}}},lookalike={id:12,options:{config:{...admitted}}};server.taskManager={get:id=>id===12?task:undefined};server.fireTaskCreatedEvent({taskId:12},lookalike);server.fireTaskExitedEvent({taskId:12},lookalike);assert.equal(witness.query(request).status,'unknown');server.fireTaskCreatedEvent({taskId:12},task);assert.deepEqual(witness.query(request),{request,status:'running',taskId:12});
 server.fireTaskExitedEvent({taskId:12},foreign);assert.equal(witness.query(request).status,'running');server.fireTaskExitedEvent({taskId:13},task);assert.equal(witness.query(request).status,'running');
 server.fireTaskExitedEvent({taskId:12},task);assert.deepEqual(witness.query(request),{request,status:'ended',taskId:12});server.fireTaskCreatedEvent({taskId:12},task);assert.equal(witness.query(request).status,'ended');assert.equal(seen.length,1);
 assert.deepEqual(createTsTaskWitness(env).query(request),{request,status:'unknown'});
});
test('an exit without a manager-owned start is unknown even with a marker',async()=>{
 const witness=createTsTaskWitness(env),proto={async run(value){return value;},fireTaskCreatedEvent(){},fireTaskExitedEvent(){}};install(proto,witness);const server=Object.create(proto),request=randomUUID(),admitted=await server.run(config(request)),task={id:7,options:{config:admitted}};
 server.fireTaskExitedEvent({taskId:7},task);assert.deepEqual(witness.query(request),{request,status:'unknown'});
});
test('missing, forged, wrong-project and failed-dispatch results never prove termination',async()=>{
 const witness=createTsTaskWitness(env),proto={async run(){throw Error('reply lost');},fireTaskCreatedEvent(){},fireTaskExitedEvent(){}};install(proto,witness);const server=Object.create(proto),request=randomUUID(),input=config(request);
 await assert.rejects(server.run({...input,__ynxTsWitness:randomUUID()}),/identity is unavailable/);await assert.rejects(server.run({...input,_scope:pathToFileURL('/private/tmp/other').toString()}),/identity is unavailable/);
 await assert.rejects(server.run(input),/reply lost/);assert.deepEqual(witness.query(request),{request,status:'unknown'});assert.deepEqual(witness.query(randomUUID()).status,'unknown');
});
test('EVM witness requires its own admitted manager-owned task and original exit',async()=>{
 const witness=createEvmTaskWitness(env),proto={async run(value){return value;},fireTaskCreatedEvent(){},fireTaskExitedEvent(){}};install(proto,witness,'ynx-evm');
 const server=Object.create(proto),request=randomUUID(),input={type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request};
 const admitted=await server.run(input),task={id:9,options:{config:admitted},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(){return{dispose(){}};}},other={id:9,options:{config:{...admitted}}};server.taskManager={get:()=>task};
 server.fireTaskCreatedEvent({taskId:9},other);server.fireTaskExitedEvent({taskId:9},other);assert.equal(witness.query(request).status,'unknown');
 witness.bindManagerTask(server.taskManager,task,9);witness.afterRun(server,request,{taskId:9});
 server.fireTaskCreatedEvent({taskId:9},task);server.fireTaskExitedEvent({taskId:9},other);assert.equal(witness.query(request).status,'running');
 server.fireTaskExitedEvent({taskId:9},task);assert.deepEqual(witness.query(request),{request,status:'ended',taskId:9});
 assert.equal(createEvmTaskWitness(env).query(request).status,'unknown');await assert.rejects(server.run(input),/identity is unavailable/);
});
test('EVM backend admits only one unresolved project task, even before its start event',async()=>{
 const witness=createEvmTaskWitness(env),proto={async run(value){return value;},fireTaskCreatedEvent(){},fireTaskExitedEvent(){}};install(proto,witness,'ynx-evm');
 const server=Object.create(proto),first=randomUUID(),second=randomUUID(),third=randomUUID();
 const configFor=request=>({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 const admitted=await server.run(configFor(first));await assert.rejects(server.run(configFor(second)),/already running/i);
 assert.deepEqual(witness.query(second),{request:second,status:'not-started',reason:'busy'});
 const otherProject=createEvmTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'/private/tmp/another-project'}),otherRequest=randomUUID();
 assert.equal(otherProject.admit({...configFor(otherRequest),_scope:pathToFileURL('/private/tmp/another-project').toString()}).ynxEvmRequest,otherRequest);
 const original={id:31,options:{config:admitted},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(){return{dispose(){}};}};server.taskManager={get:id=>id===31?original:undefined};witness.bindManagerTask(server.taskManager,original,31);witness.afterRun(server,first,{taskId:31});server.fireTaskCreatedEvent({taskId:31},original);
 await assert.rejects(server.run(configFor(third)),/already running/i);server.fireTaskExitedEvent({taskId:31},original);
 const fourth=randomUUID();assert.equal((await server.run(configFor(fourth))).ynxEvmRequest,fourth);
});
test('EVM task events without an admitted original process remain unknown',async()=>{
 const witness=createEvmTaskWitness(env),proto={async run(value){return value;},fireTaskCreatedEvent(){},fireTaskExitedEvent(){}};install(proto,witness,'ynx-evm');
 const server=Object.create(proto),request=randomUUID(),admitted=await server.run({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 const task={id:9,options:{config:admitted},onExit(){return{dispose(){}};}};server.taskManager={get:()=>task};witness.bindManagerTask(server.taskManager,task,9);server.fireTaskCreatedEvent({taskId:9},task);server.fireTaskExitedEvent({taskId:9},task);
 assert.deepEqual(witness.query(request),{request,status:'unknown'});
});
test('EVM witness observes the real manager-owned task exiting before its runner returns',async()=>{
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task');
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),witness=createEvmTaskWitness(env),request=randomUUID();
 const managerProto=Object.create(TaskManager.prototype),serverProto=Object.create(TaskServerImpl.prototype);installManager(managerProto,witness,'ynx-evm');install(serverProto,witness,'ynx-evm');Object.setPrototypeOf(manager,managerProto);Object.setPrototypeOf(server,serverProto);
 const events=[];server.logger=logger;server.taskManager=manager;server.clients=[{onTaskCreated(){events.push('created');},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){events.push('exit');}}];let child,task,release;
 server.runnerRegistry={getRunner:()=>({run:async taskConfig=>{child=spawn(process.execPath,['-e','process.exit(17)'],{stdio:['ignore','pipe','pipe']});const listeners=new Set(),processHandle={id:76,pid:child.pid,outputStream:child.stdout,onExit:fn=>(child.on('exit',fn),{dispose(){child.off('exit',fn);}}),onClose:fn=>(listeners.add(fn),{dispose(){listeners.delete(fn);}}),kill:()=>child.kill('SIGTERM')};task=new ProcessTask(manager,logger,{process:processHandle,config:taskConfig,command:'node',context:'test',label:'build'});child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});await new Promise(resolve=>release=resolve);return task;}})};
 const input={type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request,executionType:'process',command:process.execPath,args:[],label:'build'};
 try {const pending=server.run(input,'test');await new Promise(resolve=>child.once('close',resolve));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(witness.query(request).status,'unknown');await assert.rejects(server.run({...input,ynxEvmRequest:randomUUID()},'test'),/already running/i);
  release();await pending;assert.deepEqual(witness.query(request),{request,status:'ended',taskId:task.id});assert.equal(manager.get(task.id),undefined);assert.deepEqual(events,['created','exit']);
 } finally {release?.();if(child && child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');if(task&&manager.get(task.id)===task)manager.delete(task);server.dispose();}
});
test('EVM manager witness refuses a task replaced before its original binding',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 const manager={rows:new Map(),register(task){this.rows.set(5,task);return 5;},get(id){return this.rows.get(id);}};installManager(manager,witness,'ynx-evm');
 let listener;const task={id:5,options:{config},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(fn){listener=fn;return{dispose(){}};}};manager.register(task);manager.rows.set(5,{id:5,options:{config}});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(listener,undefined);assert.deepEqual(witness.query(request),{request,status:'unknown'});
});
test('an early EVM exit never retires a replacement task with the same id',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let listener,deletions=0,notifications=0;const task={id:7,options:{config},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(fn){listener=fn;return{dispose(){}};}},replacement={id:7},manager={current:task,get(){return this.current;},delete(){deletions++;}};
 witness.bindManagerTask(manager,task,7);listener({taskId:7,code:0});manager.current=replacement;
 witness.afterRun({taskManager:manager,fireTaskExitedEvent(){notifications++;}},request,{taskId:7});assert.equal(deletions,0);assert.equal(notifications,0);assert.equal(manager.current,replacement);
});
test('EVM cancellation calls only the original manager-owned task once',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let listener,kills=0,resolve;const task={id:7,options:{config},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(fn){listener=fn;return{dispose(){}};},kill(){kills++;return new Promise(ok=>resolve=ok);}},manager={current:task,get(){return this.current;}};
 witness.bindManagerTask(manager,task,7);const first=witness.cancel(request),second=witness.cancel(request);await new Promise(ok=>setImmediate(ok));assert.equal(kills,1);
 resolve();assert.deepEqual(await first,{request,status:'requested'});assert.deepEqual(await second,{request,status:'requested'});listener({taskId:7,code:0});
});
test('EVM cancellation never kills a replacement with the same task id',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let kills=0;const task={id:7,options:{config},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(){return{dispose(){}};},kill(){kills++;}},manager={current:task,get(){return this.current;}};
 witness.bindManagerTask(manager,task,7);manager.current={id:7};await assert.rejects(witness.cancel(request),/original.*unavailable/i);assert.equal(kills,0);
});
test('EVM cancellation refuses a replaced task configuration even with the same marker',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let kills=0;const task={id:7,options:{config},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(){return{dispose(){}};},kill(){kills++;}},manager={get(){return task;}};
 witness.bindManagerTask(manager,task,7);task.options.config={...config};await assert.rejects(witness.cancel(request),/original.*unavailable/i);assert.equal(kills,0);
});
test('EVM cancellation refuses a replaced process inside the original task object',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let kills=0;const original={pid:3210,id:44,onExit(){return{dispose(){}};}},task={id:7,options:{config},process:original,onExit(){return{dispose(){}};},kill(){kills++;return Promise.resolve();}},manager={get(){return task;}};
 witness.bindManagerTask(manager,task,7);task.process={pid:3211,id:45};await assert.rejects(witness.cancel(request),/original.*unavailable/i);assert.equal(kills,0);
});
for(const replacement of ['process','manager','config'])test(`EVM query preserves UNKNOWN when its original ${replacement} is replaced`,()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 const task={id:7,options:{config},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(){return{dispose(){}};}},manager={current:task,get(){return this.current;}};
 witness.bindManagerTask(manager,task,7);assert.equal(witness.query(request).status,'running');
 if(replacement==='process')task.process={pid:3210,id:44};else if(replacement==='manager')manager.current={id:7};else task.options.config={...config};
 assert.deepEqual(witness.query(request),{request,status:'unknown'});assert.throws(()=>witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:randomUUID()}),/already running/i);
});
test('EVM cancellation does not signal a process already observed exiting before close',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let processExit,kills=0;const process={pid:3210,id:44,onExit(fn){processExit=fn;return{dispose(){}};}},task={id:7,options:{config},process,onExit(){return{dispose(){}};},kill(){kills++;return Promise.resolve();}},manager={get(){return task;}};
 witness.bindManagerTask(manager,task,7);processExit({code:0});await assert.rejects(witness.cancel(request),/original.*unavailable/i);assert.equal(kills,0);assert.notEqual(witness.query(request).status,'ended');
});
test('EVM cancellation refuses to dispatch when exit is observed after the request',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let processExit,kills=0;const process={pid:3210,id:44,onExit(fn){processExit=fn;return{dispose(){}};}},task={id:7,options:{config},process,onExit(){return{dispose(){}};},kill(){kills++;return Promise.resolve();}},manager={get(){return task;}};
 witness.bindManagerTask(manager,task,7);const pending=witness.cancel(request);processExit({code:0});await assert.rejects(pending,/original.*unavailable/i);assert.equal(kills,0);assert.notEqual(witness.query(request).status,'ended');
});
test('EVM cancellation refuses a process without an exit observer',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let kills=0;const task={id:7,options:{config},process:{pid:3210,id:44},onExit(){return{dispose(){}};},kill(){kills++;return Promise.resolve();}},manager={get(){return task;}};
 witness.bindManagerTask(manager,task,7);await assert.rejects(witness.cancel(request),/original.*unavailable/i);assert.equal(kills,0);
});
test('a replaced process cannot provide exit proof for its original EVM task',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let listener;const task={id:7,options:{config},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(fn){listener=fn;return{dispose(){}};}},manager={get(){return task;}};
 witness.bindManagerTask(manager,task,7);task.process={pid:3211,id:45};listener({taskId:7,code:0});assert.notEqual(witness.query(request).status,'ended');
 assert.throws(()=>witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:randomUUID()}),/already running/i);
});
test('an original early exit does not retire a task whose process was replaced afterward',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let listener,deletions=0;const task={id:7,options:{config},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(fn){listener=fn;return{dispose(){}};}},manager={get(){return task;},delete(){deletions++;}};
 witness.bindManagerTask(manager,task,7);listener({taskId:7,code:0});task.process={pid:3211,id:45};witness.afterRun({taskManager:manager},request,{taskId:7});
 assert.equal(deletions,0);assert.equal(witness.query(request).status,'unknown');assert.throws(()=>witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:randomUUID()}),/already running/i);
});
for(const key of ['pid','id'])test(`EVM cancellation refuses a changed original process ${key}`,async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let kills=0;const process={pid:3210,id:44,onExit(){return{dispose(){}};}},task={id:7,options:{config},process,onExit(){return{dispose(){}};},kill(){kills++;return Promise.resolve();}},manager={get(){return task;}};
 witness.bindManagerTask(manager,task,7);const pending=witness.cancel(request);process[key]++;await assert.rejects(pending,/original.*unavailable/i);assert.equal(kills,0);
});
test('EVM cancellation rechecks original ownership immediately before dispatch',async()=>{
 const witness=createEvmTaskWitness(env),request=randomUUID(),config=witness.admit({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request});
 let kills=0;const task={id:7,options:{config},process:{pid:3210,id:44,onExit(){return{dispose(){}};}},onExit(){return{dispose(){}};},kill(){kills++;return Promise.resolve();}},manager={current:task,get(){return this.current;}};
 witness.bindManagerTask(manager,task,7);const pending=witness.cancel(request);manager.current={id:7};await assert.rejects(pending,/original.*unavailable/i);assert.equal(kills,0);
 manager.current=task;assert.deepEqual(await witness.cancel(request),{request,status:'requested'});assert.equal(kills,1);
});
test('EVM task preserves literal project paths through the Theia resolver',async()=>{
 const types=require('@theia/plugin-ext/lib/plugin/types-impl'),converter=require('@theia/plugin-ext/lib/plugin/type-converters'),{createEvmProject}=require('../../../native/ynx-tools/src/evm-project.cjs');
 const parent=await mkdtemp(join(tmpdir(),'ynx-evm-variable-')),directory=join(parent,'project-${workspaceFolder}');await mkdir(directory);const workspace=await realpath(directory),folder={uri:types.URI.file(workspace)},subscriptions=[];
 const code=await readFile(require.resolve('@theia/task/lib/browser/process/process-task-resolver'),'utf8'),start=code.indexOf('class ProcessTaskResolver'),Resolver=vm.runInNewContext('('+code.slice(start,code.indexOf('\n};',start)+2)+')',{uri_1:{default:require('@theia/core/lib/common/uri').default}});
 const resolver=new Resolver(),{VariableResolverService}=require('@theia/variable-resolver/lib/browser/variable-resolver-service'),variables=new VariableResolverService();variables.variableRegistry={getVariable:name=>name==='workspaceFolder'?{resolve:()=>workspace}:undefined};resolver.variableResolverService=variables;
 const {GeneratedCppTaskGuard}=require('../../ynx-workbench/lib/generated-cpp-task-guard'),guard=new GeneratedCppTaskGuard(resolver,{getRawTaskConfigurations:()=>[]},{},{},'en');
 const witness=createEvmTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace});let admitted;
 const api={workspace:{workspaceFolders:[folder],isTrusted:true,textDocuments:[]},window:{},ProcessExecution:types.ProcessExecution,Task:types.Task,TaskRevealKind:types.TaskRevealKind,TaskPanelKind:types.TaskPanelKind,
  commands:{executeCommand:async()=>1},tasks:{taskExecutions:[],onDidEndTask:()=>({dispose(){}}),executeTask:async task=>{const dto=converter.fromTask(task),{scope,source,...common}=dto,resolved=await guard.resolveTask({...common,_scope:scope,_source:source});assert.equal(resolved.options.cwd,workspace);admitted=witness.admit(resolved);return {task:converter.toTask(dto),terminate(){}};}}};
 const app=createEvmProject(api,{subscriptions},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace});
 try{await writeFile(join(workspace,'foundry.toml'),'');await app.build();assert.equal(admitted.type,'ynx-evm');assert.equal(witness.query(admitted.ynxEvmRequest).status,'unknown');}
 finally{app.cancel();await rm(parent,{recursive:true,force:true});}
});
test('EVM product task survives the real Theia extension task converter',async()=>{
 const types=require('@theia/plugin-ext/lib/plugin/types-impl'),converter=require('@theia/plugin-ext/lib/plugin/type-converters');
 const {createEvmProject}=require('../../../native/ynx-tools/src/evm-project.cjs');
 const parent=await mkdtemp(join(tmpdir(),'ynx-evm-converter-'));await mkdir(join(parent,'project # 中文'));const workspace=await realpath(join(parent,'project # 中文')),folder={uri:types.URI.file(workspace)},subscriptions=[];
 const witness=createEvmTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace});let admitted;
 const api={workspace:{workspaceFolders:[folder],isTrusted:true,textDocuments:[]},window:{},ProcessExecution:types.ProcessExecution,Task:types.Task,TaskRevealKind:types.TaskRevealKind,TaskPanelKind:types.TaskPanelKind,
  commands:{executeCommand:async name=>{assert.equal(name,'ynx.workbench.awaitTaskRestoration');return 1;}},tasks:{taskExecutions:[],onDidEndTask:()=>({dispose(){}}),executeTask:async task=>{const dto=converter.fromTask(task);const {scope,source,...common}=dto;admitted=witness.admit({...common,_scope:scope,_source:source});return {task:converter.toTask(dto),terminate(){}};}}};
 const app=createEvmProject(api,{subscriptions},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace});
 try{await writeFile(join(workspace,'foundry.toml'),'');await app.build();assert.equal(admitted.type,'ynx-evm');assert.equal(admitted._source,'YNX');assert.equal(admitted._scope,folder.uri.toString());assert.equal(witness.query(admitted.ynxEvmRequest).status,'unknown');}
 finally{app.cancel();await rm(parent,{recursive:true,force:true});}
});
test('EVM product dispatch reconciles a lost receipt against the real task server',async()=>{
 const types=require('@theia/plugin-ext/lib/plugin/types-impl'),converter=require('@theia/plugin-ext/lib/plugin/type-converters');
 const {createEvmProject}=require('../../../native/ynx-tools/src/evm-project.cjs');
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task');
 const workspace=await realpath(await mkdtemp(join(tmpdir(),'ynx-evm-dispatch-'))),folder={uri:types.URI.file(workspace)},subscriptions=[];
 const witness=createEvmTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace}),logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl();
 const ownedPrototype=Object.create(TaskServerImpl.prototype),managerProto=Object.create(TaskManager.prototype);install(ownedPrototype,witness,'ynx-evm');installManager(managerProto,witness,'ynx-evm');Object.setPrototypeOf(server,ownedPrototype);Object.setPrototypeOf(manager,managerProto);server.logger=logger;server.taskManager=manager;let child,finish,dispatches=0;const exited=new Promise(resolve=>finish=resolve);
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){finish();}}];
 server.runnerRegistry={getRunner:()=>({run:async config=>{child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','pipe','pipe']});const listeners=new Set(),processHandle={id:75,pid:child.pid,outputStream:child.stdout,onExit:fn=>(child.on('exit',fn),{dispose(){child.off('exit',fn);}}),onClose:fn=>(listeners.add(fn),{dispose(){listeners.delete(fn);}}),kill:()=>child.kill('SIGTERM')};const task=new ProcessTask(manager,logger,{process:processHandle,config,command:'node',context:'test',label:'build'});child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;}})};
 const api={workspace:{workspaceFolders:[folder],isTrusted:true,textDocuments:[]},window:{},ProcessExecution:types.ProcessExecution,Task:types.Task,TaskRevealKind:types.TaskRevealKind,TaskPanelKind:types.TaskPanelKind,
  commands:{executeCommand:async(name,token)=>{if(name==='ynx.workbench.awaitTaskRestoration')return 1;assert.equal(name,'ynx.internal.evmTaskWitness');return witness.query(token);}},
  tasks:{taskExecutions:[],onDidEndTask:()=>({dispose(){}}),executeTask:async task=>{dispatches++;const dto=converter.fromTask(task),{scope,source,...common}=dto;await server.run({...common,_scope:scope,_source:source},'test');throw Error('simulated lost receipt');}}};
 const app=createEvmProject(api,{subscriptions},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace});
 try{
  await writeFile(join(workspace,'foundry.toml'),'');await assert.rejects(app.build(),/simulated lost receipt/);await assert.rejects(app.build(),/unresolved/);assert.equal(dispatches,1);
  child.kill('SIGTERM');await exited;await assert.rejects(app.build(),/unresolved/);await new Promise(resolve=>setImmediate(resolve));
  // The next command reaches dispatch only after the server proved the exact child ended.
  api.tasks.executeTask=async task=>{dispatches++;return {task,terminate(){}};};await app.build();assert.equal(dispatches,2);
 }finally{if(child && child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');server.dispose();app.cancel();await rm(workspace,{recursive:true,force:true});}
});
test('EVM product stop reaches only its real backend task and observes child exit',async()=>{
 const types=require('@theia/plugin-ext/lib/plugin/types-impl'),converter=require('@theia/plugin-ext/lib/plugin/type-converters'),{createEvmProject}=require('../../../native/ynx-tools/src/evm-project.cjs');
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task');
 const workspace=await realpath(await mkdtemp(join(tmpdir(),'ynx-evm-stop-'))),folder={uri:types.URI.file(workspace)},subscriptions=[],witness=createEvmTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace});
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),mp=Object.create(TaskManager.prototype),sp=Object.create(TaskServerImpl.prototype);
 installManager(mp,witness,'ynx-evm');install(sp,witness,'ynx-evm');Object.setPrototypeOf(manager,mp);Object.setPrototypeOf(server,sp);server.logger=logger;server.taskManager=manager;
 let child,returned,onEnd,finish,request,genericStops=0;const exited=new Promise(resolve=>finish=resolve);
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){onEnd?.({execution:returned});finish();}}];
 server.runnerRegistry={getRunner:()=>({run:async config=>{child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','pipe','pipe']});const listeners=new Set(),processHandle={id:77,pid:child.pid,outputStream:child.stdout,onExit:fn=>(child.on('exit',fn),{dispose(){child.off('exit',fn);}}),onClose:fn=>(listeners.add(fn),{dispose(){listeners.delete(fn);}}),kill:()=>child.kill('SIGTERM')};const task=new ProcessTask(manager,logger,{process:processHandle,config,command:'node',context:'test',label:'build'});child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;}})};
 const api={workspace:{isTrusted:true,workspaceFolders:[folder],textDocuments:[]},window:{},ProcessExecution:types.ProcessExecution,Task:types.Task,TaskRevealKind:types.TaskRevealKind,TaskPanelKind:types.TaskPanelKind,
  commands:{executeCommand:async(name,token)=>{if(name==='ynx.workbench.awaitTaskRestoration')return 1;if(name==='ynx.internal.evmTaskCancel')return witness.cancel(token);throw Error('unexpected command');}},
  tasks:{taskExecutions:[],onDidEndTask:fn=>{onEnd=fn;return{dispose(){}};},executeTask:async task=>{const dto=converter.fromTask(task),{scope,source,...common}=dto;request=common.ynxEvmRequest;await server.run({...common,_scope:scope,_source:source},'test');returned={task:converter.toTask(dto),terminate(){genericStops++;}};return returned;}}};
 const app=createEvmProject(api,{subscriptions},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace});
 try{await writeFile(join(workspace,'foundry.toml'),'');await app.build();app.cancel();await exited;assert.equal(child.signalCode,'SIGTERM');assert.equal(genericStops,0);assert.equal(witness.query(request).status,'ended');}
 finally{if(child && child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');server.dispose();app.cancel();await rm(workspace,{recursive:true,force:true});}
});
test('real Theia task server witnesses its original child start and exit',async()=>{
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task');
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),witness=createTsTaskWitness(env),request=randomUUID();
 const serverProto=Object.create(TaskServerImpl.prototype),managerProto=Object.create(TaskManager.prototype);require('../../ynx-workbench/lib/cpp-task-end-reconciliation').install(serverProto,{env});install(serverProto,witness);installManager(managerProto,witness,'ynx-typescript');Object.setPrototypeOf(server,serverProto);Object.setPrototypeOf(manager,managerProto);server.logger=logger;server.taskManager=manager;let child,owned,finish;const ended=new Promise(resolve=>finish=resolve);
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){finish();}}];
 server.runnerRegistry={getRunner:()=>({run:async taskConfig=>{child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','pipe','pipe']});const listeners=new Set(),processHandle={id:73,pid:child.pid,outputStream:child.stdout,onClose:fn=>(listeners.add(fn),{dispose(){listeners.delete(fn);}}),kill:()=>child.kill('SIGTERM')};const task=new ProcessTask(manager,logger,{process:processHandle,config:taskConfig,command:'node',context:'test',label:'compile'});owned=task;child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;}})};
 try{const info=await server.run({...config(request),executionType:'process',command:process.execPath,args:[],label:'compile'},'test');assert.deepEqual(witness.query(request),{request,status:'running',taskId:info.taskId});manager.tasks.set(info.taskId,{id:info.taskId});assert.deepEqual(witness.query(request),{request,status:'unknown'});manager.tasks.set(info.taskId,owned);child.kill('SIGTERM');await ended;assert.deepEqual(witness.query(request),{request,status:'ended',taskId:info.taskId});assert.equal(child.signalCode,'SIGTERM');}
 finally{if(child && child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');server.dispose();}
});
test('a real early TypeScript child exit is witnessed and forwarded once after creation',async()=>{
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task');
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),witness=createTsTaskWitness(env),request=randomUUID(),mp=Object.create(TaskManager.prototype),sp=Object.create(TaskServerImpl.prototype),events=[];
 installManager(mp,witness,'ynx-typescript');install(sp,witness);Object.setPrototypeOf(manager,mp);Object.setPrototypeOf(server,sp);server.logger=logger;server.taskManager=manager;let child;
 server.clients=[{onTaskCreated(){events.push('created');},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){events.push('exit');}}];
 server.runnerRegistry={getRunner:()=>({run:async taskConfig=>{child=spawn(process.execPath,['-e','process.exit(0)'],{stdio:['ignore','pipe','pipe']});const listeners=new Set(),processHandle={id:74,pid:child.pid,outputStream:child.stdout,onClose:fn=>(listeners.add(fn),{dispose(){listeners.delete(fn);}}),kill:()=>child.kill('SIGTERM')};const task=new ProcessTask(manager,logger,{process:processHandle,config:taskConfig,command:'node',context:'test',label:'compile'});child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});await new Promise(resolve=>task.onExit(resolve));return task;}})};
 try{const info=await server.run({...config(request),executionType:'process',command:process.execPath,args:[],label:'compile'},'test');assert.deepEqual(witness.query(request),{request,status:'ended',taskId:info.taskId});assert.deepEqual(events,['created','exit']);assert.equal(manager.get(info.taskId),undefined);}
 finally{if(child && child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');server.dispose();}
});
test('TypeScript early exit stays unknown if its original process or manager identity changes',async()=>{
 for(const changed of ['process','manager']){
  const witness=createTsTaskWitness(env),request=randomUUID(),admitted=witness.admit(config(request));let listener,deletions=0,forwarded=0;
  const process={pid:3210,id:44},task={id:7,options:{config:admitted},process,onExit(fn){listener=fn;return{dispose(){}};}},manager={current:task,get(){return this.current;},delete(){deletions++;}};
  witness.bindManagerTask(manager,task,7);listener({taskId:7,code:0});assert.equal(witness.query(request).status,'unknown');
  if(changed==='process')task.process={pid:3211,id:45};else manager.current={id:7};
  witness.afterRun({taskManager:manager,fireTaskExitedEvent(){forwarded++;}},request,{taskId:7});assert.equal(witness.query(request).status,'unknown');assert.equal(deletions,0);assert.equal(forwarded,0);
 }
});
test('a running TypeScript witness becomes unknown if its bound task identity changes',()=>{
 for(const changed of ['manager','process','pid','terminal','config']){
  const witness=createTsTaskWitness(env),request=randomUUID(),admitted=witness.admit(config(request)),process={pid:3210,id:44},task={id:7,options:{config:admitted},process,onExit(){return{dispose(){}};}},manager={current:task,get(){return this.current;}};
  witness.bindManagerTask(manager,task,7);assert.deepEqual(witness.query(request),{request,status:'running',taskId:7});
  if(changed==='manager')manager.current={id:7};else if(changed==='process')task.process={pid:3210,id:44};else if(changed==='pid')process.pid++;else if(changed==='terminal')process.id++;else task.options.config={...admitted};
  assert.deepEqual(witness.query(request),{request,status:'unknown'},changed);
 }
});
test('production backend attaches the TypeScript witness at task manager registration',async()=>{
 const source=await readFile(new URL('../../ynx-workbench/lib/backend-module.js',import.meta.url),'utf8');assert.match(source,/installManager\([^\n]*tsTaskWitness,\s*'ynx-typescript'\)/);
});
test('TypeScript and EVM witnesses coexist on the same real task manager',async()=>{
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task');
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),ts=createTsTaskWitness(env),evm=createEvmTaskWitness(env),tsId=randomUUID(),evmId=randomUUID(),mp=Object.create(TaskManager.prototype),sp=Object.create(TaskServerImpl.prototype),children=[],exits=[];
 install(sp,ts);installManager(mp,ts,'ynx-typescript');install(sp,evm,'ynx-evm');installManager(mp,evm,'ynx-evm');Object.setPrototypeOf(manager,mp);Object.setPrototypeOf(server,sp);server.logger=logger;server.taskManager=manager;
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(event){exits.push(event.taskId);}}];
 server.runnerRegistry={getRunner:()=>({run:async taskConfig=>{const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','pipe','pipe']});children.push(child);const listeners=new Set(),processHandle={id:80+children.length,pid:child.pid,outputStream:child.stdout,onExit:fn=>(child.on('exit',fn),{dispose(){child.off('exit',fn);}}),onClose:fn=>(listeners.add(fn),{dispose(){listeners.delete(fn);}}),kill:()=>child.kill('SIGTERM')};const task=new ProcessTask(manager,logger,{process:processHandle,config:taskConfig,command:'node',context:'test',label:'run'});child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;}})};
 try{
  const ti=await server.run({...config(tsId),executionType:'process',command:process.execPath,args:[],label:'compile'},'test'),ei=await server.run({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:evmId,executionType:'process',command:process.execPath,args:[],label:'build'},'test');
  assert.deepEqual(ts.query(tsId),{request:tsId,status:'running',taskId:ti.taskId});assert.deepEqual(evm.query(evmId),{request:evmId,status:'running',taskId:ei.taskId});
  for(const child of children)child.kill('SIGTERM');for(let i=0;i<100 && exits.length<2;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(exits.length,2);assert.deepEqual(ts.query(tsId),{request:tsId,status:'ended',taskId:ti.taskId});assert.deepEqual(evm.query(evmId),{request:evmId,status:'ended',taskId:ei.taskId});
 }finally{for(const child of children)if(child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');server.dispose();}
});
test('real Theia task server witnesses an EVM task independently of TypeScript',async()=>{
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task');
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),witness=createEvmTaskWitness(env),request=randomUUID();
 const serverProto=Object.create(TaskServerImpl.prototype),managerProto=Object.create(TaskManager.prototype);install(serverProto,witness,'ynx-evm');installManager(managerProto,witness,'ynx-evm');Object.setPrototypeOf(server,serverProto);Object.setPrototypeOf(manager,managerProto);server.logger=logger;server.taskManager=manager;let child,finish,spawned=0,exitEvents=0;const ended=new Promise(resolve=>finish=resolve);
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){exitEvents++;finish();}}];
 server.runnerRegistry={getRunner:()=>({run:async taskConfig=>{spawned++;child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','pipe','pipe']});const listeners=new Set(),processHandle={id:74,pid:child.pid,outputStream:child.stdout,onExit:fn=>(child.on('exit',fn),{dispose(){child.off('exit',fn);}}),onClose:fn=>(listeners.add(fn),{dispose(){listeners.delete(fn);}}),kill:()=>child.kill('SIGTERM')};const task=new ProcessTask(manager,logger,{process:processHandle,config:taskConfig,command:'node',context:'test',label:'build'});child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;}})};
 try{const input={type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request,executionType:'process',command:process.execPath,args:[],label:'build'},info=await server.run(input,'test');assert.deepEqual(witness.query(request),{request,status:'running',taskId:info.taskId});
  const second=randomUUID();await assert.rejects(server.run({...input,ynxEvmRequest:second},'test'),/already running/i);assert.equal(spawned,1);assert.deepEqual(witness.query(second),{request:second,status:'not-started',reason:'busy'});
  const cancelled=witness.cancel(request);await ended;assert.deepEqual(await cancelled,{request,status:'requested'});assert.deepEqual(witness.query(request),{request,status:'ended',taskId:info.taskId});assert.equal(child.signalCode,'SIGTERM');assert.equal(exitEvents,1);}
 finally{if(child && child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');server.dispose();}
});
test('EVM witness cancels and observes a real Theia RawProcess', {timeout:8000}, async()=>{
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task'),{RawProcess}=require('@theia/process/lib/node/raw-process');
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),witness=createEvmTaskWitness(env),request=randomUUID(),mp=Object.create(TaskManager.prototype),sp=Object.create(TaskServerImpl.prototype);
 installManager(mp,witness,'ynx-evm');install(sp,witness,'ynx-evm');Object.setPrototypeOf(manager,mp);Object.setPrototypeOf(server,sp);server.logger=logger;server.taskManager=manager;let raw,finish;const ended=new Promise(resolve=>finish=resolve);
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){finish();}}];
 server.runnerRegistry={getRunner:()=>({run:async config=>{raw=new RawProcess({command:process.execPath,args:['-e','setInterval(()=>{},1000)'],options:{cwd:'/tmp',stdio:['ignore','pipe','pipe']}},{register:()=>81,unregister(){}},logger);return new ProcessTask(manager,logger,{process:raw,config,command:process.execPath,context:'test',label:'build'});}})};
 try{const info=await server.run({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request,executionType:'process',command:process.execPath,args:[],label:'build'},'test');
  assert.deepEqual(witness.query(request),{request,status:'running',taskId:info.taskId});const cancelled=witness.cancel(request);await ended;assert.deepEqual(await cancelled,{request,status:'requested'});assert.deepEqual(witness.query(request),{request,status:'ended',taskId:info.taskId});
 }finally{if(raw && !raw.killed)raw.kill();server.dispose();}
});
test('EVM witness refuses cancellation after real process exit while its output remains open', {timeout:12000}, async()=>{
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task'),{RawProcess}=require('@theia/process/lib/node/raw-process');
 const dir=await mkdtemp(join(tmpdir(),'ynx-evm-exit-close-')),start=join(dir,'start'),ready=join(dir,'ready'),release=join(dir,'release');
 const descendant=`const f=require('node:fs');f.writeFileSync(${JSON.stringify(ready)},'ready');const t=setInterval(()=>{if(f.existsSync(${JSON.stringify(release)})){clearInterval(t);process.exit(0)}},10);setTimeout(()=>process.exit(88),5000).unref();`;
 const script=`const f=require('node:fs');const t=setInterval(()=>{if(f.existsSync(${JSON.stringify(start)})){clearInterval(t);const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:['ignore',1,2]});c.unref()}},10);`;
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),witness=createEvmTaskWitness(env),request=randomUUID(),mp=Object.create(TaskManager.prototype),sp=Object.create(TaskServerImpl.prototype);
 installManager(mp,witness,'ynx-evm');install(sp,witness,'ynx-evm');Object.setPrototypeOf(manager,mp);Object.setPrototypeOf(server,sp);server.logger=logger;server.taskManager=manager;
 let raw,task,kills=0,finish,closed=false;const ended=new Promise(resolve=>finish=resolve);
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){finish();}}];
 server.runnerRegistry={getRunner:()=>({run:async config=>{raw=new RawProcess({command:process.execPath,args:['-e',script],options:{cwd:dir,stdio:['ignore','pipe','pipe']}},{register:()=>81,unregister(){}},logger);task=new ProcessTask(manager,logger,{process:raw,config,command:process.execPath,context:'test',label:'build'});const kill=task.kill;task.kill=function(){kills++;return kill.call(this);};return task;}})};
 let close;
 try{
  const info=await server.run({type:'ynx-evm',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxEvmRequest:request,executionType:'process',command:process.execPath,args:[],label:'build'},'test');
  const exited=new Promise(resolve=>raw.onExit(resolve));close=new Promise(resolve=>raw.onClose(event=>{closed=true;resolve(event);}));await writeFile(start,'go');await exited;
  for(let i=0;i<300;i++){try{await readFile(ready);break;}catch(error){if(error.code!=='ENOENT')throw error;await new Promise(resolve=>setTimeout(resolve,10));}}
  assert.equal(await readFile(ready,'utf8'),'ready');assert.equal(closed,false);assert.equal(raw.killed,true);assert.equal(witness.query(request).status,'running');
  await assert.rejects(witness.cancel(request),/original.*unavailable/i);assert.equal(kills,0);assert.equal(witness.query(request).status,'running');
  await writeFile(release,'go');await ended;await close;assert.deepEqual(witness.query(request),{request,status:'ended',taskId:info.taskId});
 }finally{await writeFile(release,'go');if(raw && !raw.killed)raw.kill();if(close)await close;server.dispose();await rm(dir,{recursive:true,force:true});}
});
