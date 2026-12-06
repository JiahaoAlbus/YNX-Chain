import test, { after } from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, rm, rename, symlink, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { randomUUID, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { createLocalIpcSession } from '../../../desktop/local-workbench-ipc.mjs';
const require = createRequire(import.meta.url);
const { registerCppRun, sourceContext, executeAndWait, createDebugBuildTarget, createCoreBuildTarget } = require('./cpp-run.cjs');
const ipcSessions = [], testProfiles = [];
after(async () => { for (const ipc of ipcSessions) await ipc.cleanup({ confirmedExited: true }); for (const profile of testProfiles) await rm(profile,{recursive:true,force:true}); });
const { createBuildTasks, createLaunchConfiguration, installedCompiler } = require('./build-tasks.cjs');
function emitter() { const listeners = new Set(); return { event: fn => { listeners.add(fn); return { dispose: () => listeners.delete(fn) }; }, fire: event => { for (const fn of listeners) fn(event); }, count: () => listeners.size }; }
const runtimeRequire = createRequire(new URL('../../../runtime/theia/package.json', import.meta.url));
runtimeRequire('reflect-metadata');
const { Task, ProcessExecution } = runtimeRequire('@theia/plugin-ext/lib/plugin/types-impl');
const converter = runtimeRequire('@theia/plugin-ext/lib/plugin/type-converters');
const { TasksExtImpl } = runtimeRequire('@theia/plugin-ext/lib/plugin/tasks/tasks');
async function fixture(prefix = '/private/tmp/ynx-cpp-first-use-', { core = false } = {}) {
 const base = await realpath(await mkdtemp(prefix)), root = core ? join(base, 'workspace') : base;
 if (core) await mkdir(root, { mode: 0o700 });
 const path = join(root, 'main.cpp');
 const document = { uri: { scheme: 'file', fsPath: path }, languageId: 'cpp', version: 1, isDirty: false, save: async () => true };
 const folder = { uri: { scheme: 'file', fsPath: root }, name: 'test' }, errors = [], output = [], commands = new Map(), end = emitter(), ended = emitter();
 const token = { isCancellationRequested: false, onCancellationRequested: emitter().event };
 const vscode = { Task, ProcessExecution, ProgressLocation: { Notification: 15 }, env: { language: 'en' }, debug: {}, workspace: { workspaceFolders: [folder], isTrusted: true },
 window: { activeTextEditor: { document }, showQuickPick: async items => { vscode.window.activeTextEditor = { document: { languageId: 'markdown' } }; return items[0]; },
 showInformationMessage: text => output.push(text), showErrorMessage: text => errors.push(text), withProgress: (_options, action) => action({}, token) },
 commands: { executeCommand: async (id, request, workspace) => {
  if (id === 'ynx.workbench.awaitTaskRestoration') return 1;
  assert.match(request,/^[a-f0-9-]{36}$/);
  if (id === 'ynx.cpp.prepareDebugTerminal') { assert.equal(workspace,root); return {device:'/dev/ttys001'}; }
  if (id === 'ynx.cpp.verifyDebugTerminal') return true;
  assert.equal(id,'ynx.cpp.releaseDebugTerminal');
 }, registerCommand: (id, handler) => { commands.set(id, handler); return { dispose() {} }; } },
 tasks: { taskExecutions: [], onDidEndTaskProcess: end.event, onDidEndTask: ended.event, fetchTasks: async () => {
  const config = JSON.parse(await readFile(join(root, '.vscode/tasks.json'), 'utf8'));
  return config.tasks.map(item => new Task({ type: 'process' }, folder, item.label, 'Workspace', new ProcessExecution(item.command, item.args || [], item.options || {}), item.problemMatcher || []));
 }, executeTask: async task => {
  const execution = { task, terminate: () => child.kill('SIGTERM') };
  const child = spawn(task.execution.process, task.execution.args, { cwd: task.execution.options.cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', bytes => output.push(bytes.toString())); child.stderr.on('data', bytes => output.push(bytes.toString()));
  child.once('error', () => { end.fire({ execution, exitCode: undefined }); ended.fire({ execution }); });
  child.once('exit', code => { end.fire({ execution, exitCode: code }); ended.fire({ execution }); });
  return execution;
 } } };
 const profile=core ? join(base,'profile') : await realpath(await mkdtemp(join(tmpdir(),'ynx-cpp-profile-')));if(core)await mkdir(profile,{mode:0o700});testProfiles.push(profile);
 const id='12345678-1234-1234-1234-123456789abc';
 const env = core ? { YNX_CORE_WORKSPACE:root, YNX_CORE_SESSION_ID:id, THEIA_CONFIG_DIR:profile } : { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: root, YNX_LOCAL_PROJECT_ID: id, YNX_LOCAL_PROFILE:profile, THEIA_CONFIG_DIR:profile };
 if(!core)await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace:root,profile,projectId:id}),{mode:0o600});
 const journal=require('./cpp-task-intent.cjs').createCppTaskIntent(env);
 ended.event(({execution})=>{const request=execution.task.definition.__ynxExecutionRequest;if(request)journal.finish(request);});
 const ipc = await createLocalIpcSession({ workspace: root, id }); ipcSessions.push(ipc); env.TMPDIR = ipc.path;
 const context = { subscriptions: [] }; registerCppRun(vscode, context, env);
 return { base, root, path, document, folder, vscode, env, errors, output, commands, end, ended };
}
test('a recovery view closed during creation does not prevent reopening its original task', {skip:process.platform!=='darwin'}, async t => {
 const f=await fixture(),request=randomUUID(),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock',socketPath=join(f.env.TMPDIR,socketName),token=randomBytes(32).toString('hex');
 const server=createServer();await new Promise((resolve,reject)=>server.listen(socketPath,resolve).once('error',reject));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const journal=require('./cpp-task-intent.cjs').createCppTaskIntent(f.env);journal.prepare(request);journal.claimSupervisor(request);journal.publishTerminal(request,{ipc:f.env.TMPDIR,socketName,token});
 let views=0;f.vscode.EventEmitter=function(){return {...emitter(),dispose(){}};};f.vscode.window.createTerminal=({pty})=>{views++;return{show(){pty.close();}};};
 await f.commands.get('ynx.cpp.reconnectOriginalTask')();await f.commands.get('ynx.cpp.reconnectOriginalTask')();assert.deepEqual(f.errors,[]);assert.equal(views,2);assert.equal(journal.listTerminals().length,1);
 let current;f.vscode.window.createTerminal=({pty})=>{views++;current=pty;return{show(){}};};
 await f.commands.get('ynx.cpp.reconnectOriginalTask')();await f.commands.get('ynx.cpp.reconnectOriginalTask')();assert.equal(views,3,'an open original view is not duplicated');
 current.close();await f.commands.get('ynx.cpp.reconnectOriginalTask')();assert.equal(views,4,'the closed original view can be reopened');current.close();assert.equal(journal.listTerminals().length,1);
});
test('a macOS recovered task cannot receive controls after switching projects or extension disposal', {skip:process.platform!=='darwin'}, async t=>{
 for(const variant of ['input','acknowledgement','input after disposal','acknowledgement after disposal'])await t.test(variant,async t=>{
  const ended=variant.startsWith('acknowledgement');
  const f=await fixture(),request=randomUUID(),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock',socketPath=join(f.env.TMPDIR,socketName),token=randomBytes(32).toString('hex'),frames=[],clients=new Set(),changed=emitter();let pty,attached;
  const ready=new Promise(resolve=>{attached=resolve;}),server=createServer(client=>{clients.add(client);client.on('close',()=>clients.delete(client));let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);frames.push(frame);if(frame.op==='attach'){client.write(JSON.stringify({op:'attached',first:0,next:0})+'\n'+(ended?JSON.stringify({op:'exit',code:0,signal:null})+'\n':''));attached();}}});});
  await new Promise((resolve,reject)=>server.listen(socketPath,resolve).once('error',reject));t.after(async()=>{pty?.close();for(const client of clients)client.destroy();await new Promise(resolve=>server.close(resolve));});
  const journal=require('./cpp-task-intent.cjs').createCppTaskIntent(f.env);journal.prepare(request);journal.claimSupervisor(request);journal.publishTerminal(request,{ipc:f.env.TMPDIR,socketName,token});
  f.vscode.workspace.onDidChangeWorkspaceFolders=changed.event;f.vscode.EventEmitter=function(){return {...emitter(),dispose(){}};};f.vscode.window.createTerminal=options=>{pty=options.pty;return{show(){pty.open();}};};f.vscode.window.showQuickPick=async items=>items[0];
  const context={subscriptions:[]};registerCppRun(f.vscode,context,f.env);await ready;await new Promise(resolve=>setTimeout(resolve,40));if(variant.endsWith('after disposal'))for(const subscription of context.subscriptions)subscription.dispose();else{f.vscode.workspace.workspaceFolders=[];changed.fire({});f.vscode.workspace.workspaceFolders=[f.folder];changed.fire({});}
  if(ended)await f.commands.get('ynx.cpp.acknowledgeRecoveredTask')();else{pty.handleInput('must not dispatch');await new Promise(resolve=>setTimeout(resolve,40));}
  assert.equal(frames.filter(frame=>frame.op===(ended?'ack':'input')).length,0);assert.equal(journal.listTerminals().length,1);
 });
});
test('a delayed Windows task list cannot open recovery after the original project changes',async t=>{
 for(const change of ['none','folder','folder path','round trip','trust','project identity','profile','disposal'])await t.test(change,async()=>{
  const root='/private/tmp/original-cpp-project',folder={uri:{scheme:'file',fsPath:root}},request=randomUUID(),commands=new Map(),errors=[],changed=emitter();let release,views=0,queried;
  const listed=new Promise(resolve=>{queried=resolve;}),pending=new Promise(resolve=>{release=resolve;});
  const vscode={env:{language:'en'},EventEmitter:function(){return {...emitter(),dispose(){}};},workspace:{isTrusted:true,workspaceFolders:[folder],onDidChangeWorkspaceFolders:changed.event},debug:{},window:{createTerminal(){views++;return{show(){}};},showInformationMessage(){},showErrorMessage:value=>errors.push(value)},commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return{dispose(){}};},executeCommand:(_id,frame)=>{assert.equal(frame.op,'list');queried();return pending;}}};
  const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/private/tmp/original-profile',YNX_LOCAL_PROJECT_ID:randomUUID(),YNX_WINDOWS_TASK_RECOVERY:'1'},platform=process.platform,context={subscriptions:[]};
  try{Object.defineProperty(process,'platform',{value:'win32'});registerCppRun(vscode,context,env);}finally{Object.defineProperty(process,'platform',{value:platform});}
  await listed;if(change==='folder')vscode.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/private/tmp/other'}}];else if(change==='folder path')folder.uri.fsPath='/private/tmp/other';else if(change==='round trip'){vscode.workspace.workspaceFolders=[];changed.fire({});vscode.workspace.workspaceFolders=[folder];changed.fire({});}else if(change==='trust')vscode.workspace.isTrusted=false;else if(change==='project identity')env.YNX_LOCAL_PROJECT_ID=randomUUID();else if(change==='profile')env.YNX_LOCAL_PROFILE='/private/tmp/other-profile';else if(change==='disposal')for(const subscription of context.subscriptions)subscription.dispose();
  release({op:'list',active:request,unreviewed:{}});await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));assert.equal(views,change==='none'?1:0);assert.equal(errors.length,0);
 });
});
test('an open Windows recovery view cannot send input or acknowledge after its project changes',async t=>{
 for(const variant of ['input','acknowledgement','input after return','acknowledgement after return','input after disposal','acknowledgement after disposal'])await t.test(variant,async()=>{
  const ended=variant.startsWith('acknowledgement'),roundTrip=variant.endsWith('after return');
  const root='/private/tmp/original-cpp-project',folder={uri:{scheme:'file',fsPath:root}},request=randomUUID(),commands=new Map(),frames=[],errors=[],changed=emitter();let pty,inspected;
  const ready=new Promise(resolve=>{inspected=resolve;});
  const vscode={env:{language:'en'},EventEmitter:function(){return {...emitter(),dispose(){}};},workspace:{isTrusted:true,workspaceFolders:[folder],onDidChangeWorkspaceFolders:changed.event},debug:{},window:{createTerminal(options){pty=options.pty;return{show(){pty.open();}};},showInformationMessage(){},showErrorMessage:value=>errors.push(value),showQuickPick:async items=>items[0]},commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return{dispose(){}};},executeCommand:async(_id,frame)=>{frames.push(frame);if(frame.op==='list')return{op:'list',active:request,unreviewed:{}};if(frame.op==='inspect'){inspected();return{op:'snapshot',request,first:0,next:0,output:[],ended,unknown:false,outputUnavailable:false,...(ended?{code:0}:{})};}return frame.op==='ack'?{op:'acknowledged',request}:{op:'control-accepted',request};}}};
  const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/private/tmp/original-profile',YNX_LOCAL_PROJECT_ID:randomUUID(),YNX_WINDOWS_TASK_RECOVERY:'1'},platform=process.platform,context={subscriptions:[]};
  try{Object.defineProperty(process,'platform',{value:'win32'});registerCppRun(vscode,context,env);}finally{Object.defineProperty(process,'platform',{value:platform});}
  await ready;await new Promise(resolve=>setImmediate(resolve));if(variant.endsWith('after disposal'))for(const subscription of context.subscriptions)subscription.dispose();else{vscode.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/private/tmp/other'}}];changed.fire({});if(roundTrip){vscode.workspace.workspaceFolders=[folder];changed.fire({});}}
  if(ended)await commands.get('ynx.cpp.acknowledgeRecoveredTask')();else{pty.handleInput('must not reach other project');await new Promise(resolve=>setImmediate(resolve));}
  assert.equal(frames.filter(frame=>frame.op===(ended?'ack':'input')).length,0);pty.close();
 });
});
test('a Windows input reply after project switch stays unknown and is never replayed',async()=>{
 const root='/private/tmp/original-cpp-project',folder={uri:{scheme:'file',fsPath:root}},request=randomUUID(),frames=[];let pty,inspected,inputStarted,release,text='';
 const ready=new Promise(resolve=>{inspected=resolve;}),sent=new Promise(resolve=>{inputStarted=resolve;}),reply=new Promise(resolve=>{release=resolve;});
 const vscode={env:{language:'en'},EventEmitter:function(){return {...emitter(),dispose(){}};},workspace:{isTrusted:true,workspaceFolders:[folder]},debug:{},window:{createTerminal(options){pty=options.pty;pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};},showInformationMessage(){},showErrorMessage(){}},commands:{registerCommand:()=>({dispose(){}}),executeCommand:async(_id,frame)=>{frames.push(frame);if(frame.op==='list')return{op:'list',active:request,unreviewed:{}};if(frame.op==='inspect'){inspected();return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};}if(frame.op==='input'){inputStarted();return reply;}return{op:'control-accepted',request};}}};
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/private/tmp/original-profile',YNX_LOCAL_PROJECT_ID:randomUUID(),YNX_WINDOWS_TASK_RECOVERY:'1'},platform=process.platform;
 try{Object.defineProperty(process,'platform',{value:'win32'});registerCppRun(vscode,{subscriptions:[]},env);}finally{Object.defineProperty(process,'platform',{value:platform});}
 try{await ready;await new Promise(resolve=>setImmediate(resolve));pty.handleInput('original');await sent;vscode.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/private/tmp/other'}}];release({op:'control-accepted',request});await new Promise(resolve=>setImmediate(resolve));pty.handleInput('later');await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(frames.filter(frame=>frame.op==='input').map(frame=>frame.data),['original']);assert.match(text,/outcome is unknown/i);}
 finally{release({op:'control-accepted',request});pty?.close();}
});
test('a reopened macOS recovery view cannot replay an acknowledgement lost on close',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(),request=randomUUID(),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock',socketPath=join(f.env.TMPDIR,socketName),token=randomBytes(32).toString('hex'),clients=new Set(),views=[];let acks=0,attached=0;
 const server=createServer(client=>{clients.add(client);client.on('close',()=>clients.delete(client));let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'){attached++;client.write(JSON.stringify({op:'attached',first:0,next:0})+'\n'+JSON.stringify({op:'exit',code:0,signal:null})+'\n');}else if(frame.op==='ack'){acks++;if(acks>1)client.write(JSON.stringify({op:'acknowledged'})+'\n');}}});});
 await new Promise((resolve,reject)=>server.listen(socketPath,resolve).once('error',reject));t.after(async()=>{for(const pty of views)pty.close();for(const client of clients)client.destroy();await new Promise(resolve=>server.close(resolve));});
 const journal=require('./cpp-task-intent.cjs').createCppTaskIntent(f.env);journal.prepare(request);journal.claimSupervisor(request);journal.publishTerminal(request,{ipc:f.env.TMPDIR,socketName,token});
 f.vscode.EventEmitter=function(){return {...emitter(),dispose(){}};};f.vscode.window.createTerminal=options=>{views.push(options.pty);return{show(){options.pty.open();}};};f.vscode.window.showQuickPick=async items=>items[0];registerCppRun(f.vscode,{subscriptions:[]},f.env);
 const wait=async fn=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(resolve=>setTimeout(resolve,10));}throw Error('Recovery did not become ready');};
 await wait(()=>attached===1);await new Promise(resolve=>setTimeout(resolve,30));const first=f.commands.get('ynx.cpp.acknowledgeRecoveredTask')();await wait(()=>acks===1);views[0].close();await first;
 await f.commands.get('ynx.cpp.reconnectOriginalTask')();await wait(()=>attached===2);await new Promise(resolve=>setTimeout(resolve,30));await f.commands.get('ynx.cpp.acknowledgeRecoveredTask')();assert.equal(acks,1);assert.equal(journal.listTerminals().length,1);
});
test('a reopened recovery view cannot replay an outstanding original acknowledgement',async t=>{
 for(const variant of ['pending','lost reply'])await t.test(variant,async()=>{
 const root='/private/tmp/original-cpp-project',folder={uri:{scheme:'file',fsPath:root}},request=randomUUID(),commands=new Map(),frames=[],views=[];let ackStarted,release,reject;
 const sent=new Promise(resolve=>{ackStarted=resolve;}),reply=new Promise((resolve,fail)=>{release=resolve;reject=fail;});
 const vscode={env:{language:'en'},EventEmitter:function(){return {...emitter(),dispose(){}};},workspace:{isTrusted:true,workspaceFolders:[folder]},debug:{},window:{createTerminal(options){views.push(options.pty);return{show(){options.pty.open();}};},showInformationMessage(){},showErrorMessage(){},showQuickPick:async items=>items[0]},commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return{dispose(){}};},executeCommand:async(_id,frame)=>{frames.push(frame);if(frame.op==='list')return{op:'list',active:request,unreviewed:{}};if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:true,unknown:false,outputUnavailable:false,code:0};if(frame.op==='ack'){if(frames.filter(item=>item.op==='ack').length>1)return{op:'acknowledged',request};ackStarted();return reply;}throw Error('unexpected');}}};
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/private/tmp/original-profile',YNX_LOCAL_PROJECT_ID:randomUUID(),YNX_WINDOWS_TASK_RECOVERY:'1'},platform=process.platform;
 try{Object.defineProperty(process,'platform',{value:'win32'});registerCppRun(vscode,{subscriptions:[]},env);}finally{Object.defineProperty(process,'platform',{value:platform});}
 try{await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));const first=commands.get('ynx.cpp.acknowledgeRecoveredTask')();await sent;if(variant==='lost reply'){reject(Error('original reply lost'));await first;}views[0].close();await commands.get('ynx.cpp.reconnectOriginalTask')();await new Promise(resolve=>setImmediate(resolve));assert.equal(views.length,2);await commands.get('ynx.cpp.acknowledgeRecoveredTask')();assert.equal(frames.filter(frame=>frame.op==='ack').length,1);release({op:'acknowledged',request});await first;}
 finally{release({op:'acknowledged',request});for(const view of views)view.close();}
 });
});
test('confirmed recovered tasks are not offered for acknowledgement again',async()=>{
 const root='/private/tmp/original-cpp-project',folder={uri:{scheme:'file',fsPath:root}},request=randomUUID(),commands=new Map(),frames=[],messages=[];let pty,picks=0,inspected;
 const ready=new Promise(resolve=>{inspected=resolve;});
 const vscode={env:{language:'en'},EventEmitter:function(){return {...emitter(),dispose(){}};},workspace:{isTrusted:true,workspaceFolders:[folder]},debug:{},window:{createTerminal(options){pty=options.pty;return{show(){pty.open();}};},showInformationMessage:value=>messages.push(value),showErrorMessage:value=>messages.push(value),showQuickPick:async items=>{picks++;return items[0];}},commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return{dispose(){}};},executeCommand:async(_id,frame)=>{frames.push(frame);if(frame.op==='list')return{op:'list',active:request,unreviewed:{}};if(frame.op==='inspect'){inspected();return{op:'snapshot',request,first:0,next:0,output:[],ended:true,unknown:false,outputUnavailable:false,code:0};}return{op:'acknowledged',request};}}};
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/private/tmp/original-profile',YNX_LOCAL_PROJECT_ID:randomUUID(),YNX_WINDOWS_TASK_RECOVERY:'1'},platform=process.platform;
 try{Object.defineProperty(process,'platform',{value:'win32'});registerCppRun(vscode,{subscriptions:[]},env);}finally{Object.defineProperty(process,'platform',{value:platform});}
 try{await ready;await new Promise(resolve=>setImmediate(resolve));await commands.get('ynx.cpp.acknowledgeRecoveredTask')();await commands.get('ynx.cpp.acknowledgeRecoveredTask')();assert.equal(picks,1);assert.equal(frames.filter(frame=>frame.op==='ack').length,1);assert.ok(messages.some(value=>/no completed recovered/i.test(value)));}finally{pty?.close();}
});
test('default debug output is exclusive to request and rejects foreign, reused or replaced directories', async () => {
 const f = await fixture(), request = randomUUID();
 const output = await createDebugBuildTarget(f.env, request); await output.validate();
 assert.equal(output.binary, join(f.env.TMPDIR, 'cpp-' + request, 'program'));
 await assert.rejects(createDebugBuildTarget(f.env, request), { code: 'EEXIST' });
 await assert.rejects(createDebugBuildTarget({ ...f.env, TMPDIR: f.root }, randomUUID()), /owned local session/);
 const directory = join(f.env.TMPDIR, 'cpp-' + request);
 await rename(directory, directory + '-retained'); await symlink(directory + '-retained', directory);
 await assert.rejects(output.validate(), /directory changed/);
});
test('normal first-use command chooses actual compiler, captures source despite editor welcome focus, and repeats a fresh build', async t => {
 const f = await fixture(join(tmpdir(),'ynx-cpp-first-use-')); t.after(()=>rm(f.root,{recursive:true,force:true})); await writeFile(f.path, '#include <iostream>\nint main(){std::cout << "YNX first 42";}\n');
 assert.equal(await f.commands.get('ynx.cpp.runActive')(),true); assert.deepEqual(f.errors, []); assert.ok(f.output.includes('YNX first 42'));
 const config = JSON.parse(await readFile(join(f.root, '.vscode/tasks.json'))); assert.ok(config.tasks[0].args.includes('-g')); assert.ok(config.tasks[0].args.includes('-O0')); assert.ok(config.tasks[0].args.includes('-isysroot'));
 f.vscode.window.activeTextEditor = { document: f.document }; f.document.version++; await writeFile(f.path, '#include <iostream>\nint main(){std::cout << "YNX repeat 43";}\n');
 assert.equal(await f.commands.get('ynx.cpp.runActive')(),true); assert.deepEqual(f.errors, []); assert.ok(f.output.includes('YNX repeat 43'));
});
test('Core build output rejects a changed session or replaced output directory',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-core-binding-'),{core:true});t.after(()=>rm(f.base,{recursive:true,force:true}));
 const target=await createCoreBuildTarget(f.env,randomUUID());await target.validate();
 const session=f.env.YNX_CORE_SESSION_ID;f.env.YNX_CORE_SESSION_ID=randomUUID();await assert.rejects(target.validate(),/binding changed/);f.env.YNX_CORE_SESSION_ID=session;
 const directory=dirname(target.binary);await rename(directory,directory+'-original');await mkdir(directory,{mode:0o700});await assert.rejects(target.validate(),/storage changed/);
});
test('Core C++ current-file run preserves an existing same-name project file',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-core-output-'),{core:true});t.after(()=>rm(f.base,{recursive:true,force:true}));
 await writeFile(f.path,'#include <iostream>\nint main(){std::cout << "CORE_RUN";}\n');const existing=join(f.root,'main');await writeFile(existing,'core user data');
 assert.equal(await f.commands.get('ynx.cpp.runActive')(),true);assert.deepEqual(f.errors,[]);assert.ok(f.output.includes('CORE_RUN'));assert.equal(await readFile(existing,'utf8'),'core user data');
});
test('build-only command compiles without running or overwriting project files',async t=>{
 for(const core of [false,true])await t.test(core?'Core':'local',async t=>{
  const f=await fixture(join(tmpdir(),'ynx-cpp-build-only-'),{core});t.after(()=>rm(f.base,{recursive:true,force:true}));
  await writeFile(f.path,'int main(){return 0;}');const existing=join(f.root,'main');await writeFile(existing,'project data');
  let builds=0,runs=0,binary;const execute=f.vscode.tasks.executeTask;f.vscode.tasks.executeTask=task=>{if(task.name==='YNX: Build active C++'){builds++;binary=task.execution.args.at(-1);const dto=converter.fromTask(task);assert.equal(dto.type,'ynx-cpp-build-v1');assert.equal(dto.executionType,'process');assert.equal(dto.__ynxCppSupervision,1);assert.match(dto.__ynxExecutionRequest,/^[a-f0-9-]{36}$/);assert.match(dto.__ynxCppOutputId,/^[a-f0-9-]{36}$/);}if(task.name==='YNX: Run active C++')runs++;return execute(task);};
  assert.equal(await f.commands.get('ynx.cpp.buildActive')(),true);assert.equal(builds,1);assert.equal(runs,0);
  assert.deepEqual(f.errors,[]);assert.equal(await readFile(existing,'utf8'),'project data');assert.ok(f.output.some(value=>/build completed/i.test(value)&&value.includes(binary)));assert.ok((await readFile(binary)).length>0);
 });
});
test('generated C++ build keeps variable text in the original project path',async t=>{
 for(const name of ['workspaceFolder','fileDirname','fileBasenameNoExtension','file']){
 const f=await fixture('/private/tmp/ynx-${'+name+'}-');t.after(()=>rm(f.base,{recursive:true,force:true}));
 const code=await readFile(runtimeRequire.resolve('@theia/task/lib/browser/process/process-task-resolver'),'utf8'),start=code.indexOf('class ProcessTaskResolver');
 const Resolver=vm.runInNewContext('('+code.slice(start,code.indexOf('\n};',start)+2)+')',{uri_1:{default:runtimeRequire('@theia/core/lib/common/uri').default}}),resolver=new Resolver();
 const {VariableResolverService}=runtimeRequire('@theia/variable-resolver/lib/browser/variable-resolver-service'),variables=new VariableResolverService();variables.variableRegistry={getVariable:name=>['workspaceFolder','fileDirname','fileBasenameNoExtension','file'].includes(name)?{resolve:()=>name==='file'?f.path:name==='fileBasenameNoExtension'?'main':f.root}:undefined};resolver.variableResolverService=variables;
 const {GeneratedCppTaskGuard}=require('../../../runtime/ynx-workbench/lib/generated-cpp-task-guard'),guard=new GeneratedCppTaskGuard(resolver,{getRawTaskConfigurations:()=>[]},{},{},'en');
 await writeFile(f.path,'int main(){return 0;}');let captured;const execute=f.vscode.tasks.executeTask;f.vscode.tasks.executeTask=async task=>{captured=task;const {source,...dto}=converter.fromTask(task),resolved=await guard.resolveTask({...dto,_scope:pathToFileURL(f.root).toString(),_source:source});assert.ok(resolved.args.includes(f.path));assert.equal(resolved.options.cwd,f.root);return execute(task);};
 assert.equal(await f.commands.get('ynx.cpp.buildActive')(),true, f.errors.join('\n'));
 assert.ok(captured.execution.args.includes(f.path));assert.equal(captured.execution.options.cwd,f.root);assert.deepEqual(f.errors,[]);
 }
});
test('C++ workbench menu dispatches the extension build command to a real compiler',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-menu-build-'));t.after(()=>rm(f.root,{recursive:true,force:true}));
 await writeFile(f.path,'int main(){return 0;}');const existing=join(f.root,'main');await writeFile(existing,'project data');
 const {CommandRegistry}=runtimeRequire('@theia/core/lib/common/command'),registry=new CommandRegistry({getContributions:()=>[]});let calls=0;
 registry.registerCommand({id:'ynx.cpp.buildActive'},{execute:()=>{calls++;return f.commands.get('ynx.cpp.buildActive')();}});
 const {WorkbenchControlsContribution}=require('../../../runtime/ynx-workbench/lib/workbench-controls');
 const editor={editor:{document:{languageId:'cpp'}}},controls=new WorkbenchControlsContribution({commands:registry,shell:{getWidgets:()=>[],getTabBarFor:()=>undefined},editors:{currentEditor:editor},views:{}}),items=[];
 try{controls.registerMenus({registerMenuAction:(path,item)=>{items.push({path,item});return{dispose(){}};}});
  const build=items.find(value=>value.path.includes('cpp')&&value.item.commandId==='ynx.cpp.buildActive');assert.ok(build);assert.equal(await controls.run(build.item.commandId),true);assert.equal(calls,1);
  assert.equal(await readFile(existing,'utf8'),'project data');assert.ok(f.output.some(value=>/build completed/i.test(value)));assert.deepEqual(f.errors,[]);
 }finally{controls.dispose();}
});
test('generated C++ run and debug refuse execution when output identity cannot be held through launch',async t=>{
 for(const core of [false,true])for(const debug of [false,true])await t.test(`${core?'Core':'local'} ${debug?'debug':'run'}`,async t=>{
  const f=await fixture(join(tmpdir(),'ynx-cpp-execution-identity-'),{core});t.after(()=>rm(f.base,{recursive:true,force:true}));
  await writeFile(f.path,'int main(){return 0;}');const existing=join(f.root,'main');await writeFile(existing,'project data');
  f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
  let tasks=0,launches=0;f.vscode.tasks.executeTask=async()=>{tasks++;throw Error('unexpected task');};f.vscode.debug.startDebugging=async()=>{launches++;return true;};
  assert.equal(await f.commands.get(debug?'ynx.cpp.debugActive':'ynx.cpp.runActive')(),false);assert.equal(tasks,0);assert.equal(launches,0);
  assert.match(f.errors.join('\n'),/executable identity cannot be held through launch/i);assert.equal(await readFile(existing,'utf8'),'project data');
 });
});
test('build-only command reports compiler failure without starting a program',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-build-only-failed-'));t.after(()=>rm(f.root,{recursive:true,force:true}));
 await writeFile(f.path,'int main(){INVALID_CPP;}');const existing=join(f.root,'main');await writeFile(existing,'project data');
 let runs=0;const execute=f.vscode.tasks.executeTask;f.vscode.tasks.executeTask=task=>{if(task.name==='YNX: Run active C++')runs++;return execute(task);};
 assert.equal(await f.commands.get('ynx.cpp.buildActive')(),false);assert.equal(runs,0);assert.match(f.errors.join('\n'),/Build failed/);
 assert.equal(await readFile(existing,'utf8'),'project data');assert.ok(!f.output.some(value=>/build completed/i.test(value)));
});
test('cancelled build-only command does not dispatch a task or report success',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-build-only-cancel-'));t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){return 0;}');
 const token={isCancellationRequested:true,onCancellationRequested:emitter().event};f.vscode.window.withProgress=(_options,action)=>action({},token);
 let dispatches=0;f.vscode.tasks.executeTask=async()=>{dispatches++;throw Error('unexpected task');};
 assert.equal(await f.commands.get('ynx.cpp.buildActive')(),false);assert.equal(dispatches,0);assert.ok(!f.output.some(value=>/build completed/i.test(value)));
});
test('build-only command preserves custom project tasks without dispatching them',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-build-only-custom-'));t.after(()=>rm(f.root,{recursive:true,force:true}));
 await writeFile(f.path,'int main(){return 0;}');await mkdir(join(f.root,'.vscode'));const path=join(f.root,'.vscode/tasks.json'),bytes='// user task\n{"version":"2.0.0","tasks":[]}';await writeFile(path,bytes);
 let dispatches=0;f.vscode.tasks.executeTask=async()=>{dispatches++;throw Error('unexpected task');};
 assert.equal(await f.commands.get('ynx.cpp.buildActive')(),false);assert.equal(dispatches,0);assert.equal(await readFile(path,'utf8'),bytes);assert.match(f.errors.join('\n'),/Existing project tasks were preserved/);
});
test('Core build command uses the original supervisor and leaves a cold-readable exit receipt',async t=>{
 for(const bad of [false,true])await t.test(bad?'compiler failure':'successful compile',async t=>{
  const f=await fixture(join(tmpdir(),'ynx-cpp-build-supervisor-'),{core:true});t.after(()=>rm(f.base,{recursive:true,force:true}));
  await writeFile(f.path,bad?'int main(){INVALID_CPP;}':'int main(){return 0;}');
  const supervisor=fileURLToPath(new URL('../../../runtime/ynx-workbench/lib/cpp-task-supervisor.cjs',import.meta.url));
  const proto={getResolvedCommand:config=>({command:config.command,args:config.args,options:{cwd:f.root,env:{...process.env}}}),getCommand:(_type,value)=>value.command};
  require('../../../runtime/ynx-workbench/lib/cpp-task-supervision.js').install(proto,{env:f.env,node:process.execPath,script:supervisor});
  let request,originalIntent;
  f.vscode.tasks.executeTask=async task=>{
   request=task.definition.__ynxExecutionRequest;
   originalIntent=JSON.parse(await readFile(join(f.env.THEIA_CONFIG_DIR,'ynx-cpp-task-intent-v1','active','intent.json'),'utf8'));
   const config={__ynxCppSupervision:task.definition.__ynxCppSupervision,__ynxExecutionRequest:request,_scope:pathToFileURL(f.root).href,command:task.execution.process,args:task.execution.args};
   const wrapped=proto.getResolvedCommand(config),child=spawn(wrapped.command,wrapped.args,{cwd:f.root,env:wrapped.options.env,stdio:['ignore','pipe','pipe']});
   const execution={task,terminate:()=>child.kill('SIGTERM')};child.stdout.on('data',bytes=>f.output.push(bytes.toString()));child.stderr.on('data',bytes=>f.output.push(bytes.toString()));
   child.once('exit',code=>{f.end.fire({execution,exitCode:code});f.ended.fire({execution});});return execution;
  };
  assert.equal(await f.commands.get('ynx.cpp.buildActive')(),!bad);assert.equal(originalIntent.request,request);
  const modulePath=require.resolve('./cpp-task-intent.cjs'),script="const j=require(process.argv[1]).createCppTaskIntent(JSON.parse(process.argv[2]));process.stdout.write(JSON.stringify(j.inspectSupervisedCompletion(process.argv[3])));";
  const cold=spawnSync(process.execPath,['-e',script,modulePath,JSON.stringify(f.env),request],{encoding:'utf8'});assert.equal(cold.status,0,cold.stderr);
  const receipt=JSON.parse(cold.stdout);assert.equal(receipt.status,'ended');assert.equal(receipt.request,request);assert.equal(receipt.exit.signal,null);assert.equal(receipt.exit.code===0,!bad);
 });
});
test('C++ current-file run preserves an existing same-name project file',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-output-preserve-'));t.after(()=>rm(f.root,{recursive:true,force:true}));
 await writeFile(f.path,'#include <iostream>\nint main(){std::cout << "OWNED_RUN";}\n');const existing=join(f.root,'main');await writeFile(existing,'user data must stay');
 assert.equal(await f.commands.get('ynx.cpp.runActive')(),true);assert.deepEqual(f.errors,[]);assert.ok(f.output.includes('OWNED_RUN'));assert.ok((await readFile(existing)).equals(Buffer.from('user data must stay')),'same-name project file must be unchanged');
});
test('C++ current-file run does not follow a same-name project symlink',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-output-link-'));t.after(()=>rm(f.root,{recursive:true,force:true}));
 await writeFile(f.path,'#include <iostream>\nint main(){std::cout << "OWNED_RUN";}\n');const existing=join(f.root,'main'),target=join(f.root,'retained-data');await writeFile(target,'user data must stay');await symlink(target,existing);
 assert.equal(await f.commands.get('ynx.cpp.runActive')(),true);assert.deepEqual(f.errors,[]);assert.ok(f.output.includes('OWNED_RUN'));assert.equal(await readFile(target,'utf8'),'user data must stay');assert.equal(await realpath(existing),target);
});
test('C current-file run preserves an existing same-name project file',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-c-output-preserve-'));t.after(()=>rm(f.root,{recursive:true,force:true}));
 f.document.languageId='c';f.document.uri.fsPath=join(f.root,'main.c');await writeFile(f.document.uri.fsPath,'#include <stdio.h>\nint main(void){puts("OWNED_C_RUN");return 0;}\n');
 const existing=join(f.root,'main');await writeFile(existing,'C user data must stay');
 assert.equal(await f.commands.get('ynx.cpp.runActive')(),true);assert.deepEqual(f.errors,[]);assert.ok(f.output.some(value=>value.includes('OWNED_C_RUN')));assert.equal(await readFile(existing,'utf8'),'C user data must stay');
});
test('a failed rebuild never runs the previous actual native executable', async t => {
 const f = await fixture(join(tmpdir(),'ynx-cpp-rebuild-')); t.after(()=>rm(f.root,{recursive:true,force:true})); await writeFile(f.path, '#include <iostream>\nint main(){std::cout << "NEVER REPLAY";}\n');
 const runs=[],execute=f.vscode.tasks.executeTask;f.vscode.tasks.executeTask=task=>{if(task.name==='YNX: Run active C++')runs.push(task.execution.process);return execute(task);};
 await f.commands.get('ynx.cpp.runActive')();assert.equal(runs.length,1);const binary=await readFile(runs[0]);f.output.length = 0;
 f.vscode.window.activeTextEditor = { document: f.document }; await writeFile(f.path, 'int main(){INVALID_CPP;}');
 await f.commands.get('ynx.cpp.runActive')(); assert.match(f.errors[0], /Build failed/); assert.ok(!f.output.includes('NEVER REPLAY')); assert.equal(runs.length,1);assert.deepEqual(await readFile(runs[0]), binary);
});
test('cancelled C++ project configuration returns an unsuccessful run result',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-cancel-result-'));t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');
 let tasks=0;f.vscode.window.showQuickPick=async()=>undefined;f.vscode.tasks.executeTask=async()=>{tasks++;throw Error('unexpected task');};
 assert.equal(await f.commands.get('ynx.cpp.runActive')(),false);assert.equal(tasks,0);assert.deepEqual(f.errors,[]);
});
test('native run bridge reports a cancelled C++ project configuration as unaccepted',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-native-cancel-'));t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');let picks=0;f.vscode.window.showQuickPick=async()=>{picks++;return undefined;};
 const {CommandRegistry}=runtimeRequire('@theia/core/lib/common/command'),registry=new CommandRegistry({getContributions:()=>[]});
 const uri=runtimeRequire('vscode-uri').URI.file(f.path);f.document.uri=uri;
 registry.registerCommand({id:'ynx.cpp.runActive'},{execute:(...args)=>f.commands.get('ynx.cpp.runActive')(...args)});
 const {DebugSelectionContribution}=require('../../../runtime/ynx-workbench/lib/debug-selection'),{NativeWorkbenchCommands}=require('../../../runtime/ynx-workbench/lib/native-workbench-commands');
 new DebugSelectionContribution(registry,{currentEditor:{editor:{uri,document:{languageId:'cpp'}}}},{}).registerCommands(registry);
 const target={chrome:{webview:{}}},native=new NativeWorkbenchCommands(registry,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});await native.onStart();
 try{const result=await target.__ynxWindowsWorkbenchCommand('workbench.action.debug.run','fbcf6585-a642-40b7-bc06-57d8f7aff876');assert.equal(result.accepted,false);assert.equal(picks,1);assert.deepEqual(f.errors,[]);}finally{native.onStop();}
});
test('cancelled C++ build reports an unsuccessful run without dispatching a task',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-build-cancel-result-'));t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');
 let tasks=0;const token={isCancellationRequested:true,onCancellationRequested:emitter().event};f.vscode.window.withProgress=(_options,action)=>action({},token);f.vscode.tasks.executeTask=async()=>{tasks++;throw Error('unexpected task');};
 assert.equal(await f.commands.get('ynx.cpp.runActive')(),false);assert.equal(tasks,0);assert.deepEqual(f.errors,[]);assert.ok(f.output.some(value=>/stopped/i.test(value)));
});
test('Theia task and launch priority preserves commented user configs and does not create a shadow VSCode config', async () => {
 const f = await fixture(); await mkdir(join(f.root, '.theia')); const tasks = '// keep comments\n{"tasks":[]}'; await writeFile(join(f.root, '.theia/tasks.json'), tasks);
 const result = await createBuildTasks(f.root, {}); assert.equal(result.path, join(f.root, '.theia/tasks.json')); assert.equal(result.created, false); assert.equal(await readFile(result.path, 'utf8'), tasks);
 const launch = '// user launch\n{"configurations":[]}'; await writeFile(join(f.root, '.theia/launch.json'), launch);
 const debug = await createLaunchConfiguration(f.root, result.path, 'cpp'); assert.equal(debug.created, false); assert.equal(await readFile(debug.path, 'utf8'), launch);
});
test('project trust and path guard reject foreign source without reading its contents', async () => {
 const f = await fixture(), foreign = await mkdtemp('/private/tmp/ynx-cpp-foreign-'); await writeFile(f.path, 'int main(){}'); await writeFile(join(foreign, 'other.cpp'), 'int main(){}');
 f.document.uri.fsPath = join(foreign, 'other.cpp'); await assert.rejects(sourceContext(f.vscode, f.env), /Select a saved/);
 f.document.uri.fsPath = f.path; f.vscode.workspace.isTrusted = false; await assert.rejects(sourceContext(f.vscode, f.env), /trusted/);
});
test('C++ restoration refuses continuously changing task snapshots and allows a transient change', async t => {
 const {createCppRestorationGuard}=require('./cpp-task-restoration.cjs');
 for (const unstable of [true,false]) await t.test(unstable?'continuous changes':'one change',async()=>{
  const a={task:{definition:{type:'process'},name:'Other task A',source:'Other'}},b={task:{definition:{type:'process'},name:'Other task B',source:'Other'}};
  let reads=0; const tasks={get taskExecutions(){reads++;return unstable?(reads<=8?(reads%2?[a]:[b]):[a]):(reads===1?[a]:[b]);}};
  const vscode={tasks,commands:{executeCommand:async()=>1}};const guard=createCppRestorationGuard(vscode,'/isolated/project',new Set());
  if(unstable){await assert.rejects(guard.verify(),/task state changed/i);assert.throws(()=>guard.assertCurrent(),/task state changed/i);assert.ok(reads<=8,'unstable snapshots must not retry indefinitely');}
  else {await guard.verify();guard.assertCurrent();assert.ok(reads>=4);}
 });
});

