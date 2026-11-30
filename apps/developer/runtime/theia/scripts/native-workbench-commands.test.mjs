import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { CommandRegistry } = require('@theia/core/lib/common/command');
const { NativeWorkbenchCommands } = require('../../ynx-workbench/lib/native-workbench-commands');
const { DebugSelectionContribution } = require('../../ynx-workbench/lib/debug-selection');
const { readProjectContext } = require('../../ynx-workbench/lib/bounded-project-context');
const requestId = 'fbcf6585-a642-40b7-bc06-57d8f7aff876';
test('concurrent context queries reserve capacity before they time out',async()=>{
 let calls=0;const pending=[],api={getContext(){calls++;return new Promise(resolve=>pending.push(resolve));}};
 const originals=Array.from({length:16},()=>readProjectContext(api,1000));
 try {
  let limit;try{await readProjectContext(api,5);}catch(error){limit=error;}
  assert.equal(limit?.code,'PROJECT_CONTEXT_PENDING_LIMIT');assert.equal(calls,16);
  pending[0]({mode:'local',workspace:'/original'});await originals[0];await limit.whenAvailable;
  const fresh=readProjectContext(api,1000);assert.equal(calls,17);pending.at(-1)({mode:'local',workspace:'/current'});
  assert.equal((await fresh).workspace,'/current');
 } finally {for(const resolve of pending)resolve({mode:'local'});await Promise.allSettled(originals);}
});
test('timed-out context queries stay bounded and a settled original permits a fresh query',async()=>{
 let calls=0;const pending=[],api={getContext(){calls++;return new Promise(resolve=>pending.push(resolve));}};
 for(let index=0;index<16;index++)await assert.rejects(readProjectContext(api,1),/timed out/);
 await assert.rejects(readProjectContext(api,1),/unavailable|pending/i);assert.equal(calls,16);
 assert.deepEqual(await readProjectContext({getContext:async()=>({mode:'hosted'})}),{mode:'hosted'});
 pending.shift()({mode:'local',workspace:'/old'});await new Promise(resolve=>setImmediate(resolve));
 const fresh=readProjectContext(api,1000);assert.equal(calls,17);pending.at(-1)({mode:'local',workspace:'/current'});
 assert.deepEqual(await fresh,{mode:'local',workspace:'/current'});for(const resolve of pending)resolve({mode:'local',workspace:'/old'});
});
test('a late context rejection releases its slot without becoming unhandled',async()=>{
 let calls=0;const pending=[],api={getContext(){calls++;return new Promise((_resolve,reject)=>pending.push(reject));}};
 for(let index=0;index<16;index++)await assert.rejects(readProjectContext(api,1),/timed out/);
 pending.shift()(Error('late original rejection'));await new Promise(resolve=>setImmediate(resolve));
 const fresh=readProjectContext(api,1000);assert.equal(calls,17);pending.at(-1)(Error('current failure'));await assert.rejects(fresh,/current failure/);
 for(const reject of pending)reject(Error('late original rejection'));
});
test('new query wrappers share the original context owner timeout limit',async()=>{
 let calls=0;const owner={},pending=[];
 const query=()=>readProjectContext({getContext(){calls++;return new Promise(resolve=>pending.push(resolve));}},1,owner);
 for(let index=0;index<16;index++)await assert.rejects(query(),/timed out/);
 await assert.rejects(query(),/unavailable|pending/i);assert.equal(calls,16);
 pending.shift()({mode:'local'});await new Promise(resolve=>setImmediate(resolve));
 const next=query();assert.equal(calls,17);pending.at(-1)({mode:'hosted'});assert.deepEqual(await next,{mode:'hosted'});for(const resolve of pending)resolve({mode:'local'});
});
test('Windows local window receives only admitted native commands and returns their actual result',async()=>{
 const commands=new CommandRegistry({getContributions:()=>[]});let saves=0;
 commands.registerCommand({id:'core.save'},{execute:()=>{saves++;return{scheme:'file'};}});
 const target={chrome:{webview:{}}};const contribution=new NativeWorkbenchCommands(commands,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});
 await contribution.onStart();const result=await target.__ynxWindowsWorkbenchCommand('core.save',requestId);
 assert.equal(result.accepted,true);assert.equal(saves,1);
 const rejected=await target.__ynxWindowsWorkbenchCommand('arbitrary.shell',requestId);assert.equal(rejected.accepted,false);
 contribution.onStop();assert.equal(target.__ynxWindowsWorkbenchCommand,undefined);
});
test('a retained native command callback cannot dispatch after its window stops',async()=>{
 const commands=new CommandRegistry({getContributions:()=>[]});let executions=0;
 commands.registerCommand({id:'terminal:new'},{execute:()=>{executions++;}});
 const target={chrome:{webview:{}}},contribution=new NativeWorkbenchCommands(commands,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});
 await contribution.onStart();const original=target.__ynxWindowsWorkbenchCommand;contribution.onStop();
 const result=await original('terminal:new',requestId);assert.notEqual(result?.accepted,true);assert.equal(executions,0);
});
test('Windows hosted window does not expose local native commands',async()=>{
 const target={chrome:{webview:{}}},contribution=new NativeWorkbenchCommands({},target,'en',{getContext:async()=>({mode:'hosted'})});
 await contribution.onStart();assert.equal(target.__ynxWindowsWorkbenchCommand,undefined);
});
test('Windows native commands recover from a stalled project-context read without accepting the late reply',async()=>{
 const commands=new CommandRegistry({getContributions:()=>[]}),target={chrome:{webview:{}}};let calls=0,late,executions=0;
 commands.registerCommand({id:'terminal:new'},{execute:()=>{executions++;}});
 const contribution=new NativeWorkbenchCommands(commands,target,'en',{getContext(){if(++calls===1)return new Promise(resolve=>late=resolve);return Promise.resolve({mode:'local',platform:'win32'});}},{contextTimeoutMs:10});
 await contribution.onStart();assert.equal(calls,2);assert.equal((await target.__ynxWindowsWorkbenchCommand('terminal:new',requestId)).accepted,true);assert.equal(executions,1);
 late({mode:'hosted'});await new Promise(resolve=>setImmediate(resolve));assert.equal((await target.__ynxWindowsWorkbenchCommand('terminal:new','93e885f4-1679-4de7-a163-930b559a7101')).accepted,true);assert.equal(executions,2);contribution.onStop();
});
test('Windows native commands remain unavailable when both project reads fail or when startup is stopped',async()=>{
 const target={chrome:{webview:{}}};let calls=0;const failed=new NativeWorkbenchCommands({},target,'en',{getContext(){calls++;return Promise.reject(Error('offline'));}},{contextTimeoutMs:10});
 await failed.onStart();assert.equal(calls,2);assert.equal(target.__ynxWindowsWorkbenchCommand,undefined);
 failed.onStop();
 let release;const stopped=new NativeWorkbenchCommands({},target,'en',{getContext:()=>new Promise(resolve=>release=resolve)},{contextTimeoutMs:10});const pending=stopped.onStart();await new Promise(resolve=>setImmediate(resolve));stopped.onStop();release({mode:'local',platform:'win32'});await pending;assert.equal(target.__ynxWindowsWorkbenchCommand,undefined);
});
test('Windows native commands automatically recover when project context returns',async t=>{
 let calls=0;const commands=new CommandRegistry({getContributions:()=>[]}),target={chrome:{webview:{}}};let executions=0;commands.registerCommand({id:'terminal:new'},{execute:()=>executions++});
 const contribution=new NativeWorkbenchCommands(commands,target,'en',{async getContext(){if(++calls<=2)throw Error('offline');return{mode:'local',platform:'win32'};}},{contextTimeoutMs:10,retryDelayMs:10});t.after(()=>contribution.onStop());
 await contribution.onStart();for(let i=0;i<50&&!target.__ynxWindowsWorkbenchCommand;i++)await new Promise(ok=>setTimeout(ok,5));assert.equal(calls,3);assert.equal((await target.__ynxWindowsWorkbenchCommand('terminal:new',requestId)).accepted,true);assert.equal(executions,1);
});
test('stopping before native command retry prevents another context read',async t=>{
 let calls=0;const target={chrome:{webview:{}}},contribution=new NativeWorkbenchCommands({},target,'en',{async getContext(){calls++;throw Error('offline');}},{contextTimeoutMs:10,retryDelayMs:20});t.after(()=>contribution.onStop());
 await contribution.onStart();contribution.onStop();await new Promise(ok=>setTimeout(ok,60));assert.equal(calls,2);assert.equal(target.__ynxWindowsWorkbenchCommand,undefined);
});
test('native command retry does not install a local hook on hosted content',async t=>{
 let calls=0;const target={chrome:{webview:{}}},contribution=new NativeWorkbenchCommands({},target,'en',{async getContext(){if(++calls<=2)throw Error('offline');return{mode:'hosted'};}},{contextTimeoutMs:10,retryDelayMs:10});t.after(()=>contribution.onStop());
 await contribution.onStart();await new Promise(ok=>setTimeout(ok,60));assert.equal(calls,3);assert.equal(target.__ynxWindowsWorkbenchCommand,undefined);
});
test('concurrent Windows menu startup shares one original project check',async()=>{
 const target={chrome:{webview:{}}};let calls=0,release;const contribution=new NativeWorkbenchCommands({},target,'en',{getContext(){calls++;return new Promise(resolve=>release=resolve);}},{contextTimeoutMs:1000});
 const first=contribution.onStart(),second=contribution.onStart();assert.equal(first,second);assert.equal(calls,1);release({mode:'local',platform:'win32'});await first;const original=target.__ynxWindowsWorkbenchCommand;await contribution.onStart();assert.equal(target.__ynxWindowsWorkbenchCommand,original);assert.equal(calls,1);contribution.onStop();
});
function fixture() {
  const commands = new CommandRegistry({ getContributions: () => [] });
  const messages = [];
  const target = { webkit: { messageHandlers: { ynxLocalWorkbench: { postMessage: value => messages.push(value) } } } };
  const contribution = new NativeWorkbenchCommands(commands, target);
  contribution.onStart();
  assert.deepEqual(messages.shift(), { action: 'locale', locale: 'en' });
  return { commands, messages, target, contribution };
}
test('native menus execute the actual enabled CommandRegistry handler and preserve arguments boundary', async () => {
  const f = fixture(); let executions = 0;
  f.commands.registerCommand({ id: 'terminal:new' }, { execute: (...args) => { assert.deepEqual(args, []); executions++; } });
  await f.target.__ynxLocalWorkbenchCommand('terminal:new', requestId);
  assert.equal(executions, 1);
  assert.deepEqual(f.messages, [{ action: 'command-result', requestId, accepted: true }]);
  f.contribution.onStop(); assert.equal(f.target.__ynxLocalWorkbenchCommand, undefined);
});
test('disabled, absent, unknown and failed commands do not report completion or disclose exception text', async () => {
  const f = fixture(); let executions = 0;
  f.commands.registerCommand({ id: 'terminal:new' }, { isEnabled: () => false, execute: () => executions++ });
  f.commands.registerCommand({ id: 'core.save' }, { execute: () => { throw Error('/private/user-secret-path'); } });
  for (const command of ['terminal:new', 'terminal:split', 'core.save', 'arbitrary.shell']) await f.target.__ynxLocalWorkbenchCommand(command, requestId);
  assert.equal(executions, 0);
  assert.equal(f.messages.length, 4);
  for (const message of f.messages) { assert.equal(message.accepted, false); assert.ok(message.error.length <= 160); assert.ok(!message.error.includes('/private')); }
  await f.target.__ynxLocalWorkbenchCommand('terminal:new', 'invalid');
  assert.equal(f.messages.length, 4);
});
test('ordinary browser receives no native hook', () => {
  const target = {}; new NativeWorkbenchCommands({}, target).onStart();
  assert.equal(target.__ynxLocalWorkbenchCommand, undefined);
});

