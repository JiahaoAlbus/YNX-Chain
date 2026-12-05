import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const theia = createRequire(new URL('../../../runtime/theia/package.json', import.meta.url));
const sourceDir = path.dirname(fileURLToPath(import.meta.url));
const skip = process.platform === 'darwin' ? false : 'The native TypeScript output helper requires macOS.';

async function runFlow(changeBeforeSpawn, delayReceipt = false, variablePath = false) {
 const base=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'ynx-ts-real-flow-'))), project=path.join(base,variablePath?'project-${workspaceFolder}':'project'), bundle=path.join(base,'bundle'), app=path.join(base,'app');
 let server, child;
 try {
  const src=path.join(bundle,'src'),runtime=path.join(bundle,'runtime'),backend=path.join(app,'lib/backend');
  await fs.mkdir(project);await fs.mkdir(src,{recursive:true});await fs.mkdir(runtime,{recursive:true});await fs.mkdir(backend,{recursive:true});
  for(const name of ['ts-current-file.cjs','ts-compile.cjs','guards.cjs','js-current-file.cjs','capture-cancellation.cjs']) await fs.copyFile(path.join(sourceDir,name),path.join(src,name));
  await fs.symlink(path.dirname(path.dirname(require.resolve('../../../services/language-service/node_modules/typescript/lib/typescript.js'))),path.join(runtime,'typescript'));
  const helper=path.join(backend,'ynx-process-tree'),native=fileURLToPath(new URL('../../../runtime/ynx-workbench/native/process-tree.c',import.meta.url));
  const built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',native,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
  const file=path.join(project,'main.ts'),dependency=path.join(project,'value.ts'),source='import { value } from "./value"; console.log(value);',value='export const value = 42;';
  await fs.writeFile(file,source);await fs.writeFile(dependency,value);
  const doc=(name,text)=>({uri:{scheme:'file',fsPath:name},languageId:'typescript',version:1,isDirty:false,isClosed:false,getText:()=>text,save:async()=>true});
  const types=theia('@theia/plugin-ext/lib/plugin/types-impl'),converter=theia('@theia/plugin-ext/lib/plugin/type-converters');
  const main=doc(file,source),dep=doc(dependency,value),folder={uri:types.URI.file(project)},handlers={},subscriptions=[],event=name=>fn=>(handlers[name]=fn,{dispose(){delete handlers[name];}});
  theia('reflect-metadata');const {TaskServerImpl}=theia('@theia/task/lib/node/task-server'),{TaskManager}=theia('@theia/task/lib/node/task-manager'),{ProcessTask}=theia('@theia/task/lib/node/process/process-task');
  const resolverSource=await fs.readFile(theia.resolve('@theia/task/lib/browser/process/process-task-resolver'),'utf8'),start=resolverSource.indexOf('class ProcessTaskResolver');
  const Resolver=vm.runInNewContext('('+resolverSource.slice(start,resolverSource.indexOf('\n};',start)+2)+')',{uri_1:{default:theia('@theia/core/lib/common/uri').default}});
  const resolver=new Resolver(),{VariableResolverService}=theia('@theia/variable-resolver/lib/browser/variable-resolver-service'),variables=new VariableResolverService();
  variables.variableRegistry={getVariable:name=>name==='workspaceFolder'?{resolve:()=>project}:undefined};resolver.variableResolverService=variables;
  const {GeneratedCppTaskGuard}=require('../../../runtime/ynx-workbench/lib/generated-cpp-task-guard'),guard=new GeneratedCppTaskGuard(resolver,{getRawTaskConfigurations:()=>[]},{error(){}},{},'en');
  const {createTsTaskWitness,install,installManager}=require('../../../runtime/ynx-workbench/lib/ts-task-witness'),logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),witness=createTsTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:project});
  server=new TaskServerImpl();const mp=Object.create(TaskManager.prototype),sp=Object.create(TaskServerImpl.prototype);installManager(mp,witness,'ynx-typescript');install(sp,witness);Object.setPrototypeOf(manager,mp);Object.setPrototypeOf(server,sp);server.logger=logger;server.taskManager=manager;
  let ownedExecution,debugCalls=0,output='',errors='',dispatches=0,terminations=0,releaseReceipt,receiptWaiting,exitObserved;
  const receiptGate=new Promise(resolve=>releaseReceipt=resolve),receiptReady=new Promise(resolve=>receiptWaiting=resolve),taskExited=new Promise(resolve=>exitObserved=resolve);
  server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(event){handlers.process?.({execution:ownedExecution,exitCode:event.code});},onTaskExit(){handlers.end?.({execution:ownedExecution});exitObserved();}}];
  server.runnerRegistry={getRunner:()=>({run:async config=>{
   if(changeBeforeSpawn)await fs.writeFile(dependency,'export const value = 99;');
   child=spawn(config.command,config.args,{cwd:project,env:{...process.env,YNX_WORKSPACE_MODE:'local',THEIA_APP_PROJECT_PATH:app},stdio:['ignore','pipe','pipe']});child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>errors+=b);
   const listeners=new Set(),handle={id:89,pid:child.pid,outputStream:child.stdout,onClose:fn=>(listeners.add(fn),{dispose(){listeners.delete(fn);}}),kill:()=>child.kill('SIGTERM')};
   const task=new ProcessTask(manager,logger,{process:handle,config,command:'node',context:'test',label:'compile'});child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;
  }})};
  const api={window:{activeTextEditor:{document:main}},workspace:{isTrusted:true,getWorkspaceFolder:()=>folder,textDocuments:[main,dep]},extensions:{getExtension:()=>({activate:async()=>{}})},
   ProcessExecution:types.ProcessExecution,Task:types.Task,TaskRevealKind:types.TaskRevealKind,TaskPanelKind:types.TaskPanelKind,
   tasks:{onDidEndTaskProcess:event('process'),onDidEndTask:event('end'),async executeTask(task){dispatches++;ownedExecution={task,terminate(){terminations++;child.kill('SIGTERM');}};const {scope,source,...configuration}=converter.fromTask(task);const resolved=await guard.resolveTask({...configuration,_source:source,_scope:scope});await server.run(resolved,'test');if(delayReceipt){receiptWaiting();await receiptGate;}return ownedExecution;}},
   debug:{onDidStartDebugSession:event('start'),onDidTerminateDebugSession:event('debugEnd'),async startDebugging(_folder,config){debugCalls++;const result=spawnSync(process.execPath,[config.program],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'42');handlers.start?.({configuration:config});return true;},async stopDebugging(){}}};
  const runner=require(path.join(src,'ts-current-file.cjs')).createTsCurrentFile(api,{subscriptions},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:project});
  const running=runner.start().then(value=>({value}),error=>({error}));if(delayReceipt){await receiptReady;runner.cancel();}
  let timer;const result=await Promise.race([running,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(`Original task did not finish. stdout: ${output}; stderr: ${errors}`)),15000);})]).finally(()=>clearTimeout(timer));
  if(delayReceipt){assert.match(result.error?.message||'',/cancelled/i);await assert.rejects(runner.start(),/compile.*unresolved/i);await taskExited;releaseReceipt();await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));assert.equal(terminations,0);assert.equal(debugCalls,0);assert.equal(dispatches,1);await fs.access(ownedExecution.task.execution.args[3]);main.save=async()=>false;assert.equal(await runner.start(),false);}
  else if(changeBeforeSpawn){assert.match(result.error?.message||'',/compilation failed/i);assert.match(errors,/project input changed/i);assert.equal(debugCalls,0);}
  else {assert.equal(result.value,true,errors);assert.equal(debugCalls,1);assert.match(output,/TypeScript/);}
  for(const item of subscriptions)item.dispose();
 } finally {
  if(child && child.exitCode===null && child.signalCode===null){const closed=once(child,'close');child.kill('SIGTERM');await closed;}
  server?.dispose();await fs.rm(base,{recursive:true,force:true});
 }
}
for(const changed of [false,true])test(`real Theia task and TypeScript compiler ${changed?'reject changed input':'build and run matching input'}`,{skip,timeout:25000},()=>runFlow(changed));
test('a cancelled delayed Theia receipt retains the original completed compiler output',{skip,timeout:25000},()=>runFlow(false,true));
test('a project path containing a Theia variable stays literal throughout TypeScript compilation',{skip,timeout:25000},()=>runFlow(false,false,true));
test('other task types retain Theia variable resolution',async()=>{
 const {GeneratedCppTaskGuard}=require('../../../runtime/ynx-workbench/lib/generated-cpp-task-guard');let calls=0;
 const guard=new GeneratedCppTaskGuard({async resolveTask(task){calls++;return {...task,args:['resolved']};}},{getRawTaskConfigurations:()=>[]},{},{},'en');
 const original={type:'ynx-typescript',_source:'YNX',executionType:'process',ynxTsRequest:'a0000000-0000-4000-8000-000000000000',args:['${file}']};
 assert.equal((await guard.resolveTask(original)).args[0],'${file}');
 for(const change of [{type:'process'},{_source:'user'},{ynxTsRequest:'invalid'},{executionType:'shell'}])assert.deepEqual((await guard.resolveTask({...original,...change})).args,['resolved']);
 const go={type:'ynx-go',_source:'YNX Go',executionType:'process',stage:'test',runId:original.ynxTsRequest,args:['${file}']};
 for(const stage of ['build','run','test'])assert.equal((await guard.resolveTask({...go,stage})).args[0],'${file}');
 for(const change of [{type:'process'},{_source:'user'},{runId:'invalid'},{stage:'other'},{executionType:'shell'}])assert.deepEqual((await guard.resolveTask({...go,...change})).args,['resolved']);
 const evm={type:'ynx-evm',_source:'YNX',executionType:'process',action:'build',tool:'foundry',ynxEvmRequest:original.ynxTsRequest,args:['${file}']};
 for(const action of ['build','test'])for(const tool of ['foundry','hardhat'])assert.equal((await guard.resolveTask({...evm,action,tool})).args[0],'${file}');
 for(const change of [{type:'process'},{_source:'user'},{ynxEvmRequest:'invalid'},{action:'other'},{tool:'other'},{executionType:'shell'}])assert.deepEqual((await guard.resolveTask({...evm,...change})).args,['resolved']);
 const cpp={type:'ynx-cpp-build-v1',_source:'YNX C/C++',executionType:'process',__ynxCppSupervision:1,__ynxExecutionRequest:original.ynxTsRequest,__ynxCppOutputId:original.ynxTsRequest,args:['${file}']};
 assert.equal((await guard.resolveTask(cpp)).args[0],'${file}');
 for(const change of [{type:'process'},{_source:'user'},{__ynxExecutionRequest:'invalid'},{__ynxCppOutputId:'invalid'},{__ynxCppSupervision:0},{executionType:'shell'}])assert.deepEqual((await guard.resolveTask({...cpp,...change})).args,['resolved']);
 assert.equal(calls,21);
});