test('real Theia task executions require a stable restoration snapshot', async t => {
 const {createCppRestorationGuard}=require('./cpp-task-restoration.cjs');
 for(const unstable of [true,false]) await t.test(unstable?'continuous changes':'one change',async()=>{
  const ext=new TasksExtImpl({getProxy:()=>({})},{});let barriers=0;
  const folder={uri:runtimeRequire('@theia/plugin-ext/lib/plugin/types-impl').URI.file('/private/tmp/other-project'),name:'other',index:0};
  const commands={executeCommand:async()=>{barriers++;if(barriers%2===0 && (unstable || barriers===2)){
   const task=new Task({type:'process'},folder,'Unrelated '+barriers,'Workspace',new ProcessExecution('/usr/bin/true',[],{cwd:'/private/tmp'}),[]);
   await ext.$onDidStartTask({id:barriers,task:converter.fromTask(task)},barriers);
  }return 1;}};
  const guard=createCppRestorationGuard({tasks:ext,commands},'/private/tmp/own-project',new Set());
  if(unstable){await assert.rejects(guard.verify(),/task state changed/i);assert.equal(barriers,6);assert.throws(()=>guard.assertCurrent(),/task state changed/i);}
  else {await guard.verify();guard.assertCurrent();assert.equal(barriers,4);assert.equal(ext.taskExecutions.length,1);}
 });
});