test('macOS Run menu uses the current-file runner unless a launch configuration was selected', async () => {
  const {commands, target, messages} = fixture();
  const editor = { uri: { scheme: 'file' }, document: { languageId: 'python' } };
  const configurations = {};
  const executions = [];
  for (const id of ['python.execInTerminal', 'debugpy.debugInTerminal', 'ynx.go.run',
    'workbench.action.debug.run', 'workbench.action.debug.start', 'select.debug.configuration']) {
    commands.registerCommand({id}, {execute: () => executions.push(id)});
  }
  new DebugSelectionContribution(commands, {currentEditor: {editor}}, configurations).registerCommands(commands);
  const native = command => target.__ynxLocalWorkbenchCommand(command, requestId);

  await native('workbench.action.debug.run');
  await native('workbench.action.debug.start');
  editor.document.languageId = 'go';
  await native('workbench.action.debug.run');
  await native('workbench.action.debug.start');
  configurations.current = {name: 'Configured project launch'};
  await native('workbench.action.debug.run');
  await native('workbench.action.debug.start');

  assert.deepEqual(executions, ['python.execInTerminal', 'debugpy.debugInTerminal', 'ynx.go.run',
    'select.debug.configuration', 'workbench.action.debug.run', 'workbench.action.debug.start']);
  assert.equal(messages.length, 6);
  assert.ok(messages.every(({accepted}) => accepted));
});
