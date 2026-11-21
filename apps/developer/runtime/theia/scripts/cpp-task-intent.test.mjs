import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const modulePath = require.resolve('../../../native/ynx-cpp/src/cpp-task-intent.cjs');
const { createCppTaskIntent } = require(modulePath);
async function fixture(t) {
 const base = await mkdtemp(join(tmpdir(), 'ynx-cpp-intent-')), workspace = join(base,'workspace'), profile = join(base,'profile'), projectId = randomUUID();
 await mkdir(workspace,{mode:0o700}); await mkdir(profile,{mode:0o700});
 await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
 t.after(()=>rm(base,{recursive:true,force:true}));
 return { YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile };
}
test('durable intent survives a cold process and blocks a new request until its exact end',async t=>{
 const env=await fixture(t), request=randomUUID(), journal=createCppTaskIntent(env);journal.assertClear();journal.prepare(request);
 const child=spawnSync(process.execPath,['-e',`const j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));try{j.assertClear();process.exit(2)}catch(e){process.stdout.write(e.message)}` ,JSON.stringify(env)],{encoding:'utf8'});
 assert.equal(child.status,0);assert.match(child.stdout,/unresolved/);assert.equal(journal.finish(randomUUID()),false);assert.throws(()=>journal.assertClear(),/unresolved/);
 journal.recordFailure(request,Error('original lost acknowledgement'));
 assert.equal(journal.finish(request),true);journal.assertClear();
 const directory=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1');
 assert.equal(JSON.parse(await readFile(join(directory,'failures',request+'.json'),'utf8')).message,'original lost acknowledgement');
 assert.equal(JSON.parse(await readFile(join(directory,'history',request+'.json'),'utf8')).outcome,'ended');
 assert.throws(()=>journal.recordFailure(request,Error('different later error')),/differs/);
 journal.prepare(randomUUID());assert.throws(()=>journal.assertClear(),/unresolved/);
});
test('a partial or damaged record remains blocked and is never inferred complete',async t=>{
 const env=await fixture(t),journal=createCppTaskIntent(env),request=randomUUID();journal.prepare(request);
 const path=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','active','intent.json');await writeFile(path,'{');
 assert.throws(()=>journal.finish(request));assert.throws(()=>journal.assertClear(),/unresolved/);assert.equal(await readFile(path,'utf8'),'{');
});
test('changed project binding is refused without altering its original intent',async t=>{
 const env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 await writeFile(join(env.YNX_LOCAL_PROFILE,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace:env.YNX_LOCAL_WORKSPACE,profile:env.YNX_LOCAL_PROFILE,projectId:randomUUID()}));
 assert.throws(()=>journal.finish(request),/binding changed/);assert.throws(()=>journal.assertClear(),/binding changed/);
});
test('the core workbench retains its project record across a changed session id',async t=>{
 const local=await fixture(t),request=randomUUID(),core={YNX_CORE_WORKSPACE:local.YNX_LOCAL_WORKSPACE,THEIA_CONFIG_DIR:local.THEIA_CONFIG_DIR,YNX_CORE_SESSION_ID:randomUUID()};
 createCppTaskIntent(core).prepare(request);
 const reopened=createCppTaskIntent({...core,YNX_CORE_SESSION_ID:randomUUID()});assert.throws(()=>reopened.assertClear(),/unresolved/);
 assert.equal(reopened.finish(request),true);reopened.assertClear();
});
test('a live child after its launching host exits leaves the original request blocked',async t=>{
 const env=await fixture(t),request=randomUUID();
 const source=`const {spawn}=require('node:child_process');require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1])).prepare(process.argv[2]);const child=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{detached:true,stdio:'ignore'});child.unref();process.stdout.write(String(child.pid));`;
 const host=spawnSync(process.execPath,['-e',source,JSON.stringify(env),request],{encoding:'utf8'});assert.equal(host.status,0);const pid=Number(host.stdout);assert.ok(Number.isInteger(pid)&&pid>0);
 try { process.kill(pid,0); const reopened=createCppTaskIntent(env);assert.throws(()=>reopened.assertClear(),/unresolved/); }
 finally { try { process.kill(pid,'SIGTERM'); } catch(error) { if(error.code!=='ESRCH') throw error; } }
 // A process signal is not an authoritative task-end receipt.
 assert.throws(()=>createCppTaskIntent(env).assertClear(),/unresolved/);
});
test('the backend and extension ship exactly the same intent contract',async()=>{
 const backend=new URL('../../ynx-workbench/lib/cpp-task-intent.cjs',import.meta.url);assert.deepEqual(await readFile(modulePath),await readFile(backend));
});
test('a real backend ProcessTask end resolves the original record even without a plugin host',async t=>{
 require('reflect-metadata');const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task');
 const {install}=require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'),env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);install(TaskServerImpl.prototype,{env});
 const logger={debug(){},info(){},warn(){},error(){}};const manager=new TaskManager(logger),server=new TaskServerImpl();server.logger=logger;server.taskManager=manager;
 server.clients=[];server.fireTaskExitedEvent({config:{__ynxExecutionRequest:request,_scope:'file:///unrelated'},taskId:900},{});assert.throws(()=>journal.assertClear(),/unresolved/);
 let finish;const ended=new Promise(resolve=>finish=resolve);server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){finish();}}];
 server.runnerRegistry={getRunner:()=>({run:async config=>{
  const child=spawn('/usr/bin/false',[],{stdio:['ignore','pipe','pipe']}),listeners=new Set();
  const process={id:73,pid:child.pid,outputStream:child.stdout,onClose:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};},kill:()=>child.kill()};
  const task=new ProcessTask(manager,logger,{process,config,command:'/usr/bin/false',context:'test',label:'build'});
  child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;
 }})};
 await server.run({type:'process',executionType:'process',label:'build',_scope:pathToFileURL(env.YNX_LOCAL_WORKSPACE).toString(),__ynxExecutionRequest:request},'test');
 await ended;journal.assertClear();assert.equal(manager.tasks.size,0);server.dispose();
});
test('an unreadable original record never suppresses the backend task-end notification',async t=>{
 const {install}=require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'),env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 await writeFile(join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','active','intent.json'),'{');
 let forwarded=0,logged=0;const prototype={fireTaskExitedEvent(){forwarded++;}};install(prototype,{env});
 prototype.fireTaskExitedEvent.call({logger:{error(){logged++;}}},{config:{_scope:pathToFileURL(env.YNX_LOCAL_WORKSPACE).toString(),__ynxExecutionRequest:request}},{});
 assert.equal(forwarded,1);assert.equal(logged,1);assert.throws(()=>journal.assertClear(),/unresolved/);
});