test('unstable restoration stops the C++ command before saving or dispatching a task', async t => {
 const f=await fixture();t.after(()=>rm(f.base,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');
 const a={task:{definition:{type:'process'},name:'Other A',source:'Other'}},b={task:{definition:{type:'process'},name:'Other B',source:'Other'}};let reads=0,saves=0,dispatches=0;
 Object.defineProperty(f.vscode.tasks,'taskExecutions',{get(){return ++reads%2?[a]:[b];}});
 f.document.save=async()=>{saves++;return true;}; f.vscode.tasks.executeTask=async()=>{dispatches++;throw Error('unexpected dispatch');};
 await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,0);assert.equal(dispatches,0);assert.match(f.errors.at(-1),/task state changed/i);assert.equal(reads,6);
});

test('fast task completion before executeTask promise and unrelated tasks are handled by execution identity', async () => {
 const end = emitter(), ended = emitter(), execution = {}, token = { isCancellationRequested: false, onCancellationRequested: emitter().event };
 const vscode = { Task, tasks: { onDidEndTaskProcess: end.event, onDidEndTask: ended.event, executeTask: async () => { end.fire({ execution: {}, exitCode: 9 }); end.fire({ execution, exitCode: 0 }); ended.fire({ execution }); return execution; } } };
 assert.equal(await executeAndWait(vscode, new Task({type:"process"}, 2, "test", "Workspace", new ProcessExecution("/usr/bin/true"), []), token), 0); assert.equal(end.count(), 0); assert.equal(ended.count(), 0);
});
test('cancellation terminates only the owned task and waits for its terminal event', async () => {
 const end = emitter(), ended = emitter(), cancel = emitter(); let calls = 0;
 const execution = { terminate() { calls++; ended.fire({ execution }); return Promise.resolve(); } }, token = { isCancellationRequested: false, onCancellationRequested: cancel.event };
 const vscode = { Task, tasks: { onDidEndTaskProcess: end.event, onDidEndTask: ended.event, executeTask: async () => execution } };
 const pending = executeAndWait(vscode, new Task({type:"process"}, 2, "test", "Workspace", new ProcessExecution("/usr/bin/true"), []), token); await Promise.resolve(); token.isCancellationRequested = true; cancel.fire();
 assert.equal(await pending, undefined); assert.equal(calls, 1); assert.equal(cancel.count(), 0);
});
test('first debug configuration keeps the real task association and refuses replacing existing launch', async () => {
 const f = await fixture(), tool = await installedCompiler({ sysroot: '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk', language: 'cpp' });
 const tasks = await createBuildTasks(f.root, tool), launch = await createLaunchConfiguration(f.root, tasks.path, 'cpp');
 assert.equal(launch.configuration.type, 'lldb-dap'); assert.equal(launch.configuration.preLaunchTask, 'YNX: Build active C++');
 const bytes = await readFile(launch.path); assert.equal((await createLaunchConfiguration(f.root, tasks.path, 'cpp')).created, false); assert.deepEqual(await readFile(launch.path), bytes);
});

test('same-name user build with successful exit and no product is never classified as a generated compiler task', async () => {
 const f = await fixture(); await writeFile(f.path, '#include <iostream>\nint main(){std::cout << "STALE MUST NOT RUN";}\n');
 await f.commands.get('ynx.cpp.runActive')(); f.output.length = 0;
 const path = join(f.root, '.vscode/tasks.json'), config = JSON.parse(await readFile(path));
 config.tasks[0].command = '/usr/bin/true'; config.tasks[0].args = []; config.tasks[0].options.cwd = f.root; await writeFile(path, JSON.stringify(config));
 f.vscode.window.activeTextEditor = { document: f.document }; let explicitPicker = false;
 f.vscode.window.showQuickPick = async (items, options) => { explicitPicker = /existing project task/.test(options.title); return items[0]; };
 await f.commands.get('ynx.cpp.runActive')(); assert.equal(explicitPicker, true); assert.ok(!f.output.includes('STALE MUST NOT RUN'));
 assert.ok(f.output.some(text => /Project task/.test(text))); assert.deepEqual(f.errors, []);
});

test('retained TasksMain fetch and converter expose process DTO mismatch; persisted command still builds and repeats', async () => {
 const source = await readFile(runtimeRequire.resolve('@theia/plugin-ext/lib/main/browser/tasks-main'), 'utf8');
 // Execute the retained methods verbatim, excluding unrelated browser widget imports.
 const fetch = source.slice(source.indexOf('    async $fetchTasks('), source.indexOf('    async $executeTask('));
 const from = source.slice(source.indexOf('    fromTaskConfiguration('), source.indexOf('    convertTaskPresentation('));
 const main = Function('return ({' + fetch.trim() + ',' + from.trim() + '})')();
 const f = await fixture(); await writeFile(f.path, '#include <iostream>\nint main(){std::cout << "REAL DTO 42";}\n');
 await createBuildTasks(f.root, await installedCompiler({sysroot:'/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',language:'cpp'}));
 const json = JSON.parse(await readFile(join(f.root,'.vscode/tasks.json'),'utf8'));
 main.taskService = {startUserAction:()=>1, getConfiguredTasks:async()=>json.tasks.map(item=>({...item, presentation:undefined, _scope:'file://' + f.root,_source:'Workspace'})),getProvidedTasks:async()=>[]};
 main.taskDefinitionRegistry={getDefinition:()=>undefined};
 const fetched=(await main.$fetchTasks(undefined,'process')).map(converter.toTask);
 assert.equal(fetched.length,2); assert.equal(fetched[0].scope.uri.fsPath,f.root);
 assert.equal(fetched[0].execution instanceof ProcessExecution,false);
 assert.equal(fetched[0].execution.constructor.name,'ShellExecution');
 let fetchCalls=0; f.vscode.tasks.fetchTasks=async()=>{fetchCalls++;return fetched;};
 await f.commands.get('ynx.cpp.runActive')(); assert.deepEqual(f.errors,[]);assert.ok(f.output.includes('REAL DTO 42'));
 f.vscode.window.activeTextEditor={document:f.document}; f.output.length=0;
 // A watcher that has not observed the new file cannot prevent normal first use.
 main.taskService.getConfiguredTasks=async()=>[];f.vscode.tasks.fetchTasks=async()=>{fetchCalls++;return(await main.$fetchTasks()).map(converter.toTask);};
 await f.commands.get('ynx.cpp.runActive')();assert.deepEqual(f.errors,[]);assert.ok(f.output.includes('REAL DTO 42'));assert.equal(fetchCalls,0);
});

test('dirty task editor and config changes during compile never launch an old or new binary',async()=>{
 const f=await fixture();await writeFile(f.path,'int main(){}');
 await createBuildTasks(f.root,await installedCompiler({sysroot:'/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',language:'cpp'}));
 const configPath=join(f.root,'.vscode/tasks.json');let executions=0;
 f.vscode.workspace.textDocuments=[{uri:{scheme:'file',fsPath:configPath},isDirty:true}];
 const original=f.vscode.tasks.executeTask;f.vscode.tasks.executeTask=async task=>{executions++;return original(task);};
 await f.commands.get('ynx.cpp.runActive')();assert.equal(executions,0);assert.match(f.errors[0],/Save/);
 f.errors.length=0;f.vscode.workspace.textDocuments=[];f.vscode.window.activeTextEditor={document:f.document};
 f.vscode.tasks.executeTask=async task=>{executions++;const json=JSON.parse(await readFile(configPath));json.tasks[0].detail='user change';await writeFile(configPath,JSON.stringify(json));return original(task);};
 await f.commands.get('ynx.cpp.runActive')();assert.equal(executions,1);assert.match(f.errors[0],/configuration changed/);
});
test('extra fields in otherwise matching user tasks force explicit selection and never run the generated binary',async()=>{
 const f=await fixture();await writeFile(f.path,'int main(){}');
 const {path}=await createBuildTasks(f.root,await installedCompiler({sysroot:'/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',language:'cpp'}));
 const config=JSON.parse(await readFile(path));config.tasks[0].detail='my build';await writeFile(path,JSON.stringify(config));
 let asked=false;f.vscode.window.showQuickPick=async(_items,options)=>{asked=/existing project task/.test(options.title);return undefined;};
 f.vscode.tasks.executeTask=async()=>{throw Error('must not execute before explicit choice');};
 await f.commands.get('ynx.cpp.runActive')();assert.equal(asked,true);assert.deepEqual(f.errors,[]);
 assert.equal(JSON.parse(await readFile(path)).tasks[0].detail,'my build');
});
test('first-use debug uses same persisted process build without task discovery and launches captured executable',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-debug-first-'));t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){return 0;}');
 let selected;f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
 f.vscode.tasks.fetchTasks=async()=>{throw Error('task cache must not gate first debug');};
 f.vscode.debug.startDebugging=async(folder,configuration)=>{assert.equal(folder,f.folder);selected=configuration;return true;};
 assert.equal(await f.commands.get('ynx.cpp.debugActive')(),true);assert.deepEqual(f.errors,[]);assert.ok(selected.program.startsWith(f.env.TMPDIR+'/cpp-'));
 assert.equal(selected.cwd,f.root);assert.equal(selected.preLaunchTask,undefined);assert.ok((await readFile(selected.program)).length>0);
});
test('Core default C++ debugging uses its own build output without requesting a local terminal',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-core-cpp-default-debug-'),{core:true});t.after(()=>rm(f.base,{recursive:true,force:true}));
 await writeFile(f.path,'int main(){return 0;}');const existing=join(f.root,'main');await writeFile(existing,'core project data');
 f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
 const original=f.vscode.commands.executeCommand;let localTerminalRequests=0;
 f.vscode.commands.executeCommand=async(id,...args)=>{if(id==='ynx.cpp.prepareDebugTerminal'){localTerminalRequests++;throw Error('local terminal requires local project');}return original(id,...args);};
 let selected;f.vscode.debug.startDebugging=async(_folder,configuration)=>{selected=configuration;return true;};
 assert.equal(await f.commands.get('ynx.cpp.debugActive')(),true);assert.deepEqual(f.errors,[]);assert.equal(localTerminalRequests,0);
 assert.equal(await readFile(existing,'utf8'),'core project data');assert.ok(selected.program.startsWith(f.env.THEIA_CONFIG_DIR+'/ynx-cpp-output-'));
 assert.equal(selected.console,'internalConsole');assert.equal(selected.preLaunchTask,undefined);assert.ok((await readFile(selected.program)).length>0);
});
test('customized C++ debug using the generated build preserves same-name project files',async t=>{
 for(const core of [false,true]) await t.test(core?'Core':'local',async t=>{
  const f=await fixture(join(tmpdir(),'ynx-cpp-debug-preserve-'),{core});t.after(()=>rm(f.base,{recursive:true,force:true}));
  await writeFile(f.path,'int main(){return 0;}');const existing=join(f.root,'main');await writeFile(existing,'project data');
  const tool=await installedCompiler({sysroot:'/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',language:'cpp'});await createBuildTasks(f.root,tool);
  const selected={...require('./build-tasks.cjs').launchConfiguration('cpp'),name:'Custom debugger',args:['argument']};
  const launchPath=join(f.root,'.vscode/launch.json'),launchBytes=JSON.stringify({version:'0.2.0',configurations:[selected]});await writeFile(launchPath,launchBytes);
  f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
  f.vscode.workspace.getConfiguration=section=>({get:()=>section==='lldb-dap'?'/Library/Developer/CommandLineTools/usr/bin/lldb-dap':[selected]});
  let launched;f.vscode.debug.startDebugging=async(_folder,configuration)=>{launched=configuration;return true;};
  assert.equal(await f.commands.get('ynx.cpp.debugActive')(),true);assert.deepEqual(f.errors,[]);
  assert.equal(await readFile(existing,'utf8'),'project data');assert.notEqual(launched.program,existing);
  assert.deepEqual(launched.args,['argument']);assert.equal(launched.preLaunchTask,undefined);assert.ok((await readFile(launched.program)).length>0);
  assert.equal(await readFile(launchPath,'utf8'),launchBytes);
 });
});
test('failed customized C++ debug build never launches or replaces project files',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-debug-fail-'));t.after(()=>rm(f.root,{recursive:true,force:true}));
 await writeFile(f.path,'int main(){INVALID_CPP;}');const existing=join(f.root,'main');await writeFile(existing,'project data');
 const tool=await installedCompiler({sysroot:'/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',language:'cpp'});await createBuildTasks(f.root,tool);
 const selected={...require('./build-tasks.cjs').launchConfiguration('cpp'),name:'Custom debugger',args:['argument']};
 await writeFile(join(f.root,'.vscode/launch.json'),JSON.stringify({version:'0.2.0',configurations:[selected]}));
 f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};f.vscode.workspace.getConfiguration=section=>({get:()=>section==='lldb-dap'?'/Library/Developer/CommandLineTools/usr/bin/lldb-dap':[selected]});
 let launches=0;f.vscode.debug.startDebugging=async()=>{launches++;return true;};
 assert.equal(await f.commands.get('ynx.cpp.debugActive')(),false);assert.equal(launches,0);assert.match(f.errors.join('\n'),/Build failed/);assert.equal(await readFile(existing,'utf8'),'project data');
});
test('real TasksExt early process/end lifecycle recreates public execution but settles 127 without kill',async()=>{
 let ext,kills=0;const folder={uri:runtimeRequire('@theia/plugin-ext/lib/plugin/types-impl').URI.file('/private/tmp/project'),name:'project',index:0};
 const task=new Task({type:'process'},folder,'native failed','Workspace',new ProcessExecution('/usr/bin/false',[],{cwd:'/private/tmp'}),[]);
 const proxy={$executeTask:async dto=>{const value={id:42,task:dto};await ext.$onDidStartTask(value,42);ext.$onDidEndTaskProcess(127,42);ext.$onDidEndTask(42);return value;},$terminateTask:()=>{kills++;}};
 ext=new TasksExtImpl({getProxy:()=>proxy},{});
 const token={isCancellationRequested:false,onCancellationRequested:emitter().event};
 assert.equal(await executeAndWait({Task,tasks:ext},task,token),127);assert.equal(kills,0);
 // Task ended before process start must also settle without inventing exit0.
 proxy.$executeTask=async dto=>{const value={id:43,task:dto};await ext.$onDidStartTask(value,43);ext.$onDidEndTask(43);token.isCancellationRequested=true;return value;};
 assert.equal(await executeAndWait({Task,tasks:ext},task,token),undefined);assert.equal(kills,0);
});
for (const difference of ['scope','definition','source','args','marker','missing marker']) test('real TasksExt isolates same-name early '+difference+' task from the pending run',async()=>{
 const {URI}=runtimeRequire('@theia/plugin-ext/lib/plugin/types-impl');let ext,kills=0;
 const task=new Task({type:'process',target:'original'},{uri:URI.file('/private/tmp/own'),name:'own',index:0},'same name','Workspace',new ProcessExecution('/usr/bin/true',[],{cwd:'/private/tmp'}),[]);
 const proxy={$executeTask:async dto=>{
  const other=structuredClone(dto);if(difference==='scope')other.scope='file:///private/tmp/foreign';
  if(difference==='definition')other.target='foreign';if(difference==='source')other.source='Foreign';if(difference==='args')other.args=['foreign'];
  if(difference==='marker')other.__ynxExecutionRequest='other request';if(difference==='missing marker')delete other.__ynxExecutionRequest;
  const foreign={id:81,task:other};await ext.$onDidStartTask(foreign,81);ext.$onDidEndTaskProcess(127,81);ext.$onDidEndTask(81);
  const own={id:82,task:dto};await ext.$onDidStartTask(own,82);
  setImmediate(()=>{ext.$onDidEndTaskProcess(0,82);ext.$onDidEndTask(82);});return own;
 },$terminateTask:()=>{kills++;}};
 ext=new TasksExtImpl({getProxy:()=>proxy},{});
 assert.equal(await executeAndWait({Task,tasks:ext},task,{isCancellationRequested:false,onCancellationRequested:emitter().event}),0);assert.equal(kills,0);
});
test('real TasksExt two identical early completions reject ambiguity without killing already ended tasks',async()=>{
 const {URI}=runtimeRequire('@theia/plugin-ext/lib/plugin/types-impl');let ext,kills=0;
 const task=new Task({type:'process'},{uri:URI.file('/private/tmp/own'),name:'own',index:0},'same','Workspace',new ProcessExecution('/usr/bin/true',[],{cwd:'/private/tmp'}),[]);
 const proxy={$executeTask:async dto=>{for(const id of [91,92]){await ext.$onDidStartTask({id,task:dto},id);ext.$onDidEndTaskProcess(0,id);ext.$onDidEndTask(id);}return{id:92,task:dto};},$terminateTask:()=>{kills++;}};
 ext=new TasksExtImpl({getProxy:()=>proxy},{});
 await assert.rejects(executeAndWait({Task,tasks:ext},task,{isCancellationRequested:false,onCancellationRequested:emitter().event}),/ambiguous/);assert.equal(kills,0);
});
test('request metadata survives real TasksMain DTO methods, backend TaskServer/ProcessTask and late-RPC TasksExt lifecycle',async()=>{
 const source=await readFile(runtimeRequire.resolve('@theia/plugin-ext/lib/main/browser/tasks-main'),'utf8');
 const to=source.slice(source.indexOf('    toTaskConfiguration('),source.indexOf('    fromTaskConfiguration('));
 const from=source.slice(source.indexOf('    fromTaskConfiguration('),source.indexOf('    convertTaskPresentation('));
 const presentation=source.slice(source.indexOf('    convertTaskPresentation('),source.lastIndexOf('\n}'));
 const main=Function('revealKindMap','panelKindMap','return ({'+to.trim()+','+from.trim()+','+presentation.trim()+'})')(new Map([[1,'always'],['always',1]]),new Map([[1,'shared'],['shared',1]]));
 const {TaskServerImpl}=runtimeRequire('@theia/task/lib/node/task-server');
 const {TaskManager}=runtimeRequire('@theia/task/lib/node/task-manager');
 const {ProcessTask}=runtimeRequire('@theia/task/lib/node/process/process-task');
 const {URI}=runtimeRequire('@theia/plugin-ext/lib/plugin/types-impl');
 const logger={debug(){},info(){},warn(){},error(){}};const manager=new TaskManager(logger),server=new TaskServerImpl();
 server.taskManager=manager;server.logger=logger;let ext,completed,finish;const done=new Promise(resolve=>finish=resolve);let seenConfig;
 server.runnerRegistry={getRunner:()=>({run:async config=>{
  seenConfig=config;const child=spawn('/usr/bin/false',[],{stdio:['ignore','pipe','pipe']}),closed=emitter();
  const process={id:7,pid:child.pid,outputStream:child.stdout,onClose:closed.event,kill:()=>child.kill()};
  const native=new ProcessTask(manager,logger,{process,config,command:'/usr/bin/false',context:'local',label:config.label});
  child.on('close',(code,signal)=>closed.fire({code,signal}));return native;
 }})};
 server.clients=[{onTaskCreated:event=>ext.$onDidStartTask({id:event.taskId,task:main.fromTaskConfiguration(event.config)},event.terminalId),
  onDidStartTaskProcess:event=>ext.$onDidStartTaskProcess(event.processId,{id:event.taskId,task:main.fromTaskConfiguration(event.config)}),
  onDidEndTaskProcess:event=>ext.$onDidEndTaskProcess(event.code,event.taskId),onTaskExit:event=>{ext.$onDidEndTask(event.taskId);completed=event.code;finish();}}];
 const proxy={$executeTask:async dto=>{const info=await server.run(main.toTaskConfiguration(dto),'local');await done;return{id:info.taskId,task:main.fromTaskConfiguration(info.config)};},$terminateTask:id=>server.kill(id)};
 ext=new TasksExtImpl({getProxy:()=>proxy},{});
 const task=new Task({type:'process',target:'user target',dependsOn:['build predecessor']},{uri:URI.file('/private/tmp/own'),name:'own',index:0},'user task','User',new ProcessExecution('/usr/bin/false',[],{cwd:'/private/tmp',env:{OWN:'value'}}),['$gcc']);
 task.group={id:'build',isDefault:true};task.presentationOptions={reveal:1};task.runOptions={reevaluateOnRerun:false};task.detail='user detail';
 const result=await executeAndWait({Task,tasks:ext},task,{isCancellationRequested:false,onCancellationRequested:emitter().event});
 assert.equal(result,1);assert.equal(completed,1);assert.match(seenConfig.__ynxExecutionRequest,/^[0-9a-f-]{36}$/);
 assert.equal(task.definition.__ynxExecutionRequest,undefined);assert.deepEqual(seenConfig.dependsOn,['build predecessor']);assert.equal(seenConfig.target,'user target');
 assert.equal(seenConfig.detail,'user detail');assert.deepEqual(seenConfig.options.env,{OWN:'value'});assert.deepEqual(seenConfig.problemMatcher,['$gcc']);assert.equal(seenConfig.group.kind,'build');assert.equal(seenConfig.runOptions.reevaluateOnRerun,false);
 assert.equal(manager.tasks.size,0);server.dispose();
});
test('real legacy TasksExt preserves exit0 and reports missing cancellation acknowledgement',async()=>{
 const {URI}=runtimeRequire('@theia/plugin-ext/lib/plugin/types-impl');let ext,kills=0;
 const task=new Task({type:'process'},{uri:URI.file('/private/tmp/own'),name:'own',index:0},'own','User',new ProcessExecution('/usr/bin/true'),undefined);
 const cancel=emitter(),token={isCancellationRequested:false,onCancellationRequested:cancel.event};
 const proxy={$executeTask:async dto=>{const value={id:51,task:dto};await ext.$onDidStartTask(value,51);ext.$onDidEndTaskProcess(0,51);ext.$onDidEndTask(51);return value;},$terminateTask:id=>{kills++;ext.$onDidEndTask(id);}};
 ext=new TasksExtImpl({getProxy:()=>proxy},{});
 assert.equal(await executeAndWait({Task,tasks:ext},task,token),0);assert.equal(kills,0);
 proxy.$executeTask=async dto=>{assert.equal(dto.problemMatcher,undefined);const value={id:52,task:dto};await ext.$onDidStartTask(value,52);return value;};
 const pending=executeAndWait({Task,tasks:ext},task,token);await new Promise(resolve=>setImmediate(resolve));
 token.isCancellationRequested=true;cancel.fire();await assert.rejects(pending,/acknowledgement is unavailable/);assert.equal(kills,1);assert.equal(cancel.count(),0);
});
test('native commented empty Theia launch plus VSCode process tasks debugs captured source twice and preserves launch bytes',async()=>{
 const f=await fixture();await writeFile(f.path,'int main(){return 0;}');await mkdir(join(f.root,'.theia'));
 const launchPath=join(f.root,'.theia/launch.json'),bytes='{\n // Use IntelliSense to learn about possible attributes.\n "version":"0.2.0", "configurations":[]\n}';await writeFile(launchPath,bytes);
 let launches=0,ownedConfiguration;const terminated=emitter();f.vscode.debug.onDidTerminateDebugSession=terminated.event;
 // Re-register to observe the real debug session completion lifecycle.
 registerCppRun(f.vscode,{subscriptions:[]},f.env);
 f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
 f.vscode.tasks.fetchTasks=async()=>{throw Error('empty task discovery must not gate generated build');};
 f.vscode.debug.startDebugging=async(folder,configuration)=>{ownedConfiguration=configuration;launches++;assert.ok(configuration.program.startsWith(f.env.TMPDIR+'/cpp-'));assert.equal(configuration.cwd,f.root);assert.equal(configuration.preLaunchTask,undefined);assert.ok((await readFile(configuration.program)).length>0);return true;};
 for(let i=0;i<2;i++) {f.vscode.window.activeTextEditor={document:f.document};await f.commands.get('ynx.cpp.debugActive')();terminated.fire({workspaceFolder:f.folder,id:'native',configuration:ownedConfiguration});}
 assert.equal(launches,2);assert.deepEqual(f.errors,[]);assert.equal(await readFile(launchPath,'utf8'),bytes);
 await assert.rejects(readFile(join(f.root,'.vscode/launch.json')),{code:'ENOENT'});
});
test('generated C++ debug never launches after its prepared terminal has ended',async()=>{
 const f=await fixture();await writeFile(f.path,'int main(){return 0;}');await mkdir(join(f.root,'.theia'));await writeFile(join(f.root,'.theia/launch.json'),'{"version":"0.2.0","configurations":[]}');
 f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});f.vscode.tasks.fetchTasks=async()=>{throw Error('unexpected task discovery');};
 let verifies=0,launches=0,releases=0;const original=f.vscode.commands.executeCommand;f.vscode.commands.executeCommand=async(name,...args)=>{if(name==='ynx.cpp.verifyDebugTerminal'){verifies++;throw Error('C/C++ terminal has ended');}if(name==='ynx.cpp.releaseDebugTerminal')releases++;return original(name,...args);};
 f.vscode.debug.startDebugging=async()=>{launches++;return true;};await f.commands.get('ynx.cpp.debugActive')();assert.equal(verifies,1);assert.equal(launches,0);assert.equal(releases,1);assert.match(f.errors.join('\n'),/terminal has ended/i);
});
test('unsaved or edited empty and JS launch configurations never start the transient debug target',async()=>{
 for(const configurations of [[],[{type:'node',request:'launch',name:'JS',program:'${workspaceFolder}/hello.js'}]]) for(const duringBuild of [false,true]) {
  const f=await fixture();await writeFile(f.path,'int main(){}');await mkdir(join(f.root,'.theia'));const path=join(f.root,'.theia/launch.json');await writeFile(path,JSON.stringify({version:'0.2.0',configurations}));
  f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
  let launched=false;f.vscode.debug.startDebugging=async()=>{launched=true;return true;};
  if(!duringBuild)f.vscode.workspace.textDocuments=[{uri:{scheme:'file',fsPath:path},isDirty:true}];
  else {const execute=f.vscode.tasks.executeTask;f.vscode.tasks.executeTask=async task=>{await writeFile(path,'{"version":"0.2.0","configurations":[{"name":"user target"}]}');return execute(task);};}
  await f.commands.get('ynx.cpp.debugActive')();assert.equal(launched,false);assert.equal(f.errors.length,1);
 }
});

