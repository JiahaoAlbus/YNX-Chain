import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire, registerHooks } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { cppCustomTaskFetchPlugin, transformCustomTaskFetch } from './cpp-custom-task-fetch-build.mjs';
import { cppTaskTerminatePlugin, transformCppTaskTerminate } from './cpp-task-terminate-build.mjs';
await import('./python-terminal-test-fixture.mjs');
window.location = { href: 'http://127.0.0.1:43119' }; globalThis.UIEvent = class {};
registerHooks({ load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); } });
const require = createRequire(import.meta.url); require('reflect-metadata');
const { Task, ProcessExecution } = require('@theia/plugin-ext/lib/plugin/types-impl');
const source = await readFile(new URL('../../../native/ynx-cpp/src/cpp-run.cjs', import.meta.url), 'utf8');
const start = source.indexOf('async function executeAndWait('), end = source.indexOf('\nfunction terminalLaunchConfiguration(', start);
assert.ok(start >= 0 && end > start);
const executeAndWait = vm.runInNewContext('(' + source.slice(start, end) + ')', { randomUUID });
function emitter() { const listeners = new Set(); return { event: fn => (listeners.add(fn), { dispose: () => listeners.delete(fn) }), fire: () => { for (const fn of listeners) fn(); } }; }
test('Go backend issues distinct markers and rejects caller supplied or wrong-scope markers', async () => {
  const { install } = require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'), seen = [], root = '/private/tmp/ynx-original-project';
  const prototype = { fireTaskExitedEvent() {}, async run(config) { seen.push(config); return config; } };
  install(prototype, { env: { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: root } });
  const server = Object.create(prototype), config = { type: 'ynx-go', _source: 'YNX Go', _scope: pathToFileURL(root).toString(), runId: randomUUID(), stage: 'build' };
  const first = await server.run(config), second = await server.run(config);
  assert.notEqual(first.__ynxGoExecution, second.__ynxGoExecution); assert.equal(Object.hasOwn(config, '__ynxGoExecution'), false);
  await assert.rejects(server.run({ ...config, __ynxGoExecution: first.__ynxGoExecution }), /identity is unavailable/);
  await assert.rejects(server.run({ ...config, _scope: pathToFileURL('/private/tmp/other').toString() }), /identity is unavailable/);
  assert.equal(seen.length, 2);
});
test('Go list backend creates a distinct controller identity for every task execution',async()=>{
 const {install}=require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'),root='/private/tmp/ynx-original-project';
 const prototype={fireTaskExitedEvent(){},async run(config){return config;}};install(prototype,{env:{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root}});
 const server=Object.create(prototype),config={type:'ynx-go-menu',_source:'YNX Go Build',_scope:pathToFileURL(root).toString(),runId:randomUUID()};
 const first=await server.run(config),second=await server.run(config);assert.notEqual(first.__ynxGoMenuExecution,second.__ynxGoMenuExecution);assert.equal(Object.hasOwn(config,'__ynxGoMenuExecution'),false);
 await assert.rejects(server.run({...config,__ynxGoMenuExecution:first.__ynxGoMenuExecution}),/identity/i);
});
test('real Theia custom task server delivers per-execution Go list identity to the plugin',async t=>{
 const {Host,Main}=await compiled(t),{TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{CustomTask}=require('@theia/task/lib/node/custom/custom-task');
 const root='/private/tmp/ynx-original-project',logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl();
 require('../../ynx-workbench/lib/cpp-task-end-reconciliation').install(TaskServerImpl.prototype,{env:{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root}});
 server.logger=logger;server.taskManager=manager;server.runnerRegistry={getRunner:()=>({run:async(config,context)=>new CustomTask(manager,logger,{config,context,label:'Go',process:{id:72}})})};
 const observed=[],host=new Host({getProxy:()=>({})},{attachPtyToTerminal(){}});host.customExecutionFunctions.set('test-controller',async definition=>{observed.push(definition.__ynxGoMenuExecution);return {onDidClose(){return{dispose(){}};}};});
 const config={type:'ynx-go-menu',_source:'YNX Go Build',_scope:pathToFileURL(root).toString(),runId:randomUUID(),target:'.',label:'Build Go package',executionType:'customExecution',executionId:'test-controller'};
 const first=await server.run(config,'test'),second=await server.run(config,'test');
 try{
  const main={};for(const info of [first,second])await host.$onDidStartTask({id:info.taskId,task:Main.prototype.fromTaskConfiguration.call(main,info.config)},info.terminalId);
  assert.deepEqual(observed,[first.config.__ynxGoMenuExecution,second.config.__ynxGoMenuExecution]);assert.notEqual(observed[0],observed[1]);
 }finally{await server.customExecutionComplete(first.taskId,0);await server.customExecutionComplete(second.taskId,0);server.dispose();}
});
test('compiled plugin host delivers observed Go exit only to the same execution identity',async t=>{
 const {Host}=await compiled(t),ext=new Host({getProxy:()=>({})},{}),events=[],marker=randomUUID(),other=randomUUID();let completed;
 const task={type:'ynx-go',source:'YNX Go',scope:'file:///project',label:'Go',runId:randomUUID(),stage:'run',executionType:'process',command:'/usr/bin/true',args:[],__ynxGoExecution:marker};
 ext.onDidEndTaskProcess(event=>{completed=event.execution;events.push(['exit',event.exitCode,event.execution.task.definition.__ynxGoExecution]);});ext.onDidEndTask(event=>events.push(['end',event.execution.task.definition.__ynxGoExecution]));
 await ext.$initLoadedTasks([{id:71,task:{...task,__ynxGoExecution:other}}]);assert.throws(()=>ext.$ynxDeliverObservedGoExit({id:71,task},7),/identity is unresolved/);assert.deepEqual(events,[]);
 ext.$onDidEndTask(71);events.length=0;assert.deepEqual(ext.$ynxDeliverObservedGoExit({id:71,task},7),{execution:marker});assert.deepEqual(events,[['exit',7,marker],['end',marker]]);assert.equal(ext.taskExecutions.length,0);
 const replacement=ext.getTaskExecution({id:71,task:{...task,__ynxGoExecution:other}});assert.equal(ext.getTaskExecution({id:71,task}),completed);assert.equal(ext.taskExecutions[0],replacement);
 assert.throws(()=>ext.getTaskExecution({id:71,task:{...task,command:'/usr/bin/false'}}),/identity is unresolved/);assert.equal(ext.taskExecutions[0],replacement);
});
async function compiled(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ynx-cpp-terminate-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const host = require.resolve('@theia/plugin-ext/lib/plugin/tasks/tasks'), main = require.resolve('@theia/plugin-ext/lib/main/browser/tasks-main');
  assert.throws(() => transformCustomTaskFetch(require('node:fs').readFileSync(host, 'utf8') + '\n'), /source changed/);
  assert.throws(() => transformCppTaskTerminate(require('node:fs').readFileSync(main, 'utf8') + '\n'), /source changed/);
  const external = { name: 'retained-dependencies', setup(build) { build.onResolve({ filter: /.*/ }, args => args.importer ? { path: createRequire(args.importer).resolve(args.path), external: true } : undefined); } };
  for (const [input, output, plugin] of [[host, 'host.cjs', cppCustomTaskFetchPlugin()], [main, 'main.cjs', cppTaskTerminatePlugin()]])
    await require('esbuild').build({ entryPoints: [input], bundle: true, platform: 'node', format: 'cjs', outfile: join(dir, output), logLevel: 'silent', plugins: [plugin, external] });
  return { Host: require(join(dir, 'host.cjs')).TasksExtImpl, Main: require(join(dir, 'main.cjs')).TasksMainImpl };
}
test('backend termination rejects an ID reused by another original task', async () => {
  const { install } = require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'), request = randomUUID(), other = randomUUID(); let kills = 0;
  const prototype = { fireTaskExitedEvent() {} }, root = '/private/tmp/ynx-original-project';
  install(prototype, { env: { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: root } });
  const server = Object.create(prototype), task = { options: { config: { _scope: pathToFileURL(root).toString(), __ynxExecutionRequest: other, __ynxCppSupervision: 1 } }, kill() { kills++; return Promise.resolve(); } };
  server.taskManager = { get: () => task };
  const { JsonRpcProxyFactory } = require('@theia/core/lib/common/messaging/proxy-factory'), rpc = new JsonRpcProxyFactory(server);
  await assert.rejects(rpc.onRequest('killOriginal', 7, request), /identity is unavailable/); assert.equal(kills, 0);
  task.options.config.__ynxExecutionRequest = request;
  task.options.config._scope = pathToFileURL('/private/tmp/another-project').toString();
  await assert.rejects(rpc.onRequest('killOriginal', 7, request), /identity is unavailable/); assert.equal(kills, 0);
  task.options.config._scope = pathToFileURL(root).toString();
  await rpc.onRequest('killOriginal', 7, request); assert.equal(kills, 1);
  const execution = randomUUID(); task.options.config = { _scope: pathToFileURL(root).toString(), type: 'ynx-go', _source: 'YNX Go', runId: other, stage: 'build', __ynxGoExecution: execution };
  await assert.rejects(rpc.onRequest('killOriginalGo', 7, request, 'build', execution), /identity is unavailable/); assert.equal(kills, 1);
  task.options.config.runId = request;
  await assert.rejects(rpc.onRequest('killOriginalGo', 7, request, 'run', execution), /identity is unavailable/); assert.equal(kills, 1);
  await rpc.onRequest('killOriginalGo', 7, request, 'build', execution); assert.equal(kills, 2);
});
test('Go cancellation refuses a reused task ID with the same run and stage but another execution marker', async () => {
  const { install } = require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'), root = '/private/tmp/ynx-original-project', runId = randomUUID(), original = randomUUID(), replacement = randomUUID(); let kills = 0;
  const prototype = { fireTaskExitedEvent() {} }; install(prototype, { env: { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: root } });
  const server = Object.create(prototype), config = { _scope: pathToFileURL(root).toString(), type: 'ynx-go', _source: 'YNX Go', runId, stage: 'build', __ynxGoExecution: replacement };
  server.taskManager = { get: () => ({ options: { config }, kill() { kills++; return Promise.resolve(); } }) };
  await assert.rejects(server.killOriginalGo(7, runId, 'build', original), /identity is unavailable/); assert.equal(kills, 0);
  await assert.rejects(server.killOriginalGo(7, runId, 'build'), /identity is unavailable/); assert.equal(kills, 0);
  await server.killOriginalGo(7, runId, 'build', replacement); assert.equal(kills, 1);
});
test('compiled C++ termination preserves a late rejected original acknowledgement', async t => {
  const { Host, Main } = await compiled(t); let rejectKill, request, notices = 0, kills = 0, settled = false;
  const failure = Error('original backend termination failed'), kill = new Promise((_, reject) => { rejectKill = reject; });
  const service = { taskServer: { killOriginal(id, actualRequest) { assert.equal(id, 91); assert.equal(actualRequest, request); kills++; return kill; } } };
  const main = { taskService: service }, cancelled = emitter(), token = { isCancellationRequested: false, onCancellationRequested: cancelled.event };
  let ext; const proxy = { async $executeTask(dto) { request = dto.__ynxExecutionRequest; await ext.$onDidStartTask({ id: 91, task: dto }, 91); return { id: 91, task: dto }; }, $terminateTask: (...args) => Main.prototype.$terminateTask.call(main, ...args) };
  ext = new Host({ getProxy: () => proxy }, {});
  const task = new Task({ type: 'process' }, 2, 'build', 'Workspace', new ProcessExecution('/usr/bin/true'), []);
  const pending = executeAndWait({ Task, ProcessExecution, tasks: ext }, task, token, (error, id, phase) => { assert.equal(error, failure); assert.equal(id, request); assert.equal(phase, 'cancellation'); notices++; }).then(value => (settled = true, { value }), error => (settled = true, { error }));
  await new Promise(resolve => setImmediate(resolve)); token.isCancellationRequested = true; cancelled.fire();
  await new Promise(resolve => setImmediate(resolve)); assert.equal(kills, 1); ext.$onDidEndTask(91);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false);
  rejectKill(failure); assert.equal((await pending).error, failure); assert.equal(notices, 1); assert.equal(kills, 1);
});
test('C++ termination preserves even a falsy late failure after original task end',async()=>{
 for(const cause of [undefined,null,false,0,'']){
  const listeners=new Set(),ends=new Set();let rejectStop,started,request,notice,original,settled=false;
  const task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]),cancelled=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancelled.event};
  const api={Task,ProcessExecution,tasks:{onDidStartTask(fn){started=fn;return{dispose(){}};},onDidEndTaskProcess(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};},onDidEndTask(fn){ends.add(fn);return{dispose(){ends.delete(fn);}};},async executeTask(value){original={task:value,terminate:()=>new Promise((_,reject)=>{rejectStop=reject;})};started({execution:original});return original;}}};
  const pending=executeAndWait(api,task,token,(error,id)=>{notice={error,id};},id=>{request=id;}).then(value=>(settled=true,{value}),error=>(settled=true,{error}));
  await new Promise(resolve=>setImmediate(resolve));token.isCancellationRequested=true;cancelled.fire();for(const fn of listeners)fn({execution:original,exitCode:0});for(const fn of ends)fn({execution:original});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);rejectStop(cause);
  const outcome=await pending;assert.equal(Object.hasOwn(outcome,'error'),true);assert.equal(outcome.error,cause);assert.equal(notice.id,request);assert.equal(notice.error,cause);
 }
});
test('lost launch and termination replies retain both original outcomes until reconciliation', async t => {
  const { Host, Main } = await compiled(t); let rejectKill, request, settled = false; const notices = [];
  const launchFailure = Error('original launch reply lost'), stopFailure = Error('original stop reply lost');
  const kill = new Promise((_, reject) => { rejectKill = reject; });
  const main = { taskService: { taskServer: { killOriginal(id, actualRequest) { assert.equal(id, 92); assert.equal(actualRequest, request); return kill; } } } };
  const cancelled = emitter(), token = { isCancellationRequested: false, onCancellationRequested: cancelled.event }; let ext;
  ext = new Host({ getProxy: () => ({ async $executeTask(dto) { request = dto.__ynxExecutionRequest; await ext.$onDidStartTask({ id: 92, task: dto }, 92); throw launchFailure; }, $terminateTask: (...args) => Main.prototype.$terminateTask.call(main, ...args) }) }, {});
  const task = new Task({ type: 'process' }, 2, 'build', 'Workspace', new ProcessExecution('/usr/bin/true'), []);
  const pending = executeAndWait({ Task, ProcessExecution, tasks: ext }, task, token, (error, id, phase) => notices.push({ error, id, phase })).then(value => (settled = true, { value }), error => (settled = true, { error }));
  await new Promise(resolve => setImmediate(resolve)); token.isCancellationRequested = true; cancelled.fire();
  await new Promise(resolve => setImmediate(resolve)); ext.$onDidEndTask(92); await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false);
  rejectKill(stopFailure); assert.equal((await pending).error, launchFailure); assert.deepEqual(notices.map(n => n.error), [launchFailure, stopFailure]); assert.ok(notices.every(n => n.id === request));
});
test('Go cancellation keeps the original task until a late termination failure is known', async t => {
  const { Host, Main } = await compiled(t), { executeGoTask } = require('../../../native/ynx-go/src/go-tasks.cjs');
  const failure = Error('original Go termination failed'); let rejectKill, dto, settled = false, kills = 0;
  const kill = new Promise((_, reject) => { rejectKill = reject; }), runId = randomUUID(), execution = randomUUID();
  const main = { taskService: { taskServer: { killOriginalGo(id, original, stage, marker) { assert.equal(id, 93); assert.equal(original, runId); assert.equal(stage, 'build'); assert.equal(marker, execution); kills++; return kill; } } } };
  let ext; ext = new Host({ getProxy: () => ({ async $executeTask(value) { dto = value; await ext.$onDidStartTask({ id: 93, task: value }, 93); return { id: 93, task: value }; }, $terminateTask: (...args) => Main.prototype.$terminateTask.call(main, ...args) }) }, {});
  const task = new Task({ type: 'ynx-go', runId, stage: 'build', __ynxGoExecution: execution }, 2, 'Build Go', 'YNX Go', new ProcessExecution('/usr/bin/true'), []), operation = { cancelled: false };
  const pending = executeGoTask({ tasks: ext }, task, operation).then(value => (settled = true, { value }), error => (settled = true, { error }));
  await new Promise(resolve => setImmediate(resolve)); operation.cancelled = true; operation.execution.terminate();
  await new Promise(resolve => setImmediate(resolve)); ext.$onDidEndTask(93); await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false);
  rejectKill(failure); assert.equal((await pending).error, failure); assert.equal(kills, 1); assert.equal(dto.runId, runId);
});
test('real backend Go exit before launch reply is correlated through compiled main and host', { timeout: 120000 }, async t => {
  const { Host, Main } = await compiled(t), { executeGoTask } = require('../../../native/ynx-go/src/go-tasks.cjs');
  const { TaskServerImpl } = require('@theia/task/lib/node/task-server'), { TaskManager } = require('@theia/task/lib/node/task-manager'), { ProcessTask } = require('@theia/task/lib/node/process/process-task');
  const { URI } = require('@theia/plugin-ext/lib/plugin/types-impl'), root = '/private/tmp/ynx-original-project';
  const logger = { debug() {}, info() {}, warn() {}, error() {} }, manager = new TaskManager(logger), server = new TaskServerImpl();
  require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js').install(TaskServerImpl.prototype, { env: { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: root } });
  server.logger = logger; server.taskManager = manager; let child, ext, finish;
  const ended = new Promise(resolve => { finish = resolve; });
  const main = Object.create(Main.prototype);
  server.clients = [{ onTaskCreated() {}, onDidStartTaskProcess(event) { ext.$onDidStartTaskProcess(event.processId, { id: event.taskId, task: main.fromTaskConfiguration(event.config) }); },
    onDidEndTaskProcess(event) { ext.$onDidEndTaskProcess(event.code, event.taskId); }, onTaskExit(event) { ext.$onDidEndTask(event.taskId); finish(); } }];
  server.runnerRegistry = { getRunner: () => ({ run: async config => {
    child = spawn(process.execPath, ['-e', "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"], { stdio: ['pipe', 'pipe', 'pipe'] });
    const listeners = new Set(), taskProcess = { id: 73, pid: child.pid, outputStream: child.stdout, onClose: fn => (listeners.add(fn), { dispose() { listeners.delete(fn); } }), kill: () => child.kill('SIGTERM') };
    child.on('close', (code, signal) => { for (const fn of [...listeners]) fn({ code, signal }); });
    return new ProcessTask(manager, logger, { process: taskProcess, config, command: 'node', context: 'test', label: 'build' });
  } }) };
  main.taskService = { async runTask(config) { const info = await server.run(config, 'test'); child.stdin.end(); await ended; return info; } };
  ext = new Host({ getProxy: () => ({ $executeTask: dto => Main.prototype.$executeTask.call(main, dto) }) }, {});
  const task = new Task({ type: 'ynx-go', runId: randomUUID(), stage: 'build', target: '.' }, { uri: URI.file(root), name: 'project', index: 0 }, 'Build Go', 'YNX Go', new ProcessExecution('/usr/bin/true'), []);
  try { assert.equal(await executeGoTask({ tasks: ext }, task, { cancelled: false }), 0); assert.equal(manager.tasks.size, 0); }
  finally { if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); server.dispose(); }
});
test('compiled termination rejects a mismatched task and leaves ordinary tasks on the original path', async t => {
  const { Host, Main } = await compiled(t), request = randomUUID(); let kills = 0, ordinary = 0;
  const main = { taskService: { taskServer: { async killOriginal() { throw Error('Original C/C++ task identity is unavailable.'); } }, kill(id) { assert.equal(id, 7); ordinary++; } } };
  await assert.rejects(Main.prototype.$terminateTask.call(main, 7, request), /identity is unavailable/); assert.equal(kills, 0);
  await assert.rejects(Main.prototype.$terminateTask.call(main, 7, { kind: 'ynx-go', runId: request, stage: 'build' }), /Go task identity is unavailable/); assert.equal(kills, 0);
  assert.equal(Main.prototype.$terminateTask.call(main, 7), undefined); assert.equal(ordinary, 1);
  const calls = [], host = new Host({ getProxy: () => ({ $terminateTask: (...args) => { calls.push(args); return Promise.resolve(); } }) }, {});
  const execution = host.getTaskExecution({ id: 8, task: { type: 'process', executionType: 'process', command: '/usr/bin/true', args: [], label: 'normal', source: 'fixture', scope: 2 } });
  assert.equal(execution.terminate(), undefined); assert.deepEqual(calls, [[8]]);
});
test('compiled plugin termination sends the exact Go task-list identity and waits for its receipt',async t=>{
 const {Host,Main}=await compiled(t),request=randomUUID(),instance=randomUUID(),calls=[];let release;
 const main={taskService:{cancelOriginalGoMenu(id,runId,execution){calls.push([id,runId,execution]);return new Promise(resolve=>{release=resolve;});}}};
 const host=new Host({getProxy:()=>({$terminateTask:(...args)=>Main.prototype.$terminateTask.call(main,...args)})},{});
 const execution=host.getTaskExecution({id:19,task:{type:'ynx-go-menu',source:'YNX Go Build',scope:2,label:'Build Go package',runId:request,__ynxGoMenuExecution:instance,executionType:'customExecution'}});
 const receipt=execution.terminate();assert.equal(typeof receipt?.then,'function');assert.deepEqual(calls,[[19,request,instance]]);let settled=false;receipt.then(()=>{settled=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);release(true);assert.equal(await receipt,true);
 await assert.rejects(Main.prototype.$terminateTask.call(main,19,{kind:'ynx-go-menu',runId:'invalid'}),/identity/i);assert.equal(calls.length,1);
});
test('compiled plugin Go list termination reaches the original controller and child',async t=>{
 const {Host,Main}=await compiled(t),request=randomUUID(),instance=randomUUID(),child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
 const ended=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
 try{
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
  const {TaskService}=require('@theia/task/lib/browser/task-service'),{installOn}=require('../../ynx-workbench/lib/go-menu-cancellation'),prototype=Object.create(TaskService.prototype);installOn(prototype);const service=Object.create(prototype);let calls=0;
  service.getRunningTasks=async()=>[{taskId:20,config:{type:'ynx-go-menu',_source:'YNX Go Build',runId:request,__ynxGoMenuExecution:instance}}];
  service.commands={async executeCommand(id,runId,marker){assert.equal(id,'ynx.go.cancelMenu');assert.equal(runId,request);assert.equal(marker,instance);calls++;assert.equal(child.kill('SIGTERM'),true);return true;}};
  const main={taskService:service},host=new Host({getProxy:()=>({$terminateTask:(...args)=>Main.prototype.$terminateTask.call(main,...args)})},{});
  const execution=host.getTaskExecution({id:20,task:{type:'ynx-go-menu',source:'YNX Go Build',scope:2,label:'Build Go package',runId:request,__ynxGoMenuExecution:instance,executionType:'customExecution'}});
  assert.equal(await execution.terminate(),true);assert.equal((await ended).signal,'SIGTERM');assert.equal(calls,1);
 }finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await ended;}}
});
test('actual Theia task service terminates the matching Go list controller',async()=>{
 const {TaskService}=require('@theia/task/lib/browser/task-service'),{installOn}=require('../../ynx-workbench/lib/go-menu-cancellation'),request=randomUUID(),instance=randomUUID();
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}),ended=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
 try{
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
  const prototype=Object.create(TaskService.prototype);installOn(prototype);const service=Object.create(prototype);let calls=0;
  service.getRunningTasks=async()=>[{taskId:21,config:{type:'ynx-go-menu',_source:'YNX Go Build',runId:request,__ynxGoMenuExecution:instance}}];
  service.commands={async executeCommand(id,runId,marker){assert.equal(id,'ynx.go.cancelMenu');assert.equal(runId,request);assert.equal(marker,instance);calls++;assert.equal(child.kill('SIGTERM'),true);return true;}};
  await service.terminateTask({taskId:21});assert.equal((await ended).signal,'SIGTERM');assert.equal(calls,1);
 }finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await ended;}}
});
for (const kind of ['cpp', 'go']) test('compiled '+kind+' termination reaches the real task server and original child', async t => {
  const { Host, Main } = await compiled(t), { TaskServerImpl } = require('@theia/task/lib/node/task-server'), { TaskManager } = require('@theia/task/lib/node/task-manager'), { ProcessTask } = require('@theia/task/lib/node/process/process-task');
  const request = randomUUID(), logger = { debug() {}, info() {}, warn() {}, error() {} }, manager = new TaskManager(logger), server = new TaskServerImpl(), root = '/private/tmp/ynx-original-project';
  require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js').install(TaskServerImpl.prototype, { env: { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: root } });
  server.logger = logger; server.taskManager = manager; let finish, child;
  const ended = new Promise(resolve => { finish = resolve; });
  server.clients = [{ onTaskCreated() {}, onDidStartTaskProcess() {}, onDidEndTaskProcess() {}, onTaskExit() { finish(); } }];
  server.runnerRegistry = { getRunner: () => ({ run: async config => {
    child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: ['ignore', 'pipe', 'pipe'] }); const listeners = new Set();
    const taskProcess = { id: 73, pid: child.pid, outputStream: child.stdout, onClose: fn => (listeners.add(fn), { dispose() { listeners.delete(fn); } }), kill: () => child.kill('SIGTERM') };
    const task = new ProcessTask(manager, logger, { process: taskProcess, config, command: 'node', context: 'test', label: 'build' });
    child.on('close', (code, signal) => { for (const fn of [...listeners]) fn({ code, signal }); }); return task;
  } }) };
  try {
    const identity = kind === 'cpp' ? { type: 'process', __ynxExecutionRequest: request, __ynxCppSupervision: 1 } : { type: 'ynx-go', _source: 'YNX Go', runId: request, stage: 'build' };
    const info = await server.run({ ...identity, executionType: 'process', command: process.execPath, args: [], label: 'build', _scope: pathToFileURL(root).toString() }, 'test');
    if(kind==='go')assert.match(info.config.__ynxGoExecution,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    const main = { taskService: { taskServer: server } };
    if (kind === 'cpp') await Main.prototype.$terminateTask.call(main, info.taskId, request);
    else {
      const host = new Host({ getProxy: () => ({ $terminateTask: (...args) => Main.prototype.$terminateTask.call(main, ...args) }) }, {});
      await host.getTaskExecution({ id: info.taskId, task: Main.prototype.fromTaskConfiguration.call(main, info.config) }).terminate();
    }
    await ended;
    assert.equal(child.signalCode, 'SIGTERM'); assert.equal(manager.tasks.size, 0);
  } finally { if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); server.dispose(); }
});
