import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { TaskServerImpl } = require('@theia/task/lib/node/task-server');
const { TaskManager } = require('@theia/task/lib/node/task-manager');
const { TaskRunnerRegistry } = require('@theia/task/lib/node/task-runner');
const { ProcessTask } = require('@theia/task/lib/node/process/process-task');
const { createCppBuildReceiptRunner } = require('../../ynx-workbench/lib/cpp-build-receipt-runner');

test('Theia task exit receipts bind concurrent real builds to their own executable', async t => {
 const root = await mkdtemp('/private/tmp/ynx-cpp-receipt-'); t.after(() => rm(root,{recursive:true,force:true}));
 const logger = { debug(){},info(){},warn(){},error(){} }, manager = new TaskManager(logger), server = new TaskServerImpl();
 const results = new Map(), waiters = new Map(); let processId=0;
 server.taskManager=manager;server.logger=logger;
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(event){results.set(event.taskId,event);waiters.get(event.taskId)?.(event);}}];
 const wait=id=>results.has(id)?Promise.resolve(results.get(id)):new Promise(resolve=>waiters.set(id,resolve));
 const delegate={async run(config,context){
  const child=spawn(config.command,config.args,{cwd:root,stdio:['ignore','pipe','pipe']}),listeners=new Set();
  child.stderr.resume();const process={id:++processId,pid:child.pid,outputStream:child.stdout,onClose:fn=>{listeners.add(fn);return{dispose:()=>listeners.delete(fn)};},kill:()=>child.kill('SIGTERM')};
  const task=new ProcessTask(manager,logger,{process,config,context,label:config.label,command:config.command});
  child.once('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;
 }};
 const runner=createCppBuildReceiptRunner({delegate,authorize:async()=>{},createTarget:async config=>{
  const directory=join(root,config.request);await mkdir(directory,{mode:0o700});const identity=await lstat(directory),binary=join(directory,'program');
  return{binary,async validate(needBinary){const current=await lstat(directory);assert.equal(current.ino,identity.ino);if(needBinary)assert.ok((await lstat(binary)).isFile());}};
 }});
 const registry=new TaskRunnerRegistry();registry.processTaskRunner=delegate;registry.init();
 const registration=registry.registerRunner('ynx-cpp-receipt',runner);server.runnerRegistry=registry;
 assert.equal(registry.getRunner('ynx-cpp-receipt','process'),runner);assert.equal(registry.getRunner('unrelated-custom-type'),delegate);
 const compiler='/Library/Developer/CommandLineTools/usr/bin/clang++';
 const graph=async (name,source)=>{
  const file=join(root,name+'.cpp'),request=randomUUID();await writeFile(file,source);
  const build=await server.run({type:'ynx-cpp-receipt',request,stage:'build',label:name,command:compiler,args:['-std=c++17','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',file]},'test');
  const ended=await wait(build.taskId);
  if(ended.code!==0){await assert.rejects(server.run({type:'ynx-cpp-receipt',request,stage:'run',label:name},'test'),/successful C\/C\+\+ build is unavailable/);return ended.code;}
  const run=await server.run({type:'ynx-cpp-receipt',request,stage:'run',label:name},'test');
  const ran=await wait(run.taskId);await assert.rejects(server.run({type:'ynx-cpp-receipt',request,stage:'run',label:name},'test'),/successful C\/C\+\+ build is unavailable/);return ran.code;
 };
 const [first,second,failed]=await Promise.all([graph('one','int main(){return 11;}'),graph('two','int main(){return 22;}'),graph('bad','int main(){INVALID_CPP;}')]);
 assert.equal(first,11);assert.equal(second,22);assert.notEqual(failed,0);
 const cancelled=randomUUID();
 const long=await server.run({type:'ynx-cpp-receipt',request:cancelled,stage:'build',label:'cancel',command:'/usr/bin/python3',args:['-c','import time; time.sleep(10)']},'test');
 await server.kill(long.taskId);const stopped=await wait(long.taskId);assert.ok(stopped.signal || stopped.code!==0);
 await assert.rejects(server.run({type:'ynx-cpp-receipt',request:cancelled,stage:'run',label:'cancel'},'test'),/successful C\/C\+\+ build is unavailable/);
 await assert.rejects(server.run({type:'ynx-cpp-receipt',request:randomUUID(),stage:'run',label:'lost'},'test'),/successful C\/C\+\+ build is unavailable/);
 registration.dispose();server.dispose();
});

test('authorization binds the command and arguments captured before asynchronous work', async () => {
 let release, seen;const barrier=new Promise(resolve=>{release=resolve;});
 const delegate={async run(config){seen=config;return{id:1,onExit(){}};}};
 const runner=createCppBuildReceiptRunner({delegate,authorize:async()=>barrier,createTarget:async()=>({binary:'/private/tmp/owned-output',validate:async()=>{}})});
 const input={request:randomUUID(),stage:'build',command:'/trusted/compiler',args:['original-source']};
 const pending=runner.run(input,'project');input.command='/changed/compiler';input.args[0]='changed-source';release();await pending;
 assert.equal(seen.command,'/trusted/compiler');assert.deepEqual(seen.args,['original-source','-o','/private/tmp/owned-output']);
 const restarted=createCppBuildReceiptRunner({delegate,authorize:async()=>{},createTarget:async()=>{throw Error('unexpected');}});
 await assert.rejects(restarted.run({request:input.request,stage:'run'},'project'),/successful C\/C\+\+ build is unavailable/);
});
test('a mismatched build exit cannot later be replaced by a matching event',async()=>{
 const request=randomUUID();let exit,dispatches=0;
 const delegate={async run(){dispatches++;return{id:42,onExit(fn){exit=fn;}};}};
 const runner=createCppBuildReceiptRunner({delegate,authorize:async()=>{},createTarget:async()=>({binary:'/private/tmp/owned-output',validate:async()=>{}})});
 await runner.run({request,stage:'build',command:'/trusted/compiler',args:[]},'project');
 exit({taskId:99,ctx:'project',config:{request,stage:'build'},code:0,signal:null});
 exit({taskId:42,ctx:'project',config:{request,stage:'build'},code:0,signal:null});
 await assert.rejects(runner.run({request,stage:'run'},'project'),/successful C\/C\+\+ build is unavailable/);assert.equal(dispatches,1);
});