test('mixed JS and existing custom LLDB configurations still select the explicit user target without replacing it',async()=>{
 const f=await fixture();await writeFile(f.path,'int main(){}');await mkdir(join(f.root,'.theia'));
 const custom={type:'lldb-dap',name:'My C++ build',request:'launch',program:'${workspaceFolder}/custom/output',preLaunchTask:'My custom build',args:['user argument']};
 const configurations=[{type:'node',name:'JS',program:'${workspaceFolder}/hello.js'},custom];
 const path=join(f.root,'.theia/launch.json'),bytes=JSON.stringify({version:'0.2.0',configurations});await writeFile(path,bytes);
 f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=section=>({get:()=>section==='lldb-dap'?'/Library/Developer/CommandLineTools/usr/bin/lldb-dap':configurations});
 let selected,explicit=false;
 f.vscode.window.showQuickPick=async(items,options)=>{if(options.title==='Select the existing project debug configuration'){explicit=true;assert.equal(items.length,1);assert.equal(items[0].configuration,custom);}return items[0];};
 f.vscode.tasks.executeTask=async()=>{throw Error('custom target must keep its own build task');};
 f.vscode.debug.startDebugging=async(_folder,configuration)=>{selected=configuration;return true;};
 await f.commands.get('ynx.cpp.debugActive')();assert.deepEqual(f.errors,[]);assert.equal(explicit,true);assert.match(selected.__ynxCppRunId,/^[a-f0-9-]{36}$/);const {__ynxCppRunId,...actual}=selected;assert.deepEqual(actual,custom);assert.equal(custom.__ynxCppRunId,undefined);assert.equal(await readFile(path,'utf8'),bytes);
});

