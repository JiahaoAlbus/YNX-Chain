import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
// Candidate mode uses the exact retained process helper corresponding to the
// sealed App archive. The Theia/PTY harness and adapter still come from source;
// this is not a packaged-workbench or native button acceptance substitute.
const candidateCore = process.env.YNX_TASK_TEST_RUNTIME;
const require = createRequire(new URL('../package.json', import.meta.url));
require('reflect-metadata');
const pty = require('node-pty');
const { ProcessTask } = require('@theia/task/lib/node/process/process-task');
const { install } = require('../ynx-workbench/lib/local-task-cancellation');
const { TaskServerImpl } = require('@theia/task/lib/node/task-server');
const originalKill = ProcessTask.prototype.kill;
const root = mkdtempSync(join(tmpdir(), 'ynx-task-cancel-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
const backend = join(root, 'lib/backend'); mkdirSync(backend, { recursive: true });
if (process.platform === 'darwin') {
 if (candidateCore) {
  const helper = join(candidateCore, 'lib/backend/ynx-process-tree');
  copyFileSync(helper, join(backend, 'ynx-process-tree'));
  assert.deepEqual(readFileSync(join(backend, 'ynx-process-tree')), readFileSync(helper));
 } else {
  const result = spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang', ['-isysroot', '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk', fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c', import.meta.url)), '-o', join(backend, 'ynx-process-tree')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
 }
}
const sleep = ms => new Promise(ok => setTimeout(ok, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const resistant = "process.on('SIGHUP',()=>{});process.on('SIGTERM',()=>{});console.log('READY');setInterval(()=>{},1000);";
function launch(code = resistant) {
  const child = pty.spawn(process.execPath, ['-e', code], { cwd: root, env: process.env, cols: 80, rows: 24, name: 'xterm' });
  const events = new EventEmitter(), outputStream = new PassThrough();
  let killed = false, output = '';
  const taskProcess = { pid: child.pid, id: child.pid, outputStream, get killed() { return killed; },
    onClose(cb) { events.on('close', cb); return { dispose: () => events.off('close', cb) }; }, kill: signal => child.kill(signal) };
  const closed = new Promise(ok => child.onExit(e => { killed = true; events.emit('close', e); ok(e); }));
  const ready = new Promise(ok => child.onData(data => { output += data; outputStream.write(data); if (output.includes('READY')) ok(); }));
  const task = new ProcessTask({ register: () => child.pid, unregister() {} }, { info() {}, error() {} }, { process: taskProcess, config: {}, context: root });
  return { child, task, closed, ready, get output() { return output; }, async dispose() { if (!killed) child.kill('SIGKILL'); await closed; } };
}
test('actual Theia default kill remains pending for a real PTY ignoring SIGHUP', { skip: process.platform !== 'darwin' }, async () => {
  const fixture = launch();
  try { await fixture.ready; let settled = false; const pending = originalKill.call(fixture.task).then(() => settled = true);
    await sleep(150); assert.equal(alive(fixture.child.pid), true); assert.equal(settled, false);
    await fixture.dispose(); await pending;
  } finally { await fixture.dispose(); }
});
test('owned tree cancellation waits for real close, is idempotent and preserves sibling project', { skip: process.platform !== 'darwin' }, async () => {
  const prototype = Object.create(ProcessTask.prototype); install(prototype, { mode: 'local', platform: 'darwin', applicationPath: root });
  const worker = "process.on('SIGHUP',()=>{});process.on('SIGTERM',()=>{});process.send('ready');setInterval(()=>{},1000)";
  const fixture = launch(`process.on('SIGHUP',()=>{});process.on('SIGTERM',()=>{});const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(worker)}],{stdio:['ignore','ignore','ignore','ipc']});c.once('message',()=>console.log('READY '+c.pid));setInterval(()=>{},1000);`), sibling = launch();
  try {
    await Promise.all([fixture.ready, sibling.ready]); Object.setPrototypeOf(fixture.task, prototype);
    const childPid = Number(/READY (\d+)/.exec(fixture.output)[1]);
    const first = fixture.task.kill(); assert.equal(fixture.task.kill(), first);
    assert.equal(fixture.task.process.killed, false); await first;
    assert.equal(fixture.task.process.killed, true); assert.equal(alive(fixture.child.pid), false);
    for (let i = 0; i < 100 && alive(childPid); i++) await sleep(20);
    assert.equal(alive(childPid), false); assert.equal(alive(sibling.child.pid), true);
    await fixture.task.kill();
    const retry = launch("console.log('Hello Go retry 42');");
    try { assert.equal((await retry.closed).exitCode, 0); assert.match(retry.output, /Hello Go retry 42/); } finally { await retry.dispose(); }
  } finally { await fixture.dispose(); await sibling.dispose(); }
});
test('a helper proven not to have spawned can be retried after it is installed', { skip: process.platform !== 'darwin' }, async () => {
  const prototype = Object.create(ProcessTask.prototype); install(prototype, { mode: 'local', platform: 'darwin', applicationPath: join(root, 'missing') });
  const fixture = launch();
  try { await fixture.ready; Object.setPrototypeOf(fixture.task, prototype);
    const server = { taskManager: { get: () => fixture.task }, logger: { info() {} } };
    await assert.rejects(TaskServerImpl.prototype.kill.call(server, fixture.task.id), /cleanup failed/); assert.equal(fixture.task.process.killed, false); assert.equal(alive(fixture.child.pid), true);
    mkdirSync(join(root,'missing/lib/backend'),{recursive:true});copyFileSync(join(backend,'ynx-process-tree'),join(root,'missing/lib/backend/ynx-process-tree'));
    await fixture.task.kill();assert.equal(fixture.task.process.killed,true);assert.equal(alive(fixture.child.pid),false);
  } finally { await fixture.dispose(); }
});
test('nonlocal and other platforms retain Theia behavior; closed tasks never invoke a helper', async () => {
  for (const options of [{ platform: 'linux', mode: 'local' }, { platform: 'darwin', mode: 'hosted' }]) {
    const prototype = { kill: originalKill }; install(prototype, options); assert.equal(prototype.kill, originalKill);
  }
  const prototype = { kill: originalKill, fireTaskExited() {} }; install(prototype, { platform: 'darwin', mode: 'local' });
  const task=Object.create(prototype);task.process={killed:true,get pid(){throw Error('closed PID read');},onClose(){throw Error('closed task subscribed again');}};
  task.fireTaskExited({});await task.kill();
});

test('a cancellation with an unconfirmed exit never dispatches the original helper twice', async () => {
 for(const [name,exit,pattern] of [['no-close',0,/exit was not confirmed/],['partial-error',1,/cleanup failed/]]) {
  const app=join(root,`unknown-cancel-${name}`),backend=join(app,'lib/backend'),calls=join(app,'calls');mkdirSync(backend,{recursive:true});
  writeFileSync(join(backend,'ynx-process-tree'),`#!/bin/sh\nprintf x >> '${calls}'\nexit ${exit}\n`,{mode:0o755});
  const prototype={};install(prototype,{platform:'darwin',mode:'local',applicationPath:app,timeoutMs:1500,helperTimeoutMs:1000});
  const task=Object.create(prototype);task.process={pid:process.pid,killed:false,onClose(){return{dispose(){}};}};task.logger={error(){}};
  const first=task.kill();await assert.rejects(first,pattern);const second=task.kill();assert.equal(second,first);await assert.rejects(second,pattern);assert.equal(readFileSync(calls,'utf8'),'x');
 }
});
for(const mutation of ['process','pid'])test(`cancellation refuses a changed ${mutation} before launching the helper`,async()=>{
 const app=join(root,`changed-${mutation}`),backend=join(app,'lib/backend'),calls=join(app,'calls');mkdirSync(backend,{recursive:true});
 writeFileSync(join(backend,'ynx-process-tree'),`#!/bin/sh\nprintf x >> '${calls}'\nexit 0\n`,{mode:0o755});
 const prototype={};install(prototype,{platform:'darwin',mode:'local',applicationPath:app,timeoutMs:30});const task=Object.create(prototype);
 const original={pid:process.pid,killed:false,onClose(){if(mutation==='process')task.process={pid:process.pid+1,killed:false};else original.pid++;return{dispose(){}};}};task.process=original;task.logger={error(){}};
 await assert.rejects(task.kill(),/original.*identity.*unavailable/i);assert.throws(()=>readFileSync(calls),{code:'ENOENT'});
});
test('a replacement process task event cannot prove the original process closed',async()=>{
 const app=join(root,'replacement-task-event'),backend=join(app,'lib/backend');mkdirSync(backend,{recursive:true});writeFileSync(join(backend,'ynx-process-tree'),'#!/bin/sh\nexit 0\n',{mode:0o755});
 const prototype={};install(prototype,{platform:'darwin',mode:'local',applicationPath:app,timeoutMs:1000});let close,exit,settled=false;
 const original={pid:process.pid,killed:false,onClose(fn){close=fn;return{dispose(){}};}},task=Object.create(prototype);task.process=original;task.onExit=fn=>(exit=fn,{dispose(){}});task.logger={error(){}};
 const pending=task.kill().then(()=>{settled=true;});task.process={pid:process.pid+1};exit();await sleep(50);assert.equal(settled,false);close();await pending;assert.equal(settled,true);
});
test('a killed flag without the original close event is not a cancellation receipt',async()=>{
 const prototype={fireTaskExited(){}};install(prototype,{platform:'darwin',mode:'local',applicationPath:root,timeoutMs:30});let close;
 const task=Object.create(prototype);task.process={killed:true,get pid(){throw Error('an exited PID must not be read');},onClose(callback){close=callback;return{dispose(){}};}};task.logger={error(){}};
 const pending=task.kill();let settled=false;void pending.then(()=>{settled=true;},()=>{settled=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 await assert.rejects(pending,/exit was not confirmed/);assert.equal(task.kill(),pending);close();await assert.rejects(pending,/exit was not confirmed/);task.fireTaskExited({});await task.kill();
});
test('a real Theia process error sets killed without proving close',async()=>{
 const {Process}=require('@theia/process/lib/node/process'),processInstance=new Process({register:()=>17},{error(){},debug(){}},'test',{command:'test',options:{cwd:root}});
 processInstance.emitOnError(Error('test process error'));assert.equal(processInstance.killed,true);Object.defineProperty(processInstance,'pid',{get(){throw Error('an errored PID must not be read');}});
 const prototype={fireTaskExited(){}};install(prototype,{platform:'darwin',mode:'local',applicationPath:root,timeoutMs:30});const task=Object.create(prototype);task.process=processInstance;task.logger={error(){}};
 const original=task.kill();await assert.rejects(original,/exit was not confirmed/);assert.equal(task.kill(),original);
});
test('the real Theia ProcessTask waits between process exit and original close',async()=>{
 const {Process}=require('@theia/process/lib/node/process'),logger={info(){},debug(){},error(){}},processInstance=new Process({register:()=>71},logger,'test',{command:'test',options:{cwd:root}});let pidAllowed=true;
 Object.defineProperty(processInstance,'pid',{get(){if(!pidAllowed)throw Error('a retired PID must not be read');return process.pid;}});processInstance.outputStream=new PassThrough();
 const task=new ProcessTask({register:()=>72,unregister(){}},logger,{process:processInstance,config:{},context:root,command:'test'}),prototype=Object.create(ProcessTask.prototype);install(prototype,{platform:'darwin',mode:'local',applicationPath:root,timeoutMs:1000});Object.setPrototypeOf(task,prototype);
 const taskExited=new Promise(resolve=>task.onExit(resolve));processInstance.emitOnExit(0,undefined);assert.equal(processInstance.killed,true);pidAllowed=false;
 let settled=false;const pending=task.kill().then(()=>{settled=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);processInstance.emitOnClose(0,undefined);
 await pending;const event=await taskExited;assert.equal(event.code,0);await task.kill();task.dispose();processInstance.outputStream.destroy();
});
test('real Theia RawProcess waits for inherited output handles after the child exits',{timeout:12000},async()=>{
 const {RawProcess}=require('@theia/process/lib/node/raw-process'),logger={info(){},debug(){},error(){}},ready=join(root,'raw-grandchild-ready'),release=join(root,'raw-grandchild-release');
 // TEST_ONLY descendant holds the actual child's output pipe until released.
 const descendant=`const f=require('node:fs');f.writeFileSync(${JSON.stringify(ready)},'ready');const t=setInterval(()=>{if(f.existsSync(${JSON.stringify(release)})){clearInterval(t);process.exit(0);}},10);setTimeout(()=>process.exit(88),5000).unref();`;
 const script=`const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:['ignore',1,2]});c.unref();`;
 const raw=new RawProcess({command:process.execPath,args:['-e',script],options:{cwd:root,stdio:['ignore','pipe','pipe']}},{register:()=>81,unregister(){}},logger);
 const task=new ProcessTask({register:()=>82,unregister(){}},logger,{process:raw,config:{},context:root,command:process.execPath}),prototype=Object.create(ProcessTask.prototype);install(prototype,{platform:'darwin',mode:'local',applicationPath:join(root,'must-not-spawn'),timeoutMs:3000});Object.setPrototypeOf(task,prototype);
 let closed=false;const close=new Promise(resolve=>raw.onClose(event=>{closed=true;resolve(event);})),exited=new Promise(resolve=>raw.onExit(resolve)),taskExited=new Promise(resolve=>task.onExit(resolve));
 try{
  await exited;for(let i=0;i<300;i++){try{readFileSync(ready);break;}catch{await sleep(10);}}assert.equal(readFileSync(ready,'utf8'),'ready');assert.equal(raw.killed,true);assert.equal(closed,false);await originalKill.call(task);assert.equal(closed,false);
  let settled=false;const cancellation=task.kill().then(()=>{settled=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);writeFileSync(release,'go');await cancellation;await close;assert.equal(closed,true);assert.equal((await taskExited).code,0);await task.kill();
 }finally{writeFileSync(release,'go');await close;task.dispose();}
});
test('a killed process resolves cancellation only when its original close is observed',async()=>{
 const prototype={fireTaskExited(){}};install(prototype,{platform:'darwin',mode:'local',applicationPath:root,timeoutMs:1000});let close;
 const task=Object.create(prototype);task.process={killed:true,get pid(){throw Error('an exited PID must not be read');},onClose(callback){close=callback;return{dispose(){}};}};task.logger={error(){}};
 let settled=false;const pending=task.kill().then(()=>{settled=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);close();await pending;assert.equal(settled,true);
});
test('a close-only listener cleanup failure remains unresolved after a later task event',async()=>{
 const prototype={fireTaskExited(){}};install(prototype,{platform:'darwin',mode:'local',applicationPath:root,timeoutMs:1000});const cleanup=Error('listener cleanup failed');
 const task=Object.create(prototype);task.process={killed:true,get pid(){throw Error('an exited PID must not be read');},onClose(callback){queueMicrotask(callback);return{dispose(){throw cleanup;}};}};task.logger={error(){}};
 const pending=task.kill();await assert.rejects(pending,error=>error===cleanup);task.fireTaskExited({});assert.equal(task.kill(),pending);await assert.rejects(pending,error=>error===cleanup);
});
test('an original close delivered synchronously during subscription does not dispatch the helper',async()=>{
 const app=join(root,'synchronous-original-close'),backend=join(app,'lib/backend'),calls=join(app,'calls');mkdirSync(backend,{recursive:true});writeFileSync(join(backend,'ynx-process-tree'),`#!/bin/sh\nprintf x >> '${calls}'\n`,{mode:0o755});
 const prototype={fireTaskExited(){}};install(prototype,{platform:'darwin',mode:'local',applicationPath:app,timeoutMs:1000});const task=Object.create(prototype);
 task.process={pid:process.pid,killed:false,onClose(callback){callback();return{dispose(){}};}};task.logger={error(){}};await task.kill();assert.throws(()=>readFileSync(calls),{code:'ENOENT'});
});
test('a process that exits after admission waits for close without dispatching the helper',async()=>{
 const app=join(root,'exit-before-helper'),backend=join(app,'lib/backend'),calls=join(app,'calls');mkdirSync(backend,{recursive:true});writeFileSync(join(backend,'ynx-process-tree'),`#!/bin/sh\nprintf x >> '${calls}'\n`,{mode:0o755});
 const prototype={fireTaskExited(){}};install(prototype,{platform:'darwin',mode:'local',applicationPath:app,timeoutMs:1000});let reads=0,close;
 const task=Object.create(prototype);task.process={pid:process.pid,get killed(){return ++reads>1;},onClose(callback){close=callback;return{dispose(){}};}};task.logger={error(){}};
 let settled=false;const pending=task.kill().then(()=>{settled=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);assert.throws(()=>readFileSync(calls),{code:'ENOENT'});close();await pending;assert.equal(settled,true);
});
test('an original task exit does not bypass an already dispatched helper with an unknown outcome',async()=>{
 const app=join(root,'original-exit-helper-still-pending'),backend=join(app,'lib/backend'),ready=join(app,'ready'),release=join(app,'release');mkdirSync(backend,{recursive:true});
 writeFileSync(join(backend,'ynx-process-tree'),`#!/bin/sh\nprintf x > '${ready}'\nwhile [ ! -f '${release}' ]; do /bin/sleep 0.05; done\nexit 1\n`,{mode:0o755});
 const prototype={fireTaskExited(){}};install(prototype,{platform:'darwin',mode:'local',applicationPath:app,timeoutMs:4000,helperTimeoutMs:3000});let close;
 const task=Object.create(prototype);task.process={pid:process.pid,killed:false,onClose(callback){close=callback;return{dispose(){}};}};task.logger={error(){}};const pending=task.kill();
 try{for(let i=0;i<200;i++){try{readFileSync(ready);break;}catch{await sleep(10);}}assert.equal(readFileSync(ready,'utf8'),'x');close();task.fireTaskExited({});assert.equal(task.kill(),pending);writeFileSync(release,'go');await assert.rejects(pending,/cleanup failed/);assert.equal(task.kill(),pending);}
 finally{writeFileSync(release,'go');await pending.catch(()=>{});}
});
test('a previously observed original task exit does not read or cancel a stale PID',async()=>{
 const prototype={fireTaskExited(){}};install(prototype,{platform:'darwin',mode:'local',applicationPath:root,timeoutMs:1000});const task=Object.create(prototype);
 task.process={killed:true,get pid(){throw Error('a retired PID must not be read');},onClose(){throw Error('no new listener is necessary');}};task.fireTaskExited({});await task.kill();
});
for(const kind of ['throw','reject'])test(`a diagnostic ${kind} cannot revive an unconfirmed original task cancellation`,async()=>{
 const app=join(root,`diagnostic-${kind}`),backend=join(app,'lib/backend'),calls=join(app,'calls');mkdirSync(backend,{recursive:true});
 writeFileSync(join(backend,'ynx-process-tree'),`#!/bin/sh\nprintf x >> '${calls}'\nexit 1\n`,{mode:0o755});
 const prototype={};install(prototype,{platform:'darwin',mode:'local',applicationPath:app,timeoutMs:1500,helperTimeoutMs:1000});
 const task=Object.create(prototype);task.process={pid:process.pid,killed:false,onClose(){return{dispose(){}};}};task.logger={error(){if(kind==='throw')throw Error('diagnostic failed');return Promise.reject(Error('diagnostic failed'));}};
 const first=task.kill();await assert.rejects(first,/cleanup failed/);await new Promise(resolve=>setImmediate(resolve));const second=task.kill();assert.equal(second,first);await assert.rejects(second,/cleanup failed/);assert.equal(readFileSync(calls,'utf8'),'x');
});
test('listener cleanup failure preserves the original cancellation failure and never repeats the helper',async()=>{
 const app=join(root,'listener-cleanup-failure'),backend=join(app,'lib/backend'),calls=join(app,'calls');mkdirSync(backend,{recursive:true});
 writeFileSync(join(backend,'ynx-process-tree'),`#!/bin/sh\nprintf x >> '${calls}'\nexit 1\n`,{mode:0o755});const cleanup=Error('listener cleanup failed');
 const prototype={};install(prototype,{platform:'darwin',mode:'local',applicationPath:app,timeoutMs:1500,helperTimeoutMs:1000});
 const task=Object.create(prototype);task.process={pid:process.pid,killed:false,onClose(){return{dispose(){throw cleanup;}};}};task.logger={error(){}};
 const first=task.kill();await assert.rejects(first,error=>error instanceof AggregateError&&/cleanup failed/.test(error.errors[0].message)&&error.errors[1]===cleanup&&error.cause===error.errors[0]);
 const second=task.kill();assert.equal(second,first);await assert.rejects(second);assert.equal(readFileSync(calls,'utf8'),'x');
});
test('listener cleanup failure never reports a confirmed cancellation or repeats the helper',async()=>{
 const app=join(root,'listener-cleanup-after-exit'),backend=join(app,'lib/backend'),calls=join(app,'calls');mkdirSync(backend,{recursive:true});
 writeFileSync(join(backend,'ynx-process-tree'),`#!/bin/sh\nprintf x >> '${calls}'\nexit 0\n`,{mode:0o755});const cleanup=Error('listener cleanup failed');
 const prototype={};install(prototype,{platform:'darwin',mode:'local',applicationPath:app,timeoutMs:1500,helperTimeoutMs:1000});
 const task=Object.create(prototype);task.process={pid:process.pid,killed:false,onClose(callback){queueMicrotask(callback);return{dispose(){throw cleanup;}};}};task.logger={error(){}};
 const first=task.kill();await assert.rejects(first,error=>error===cleanup);const second=task.kill();assert.equal(second,first);await assert.rejects(second,error=>error===cleanup);assert.equal(readFileSync(calls,'utf8'),'x');
});
test('listener registration failure before helper dispatch permits an explicit retry',async()=>{
 const app=join(root,'listener-registration-before-dispatch'),backend=join(app,'lib/backend'),calls=join(app,'calls');mkdirSync(backend,{recursive:true});
 writeFileSync(join(backend,'ynx-process-tree'),`#!/bin/sh\nprintf x >> '${calls}'\nexit 0\n`,{mode:0o755});const failure=Error('listener registration failed');let registrations=0,killed=false,stale;
 const prototype={};install(prototype,{platform:'darwin',mode:'local',applicationPath:app,timeoutMs:1500,helperTimeoutMs:1000});
 const task=Object.create(prototype);task.process={pid:process.pid,get killed(){return killed;},onClose(callback){if(++registrations===1){stale=callback;throw failure;}queueMicrotask(()=>{killed=true;callback();});return{dispose(){}};}};task.logger={error(){}};
 await assert.rejects(task.kill(),error=>error===failure);stale();assert.throws(()=>readFileSync(calls),{code:'ENOENT'});await task.kill();assert.equal(registrations,2);assert.equal(readFileSync(calls,'utf8'),'x');
});

test('helper timeout and missing close retain their original unresolved cancellation', { skip: process.platform !== 'darwin' }, async () => {
  for (const [name, script, pattern] of [['hang', '#!/bin/sh\nexec /bin/sleep 10\n', /cleanup failed/], ['no-close', '#!/bin/sh\nexit 0\n', /exit was not confirmed/]]) {
    const app = join(root, name); mkdirSync(join(app, 'lib/backend'), { recursive: true });
    writeFileSync(join(app, 'lib/backend/ynx-process-tree'), script, { mode: 0o755 });
    // The no-close case must first observe a successful helper exit. Allow
    // ordinary shell startup under load; the hang case still tests 100 ms.
    const prototype = Object.create(ProcessTask.prototype); install(prototype, { mode: 'local', platform: 'darwin', applicationPath: app, timeoutMs: name === 'no-close' ? 2500 : 300, helperTimeoutMs: name === 'no-close' ? 1500 : 100 });
    const fixture = launch();
    try { await fixture.ready; Object.setPrototypeOf(fixture.task, prototype);
      await assert.rejects(fixture.task.kill(), pattern); assert.equal(fixture.task.process.killed, false); assert.equal(alive(fixture.child.pid), true);
      await assert.rejects(fixture.task.kill(), pattern);
    } finally { await fixture.dispose(); }
  }
});
