import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
const require=createRequire(import.meta.url),{createTsTaskWitness,install}=require('../../ynx-workbench/lib/ts-task-witness');
const root='/private/tmp/ynx-ts-witness-project',env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root};
const config=request=>({type:'ynx-typescript',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxTsRequest:request});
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
test('real Theia task server witnesses its original child start and exit',async()=>{
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task');
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),witness=createTsTaskWitness(env),request=randomUUID();
 require('../../ynx-workbench/lib/cpp-task-end-reconciliation').install(TaskServerImpl.prototype,{env});install(TaskServerImpl.prototype,witness);server.logger=logger;server.taskManager=manager;let child,finish;const ended=new Promise(resolve=>finish=resolve);
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){finish();}}];
 server.runnerRegistry={getRunner:()=>({run:async taskConfig=>{child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','pipe','pipe']});const listeners=new Set(),processHandle={id:73,pid:child.pid,outputStream:child.stdout,onClose:fn=>(listeners.add(fn),{dispose(){listeners.delete(fn);}}),kill:()=>child.kill('SIGTERM')};const task=new ProcessTask(manager,logger,{process:processHandle,config:taskConfig,command:'node',context:'test',label:'compile'});child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;}})};
 try{const info=await server.run({...config(request),executionType:'process',command:process.execPath,args:[],label:'compile'},'test');assert.deepEqual(witness.query(request),{request,status:'running',taskId:info.taskId});child.kill('SIGTERM');await ended;assert.deepEqual(witness.query(request),{request,status:'ended',taskId:info.taskId});assert.equal(child.signalCode,'SIGTERM');}
 finally{if(child && child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');server.dispose();}
});