for(const outcome of ['success','failure'])for(const notification of ['shown','throws','rejects'])test(`custom C++ task ${outcome} retains its exit result when notification ${notification}`,async t=>{
 const f=await fixture();t.after(()=>rm(f.base,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');await mkdir(join(f.root,'.vscode'));
 const configuration=JSON.stringify({version:'2.0.0',tasks:[]});await writeFile(join(f.root,'.vscode/tasks.json'),configuration);
 const task=new Task({type:'process'},f.folder,'User task','Workspace',new ProcessExecution(outcome==='success'?'/usr/bin/true':'/usr/bin/false',[],{cwd:f.root}),[]),notices=[];
 f.vscode.tasks.fetchTasks=async()=>[task];f.vscode.window.showQuickPick=async items=>items[0];
 f.vscode.window[outcome==='success'?'showInformationMessage':'showErrorMessage']=message=>{notices.push(message);if(notification==='throws')throw Error('notification unavailable');if(notification==='rejects')return Promise.reject(Error('notification unavailable'));};
 const result=await f.commands.get('ynx.cpp.runActive')();await new Promise(resolve=>setImmediate(resolve));assert.equal(result,outcome==='success');assert.equal(notices.length,1);assert.match(notices[0],new RegExp(`exited with code ${outcome==='success'?0:1}`,'i'));assert.equal(await readFile(join(f.root,'.vscode/tasks.json'),'utf8'),configuration);
});
test('native run bridge does not accept a failed custom C++ task',async t=>{
 const f=await fixture();t.after(()=>rm(f.base,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');await mkdir(join(f.root,'.vscode'));
 await writeFile(join(f.root,'.vscode/tasks.json'),JSON.stringify({version:'2.0.0',tasks:[]}));const task=new Task({type:'process'},f.folder,'User task','Workspace',new ProcessExecution('/usr/bin/false',[],{cwd:f.root}),[]);
 f.vscode.tasks.fetchTasks=async()=>[task];f.vscode.window.showQuickPick=async items=>items[0];const uri=runtimeRequire('vscode-uri').URI.file(f.path);f.document.uri=uri;
 const {CommandRegistry}=runtimeRequire('@theia/core/lib/common/command'),registry=new CommandRegistry({getContributions:()=>[]});registry.registerCommand({id:'ynx.cpp.runActive'},{execute:(...args)=>f.commands.get('ynx.cpp.runActive')(...args)});
 const {DebugSelectionContribution}=require('../../../runtime/ynx-workbench/lib/debug-selection'),{NativeWorkbenchCommands}=require('../../../runtime/ynx-workbench/lib/native-workbench-commands');new DebugSelectionContribution(registry,{currentEditor:{editor:{uri,document:{languageId:'cpp'}}}},{}).registerCommands(registry);
 const target={chrome:{webview:{}}},native=new NativeWorkbenchCommands(registry,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});await native.onStart();
 try{const result=await target.__ynxWindowsWorkbenchCommand('workbench.action.debug.run',randomUUID());assert.equal(result.accepted,false);assert.ok(f.errors.some(message=>/exited with code 1/i.test(message)));}finally{native.onStop();}
});

for(const notification of ['shown','throws','rejects'])test(`custom C++ debug keeps its launch when console notification ${notification}`,async t=>{
 const f=await fixture();t.after(()=>rm(f.base,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');await mkdir(join(f.root,'.vscode'));await mkdir(join(f.root,'.theia'));
 await writeFile(join(f.root,'.vscode/tasks.json'),JSON.stringify({version:'2.0.0',tasks:[]}));const custom={type:'lldb-dap',name:'Custom',request:'launch',program:'${workspaceFolder}/program',console:'internalConsole'};
 const bytes=JSON.stringify({version:'0.2.0',configurations:[custom]});await writeFile(join(f.root,'.theia/launch.json'),bytes);const notices=[];let launched;
 f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};f.vscode.workspace.getConfiguration=section=>({get:()=>section==='lldb-dap'?'/Library/Developer/CommandLineTools/usr/bin/lldb-dap':[custom]});
 f.vscode.window.showQuickPick=async items=>items[0];f.vscode.window.showInformationMessage=message=>{notices.push(message);if(notification==='throws')throw Error('notification unavailable');if(notification==='rejects')return Promise.reject(Error('notification unavailable'));};
 f.vscode.debug.startDebugging=async(_folder,configuration)=>{launched=configuration;return true;};
 assert.equal(await f.commands.get('ynx.cpp.debugActive')(),true);await new Promise(resolve=>setImmediate(resolve));assert.equal(launched?.name,'Custom');assert.equal(notices.length,1);assert.match(notices[0],/Debug Console/);assert.doesNotMatch(notices[0],/use Run C\/C\+\+ File/i);assert.equal(await readFile(join(f.root,'.theia/launch.json'),'utf8'),bytes);
});

test('owned LLDB launch failures are shown without blocking or attributing unrelated same-project sessions',async()=>{
 const f=await fixture();await writeFile(f.path,'int main(){}');let factory,tracker,stoppingTracker;
 f.vscode.debug.registerDebugAdapterTrackerFactory=(type,value)=>{assert.equal(type,'lldb-dap');factory=value;return{dispose(){}};};
 registerCppRun(f.vscode,{subscriptions:[]},f.env);
 f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
 f.vscode.window.showInformationMessage=()=>new Promise(()=>{});
 f.vscode.window.showErrorMessage=message=>{f.errors.push(message);return new Promise(()=>{});};
 f.vscode.debug.startDebugging=async(folder,configuration)=>{
  assert.equal(configuration.console,'internalConsole');
  assert.equal(factory.createDebugAdapterTracker({workspaceFolder:folder,configuration:{...configuration,__ynxCppRunId:'foreign'}}),undefined);
  tracker=factory.createDebugAdapterTracker({id:'owned-launch',workspaceFolder:folder,configuration:structuredClone(configuration)});assert.ok(tracker);
  stoppingTracker=factory.createDebugAdapterTracker({id:'owned-launch',workspaceFolder:folder,configuration:structuredClone(configuration)});return true;
 };
 await f.commands.get('ynx.cpp.debugActive')();assert.ok(tracker);
 tracker.onWillReceiveMessage({type:'request',command:'launch',seq:1});
 tracker.onDidSendMessage({type:'response',command:'launch',request_seq:1,success:false,body:{error:{format:'native launch failure reason'}}});
 tracker.onError(Error('follow-up connection close'));
 assert.equal(f.errors.length,1);assert.match(f.errors[0],/native launch failure reason/);
 stoppingTracker.onWillStopSession();stoppingTracker.onError(Error('normal disconnect'));assert.equal(f.errors.length,1);
});

test('a mixed JS project can run and debug new C++ twice without replacing its existing launch configuration',async()=>{
 const f=await fixture();await writeFile(f.path,'#include <iostream>\nint main(){std::cout << "MIXED CPP 42";}');await mkdir(join(f.root,'.theia'));
 const launchPath=join(f.root,'.theia/launch.json'),bytes='// Existing JavaScript project\n{"version":"0.2.0","configurations":[{"type":"node","request":"launch","name":"Launch Program","program":"${workspaceFolder}/hello.js"}]}';await writeFile(launchPath,bytes);
 const terminated=emitter();f.vscode.debug.onDidTerminateDebugSession=terminated.event;registerCppRun(f.vscode,{subscriptions:[]},f.env);
 f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=section=>({get:(_key,fallback)=>section==='lldb-dap'?'/Library/Developer/CommandLineTools/usr/bin/lldb-dap':fallback});
 f.vscode.Uri={file:path=>({fsPath:path})};f.vscode.workspace.openTextDocument=async()=>({});f.vscode.window.showTextDocument=async()=>{};
 let launches=0,emptyPickers=0,compilerChoices=0,ownedConfiguration;
 f.vscode.window.showQuickPick=async(items,options)=>{if(!items.length)emptyPickers++;if(options.title==='Select C/C++ compiler')compilerChoices++;return items[0];};
 f.vscode.tasks.fetchTasks=async()=>{throw Error('unobserved task cache must not gate generated build');};
 f.vscode.debug.startDebugging=async(folder,configuration)=>{ownedConfiguration=configuration;launches++;assert.equal(configuration.type,'lldb-dap');assert.ok(configuration.program.startsWith(f.env.TMPDIR+'/cpp-'));assert.equal(configuration.cwd,f.root);assert.equal(configuration.preLaunchTask,undefined);assert.ok((await readFile(configuration.program)).length>0);return true;};
 for(let i=0;i<2;i++) {
  f.vscode.window.activeTextEditor={document:f.document};await f.commands.get('ynx.cpp.runActive')();
  f.vscode.window.activeTextEditor={document:f.document};await f.commands.get('ynx.cpp.debugActive')();terminated.fire({workspaceFolder:f.folder,id:'mixed',configuration:ownedConfiguration});
 }
 assert.deepEqual(f.errors,[]);assert.equal(emptyPickers,0);assert.equal(launches,2);assert.equal(compilerChoices,1);assert.equal(f.output.filter(text=>text==='MIXED CPP 42').length,2);
 assert.equal(await readFile(launchPath,'utf8'),bytes);await assert.rejects(readFile(join(f.root,'.vscode/launch.json')),{code:'ENOENT'});
});
test('F5 generated C++ target rejects a Python editor before build and offers its real debugger without waiting for notification dismissal',async()=>{
 const f=await fixture(),tool=await installedCompiler({sysroot:'/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',language:'cpp'});
 const tasks=await createBuildTasks(f.root,tool),launch=await createLaunchConfiguration(f.root,tasks.path,'cpp');
 const originalTasks=await readFile(tasks.path),originalLaunch=await readFile(launch.path);let provider,choose;const executed=[];
 f.vscode.debug.registerDebugConfigurationProvider=(type,value)=>{assert.equal(type,'lldb-dap');provider=value;return{dispose(){}};};
 f.vscode.window.showErrorMessage=(_message,...actions)=>{assert.ok(actions.includes('Debug Python File'));return new Promise(resolve=>choose=resolve);};
 f.vscode.commands.executeCommand=async name=>{assert.equal(f.vscode.window.activeTextEditor.document,f.document);executed.push(name);};
 const revealed=[];f.vscode.window.showTextDocument=async(uri,options)=>{assert.equal(uri,f.document.uri);assert.equal(options.preserveFocus,false);revealed.push(uri);const editor={document:f.document};f.vscode.window.activeTextEditor=editor;return editor;};
 registerCppRun(f.vscode,{subscriptions:[]},f.env);
 f.document.languageId='python';f.document.uri.fsPath=join(f.root,'hello.py');await writeFile(f.document.uri.fsPath,'print(42)');await writeFile(join(f.root,'hello'),'KEEP PREVIOUS OUTPUT');
 // Exercise retained Theia's exact F5 noDebug=false injection and resolver
 // chain (without loading its unrelated DOM-rendering dependencies in Node).
 const frontend=await readFile(runtimeRequire.resolve('@theia/debug/lib/browser/debug-frontend-application-contribution'),'utf8');
 const service=await readFile(runtimeRequire.resolve('@theia/plugin-ext/lib/main/browser/debug/plugin-debug-service'),'utf8');
 const method=(text,begin,end)=>vm.runInNewContext('({' + text.slice(text.indexOf(begin),text.indexOf(end,text.indexOf(begin))) + '})');
 const start=method(frontend,'    async start(noDebug, debugSessionOptions) {','    async runTo(').start;
 const chain=method(service,'    async resolveDebugConfigurationByResolversChain(config, workspaceFolderUri, resolvers) {','    registerDebugger(').resolveDebugConfigurationByResolversChain;
 let incoming,result;
 await start.call({configurations:{current:{configuration:launch.configuration}},manager:{start:async options=>{incoming=options.configuration;result=await chain.call({logger:{error:e=>{throw e}}},incoming,f.folder,[(folder,config)=>provider.resolveDebugConfiguration(folder,{...config,__sessionId:'framework',debugAdapterExecutable:'/official/lldb-dap'})]);}}},false);
 assert.equal(incoming.noDebug,false);assert.equal(result,undefined);
 const managerSource=await readFile(runtimeRequire.resolve('@theia/debug/lib/browser/debug-session-manager'),'utf8');
 const managerStart=vm.runInNewContext('({' + managerSource.slice(managerSource.indexOf('    async startConfiguration(options) {'),managerSource.indexOf('    async startCompound(options) {')) + '})', {core_1:{nls:{localizeByDefault:value=>value}}}).startConfiguration;
 let opened=0;
 const manager={workspaceTrustService:{requestWorkspaceTrust:async()=>true},progressService:{withProgress:(_title,_area,fn)=>fn()},saveAll:async()=>true,fireWillStartDebugSession:async()=>{},resolveConfiguration:async()=>result,debugConfigurationManager:{openConfiguration:()=>opened++}};
 await managerStart.call(manager,{configuration:incoming});assert.equal(opened,0);
 // Prove this executes the retained manager's null/open behavior as well.
 await managerStart.call({...manager,resolveConfiguration:async()=>null},{configuration:incoming});assert.equal(opened,1);
 assert.equal(await readFile(join(f.root,'hello'),'utf8'),'KEEP PREVIOUS OUTPUT');assert.equal(executed.length,0);
 f.vscode.window.activeTextEditor={document:{languageId:'jsonc',uri:{fsPath:launch.path}}};
 choose('Debug Python File');await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(executed,['debugpy.debugInTerminal']);assert.equal(revealed.length,1);
 // A later user action must not start work after trust/workspace changes.
 await provider.resolveDebugConfiguration(f.folder,launch.configuration);f.vscode.workspace.isTrusted=false;choose('Debug Python File');await new Promise(resolve=>setImmediate(resolve));assert.equal(executed.length,1);assert.equal(revealed.length,1);f.vscode.workspace.isTrusted=true;
 assert.deepEqual(await readFile(tasks.path),originalTasks);assert.deepEqual(await readFile(launch.path),originalLaunch);
 f.document.languageId='cpp';assert.equal(await provider.resolveDebugConfiguration(f.folder,launch.configuration),launch.configuration);
 const custom={...launch.configuration,program:'/explicit/project/target'};f.document.languageId='python';assert.equal(await provider.resolveDebugConfiguration(f.folder,custom),custom);
 const config=JSON.parse(originalTasks);config.tasks[0].args[config.tasks[0].args.indexOf('${file}')]='main.cpp';await writeFile(tasks.path,JSON.stringify(config));assert.equal(await provider.resolveDebugConfiguration(f.folder,launch.configuration),launch.configuration);
});

test('clean extension mirror still crosses actual document save RPC before compiling current visible source',async t=>{
 const f=await fixture();t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'#include <iostream>\nint main(){std::cout<<"STALE_DISK";}');
 const {DocumentDataExt}=runtimeRequire('@theia/plugin-ext/lib/plugin/document-data');
 let enter,release,saves=0,executions=0;const reached=new Promise(ok=>enter=ok),gate=new Promise(ok=>release=ok);
 f.document.save=()=>DocumentDataExt.prototype.save.call({disposed:false,uri:f.document.uri,proxy:{$trySaveDocument:async()=>{saves++;enter();await gate;await writeFile(f.path,'#include <iostream>\nint main(){std::cout<<"CURRENT_EDITOR";}');return true;}}});
 const execute=f.vscode.tasks.executeTask;f.vscode.tasks.executeTask=task=>{executions++;return execute(task)};
 const running=f.commands.get('ynx.cpp.runActive')();
 // No timing sleep: the first observable boundary must be the save RPC.
 await Promise.race([reached,running.then(()=>{throw Error('Run skipped current editor save RPC')})]);
 assert.equal(executions,0);assert.equal(f.document.isDirty,false);release();await running;
 assert.equal(saves,1);assert.deepEqual(f.errors,[]);assert.ok(f.output.includes('CURRENT_EDITOR'));assert.ok(!f.output.includes('STALE_DISK'));
});
test('C++ run failure is returned without waiting for its error notification to close',async t=>{
 const f=await fixture();t.after(()=>rm(f.root,{recursive:true,force:true}));f.vscode.window.activeTextEditor=undefined;let notice,shown;const visible=new Promise(resolve=>shown=resolve);
 f.vscode.window.showErrorMessage=message=>{notice=message;shown();return new Promise(()=>{});};
 const running=f.commands.get('ynx.cpp.runActive')();await visible;
 const result=await Promise.race([running,new Promise(resolve=>setImmediate(()=>resolve('pending')))]);
 assert.equal(result,false);assert.ok(notice);
});
test('C++ run failure remains unsuccessful when the error notification fails',async t=>{
 for(const mode of ['throw','reject']){
  const f=await fixture();t.after(()=>rm(f.root,{recursive:true,force:true}));f.vscode.window.activeTextEditor=undefined;
  f.vscode.window.showErrorMessage=()=>{if(mode==='throw')throw Error('notification unavailable');return Promise.reject(Error('notification unavailable'));};
  assert.equal(await f.commands.get('ynx.cpp.runActive')(),false);
 }
});
test('an edit during the save RPC blocks compilation until that version is saved',async t=>{
 const f=await fixture();t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');let executions=0;
 f.document.save=async()=>{f.document.version++;return true;};f.vscode.tasks.executeTask=async()=>{executions++;throw Error('Unexpected compile');};
 await f.commands.get('ynx.cpp.runActive')();assert.equal(executions,0);assert.match(f.errors[0],/Save the source file/);
});
test('save cancellation or failure never compiles an old file even when extension mirror says clean',async t=>{
 for(const kind of ['cancel','failure']){const f=await fixture();t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');let executions=0;f.document.save=async()=>{if(kind==='failure')throw Error('Save permission failure');return false};f.vscode.tasks.executeTask=async()=>{executions++;throw Error('Unexpected compile')};await f.commands.get('ynx.cpp.runActive')();assert.equal(executions,0);assert.equal(f.errors.length,1);}
});

test('unanswered owned LLDB launch stops exactly that session and late completion cannot revive or overwrite a retry', {timeout:10000}, async t => {
 const f=await fixture();await writeFile(f.path,'int main(){}');const terminated=emitter();let factory,tracker,session,resolveLate,reached;
 f.vscode.debug.onDidTerminateDebugSession=terminated.event;
 f.vscode.debug.registerDebugAdapterTrackerFactory=(_type,value)=>{factory=value;return{dispose(){}};};
 const state=registerCppRun(f.vscode,{subscriptions:[]},f.env);
 f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=section=>({get:()=>section==='lldb-dap'?'/Library/Developer/CommandLineTools/usr/bin/lldb-dap':JSON.parse(require('node:fs').readFileSync(join(f.root,'.vscode/launch.json'),'utf8')).configurations});
 const ready=new Promise(resolve=>{reached=resolve;});let launches=0;const stops=[];
 f.vscode.debug.stopDebugging=async value=>{stops.push(value);};
 f.vscode.debug.startDebugging=(folder,configuration)=>{
  launches++;session={id:'owned-'+launches,workspaceFolder:folder,configuration};
  if(launches===1)t.mock.timers.enable({apis:['setTimeout']});
  assert.equal(factory.createDebugAdapterTracker({...session,id:undefined}),undefined);assert.equal(factory.createDebugAdapterTracker({...session,configuration:{...configuration,__ynxCppRunId:'foreign'}}),undefined);
  tracker=factory.createDebugAdapterTracker(session);tracker.onWillReceiveMessage({type:'request',command:'launch',seq:launches});
  if(launches===1){reached();return new Promise(resolve=>{resolveLate=resolve;});}
  tracker.onDidSendMessage({type:'response',command:'launch',request_seq:launches,success:true});return Promise.resolve(true);
 };
 const pending=f.commands.get('ynx.cpp.debugActive')();await ready;const first=session;
 // An unrelated response cannot disarm the owned request deadline.
 tracker.onDidSendMessage({type:'response',command:'launch',request_seq:999,success:true});
 tracker.onDidSendMessage({type:'response',command:'launch',request_seq:999,success:false,message:'unrelated failure'});
 tracker.onDidSendMessage({type:'response',command:'attach',request_seq:1,success:false,message:'wrong command'});
 assert.deepEqual(f.errors,[],'an unrelated response cannot be attributed to this launch');
 t.mock.timers.tick(30000);await pending;await Promise.resolve();
 assert.deepEqual(stops,[first]);assert.match(f.errors[0],/startup timed out/);assert.equal(state.active.size,1,'retain ownership until actual termination');
 tracker.onDidSendMessage({type:'response',command:'launch',request_seq:1,success:true});assert.equal(stops.length,1);
 terminated.fire(first);assert.equal(state.active.size,0);
 f.vscode.window.activeTextEditor={document:f.document};await f.commands.get('ynx.cpp.debugActive')();
 assert.equal(state.active.size,1,JSON.stringify({errors:f.errors,output:f.output}));assert.equal(state.active.get(f.root).sessionId,'owned-2');resolveLate(true);await Promise.resolve();await Promise.resolve();
 assert.equal(state.active.get(f.root).sessionId,'owned-2');terminated.fire(first);assert.equal(state.active.size,1);
 t.mock.timers.tick(60000);assert.equal(stops.length,1,'successful retry cleared its deadline');terminated.fire(session);
});

test('adapter failure during pending C++ startup settles the request and preserves ownership until termination', async t => {
 for(const event of ['error','response']) await t.test(event,async()=>{
 const f=await fixture();await writeFile(f.path,'int main(){}');const terminated=emitter();let factory,tracker,session,reached;
 f.vscode.debug.onDidTerminateDebugSession=terminated.event;
 f.vscode.debug.registerDebugAdapterTrackerFactory=(_type,value)=>{factory=value;return{dispose(){}};};
 const state=registerCppRun(f.vscode,{subscriptions:[]},f.env);f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
 const ready=new Promise(resolve=>{reached=resolve;});const stops=[];f.vscode.debug.stopDebugging=async value=>{stops.push(value);};
 f.vscode.debug.startDebugging=(folder,configuration)=>{session={id:'failed-start',workspaceFolder:folder,configuration};tracker=factory.createDebugAdapterTracker(session);tracker.onWillReceiveMessage({type:'request',command:'launch',seq:1});reached();return new Promise(()=>{});};
 const pending=f.commands.get('ynx.cpp.debugActive')();await ready;
 if(event==='error')tracker.onError(Error('adapter connection failed'));else tracker.onDidSendMessage({type:'response',command:'launch',request_seq:1,success:false,message:'launch refused'});
 const settled=await Promise.race([pending.then(()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))]);
 assert.equal(settled,true,'adapter failure must not leave startup pending');assert.deepEqual(stops,[session]);
 assert.equal(state.active.size,1,'retain the original owner until termination is observed');terminated.fire(session);assert.equal(state.active.size,0);
 });
});

test('a failed adapter notification cannot prevent stopping its original pending debug session', async t => {
 for (const event of ['error', 'response']) for (const notification of ['throws', 'rejects']) await t.test(`${event} ${notification}`, async () => {
  const f=await fixture(); t.after(()=>rm(f.base,{recursive:true,force:true})); await writeFile(f.path,'int main(){}'); await mkdir(join(f.root,'.vscode')); await mkdir(join(f.root,'.theia'));
  await writeFile(join(f.root,'.vscode/tasks.json'),JSON.stringify({version:'2.0.0',tasks:[]})); const custom={type:'lldb-dap',name:'Custom',request:'launch',program:'${workspaceFolder}/program',console:'internalConsole'};
  await writeFile(join(f.root,'.theia/launch.json'),JSON.stringify({version:'0.2.0',configurations:[custom]})); const terminated=emitter(); let factory,tracker,session,reached;
  f.vscode.window.showQuickPick=async items=>items[0]; f.vscode.debug.onDidTerminateDebugSession=terminated.event;
  f.vscode.debug.registerDebugAdapterTrackerFactory=(_type,value)=>{factory=value;return{dispose(){}};};
  const state=registerCppRun(f.vscode,{subscriptions:[]},f.env); f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
  f.vscode.workspace.getConfiguration=section=>({get:()=>section==='lldb-dap'?'/Library/Developer/CommandLineTools/usr/bin/lldb-dap':[custom]});
  const ready=new Promise(resolve=>{reached=resolve;}),stops=[]; f.vscode.debug.stopDebugging=async value=>{stops.push(value);};
  f.vscode.debug.startDebugging=(folder,configuration)=>{session={id:'notification-failed',workspaceFolder:folder,configuration};tracker=factory.createDebugAdapterTracker(session);tracker.onWillReceiveMessage({type:'request',command:'launch',seq:1});reached();return new Promise(()=>{});};
  const pending=f.commands.get('ynx.cpp.debugActive')(); assert.equal(await Promise.race([ready.then(()=>true),pending.then(()=>false)]),true,JSON.stringify(f.errors));
  const notify=f.vscode.window.showErrorMessage; let calls=0; f.vscode.window.showErrorMessage=message=>{if (++calls===1) { if (notification==='throws') throw Error('notification unavailable'); return Promise.reject(Error('notification unavailable')); } return notify(message);};
  if(event==='error') tracker.onError(Error('adapter disconnected')); else tracker.onDidSendMessage({type:'response',command:'launch',request_seq:1,success:false,message:'launch refused'});
  assert.equal(await Promise.race([pending.then(()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))]),true);
  assert.deepEqual(stops,[session]); assert.equal(state.active.size,1); terminated.fire(session); assert.equal(state.active.size,0);
 });
});

test('a successful adapter response cannot leave the original startup pending forever', async t => {
 const f=await fixture();await writeFile(f.path,'int main(){}');const terminated=emitter();let factory,tracker,session,reached;
 f.vscode.debug.onDidTerminateDebugSession=terminated.event;f.vscode.debug.registerDebugAdapterTrackerFactory=(_type,value)=>{factory=value;return{dispose(){}};};
 const state=registerCppRun(f.vscode,{subscriptions:[]},f.env);f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
 const ready=new Promise(resolve=>{reached=resolve;});const stops=[];f.vscode.debug.stopDebugging=async value=>{stops.push(value);};
 f.vscode.debug.startDebugging=(folder,configuration)=>{t.mock.timers.enable({apis:['setTimeout']});session={id:'pending-after-response',workspaceFolder:folder,configuration};tracker=factory.createDebugAdapterTracker(session);tracker.onWillReceiveMessage({type:'request',command:'launch',seq:1});reached();return new Promise(()=>{});};
 const pending=f.commands.get('ynx.cpp.debugActive')();await ready;tracker.onDidSendMessage({type:'response',command:'launch',request_seq:1,success:true});
 t.mock.timers.tick(30000);const settled=await Promise.race([pending.then(()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))]);
 assert.equal(settled,true);assert.deepEqual(stops,[session]);assert.equal(state.active.size,1);terminated.fire(session);assert.equal(state.active.size,0);
});

test('a returned startup call still times out when the adapter never answers', async t => {
 const f=await fixture();await writeFile(f.path,'int main(){}');const terminated=emitter();let factory,session;
 f.vscode.debug.onDidTerminateDebugSession=terminated.event;f.vscode.debug.registerDebugAdapterTrackerFactory=(_type,value)=>{factory=value;return{dispose(){}};};
 const state=registerCppRun(f.vscode,{subscriptions:[]},f.env);f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
 const stops=[];f.vscode.debug.stopDebugging=async value=>{stops.push(value);};
 f.vscode.debug.startDebugging=(folder,configuration)=>{t.mock.timers.enable({apis:['setTimeout']});session={id:'returned-before-response',workspaceFolder:folder,configuration};const tracker=factory.createDebugAdapterTracker(session);tracker.onWillReceiveMessage({type:'request',command:'launch',seq:1});return Promise.resolve(true);};
 await f.commands.get('ynx.cpp.debugActive')();t.mock.timers.tick(30000);await Promise.resolve();
 assert.deepEqual(stops,[session]);assert.equal(state.active.size,1);terminated.fire(session);assert.equal(state.active.size,0);
});

test('adapter stop, exit or termination settles pending C++ startup with original ownership', async t => {
 for(const event of ['onWillStopSession','onExit','termination']) await t.test(event,async()=>{
  const f=await fixture();await writeFile(f.path,'int main(){}');const terminated=emitter();let factory,tracker,session,reached;
  f.vscode.debug.onDidTerminateDebugSession=terminated.event;f.vscode.debug.registerDebugAdapterTrackerFactory=(_type,value)=>{factory=value;return{dispose(){}};};
  const state=registerCppRun(f.vscode,{subscriptions:[]},f.env);f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
  f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
  const ready=new Promise(resolve=>{reached=resolve;});let stops=0;f.vscode.debug.stopDebugging=async()=>{stops++;};
  f.vscode.debug.startDebugging=(folder,configuration)=>{session={id:'stopped-start',workspaceFolder:folder,configuration};tracker=factory.createDebugAdapterTracker(session);tracker.onWillReceiveMessage({type:'request',command:'launch',seq:1});reached();return new Promise(()=>{});};
  const pending=f.commands.get('ynx.cpp.debugActive')();await ready;if(event==='termination')terminated.fire(session);else tracker[event]();
  assert.equal(await Promise.race([pending.then(()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))]),true);
  assert.equal(stops,0);if(event!=='termination'){assert.equal(state.active.size,1);terminated.fire(session);}assert.equal(state.active.size,0);
 });
});

test('owned LLDB deadline is cancelled on success, stop or exit; stop rejection keeps the owned operation blocked', async t => {
 const f=await fixture();await writeFile(f.path,'int main(){}');let factory,reached,tracker,session,mode='success';
 f.vscode.debug.registerDebugAdapterTrackerFactory=(_type,value)=>{factory=value;return{dispose(){}};};
 const terminated=emitter();f.vscode.debug.onDidTerminateDebugSession=terminated.event;
 const state=registerCppRun(f.vscode,{subscriptions:[]},f.env);f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=section=>({get:()=>section==='lldb-dap'?'/Library/Developer/CommandLineTools/usr/bin/lldb-dap':JSON.parse(require('node:fs').readFileSync(join(f.root,'.vscode/launch.json'),'utf8')).configurations});
 let enabled=false,stops=0;
 f.vscode.debug.stopDebugging=async()=>{stops++;throw Error('owned stop failed');};
 f.vscode.debug.startDebugging=(folder,configuration)=>{
  if(!enabled){t.mock.timers.enable({apis:['setTimeout']});enabled=true;}
  session={id:'session-'+mode,workspaceFolder:folder,configuration};tracker=factory.createDebugAdapterTracker(session);
  tracker.onWillReceiveMessage({type:'request',command:'attach',seq:2});
  if(mode==='success')tracker.onDidSendMessage({type:'response',command:'attach',request_seq:2,success:true});
  else if(mode==='stop')tracker.onWillStopSession();else if(mode==='exit')tracker.onExit();
  if(mode==='failure'){reached();return new Promise(()=>{});}return Promise.resolve(true);
 };
 for(mode of ['success','stop','exit']){f.vscode.window.activeTextEditor={document:f.document};await f.commands.get('ynx.cpp.debugActive')();t.mock.timers.tick(60000);assert.equal(stops,0);terminated.fire(session);}
 mode='failure';const ready=new Promise(resolve=>{reached=resolve;});f.vscode.window.activeTextEditor={document:f.document};const pending=f.commands.get('ynx.cpp.debugActive')();await ready;t.mock.timers.tick(30000);assert.equal(await pending,false);await Promise.resolve();await Promise.resolve();
 assert.equal(stops,1);assert.equal(state.active.size,1);assert.ok(f.errors.some(text=>/could not be stopped/.test(text)));
 f.vscode.window.activeTextEditor={document:f.document};await f.commands.get('ynx.cpp.debugActive')();assert.ok(f.output.some(text=>/already running/.test(text)));
 terminated.fire(session);assert.equal(state.active.size,0);
});

test('foreign same-project termination during C++ startup cannot release its owner or bind a foreign active session', async () => {
 const f=await fixture();await writeFile(f.path,'int main(){return 0;}');
 const terminated=emitter();f.vscode.debug.onDidTerminateDebugSession=terminated.event;
 const state=registerCppRun(f.vscode,{subscriptions:[]},f.env);
 f.vscode.extensions={getExtension:()=>({activate:async()=>{}})};
 f.vscode.workspace.getConfiguration=()=>({get:()=>'/Library/Developer/CommandLineTools/usr/bin/lldb-dap'});
 let current;
 f.vscode.debug.startDebugging=async(folder,configuration)=>{
  current={workspaceFolder:folder,id:'owned-new',configuration};
  const owner=state.active.get(f.root);assert.ok(owner);
  const foreign={workspaceFolder:folder,id:'foreign-old',configuration:{__ynxCppRunId:'unrelated'}};
  terminated.fire(foreign);
  assert.equal(state.active.get(f.root),owner,'an unrelated termination must not release startup ownership');
  f.vscode.debug.activeDebugSession=foreign;return true;
 };
 await f.commands.get('ynx.cpp.debugActive')();
 assert.deepEqual(f.errors,[]);
 assert.equal(state.active.get(f.root)?.sessionId,undefined,'start completion must not adopt a foreign activity selection');
 terminated.fire({...current,configuration:{__ynxCppRunId:'foreign'}});assert.equal(state.active.size,1);
 terminated.fire({...current,id:undefined});assert.equal(state.active.size,1);
 terminated.fire(current);assert.equal(state.active.size,0,'the actual owned termination releases startup ownership');
});
test('C++ task launch rejection after observed start preserves the original task until its end',async()=>{
 const started=emitter(),end=emitter(),ended=emitter(),cancel=emitter();let execution,terminations=0;const failure=Error('original launch reply failed');
 const token={isCancellationRequested:false,onCancellationRequested:cancel.event};
 const vscode={Task,tasks:{onDidStartTask:started.event,onDidEndTaskProcess:end.event,onDidEndTask:ended.event,async executeTask(task){execution={task,terminate(){terminations++;}};started.fire({execution});throw failure;}}};
 const task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);let settled=false;
 const pending=executeAndWait(vscode,task,token).then(()=>({ok:true}),error=>({error})).then(value=>{settled=true;return value;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);assert.equal(terminations,0);assert.equal(ended.count(),1);
 ended.fire({execution:{task:execution.task}});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 token.isCancellationRequested=true;cancel.fire();assert.equal(terminations,1);
 ended.fire({execution});const outcome=await pending;assert.equal(outcome.error,failure);assert.equal(ended.count(),0);assert.equal(started.count(),0);
});
test('C++ rejected task reply retains falsy first cause after observed task ends',async()=>{
 const started=emitter(),end=emitter(),ended=emitter(),cancel=emitter();let execution;const token={isCancellationRequested:false,onCancellationRequested:cancel.event};
 const vscode={Task,tasks:{onDidStartTask:started.event,onDidEndTaskProcess:end.event,onDidEndTask:ended.event,async executeTask(task){execution={task,terminate(){assert.fail('no implicit cancellation');}};started.fire({execution});throw undefined;}}};
 const task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeAndWait(vscode,task,token).then(()=>({ok:true}),error=>({error}));await new Promise(resolve=>setImmediate(resolve));ended.fire({execution});const result=await pending;assert.equal(Object.hasOwn(result,'error'),true);assert.equal(result.error,undefined);
});
test('C++ cancellation before a late start terminates only the observed task once and waits for its end',async()=>{
 const started=emitter(),end=emitter(),ended=emitter(),cancel=emitter();let reply,execution,terminations=0,settled=false;
 const token={isCancellationRequested:false,onCancellationRequested:cancel.event};
 const vscode={Task,tasks:{onDidStartTask:started.event,onDidEndTaskProcess:end.event,onDidEndTask:ended.event,executeTask(task){execution={task,terminate(){terminations++;}};return new Promise((_resolve,reject)=>reply=reject);}}};
 const task=new Task({type:'process'},2,'build','Workspace',new ProcessExecution('/usr/bin/true'),[]),failure=Error('late original failure');
 const pending=executeAndWait(vscode,task,token).then(()=>({ok:true}),error=>({error})).then(value=>(settled=true,value));
 token.isCancellationRequested=true;cancel.fire();assert.equal(terminations,0);started.fire({execution});assert.equal(terminations,1);cancel.fire();assert.equal(terminations,1);
 reply(failure);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);ended.fire({execution});const result=await pending;assert.equal(result.error,failure);
});
test('C++ duplicate run is refused before a second save can modify the active build source',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-owner-'));t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');
 let entered,release,saves=0;const waiting=new Promise(resolve=>release=resolve),saving=new Promise(resolve=>entered=resolve);
 f.document.save=async()=>{saves++;if(saves===1){entered();return waiting;}return false;};
 const first=f.commands.get('ynx.cpp.runActive')();await saving;assert.equal(await f.commands.get('ynx.cpp.runActive')(),false);assert.equal(saves,1);assert.ok(f.output.some(text=>/already|running/i.test(text)));
 await f.commands.get('ynx.cpp.configureBuildTasks')();assert.equal(saves,1);
 release(false);await first;
});
test('C++ configuration owns the project before saving and refuses concurrent run',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-config-owner-'));t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');
 let entered,release,saves=0;const waiting=new Promise(resolve=>release=resolve),saving=new Promise(resolve=>entered=resolve);
 f.document.save=async()=>{saves++;if(saves===1){entered();return waiting;}return false;};
 const first=f.commands.get('ynx.cpp.configureBuildTasks')();await saving;await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,1);assert.ok(f.output.some(text=>/already|running/i.test(text)));
 release(false);await first;
});
test('C++ normal run waits for restored-task acknowledgement and blocks on the same original task before saving',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-restored-'));t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');let saves=0;
 f.document.save=async()=>{saves++;return true;};f.vscode.tasks.taskExecutions=[{task:{definition:{__ynxExecutionRequest:randomUUID()},scope:f.folder}}];
 await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,0);assert.equal(f.errors.length,1);assert.match(f.errors[0],/previous C\/C\+\+ task/);
});
test('C++ normal run preserves restored tasks in overlapping project directories',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-overlap-'));t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');
 const child=join(f.root,'nested');await mkdir(child);let saves=0;f.document.save=async()=>{saves++;return false;};
 for(const scope of [dirname(f.root),child]){
  f.vscode.tasks.taskExecutions=[{task:{definition:{__ynxExecutionRequest:randomUUID()},scope:{uri:{scheme:'file',fsPath:scope}}}}];
  await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,0);assert.match(f.errors.at(-1),/previous C\/C\+\+ task/);
 }
 const sibling=await realpath(await mkdtemp(join(tmpdir(),'ynx-cpp-disjoint-')));t.after(()=>rm(sibling,{recursive:true,force:true}));
 f.vscode.tasks.taskExecutions=[{task:{definition:{__ynxExecutionRequest:randomUUID()},scope:{uri:{scheme:'file',fsPath:sibling}}}}];
 await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,1);
});
test('C++ run rejects a restored task scope retargeted during the restoration barrier',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-retarget-')),outside=await realpath(await mkdtemp(join(tmpdir(),'ynx-cpp-retarget-other-')));
 t.after(()=>Promise.all([rm(f.root,{recursive:true,force:true}),rm(outside,{recursive:true,force:true})]));await writeFile(f.path,'int main(){}');
 const other=join(outside,'other'),alias=join(outside,'alias');await mkdir(other);await symlink(other,alias);let barriers=0,saves=0;
 f.vscode.tasks.taskExecutions=[{task:{definition:{__ynxExecutionRequest:randomUUID()},scope:{uri:{scheme:'file',fsPath:alias}}}}];
 f.vscode.commands.executeCommand=async id=>{assert.equal(id,'ynx.workbench.awaitTaskRestoration');if(++barriers===2){await rm(alias);await symlink(f.root,alias);}return 1;};
 f.document.save=async()=>{saves++;return false;};await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,0);assert.match(f.errors.at(-1),/previous C\/C\+\+ task|task state changed/i);
});
test('C++ run holds project ownership while restoration acknowledgement is pending',async t=>{
 const f=await fixture(join(tmpdir(),'ynx-cpp-ready-'));t.after(()=>rm(f.root,{recursive:true,force:true}));await writeFile(f.path,'int main(){}');let release,entered,saves=0;
 const waiting=new Promise(resolve=>release=resolve),enteredPromise=new Promise(resolve=>entered=resolve);
 f.vscode.commands.executeCommand=async id=>{assert.equal(id,'ynx.workbench.awaitTaskRestoration');entered();await waiting;return 1;};f.document.save=async()=>{saves++;return false;};
 const first=f.commands.get('ynx.cpp.runActive')();await enteredPromise;await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,0);assert.ok(f.output.some(text=>/already|running/i.test(text)));release();await first;assert.equal(saves,1);
});
test('reopened Windows recovery command keeps the original pending input before acknowledgement',async()=>{
 const root='/private/tmp/original-cpp-project',folder={uri:{scheme:'file',fsPath:root}},request=randomUUID(),commands=new Map(),frames=[],views=[];let inputStarted,release,ended=false;
 const sent=new Promise(resolve=>{inputStarted=resolve;}),reply=new Promise(resolve=>{release=resolve;});
 const vscode={env:{language:'en'},EventEmitter:function(){return {...emitter(),dispose(){}};},workspace:{isTrusted:true,workspaceFolders:[folder]},debug:{},window:{createTerminal(options){views.push(options.pty);return{show(){options.pty.open();}};},showInformationMessage(){},showErrorMessage(){},showQuickPick:async items=>items[0]},commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return{dispose(){}};},executeCommand:async(_id,frame)=>{frames.push(frame);if(frame.op==='list')return{op:'list',active:request,unreviewed:{}};if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended,...(ended?{code:0}:{}),unknown:false,outputUnavailable:false};if(frame.op==='input'){inputStarted();return reply;}if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}}};
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/private/tmp/original-profile',YNX_LOCAL_PROJECT_ID:randomUUID(),YNX_WINDOWS_TASK_RECOVERY:'1'},platform=process.platform;
 try{Object.defineProperty(process,'platform',{value:'win32'});registerCppRun(vscode,{subscriptions:[]},env);}finally{Object.defineProperty(process,'platform',{value:platform});}
 try{await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));views[0].handleInput('original');await sent;views[0].close();ended=true;await commands.get('ynx.cpp.reconnectOriginalTask')();await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));assert.equal(views.length,2);await commands.get('ynx.cpp.acknowledgeRecoveredTask')();assert.equal(frames.filter(frame=>frame.op==='ack').length,0);release({op:'control-accepted',request});await new Promise(resolve=>setImmediate(resolve));await commands.get('ynx.cpp.acknowledgeRecoveredTask')();assert.equal(frames.filter(frame=>frame.op==='ack').length,1);assert.equal(frames.filter(frame=>frame.op==='input').length,1);}finally{release({op:'control-accepted',request});for(const view of views)view.close();}
});
