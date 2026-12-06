import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, Module } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const {localProjectContext}=require('../../ynx-workbench/lib/local-project-context');
const URI = require('@theia/core/lib/common/uri').default;
const { Emitter } = require('@theia/core/lib/common/event');
const { CommandRegistry } = require('@theia/core/lib/common/command');
const { readProjectContext } = require('../../ynx-workbench/lib/bounded-project-context');
// Execute unchanged owned CJS with the retained installation's normal module
// search paths: the producer normally copies it into that installation.
const ownedPath = fileURLToPath(new URL('../../ynx-workbench/lib/local-workspace-context.js', import.meta.url));
const ownedModule = new Module(ownedPath); ownedModule.filename = ownedPath; ownedModule.paths = require.resolve.paths('@theia/core');
ownedModule._compile(readFileSync(ownedPath, 'utf8'), ownedPath);
const { LocalWorkspaceContext } = ownedModule.exports;
const boundPath = '/private/tmp/YNX 项目 #one';
const projectId = '11111111-2222-4333-8444-555555555555';
const bound = URI.fromComponents({ scheme: 'file', path: boundPath });
const wrong = URI.fromComponents({ scheme: 'file', path: '/private/tmp/other-project' });
const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture(t, { native = true, windows = false, autoAck = true, getContext = async () => ({ mode: 'local', workspace: boundPath }), ready = Promise.resolve(), contextTimeoutMs, pickerTimeoutMs, workspaceReadyTimeoutMs } = {}) {
  const commands = new CommandRegistry({ getContributions: () => [] }), changed = new Emitter();
  const posted = [], warnings = [], opened = [], choices = [];
  let roots = [{ resource: bound }], listeners = 0;
  const workspace = {
    ready, get roots() { return Promise.resolve(roots); },
    onWorkspaceChanged(listener) {
      listeners++; const subscription = changed.event(listener);
      let disposed = false;
      return { dispose() { if (!disposed) { disposed = true; listeners--; subscription.dispose(); } } };
    },
    async open(uri, options) { opened.push({ uri, options }); },
  };
  const webListeners=new Set(),webview={addEventListener:(_name,fn)=>webListeners.add(fn),removeEventListener:(_name,fn)=>webListeners.delete(fn),postMessage:value=>{posted.push(value);if(autoAck)queueMicrotask(()=>{for(const fn of webListeners)fn({data:{action:'folder-picker',requestId:value.slice('ynx-open-folder:'.length),status:'accepted'}});});}};
  const target = windows ? { crypto:globalThis.crypto, chrome: { webview } } : native ? { webkit: { messageHandlers: { ynxLocalWorkbench: { postMessage: value => posted.push(value) } } } } : {};
  const messages = { async warn(...args) { warnings.push(args); return choices.shift(); } };
  const contribution = new LocalWorkspaceContext(workspace, { getContext }, commands, messages, target, undefined, { contextTimeoutMs, pickerTimeoutMs, workspaceReadyTimeoutMs });
  contribution.registerCommands(commands);
  t.after(() => { contribution.onStop(); changed.dispose(); });
  return { contribution, commands, messages, posted, warnings, opened, choices, workspace, webListeners, get listeners() { return listeners; },
    change(values) { roots = values.map(resource => ({ resource })); changed.fire(roots); },
  };
}
test('canonical bound URI with spaces, Unicode and hash never warns on normal workspace events', async t => {
  const f = fixture(t); await f.contribution.onStart();
  assert.equal(f.listeners, 1); assert.equal(f.contribution.boundRoot.toString(), bound.toString());
  f.change([bound]); await settle();
  assert.deepEqual(f.warnings, []); assert.deepEqual(f.posted, []); assert.deepEqual(f.opened, []);
});
test('bound Windows project exposes only the native folder picker request',async t=>{
 const f=fixture(t,{windows:true,getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project'})});
 f.change([new URI('file:///C:/project')]);await f.contribution.onStart();assert.equal(f.commands.isEnabled('ynx.workbench.openFolder'),true);
 await f.commands.executeCommand('ynx.workbench.openFolder','C:\\other');assert.equal(f.posted.length,1);assert.match(f.posted[0],/^ynx-open-folder:[a-f0-9-]{36}$/);
 f.choices.push('Open Folder…');f.change([wrong]);await settle();assert.equal(f.posted.length,2);assert.match(f.posted[1],/^ynx-open-folder:[a-f0-9-]{36}$/);
});
test('Windows folder request waits for its own host acceptance',async t=>{
 const f=fixture(t,{windows:true,autoAck:false,getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project'})});
 f.change([new URI('file:///C:/project')]);await f.contribution.onStart();let settled=false;const pending=f.commands.executeCommand('ynx.workbench.openFolder').then(value=>(settled=true,value));await settle();assert.equal(settled,false);
 const id=f.posted[0].slice('ynx-open-folder:'.length);for(const fn of f.webListeners)fn({data:{action:'folder-picker',requestId:'wrong',status:'accepted'}});await settle();assert.equal(settled,false);
 for(const fn of f.webListeners)fn({data:{action:'folder-picker',requestId:id,status:'accepted'}});assert.deepEqual(await pending,{status:'accepted'});
});
test('Windows picker busy or missing acknowledgement is not reported as success',async t=>{
 const f=fixture(t,{windows:true,autoAck:false,pickerTimeoutMs:20,getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project'})});
 f.change([new URI('file:///C:/project')]);await f.contribution.onStart();
 const busy=f.commands.executeCommand('ynx.workbench.openFolder').then(()=>null,error=>error);
 const duplicate=f.commands.executeCommand('ynx.workbench.openFolder').then(()=>null,error=>error);
 await settle();
 assert.equal(f.posted.length,1);
 const id=f.posted[0].slice('ynx-open-folder:'.length);
 for(const fn of f.webListeners)fn({data:{action:'folder-picker',requestId:id,status:'unavailable'}});
 assert.match((await busy).message,/unavailable/);assert.match((await duplicate).message,/unavailable/);
 const unknown=await f.commands.executeCommand('ynx.workbench.openFolder').then(()=>null,error=>error);
 assert.match(unknown.message,/unconfirmed/);assert.equal(f.webListeners.size,1);
 await assert.rejects(f.commands.executeCommand('ynx.workbench.openFolder'),/unconfirmed/);assert.equal(f.posted.length,2);
 const last=f.posted[1].slice('ynx-open-folder:'.length);for(const fn of f.webListeners)fn({data:{action:'folder-picker',requestId:id,status:'accepted'}});
 await assert.rejects(f.commands.executeCommand('ynx.workbench.openFolder'),/unconfirmed/);assert.equal(f.posted.length,2);
 for(const fn of f.webListeners)fn({data:{action:'folder-picker',requestId:last,status:'unavailable'}});
 assert.equal(f.webListeners.size,0);const retry=f.commands.executeCommand('ynx.workbench.openFolder');await settle();assert.equal(f.posted.length,3);
 const retryId=f.posted[2].slice('ynx-open-folder:'.length);for(const fn of f.webListeners)fn({data:{action:'folder-picker',requestId:retryId,status:'accepted'}});assert.deepEqual(await retry,{status:'accepted'});
});
test('stopping after an unconfirmed picker removes its original response listener',async t=>{
 const f=fixture(t,{windows:true,autoAck:false,pickerTimeoutMs:10,getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project'})});
 f.change([new URI('file:///C:/project')]);await f.contribution.onStart();await assert.rejects(f.commands.executeCommand('ynx.workbench.openFolder'),/unconfirmed/);
 assert.equal(f.webListeners.size,1);f.contribution.onStop();assert.equal(f.webListeners.size,0);assert.equal(f.commands.isEnabled('ynx.workbench.openFolder'),false);assert.equal(f.posted.length,1);
});
test('a WebView send exception after dispatch retains the original picker request',async t=>{
 const f=fixture(t,{windows:true,autoAck:false,getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project'})});
 f.change([new URI('file:///C:/project')]);await f.contribution.onStart();const view=f.contribution.target.chrome.webview,post=view.postMessage;view.postMessage=value=>{post(value);throw Error('send interrupted');};
 await assert.rejects(f.commands.executeCommand('ynx.workbench.openFolder'),/unconfirmed/);assert.equal(f.posted.length,1);
 await assert.rejects(f.commands.executeCommand('ynx.workbench.openFolder'),/unconfirmed/);assert.equal(f.posted.length,1);
 const id=f.posted[0].slice('ynx-open-folder:'.length);for(const fn of f.webListeners)fn({data:{action:'folder-picker',requestId:id,status:'accepted'}});assert.equal(f.webListeners.size,0);
 view.postMessage=post;const retry=f.commands.executeCommand('ynx.workbench.openFolder');await settle();const next=f.posted[1].slice('ynx-open-folder:'.length);for(const fn of f.webListeners)fn({data:{action:'folder-picker',requestId:next,status:'unavailable'}});await assert.rejects(retry,/unavailable/);
});
test('Windows picker listener setup failure does not dispatch and can recover',async t=>{
 const f=fixture(t,{windows:true,getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project'})});
 f.change([new URI('file:///C:/project')]);await f.contribution.onStart();
 const webview=f.contribution.target.chrome.webview,add=webview.addEventListener;webview.addEventListener=()=>{throw Error('webview disconnected');};
 await assert.rejects(f.commands.executeCommand('ynx.workbench.openFolder'),/webview disconnected/);assert.equal(f.posted.length,0);
 webview.addEventListener=add;assert.deepEqual(await f.commands.executeCommand('ynx.workbench.openFolder'),{status:'accepted'});assert.equal(f.posted.length,1);
});
test('closing the workbench leaves an outstanding picker request unconfirmed',async t=>{
 const f=fixture(t,{windows:true,autoAck:false,getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project'})});
 f.change([new URI('file:///C:/project')]);await f.contribution.onStart();
 const pending=f.commands.executeCommand('ynx.workbench.openFolder').then(()=>null,error=>error);await settle();assert.equal(f.posted.length,1);
 f.contribution.onStop();assert.match((await pending).message,/unconfirmed/);assert.equal(f.webListeners.size,0);
 assert.equal(f.commands.isEnabled('ynx.workbench.openFolder'),false);
});
test('a disconnected WebView during listener cleanup does not lose the host receipt',async t=>{
 const f=fixture(t,{windows:true,getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project'})});
 f.change([new URI('file:///C:/project')]);await f.contribution.onStart();
 const webview=f.contribution.target.chrome.webview,remove=webview.removeEventListener;webview.removeEventListener=()=>{throw Error('disconnected');};
 assert.deepEqual(await f.commands.executeCommand('ynx.workbench.openFolder'),{status:'accepted'});webview.removeEventListener=remove;
 assert.deepEqual(await f.commands.executeCommand('ynx.workbench.openFolder'),{status:'accepted'});assert.equal(f.posted.length,2);
});
test('Windows browser without a bound local Windows project cannot request the picker',async t=>{
 for(const getContext of [async()=>({mode:'hosted'}),async()=>({mode:'core'}),async()=>({mode:'local',platform:'darwin',workspace:boundPath})]){
  const f=fixture(t,{windows:true,getContext});await f.contribution.onStart();assert.equal(f.commands.isEnabled('ynx.workbench.openFolder'),false);await assert.rejects(f.commands.executeCommand('ynx.workbench.openFolder'));assert.deepEqual(f.posted,[]);
 }
});
test('backend-bound Windows drive and UNC workspaces recover their exact file URI', async t => {
  for (const [workspace, workspaceUri] of [
    ['C:\\Users\\Example\\项目 #one', 'file:///C:/Users/Example/%E9%A1%B9%E7%9B%AE%20%23one'],
    ['\\\\server\\share\\项目', 'file://server/share/%E9%A1%B9%E7%9B%AE'],
  ]) {
    const root = new URI(workspaceUri);
    const f = fixture(t, { getContext: async () => ({ mode: 'local', workspace, workspaceUri }) });
    f.change([root]); await f.contribution.onStart(); await settle();
    assert.equal(f.contribution.boundRoot.toString(), root.toString()); assert.deepEqual(f.warnings, []);
    f.choices.push('Return to Open Project'); f.change([wrong]); await settle();
    assert.equal(f.opened[0].uri.toString(), root.toString());
  }
});
test('invalid backend workspace URIs do not establish a local binding', async t => {
  for (const workspaceUri of ['https://example.com/path', 'file:///safe?query=1', 'file:///safe#fragment', 12]) {
    const f = fixture(t, { getContext: async () => ({ mode: 'local', workspace: 'C:\\safe', workspaceUri }) });
    await f.contribution.onStart(); assert.equal(f.listeners, 0);
    assert.equal(f.commands.isEnabled('ynx.workbench.returnToProject'), false);
  }
});
test('wrong URL workspace roots warn and Return to Open Project uses the actual bound file URI', async t => {
  const f = fixture(t); await f.contribution.onStart(); f.choices.push('Return to Open Project');
  f.change([wrong]); await settle();
  assert.equal(f.warnings.length, 1); assert.ok(f.warnings[0].includes('Return to Open Project'));
  assert.equal(f.opened.length, 1); assert.ok(f.opened[0].uri instanceof URI);
  assert.equal(f.opened[0].uri.toString(), bound.toString()); assert.deepEqual(f.opened[0].options, { preserveWindow: true });
  assert.deepEqual(f.posted, []);
});
test('return to project refuses the same path after the original project identity changes',async t=>{
 const current={mode:'local',workspace:boundPath,projectId:'original'},f=fixture(t,{getContext:async()=>current});
 await f.contribution.onStart();current.projectId='replacement';
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/original project.*changed/i);assert.deepEqual(f.opened,[]);
});
test('repeated return to the original project shares its pending workspace open',async t=>{
 const f=fixture(t);await f.contribution.onStart();let release,opens=0;const waiting=new Promise(resolve=>release=resolve);
 f.workspace.open=async()=>{opens++;await waiting;return 'original receipt';};
 const first=f.commands.executeCommand('ynx.workbench.returnToProject');await settle();const second=f.commands.executeCommand('ynx.workbench.returnToProject');await settle();
 assert.equal(opens,1);release();assert.deepEqual(await Promise.all([first,second]),['original receipt','original receipt']);
});
for(const mode of ['rejected receipt','synchronous throw'])test(`an unconfirmed return-to-project ${mode} cannot be dispatched twice`,async t=>{
 const f=fixture(t);await f.contribution.onStart();let dispatches=0;const failure=Error('original result unavailable');
 f.workspace.open=()=>{dispatches++;if(mode==='synchronous throw')throw failure;return Promise.reject(failure);};
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),error=>error===failure);
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/not repeated/i);assert.equal(dispatches,1);assert.equal(f.contribution.returnOpenFailure,failure);
});
test('a return that changed the workspace before losing its receipt is not replayed',async t=>{
 const f=fixture(t);await f.contribution.onStart();f.change([wrong]);await settle();let opens=0;
 f.workspace.open=()=>{opens++;f.change([bound]);return Promise.reject(Error('receipt lost after workspace changed'));};
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/receipt lost/);await settle();
 assert.equal((await f.workspace.roots)[0].resource.toString(),bound.toString());await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/not repeated/i);assert.equal(opens,1);
});
test('actual Theia void open remains unconfirmed and is never dispatched twice',async t=>{
 const source=readFileSync(require.resolve('@theia/workspace/lib/browser/workspace-service'),'utf8'),method=source.match(/\n    open\(uri, options\) \{[\s\S]*?\n    \}/)?.[0];assert.ok(method);
 const actualOpen=new Function(`return class WorkspaceService {${method}\n}`)().prototype.open;const f=fixture(t);await f.contribution.onStart();let release,opens=0,finished=false;const waiting=new Promise(resolve=>release=resolve);
 f.workspace.open=actualOpen;f.workspace.doOpen=async(uri,options)=>{opens++;assert.equal(uri.toString(),bound.toString());assert.deepEqual(options,{preserveWindow:true});await waiting;finished=true;};
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/no confirmation/i);assert.equal(opens,1);
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/not repeated/i);assert.equal(opens,1);assert.equal(finished,false);
 release();await settle();assert.equal(finished,true);assert.equal(opens,1);
});
test('a user can inspect the currently displayed original project without replaying an unconfirmed return',async t=>{
 const f=fixture(t,{getContext:async()=>({mode:'local',workspace:boundPath,projectId})});await f.contribution.onStart();f.change([wrong]);await settle();let opens=0;const notices=[];
 f.messages.info=message=>notices.push(message);f.workspace.open=()=>{opens++;};
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/no confirmation/i);f.change([bound]);await settle();
 const result=await f.commands.executeCommand('ynx.workbench.inspectProjectReturn');assert.equal(result.observation,'matching');assert.equal(result.request,'unconfirmed');assert.match(notices[0],/currently matches/i);assert.match(notices[0],/remains unconfirmed/i);
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/not repeated/i);assert.equal(opens,1);
});
test('read-only project inspection reports a different workspace and preserves the original request',async t=>{
 const f=fixture(t,{getContext:async()=>({mode:'local',workspace:boundPath,projectId})});await f.contribution.onStart();f.change([wrong]);await settle();let opens=0;const notices=[];
 f.workspace.open=()=>{opens++;};f.messages.warn=message=>{notices.push(message);};await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/no confirmation/i);
 const result=await f.commands.executeCommand('ynx.workbench.inspectProjectReturn');assert.deepEqual(result,{observation:'different',request:'unconfirmed'});assert.match(notices[0],/currently differs/);assert.equal(opens,1);assert.equal(f.contribution.returnOpenUnconfirmed,true);
});
test('project inspection does not infer identity when the original project id is absent',async t=>{
 const f=fixture(t);await f.contribution.onStart();f.workspace.open=()=>{};const notices=[];f.messages.warn=message=>notices.push(message);
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/no confirmation/i);const result=await f.commands.executeCommand('ynx.workbench.inspectProjectReturn');
 assert.deepEqual(result,{observation:'unknown',request:'unconfirmed'});assert.match(notices[0],/could not be verified/i);
});
test('project inspection treats a malformed project id as unknown',async t=>{
 const f=fixture(t,{getContext:async()=>({mode:'local',workspace:boundPath,projectId:'not-an-id'})});await f.contribution.onStart();f.workspace.open=()=>{};
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/no confirmation/i);const result=await f.commands.executeCommand('ynx.workbench.inspectProjectReturn');assert.equal(result.observation,'unknown');assert.equal(result.request,'unconfirmed');
});
test('a workspace change during read-only project inspection remains unknown',async t=>{
 const f=fixture(t,{getContext:async()=>({mode:'local',workspace:boundPath,projectId})});await f.contribution.onStart();f.workspace.open=()=>{};await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/no confirmation/i);
 let release,reads=0;Object.defineProperty(f.workspace,'roots',{get(){if(++reads===1)return new Promise(resolve=>{release=resolve;});return Promise.resolve([{resource:wrong}]);}});
 const pending=f.commands.executeCommand('ynx.workbench.inspectProjectReturn');await settle();f.change([wrong]);release([{resource:bound}]);const result=await pending;
 assert.deepEqual(result,{observation:'unknown',request:'unconfirmed'});assert.equal(f.contribution.returnOpenUnconfirmed,true);
});
test('replacement project identity during read-only inspection remains unknown',async t=>{
 const current={mode:'local',workspace:boundPath,projectId},f=fixture(t,{getContext:async()=>current});await f.contribution.onStart();f.workspace.open=()=>{};await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/no confirmation/i);
 let release;Object.defineProperty(f.workspace,'roots',{get(){return new Promise(resolve=>{release=resolve;});}});
 const pending=f.commands.executeCommand('ynx.workbench.inspectProjectReturn');await settle();current.projectId='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';release([{resource:bound}]);
 assert.deepEqual(await pending,{observation:'unknown',request:'unconfirmed'});assert.equal(f.contribution.returnOpenUnconfirmed,true);
});
test('late workspace inspection results cannot replace an unknown outcome',async t=>{
 const f=fixture(t,{contextTimeoutMs:15,getContext:async()=>({mode:'local',workspace:boundPath,projectId})});await f.contribution.onStart();f.workspace.open=()=>{};await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/no confirmation/i);
 let release;Object.defineProperty(f.workspace,'roots',{get(){return new Promise(resolve=>{release=resolve;});}});
 const result=await f.commands.executeCommand('ynx.workbench.inspectProjectReturn');assert.deepEqual(result,{observation:'unknown',request:'unconfirmed'});assert.equal(f.listeners,1);
 release([{resource:bound}]);await settle();assert.equal(f.contribution.returnOpenUnconfirmed,true);assert.equal(result.observation,'unknown');
});
test('a late original workspace open does not become a receipt or allow redispatch',async t=>{
 const source=readFileSync(require.resolve('@theia/workspace/lib/browser/workspace-service'),'utf8'),method=source.match(/\n    open\(uri, options\) \{[\s\S]*?\n    \}/)?.[0];
 const f=fixture(t,{getContext:async()=>({mode:'local',workspace:boundPath,projectId})});await f.contribution.onStart();let release,opens=0;const gate=new Promise(resolve=>{release=resolve;});
 f.workspace.open=new Function(`return class WorkspaceService {${method}\n}`)().prototype.open;f.workspace.doOpen=async()=>{opens++;await gate;};
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/no confirmation/i);const status=await f.commands.executeCommand('ynx.workbench.inspectProjectReturn');assert.equal(status.observation,'matching');assert.equal(status.request,'unconfirmed');
 release();await settle();await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'),/not repeated/i);assert.equal(opens,1);
});
test('the unconfirmed return warning offers a user-selected read-only project check',async t=>{
 const f=fixture(t,{getContext:async()=>({mode:'local',workspace:boundPath,projectId})});await f.contribution.onStart();let opens=0,action;
 f.workspace.open=()=>{opens++;};f.messages.error=(_message,offered)=>{action=offered;return Promise.resolve(offered);};f.choices.push('Return to Open Project');f.change([wrong]);await settle();await settle();
 assert.equal(action,'Check Current Project');assert.ok(f.warnings.some(row=>String(row[0]).includes('currently differs')));assert.equal(opens,1);assert.equal(f.contribution.returnOpenUnconfirmed,true);
});
test('an obsolete return warning cannot inspect a replacement binding',async t=>{
 const f=fixture(t,{getContext:async()=>({mode:'local',workspace:boundPath,projectId})});await f.contribution.onStart();let choose,inspections=0,opens=0;
 f.workspace.open=()=>{opens++;};f.messages.error=(_message,action)=>new Promise(resolve=>{assert.equal(action,'Check Current Project');choose=resolve;});
 const inspect=f.contribution.inspectProjectReturn.bind(f.contribution);f.contribution.inspectProjectReturn=()=>{inspections++;return inspect();};
 f.choices.push('Return to Open Project');f.change([wrong]);await settle();assert.equal(typeof choose,'function');
 f.contribution.projectBinding={...f.contribution.projectBinding,projectId:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'};choose('Check Current Project');await settle();
 assert.equal(inspections,0);assert.equal(opens,1);assert.equal(f.contribution.returnOpenUnconfirmed,true);
});
test('return to project does not open after its context verification resolves after stop',async t=>{
 let release,reads=0;const f=fixture(t,{getContext:async()=>{if(++reads>2)return new Promise(resolve=>release=resolve);return {mode:'local',workspace:boundPath,projectId:'original'};}});
 await f.contribution.onStart();const returning=f.commands.executeCommand('ynx.workbench.returnToProject');await settle();f.contribution.onStop();release({mode:'local',workspace:boundPath,projectId:'original'});
 await assert.rejects(returning,/original project/i);assert.deepEqual(f.opened,[]);
});
test('return to project shares the outstanding context query limit and ignores late replies',async t=>{
 let calls=0;const pending=[];const f=fixture(t,{contextTimeoutMs:15,getContext(){if(++calls<=2)return Promise.resolve({mode:'local',workspace:boundPath});return new Promise(resolve=>pending.push(resolve));}});
 await f.contribution.onStart();
 const operations=Array.from({length:16},()=>f.commands.executeCommand('ynx.workbench.returnToProject').then(()=>null,error=>error));
 const refused=await f.commands.executeCommand('ynx.workbench.returnToProject').then(()=>null,error=>error);
 assert.equal(refused?.code,'PROJECT_CONTEXT_PENDING_LIMIT');assert.equal(calls,18);
 await Promise.all(operations);assert.deepEqual(f.opened,[]);
 pending[0]({mode:'local',workspace:boundPath});await settle();assert.deepEqual(f.opened,[]);
 const retry=f.commands.executeCommand('ynx.workbench.returnToProject');await settle();pending.at(-1)({mode:'local',workspace:boundPath});await retry;
 assert.equal(f.opened.length,1);for(const resolve of pending)resolve({mode:'local',workspace:boundPath});
});
test('post-readiness verification retries after shared context capacity returns',async t=>{
 let calls=0,ready;const pending=[],gate=new Promise(resolve=>ready=resolve);
 const f=fixture(t,{ready:gate,contextTimeoutMs:20,getContext(){if(++calls===1||calls>17)return Promise.resolve({mode:'local',workspace:boundPath});return new Promise(resolve=>pending.push(resolve));}});
 const startup=f.contribution.onStart();await settle();
 const outstanding=Array.from({length:16},()=>readProjectContext(f.contribution.context,1000));
 ready();await startup;assert.equal(calls,17);assert.equal(f.listeners,0);
 pending[0]({mode:'local',workspace:'/stale'});await outstanding[0];
 for(let i=0;i<30&&!f.listeners;i++)await new Promise(resolve=>setTimeout(resolve,5));
 assert.equal(f.listeners,1);assert.equal(f.contribution.boundRoot.toString(),bound.toString());
 for(const resolve of pending)resolve({mode:'local',workspace:'/stale'});await Promise.all(outstanding);
});
test('native Open Folder command posts only the picker action, ignoring untrusted caller path arguments', async t => {
  const f = fixture(t); await f.contribution.onStart();
  assert.equal(f.commands.isEnabled('ynx.workbench.openFolder'), true);
  await f.commands.executeCommand('ynx.workbench.openFolder', '/private/tmp/attacker-path', { path: '/outside' });
  assert.deepEqual(f.posted, [{ action: 'open-folder' }]); assert.deepEqual(f.opened, []);
  f.choices.push('Open Folder…'); f.change([wrong]); await settle();
  assert.deepEqual(f.posted, [{ action: 'open-folder' }, { action: 'open-folder' }]);
});
test('ordinary browser disables the actual Open Folder handler and omits its warning action', async t => {
  const f = fixture(t, { native: false }); await f.contribution.onStart();
  assert.equal(f.commands.isEnabled('ynx.workbench.openFolder'), false);
  await assert.rejects(f.commands.executeCommand('ynx.workbench.openFolder'));
  f.change([wrong]); await settle();
  assert.equal(f.warnings.length, 1); assert.ok(!f.warnings[0].includes('Open Folder…'));
  assert.ok(f.warnings[0].includes('Return to Open Project')); assert.deepEqual(f.posted, []);
});
test('failed context lookup and nonlocal or invalid context do not infer a project or warn', async t => {
  for (const getContext of [async () => { throw Error('context unavailable'); }, async () => ({ mode: 'core', workspace: boundPath }),
    async () => ({ mode: 'local', workspace: 'relative/project' }), async () => undefined]) {
    const f = fixture(t, { getContext }); f.change([wrong]); await f.contribution.onStart();
    f.change([wrong]); await settle(); assert.deepEqual(f.warnings, []); assert.equal(f.listeners, 0);
    assert.equal(f.commands.isEnabled('ynx.workbench.returnToProject'), false);
  }
});
test('a transient local project context failure does not permanently disable project recovery',async t=>{
 let calls=0;const f=fixture(t,{getContext:async()=>{if(++calls===1)throw Error('temporary context error');return {mode:'local',workspace:boundPath};}});await f.contribution.onStart();assert.equal(calls,3);assert.equal(f.listeners,1);
 f.choices.push('Return to Open Project');f.change([wrong]);await settle();assert.equal(f.opened.length,1);assert.equal(f.opened[0].uri.toString(),bound.toString());
});
test('concurrent project startup registers only one listener and retires it on stop',async t=>{
 let release,calls=0;const gate=new Promise(resolve=>release=resolve),f=fixture(t,{getContext:async()=>{calls++;await gate;return {mode:'local',workspace:boundPath};}});
 const first=f.contribution.onStart(),second=f.contribution.onStart();await settle();assert.equal(calls,1);release();await Promise.all([first,second]);assert.equal(f.listeners,1);
 await f.contribution.onStart();assert.equal(calls,2);assert.equal(f.listeners,1);f.contribution.onStop();assert.equal(f.listeners,0);await f.contribution.onStart();assert.equal(calls,2);
});
test('a later project startup may retry after both context lookups failed',async t=>{
 let calls=0;const f=fixture(t,{getContext:async()=>{calls++;if(calls<=2)throw Error('temporary');return {mode:'local',workspace:boundPath};}});
 await f.contribution.onStart();assert.equal(f.listeners,0);await f.contribution.onStart();assert.equal(calls,4);assert.equal(f.listeners,1);
});
test('a stopped project context cannot register after a delayed context retry',async t=>{
 let calls=0,release;const f=fixture(t,{getContext:async()=>{if(++calls===1)throw Error('temporary context error');return new Promise(resolve=>release=resolve);}}),starting=f.contribution.onStart();await settle();assert.equal(calls,2);f.contribution.onStop();release({mode:'local',workspace:boundPath});await starting;assert.equal(f.listeners,0);assert.equal(f.contribution.boundRoot,undefined);
});
test('an unavailable project context is reported without blocking startup or guessing a project',async t=>{
 let calls=0,errors=0;const f=fixture(t,{getContext:async()=>{calls++;throw Error('context unavailable');}});f.messages.error=message=>{errors++;assert.match(message,/verify.*project/i);return new Promise(()=>{});};
 await f.contribution.onStart();assert.equal(calls,2);assert.equal(errors,1);assert.equal(f.listeners,0);assert.equal(f.contribution.boundRoot,undefined);assert.equal(f.commands.isEnabled('ynx.workbench.returnToProject'),false);
});
test('a stopped project context does not report a delayed context failure',async t=>{
 let calls=0,rejectRetry,errors=0;const f=fixture(t,{getContext:async()=>{if(++calls===1)throw Error('temporary');return new Promise((_,reject)=>{rejectRetry=reject;});}});f.messages.error=()=>{errors++;};const starting=f.contribution.onStart();await settle();f.contribution.onStop();rejectRetry(Error('late failure'));await starting;assert.equal(errors,0);assert.equal(f.listeners,0);
});
test('mismatch warnings deduplicate until the bound project is restored; stop cancels event listening', async t => {
  const f = fixture(t); await f.contribution.onStart();
  f.change([wrong]); await settle(); f.change([wrong]); await settle(); assert.equal(f.warnings.length, 1);
  f.change([bound]); await settle(); f.change([wrong]); await settle(); assert.equal(f.warnings.length, 2);
  f.contribution.onStop(); assert.equal(f.listeners, 0);
  f.change([URI.fromComponents({ scheme: 'file', path: '/private/tmp/third-project' })]); await settle();
  assert.equal(f.warnings.length, 2);
});
test('stop while actual workspace readiness is pending cannot register a late listener or warn', async t => {
  let makeReady; const ready = new Promise(resolve => { makeReady = resolve; });
  const f = fixture(t, { ready }), startup = f.contribution.onStart();
  await settle(); f.contribution.onStop(); f.change([wrong]); makeReady(); await startup;
  assert.equal(f.listeners, 0); assert.deepEqual(f.warnings, []);
});
test('workspace readiness failure offers retry without exposing an unverified project',async t=>{
 const f=fixture(t);let fail=true,choose,errors=0;
 Object.defineProperty(f.workspace,'ready',{get(){return fail?Promise.reject(Error('workspace unavailable')):Promise.resolve();}});
 f.messages.error=(_message,action)=>{errors++;assert.equal(action,'Retry');return new Promise(resolve=>{choose=resolve;});};
 await f.contribution.onStart();assert.equal(errors,1);assert.equal(f.listeners,0);assert.equal(f.commands.isEnabled('ynx.workbench.returnToProject'),false);
 fail=false;choose('Retry');await settle();await settle();assert.equal(f.listeners,1);assert.equal(f.contribution.boundRoot.toString(),bound.toString());
});
for(const mutation of ['replacement','in-place'])test(`a project ${mutation} while workspace readiness is pending cannot bind the old project`,async t=>{
 let ready,choose,errors=0,current={mode:'local',workspace:boundPath};const gate=new Promise(resolve=>ready=resolve),f=fixture(t,{ready:gate,getContext:async()=>current});
 f.messages.error=(_message,action)=>{errors++;assert.equal(action,'Retry');return new Promise(resolve=>choose=resolve);};
 const startup=f.contribution.onStart();await settle();if(mutation==='in-place')current.workspace='/private/tmp/replacement-project';else current={mode:'local',workspace:'/private/tmp/replacement-project'};f.change([new URI('file:///private/tmp/replacement-project')]);ready();await startup;
 assert.equal(errors,1);assert.equal(f.listeners,0);assert.equal(f.contribution.boundRoot,undefined);assert.equal(f.commands.isEnabled('ynx.workbench.returnToProject'),false);
 choose('Retry');await settle();await settle();assert.equal(f.listeners,1);assert.equal(f.contribution.boundRoot.toString(),'file:///private/tmp/replacement-project');
});
test('the actual backend context keeps project identity and retains legacy compatibility',()=>{
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:boundPath,YNX_LOCAL_PROJECT_ID:'11111111-2222-4333-8444-555555555555'};
 assert.equal(localProjectContext(env,'darwin').projectId,env.YNX_LOCAL_PROJECT_ID);assert.equal(localProjectContext(env,'darwin').workspaceUri,bound.toString());
 delete env.YNX_LOCAL_PROJECT_ID;assert.equal(Object.hasOwn(localProjectContext(env,'darwin'),'projectId'),false);assert.deepEqual(localProjectContext({YNX_WORKSPACE_MODE:'hosted'},'darwin'),{mode:'hosted'});
 const {createLocalProjectApi}=require('../../ynx-workbench/lib/local-project-context'),api=createLocalProjectApi({get(){}},class TerminalProcess{},env,'darwin');
 const {instanceId,...context}=api.getContext();assert.match(instanceId,/^[a-f0-9-]{36}$/);assert.equal(api.getContext().instanceId,instanceId);assert.deepEqual(context,localProjectContext(env,'darwin'));assert.equal(typeof api.getCppTerminalDevice,'function');assert.equal(typeof api.armCppTerminalExit,'function');assert.equal(typeof api.verifyCppTerminal,'function');assert.equal(typeof api.observeCppTerminalExit,'function');assert.equal(typeof api.terminateCppTerminal,'function');
 assert.match(readFileSync(new URL('../../ynx-workbench/lib/backend-module.js',import.meta.url),'utf8'),/require\('\.\/local-project-context'\)\.createLocalProjectApi\(/);
});
test('a backend project identity change at the same path cannot bind the old project',async t=>{
 let ready,choose,errors=0;const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:boundPath,YNX_LOCAL_PROJECT_ID:'11111111-2222-4333-8444-555555555555'},gate=new Promise(resolve=>ready=resolve);
 const f=fixture(t,{ready:gate,getContext:async()=>localProjectContext(env,'darwin')});f.messages.error=(_message,action)=>{errors++;return new Promise(resolve=>choose=()=>resolve(action));};
 const startup=f.contribution.onStart();await settle();env.YNX_LOCAL_PROJECT_ID='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';ready();await startup;
 assert.equal(errors,1);assert.equal(f.listeners,0);assert.equal(f.contribution.boundRoot,undefined);choose();await settle();await settle();assert.equal(f.listeners,1);assert.equal(f.contribution.boundRoot.toString(),bound.toString());
});
test('a stalled post-readiness project recheck can be cancelled when the window stops',async t=>{
 let calls=0,release,errors=0;const f=fixture(t,{contextTimeoutMs:10000,getContext(){if(++calls===1)return Promise.resolve({mode:'local',workspace:boundPath});return new Promise(resolve=>release=resolve);}});
 f.messages.error=()=>{errors++;};const startup=f.contribution.onStart();await settle();assert.equal(calls,2);f.contribution.onStop();
 const result=await Promise.race([startup.then(()=> 'settled'),new Promise(resolve=>setTimeout(()=>resolve('stalled'),150))]);assert.equal(result,'settled');
 release({mode:'local',workspace:boundPath});await settle();assert.equal(f.listeners,0);assert.equal(errors,0);assert.equal(f.contribution.boundRoot,undefined);
});
test('a failed post-readiness project recheck offers a fresh verified retry',async t=>{
 let calls=0,choose,errors=0;const f=fixture(t,{getContext(){if(++calls===2)return Promise.reject(Error('project connection lost'));return Promise.resolve({mode:'local',workspace:boundPath});}});
 f.messages.error=(_message,action)=>{errors++;assert.equal(action,'Retry');return new Promise(resolve=>choose=resolve);};await f.contribution.onStart();
 assert.equal(errors,1);assert.equal(f.listeners,0);assert.equal(f.contribution.boundRoot,undefined);choose('Retry');await settle();await settle();assert.equal(calls,4);assert.equal(f.listeners,1);assert.equal(f.contribution.boundRoot.toString(),bound.toString());
});
test('a stalled workspace readiness reports failure and binds only after an explicit retry',async t=>{
 let resolveReady,choose,errors=0;const ready=new Promise(resolve=>resolveReady=resolve),f=fixture(t,{ready,workspaceReadyTimeoutMs:20});
 f.messages.error=(_message,action)=>{errors++;assert.equal(action,'Retry');return new Promise(resolve=>choose=resolve);};
 const startup=f.contribution.onStart();const result=await Promise.race([startup.then(()=> 'settled'),new Promise(resolve=>setTimeout(()=>resolve('stalled'),150))]);
 assert.equal(result,'settled');assert.equal(errors,1);assert.equal(f.listeners,0);assert.equal(f.contribution.boundRoot,undefined);
 resolveReady();await settle();assert.equal(f.listeners,0);choose('Retry');await settle();await settle();assert.equal(f.listeners,1);assert.equal(f.contribution.boundRoot.toString(),bound.toString());
});
test('stopping while workspace readiness stalls settles startup without binding later',async t=>{
 let resolveReady,errors=0;const ready=new Promise(resolve=>resolveReady=resolve),f=fixture(t,{ready,workspaceReadyTimeoutMs:10000});f.messages.error=()=>{errors++;};
 const startup=f.contribution.onStart();await settle();f.contribution.onStop();const result=await Promise.race([startup.then(()=> 'settled'),new Promise(resolve=>setTimeout(()=>resolve('stalled'),150))]);
 assert.equal(result,'settled');resolveReady();await settle();assert.equal(f.listeners,0);assert.equal(errors,0);assert.equal(f.contribution.boundRoot,undefined);
});
test('stopping during failed workspace readiness cannot offer or run a retry',async t=>{
 let rejectReady,errors=0;const f=fixture(t,{ready:new Promise((_,reject)=>{rejectReady=reject;})});f.messages.error=()=>{errors++;};
 const starting=f.contribution.onStart();await settle();f.contribution.onStop();rejectReady(Error('late failure'));await starting;assert.equal(errors,0);assert.equal(f.listeners,0);assert.equal(f.contribution.boundRoot,undefined);
});
test('an old readiness retry cannot restart an already restored project',async t=>{
 const f=fixture(t);let fail=true,choose,reads=0;Object.defineProperty(f.workspace,'ready',{get(){reads++;return fail?Promise.reject(Error('unavailable')):Promise.resolve();}});
 f.messages.error=()=>new Promise(resolve=>{choose=resolve;});await f.contribution.onStart();fail=false;await f.contribution.onStart();assert.equal(f.listeners,1);assert.equal(reads,2);
 choose('Retry');await settle();assert.equal(reads,2);assert.equal(f.listeners,1);
});
test('stopped project context cannot reopen a project or invoke the native picker',async t=>{
 const f=fixture(t);await f.contribution.onStart();assert.equal(f.commands.isEnabled('ynx.workbench.returnToProject'),true);assert.equal(f.commands.isEnabled('ynx.workbench.openFolder'),true);
 f.contribution.onStop();assert.equal(f.commands.isEnabled('ynx.workbench.returnToProject'),false);assert.equal(f.commands.isEnabled('ynx.workbench.openFolder'),false);
 await assert.rejects(f.commands.executeCommand('ynx.workbench.returnToProject'));await assert.rejects(f.commands.executeCommand('ynx.workbench.openFolder'));assert.deepEqual(f.opened,[]);assert.deepEqual(f.posted,[]);
});
test('warning resolved after stop cannot reopen a project through the native command registry', async t => {
  const f = fixture(t); await f.contribution.onStart();
  let choose; const choice = new Promise(resolve => { choose = resolve; });
  f.messages.warn = async (...args) => { f.warnings.push(args); return choice; };
  f.change([wrong]); await settle(); assert.equal(f.warnings.length, 1);
  f.contribution.onStop(); choose('Return to Open Project'); await settle();
  assert.deepEqual(f.opened, []); assert.deepEqual(f.posted, []); assert.equal(f.listeners, 0);
});

test('initial mismatch prompt cannot block startup and its later recovery choice remains live',async t=>{
  const f=fixture(t,{native:false});f.change([wrong]);let choose;
  f.messages.warn=async(...args)=>{f.warnings.push(args);return new Promise(resolve=>{choose=resolve;});};
  let started=false;const startup=f.contribution.onStart().then(()=>{started=true;});await settle();
  assert.equal(started,true);assert.equal(f.listeners,1);assert.equal(f.warnings.length,1);assert.equal(f.opened.length,0);
  choose('Return to Open Project');await settle();assert.equal(f.opened.length,1);
  assert.equal(f.opened[0].uri.toString(),bound.toString());await startup;
});
test('old mismatch prompt cannot reopen a project after the same mismatch recurs',async t=>{
 const f=fixture(t);await f.contribution.onStart();const responses=[];
 f.messages.warn=async(...args)=>{f.warnings.push(args);return new Promise(resolve=>responses.push(resolve));};
 f.change([wrong]);await settle();assert.equal(responses.length,1);
 f.change([bound]);await settle();f.change([wrong]);await settle();assert.equal(responses.length,2);
 responses[0]('Return to Open Project');await settle();assert.equal(f.opened.length,0);
 responses[1]('Return to Open Project');await settle();assert.equal(f.opened.length,1);
});
test('a slow old workspace root lookup cannot raise a mismatch after the project returned',async t=>{
 const f=fixture(t);await f.contribution.onStart();let finish,reads=0;
 Object.defineProperty(f.workspace,'roots',{get(){return ++reads===1?new Promise(resolve=>{finish=resolve;}):Promise.resolve([{resource:bound}]);}});
 f.change([wrong]);f.change([bound]);await settle();finish([{resource:wrong}]);await settle();
 assert.deepEqual(f.warnings,[]);assert.deepEqual(f.opened,[]);
});
test('a prompt choice cannot act while a newer workspace lookup is still pending',async t=>{
 const f=fixture(t);await f.contribution.onStart();let choose,finish;
 f.messages.warn=async()=>new Promise(resolve=>{choose=resolve;});f.change([wrong]);await settle();
 Object.defineProperty(f.workspace,'roots',{get(){return new Promise(resolve=>{finish=resolve;});}});
 f.change([bound]);choose('Return to Open Project');await settle();assert.equal(f.opened.length,0);
 finish([{resource:bound}]);await settle();assert.equal(f.opened.length,0);
});
test('an empty workspace is reported and can return to the bound project',async t=>{
 const f=fixture(t);await f.contribution.onStart();f.choices.push('Return to Open Project');f.change([]);await settle();
 assert.equal(f.warnings.length,1);assert.equal(f.opened.length,1);assert.equal(f.opened[0].uri.toString(),bound.toString());
});
test('multiple workspace roots are reported even if all roots match the bound folder',async t=>{
 const f=fixture(t);await f.contribution.onStart();f.change([bound,bound]);await settle();assert.equal(f.warnings.length,1);
});
test('a transient project mismatch prompt failure is retried without another workspace event',async t=>{
 const f=fixture(t);await f.contribution.onStart();let calls=0;f.messages.warn=async()=>{if(++calls===1)throw Error('notification unavailable');return 'Return to Open Project';};
 f.change([wrong]);await settle();assert.equal(calls,2);assert.equal(f.opened.length,1);assert.equal(f.opened[0].uri.toString(),bound.toString());
});
test('a permanently unavailable project warning does not spin',async t=>{
 const f=fixture(t);await f.contribution.onStart();let calls=0;f.messages.warn=async()=>{calls++;throw Error('notification unavailable');};f.change([wrong]);await settle();await settle();assert.equal(calls,2);assert.equal(f.opened.length,0);
});
test('an unconfirmed return-to-project action is reported without repeating its original open',async t=>{
 const f=fixture(t);await f.contribution.onStart();let attempts=0;const errors=[];f.messages.error=message=>errors.push(message);f.workspace.open=async(uri,options)=>{if(++attempts===1)throw Error('open outcome unknown');f.opened.push({uri,options});};
 f.choices.push('Return to Open Project');f.change([wrong]);await settle();assert.equal(attempts,1);assert.equal(errors.length,1);assert.match(errors[0],/confirm/i);assert.equal(f.opened.length,0);
 f.choices.push('Return to Open Project');f.change([wrong]);await settle();assert.equal(attempts,1);assert.equal(f.opened.length,0);assert.equal(errors.length,2);assert.match(f.contribution.returnOpenFailure.message,/open outcome unknown/);
});
test('an obsolete failed return action does not clear a newer mismatch prompt',async t=>{
 const f=fixture(t);await f.contribution.onStart();let rejectOpen,chooseNew,calls=0;const errors=[];f.messages.error=message=>errors.push(message);f.workspace.open=()=>new Promise((_,reject)=>{rejectOpen=reject;});
 f.messages.warn=async()=>++calls===1?'Return to Open Project':new Promise(resolve=>{chooseNew=resolve;});f.change([wrong]);await settle();const other=URI.fromComponents({scheme:'file',path:'/private/tmp/new-project'});f.change([other]);await settle();assert.equal(calls,2);
 rejectOpen(Error('old outcome unknown'));await settle();f.change([other]);await settle();assert.equal(calls,2);assert.deepEqual(errors,[]);chooseNew(undefined);await settle();
});
test('a failed obsolete prompt cannot clear the current project mismatch prompt',async t=>{
 const f=fixture(t);await f.contribution.onStart();let rejectOld,resolveNew,calls=0;f.messages.warn=async()=>++calls===1?new Promise((_,reject)=>{rejectOld=reject;}):new Promise(resolve=>{resolveNew=resolve;});
 f.change([wrong]);await settle();const other=URI.fromComponents({scheme:'file',path:'/private/tmp/third-project'});f.change([other]);await settle();assert.equal(calls,2);
 rejectOld(Error('old notification failed'));await settle();f.change([other]);await settle();assert.equal(calls,2);resolveNew('Return to Open Project');await settle();assert.equal(f.opened.length,1);
});
test('transient workspace-root lookup failure retries and offers the bound project',async t=>{
 const f=fixture(t);await f.contribution.onStart();await settle();let reads=0;
 Object.defineProperty(f.workspace,'roots',{get(){if(++reads===1)return Promise.reject(Error('temporary roots failure'));return Promise.resolve([{resource:wrong}]);}});
 f.choices.push('Return to Open Project');f.change([wrong]);await settle();assert.equal(reads,2);assert.equal(f.warnings.length,1);assert.equal(f.opened.length,1);assert.equal(f.opened[0].uri.toString(),bound.toString());
});
test('persistent workspace-root lookup failure is reported once and a later change can recover',async t=>{
 const f=fixture(t);await f.contribution.onStart();await settle();let reads=0,fail=true;const errors=[];f.messages.error=message=>errors.push(message);
 Object.defineProperty(f.workspace,'roots',{get(){reads++;return fail?Promise.reject(Error('roots unavailable')):Promise.resolve([{resource:wrong}]);}});
 f.change([wrong]);await settle();await settle();assert.equal(reads,2);assert.equal(errors.length,1);assert.match(errors[0],/verify.*project/i);assert.equal(f.opened.length,0);
 fail=false;f.choices.push('Return to Open Project');f.change([wrong]);await settle();assert.equal(f.opened.length,1);assert.equal(f.opened[0].uri.toString(),bound.toString());
});
test('an obsolete workspace-root failure cannot report or retry after a newer project lookup',async t=>{
 const f=fixture(t);await f.contribution.onStart();await settle();let rejectOld,reads=0;const errors=[];f.messages.error=message=>errors.push(message);
 Object.defineProperty(f.workspace,'roots',{get(){return ++reads===1?new Promise((_,reject)=>{rejectOld=reject;}):Promise.resolve([{resource:bound}]);}});
 f.change([wrong]);f.change([bound]);await settle();rejectOld(Error('obsolete failure'));await settle();assert.equal(reads,2);assert.deepEqual(errors,[]);assert.deepEqual(f.warnings,[]);
});
test('stopping during a workspace-root lookup prevents retry and error notification',async t=>{
 const f=fixture(t);await f.contribution.onStart();await settle();let rejectRead,reads=0;const errors=[];f.messages.error=message=>errors.push(message);
 Object.defineProperty(f.workspace,'roots',{get(){reads++;return new Promise((_,reject)=>{rejectRead=reject;});}});
 f.change([wrong]);await settle();f.contribution.onStop();rejectRead(Error('late failure'));await settle();assert.equal(reads,1);assert.deepEqual(errors,[]);assert.equal(f.listeners,0);
});
test('project context error offers an actionable retry that restores the original binding',async t=>{
 let calls=0;const f=fixture(t,{getContext:async()=>{if(++calls<=2)throw Error('temporarily unavailable');return {mode:'local',workspace:boundPath};}});let retry;
 f.messages.error=(message,action)=>{assert.match(message,/verify.*project/i);retry=action;return Promise.resolve(action);};
 await f.contribution.onStart();await settle();await settle();assert.equal(retry,'Retry');assert.equal(calls,4);assert.equal(f.listeners,1);assert.equal(f.contribution.boundRoot.toString(),bound.toString());
});
test('a stalled initial project read cannot block startup or replace the successful retry with a late reply',async t=>{
 let calls=0,late;const f=fixture(t,{contextTimeoutMs:10,getContext(){if(++calls===1)return new Promise(resolve=>late=resolve);return Promise.resolve({mode:'local',workspace:boundPath});}});
 await f.contribution.onStart();assert.equal(calls,3);assert.equal(f.contribution.boundRoot.toString(),bound.toString());late({mode:'local',workspace:'/private/tmp/wrong'});await settle();assert.equal(f.contribution.boundRoot.toString(),bound.toString());assert.equal(f.listeners,1);
});
test('two stalled project reads offer a verified retry without binding their late replies',async t=>{
 let calls=0;const late=[];const f=fixture(t,{contextTimeoutMs:10,getContext(){if(++calls<=2)return new Promise(resolve=>late.push(resolve));return Promise.resolve({mode:'local',workspace:boundPath});}});let alerts=0;
 f.messages.error=(_message,action)=>{alerts++;return Promise.resolve(action);};await f.contribution.onStart();await settle();await settle();assert.equal(alerts,1);assert.equal(calls,4);assert.equal(f.contribution.boundRoot.toString(),bound.toString());for(const resolve of late)resolve({mode:'local',workspace:'/private/tmp/wrong'});await settle();assert.equal(f.contribution.boundRoot.toString(),bound.toString());assert.equal(f.listeners,1);
});
test('project startup rechecks current context when another component releases query capacity',async t=>{
 let calls=0,choose;const pending=[];const f=fixture(t,{contextTimeoutMs:2,getContext(){if(++calls<=16)return new Promise(resolve=>pending.push(resolve));return Promise.resolve({mode:'local',workspace:boundPath});}});f.messages.error=()=>new Promise(resolve=>choose=resolve);
 for(let index=0;index<16;index++)await assert.rejects(readProjectContext(f.contribution.context,1),/timed out/);
 await f.contribution.onStart();assert.equal(calls,16);assert.equal(f.contribution.boundRoot,undefined);
 pending.shift()({mode:'local',workspace:'/private/tmp/stale'});
 for(let index=0;index<100&&!f.contribution.boundRoot;index++)await new Promise(resolve=>setTimeout(resolve,2));
 assert.equal(calls,18);assert.equal(f.contribution.boundRoot.toString(),bound.toString());assert.equal(f.posted.length,0);
 choose('Retry');await settle();assert.equal(calls,18);
 for(const resolve of pending)resolve({mode:'local',workspace:'/private/tmp/stale'});
});
test('a stopped project window does not restart when shared context capacity returns',async t=>{
 let calls=0;const pending=[];const f=fixture(t,{contextTimeoutMs:2,getContext(){calls++;return new Promise(resolve=>pending.push(resolve));}});
 for(let index=0;index<16;index++)await assert.rejects(readProjectContext(f.contribution.context,1),/timed out/);
 await f.contribution.onStart();f.contribution.onStop();for(const resolve of pending)resolve({mode:'local',workspace:boundPath});await settle();
 assert.equal(calls,16);assert.equal(f.contribution.boundRoot,undefined);assert.equal(f.posted.length,0);
});
test('latest project root verification resumes when shared query capacity returns',async t=>{
 const f=fixture(t,{contextTimeoutMs:2});await f.contribution.onStart();await settle();let calls=0,healthy=false;const pending=[];
 Object.defineProperty(f.workspace,'roots',{get(){calls++;return healthy?Promise.resolve([{resource:bound}]):new Promise(resolve=>pending.push(resolve));}});
 for(let index=0;index<16;index++)await assert.rejects(readProjectContext({getContext:()=>f.workspace.roots},1,f.workspace),/timed out/);
 f.change([bound]);await settle();f.change([bound]);await settle();assert.equal(calls,16);
 healthy=true;pending.shift()([{resource:wrong}]);for(let index=0;index<100&&calls<17;index++)await new Promise(resolve=>setTimeout(resolve,2));
 assert.equal(calls,17);assert.equal(f.contribution.boundRoot.toString(),bound.toString());assert.equal(f.opened.length,0);assert.equal(f.posted.length,0);
 for(const resolve of pending)resolve([{resource:wrong}]);
});
test('repeated stalled root lookups share one bound and recover after an original settles',async t=>{
 const f=fixture(t,{contextTimeoutMs:2});await f.contribution.onStart();await settle();let reads=0,failures=0,healthy=false;const pending=[];f.messages.error=()=>{failures++;};
 Object.defineProperty(f.workspace,'roots',{get(){reads++;return healthy?Promise.resolve([{resource:bound}]):new Promise(resolve=>pending.push(resolve));}});
 for(let index=0;index<8;index++){f.change([bound]);const deadline=Date.now()+2000;while(failures<=index && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,2));assert.equal(failures,index+1);}
 assert.equal(reads,16);f.change([bound]);await settle();assert.equal(reads,16);
 healthy=true;pending.shift()([{resource:wrong}]);for(let index=0;index<100&&reads<17;index++)await new Promise(resolve=>setTimeout(resolve,2));assert.equal(reads,17);assert.equal(f.contribution.boundRoot.toString(),bound.toString());
 for(const resolve of pending)resolve([{resource:wrong}]);await settle();assert.equal(f.opened.length,0);
});
test('a stalled workspace root read retries and cannot hide a changed project',async t=>{
 const f=fixture(t,{contextTimeoutMs:10});let reads=0,late;Object.defineProperty(f.workspace,'roots',{get(){if(++reads===1)return new Promise(resolve=>late=resolve);return Promise.resolve([{resource:wrong}]);}});
 await f.contribution.onStart();await new Promise(resolve=>setTimeout(resolve,35));assert.equal(reads,2);assert.equal(f.warnings.length,1);late([{resource:bound}]);await settle();assert.equal(f.warnings.length,1);assert.equal(f.contribution.boundRoot.toString(),bound.toString());
});
test('malformed workspace root replies are retried and reported instead of silently suppressing verification',async t=>{
 const f=fixture(t);let reads=0,errors=0;Object.defineProperty(f.workspace,'roots',{get(){reads++;return Promise.resolve([{}]);}});f.messages.error=()=>{errors++;};
 await f.contribution.onStart();await settle();await settle();assert.equal(reads,2);assert.equal(errors,1);assert.equal(f.warnings.length,0);
});
test('invalid local project context offers retry and binds only the later valid project',async t=>{
 for(const invalid of [
  {mode:'local',workspace:42},
  {mode:'local',workspace:boundPath,workspaceUri:'https://example.test/project'},
  {mode:'local',workspace:'relative/project'},
 ]) {
  let calls=0;const f=fixture(t,{getContext:async()=>++calls===1?invalid:{mode:'local',workspace:boundPath}});let errors=0;
  f.messages.error=(message,action)=>{errors++;assert.match(message,/verify.*project/i);assert.equal(action,'Retry');return Promise.resolve(action);};
  await f.contribution.onStart();await settle();await settle();assert.equal(errors,1);assert.equal(calls,3);assert.equal(f.listeners,1);assert.equal(f.contribution.boundRoot.toString(),bound.toString());
  f.contribution.onStop();
 }
});
test('missing or unrecognized project context offers retry instead of silently losing the project',async t=>{
 for(const invalid of [undefined,null,{}, {mode:'locla'}]){
  let calls=0,errors=0;const f=fixture(t,{getContext:async()=>++calls===1?invalid:{mode:'local',workspace:boundPath}});
  f.messages.error=(message,action)=>{errors++;assert.match(message,/verify.*project/i);assert.equal(action,'Retry');return Promise.resolve(action);};
  await f.contribution.onStart();await settle();await settle();assert.equal(errors,1);assert.equal(calls,3);assert.equal(f.listeners,1);assert.equal(f.contribution.boundRoot.toString(),bound.toString());f.contribution.onStop();
 }
});
test('project context retry choice after stop cannot reopen the binding',async t=>{
 let calls=0,choose;const f=fixture(t,{getContext:async()=>{calls++;throw Error('unavailable');}});
 f.messages.error=()=>new Promise(resolve=>{choose=resolve;});await f.contribution.onStart();f.contribution.onStop();choose('Retry');await settle();assert.equal(calls,2);assert.equal(f.listeners,0);
});
test('an obsolete context error cannot retry after a later startup has already bound a project',async t=>{
 let calls=0,choose;const f=fixture(t,{getContext:async()=>{if(++calls<=2)throw Error('unavailable');return {mode:'local',workspace:boundPath};}});
 f.messages.error=()=>new Promise(resolve=>{choose=resolve;});await f.contribution.onStart();await f.contribution.onStart();assert.equal(calls,4);assert.equal(f.listeners,1);choose('Retry');await settle();assert.equal(calls,4);assert.equal(f.listeners,1);
});
test('workspace-root verification offers a user retry after persistent failure',async t=>{
 const f=fixture(t);await f.contribution.onStart();await settle();let reads=0,fail=true,choose;const errors=[];
 f.messages.error=(message,action)=>{errors.push({message,action});return new Promise(resolve=>{choose=resolve;});};
 Object.defineProperty(f.workspace,'roots',{get(){reads++;return fail?Promise.reject(Error('root unavailable')):Promise.resolve([{resource:wrong}]);}});
 f.change([wrong]);await settle();assert.equal(reads,2);assert.equal(errors[0].action,'Retry');assert.equal(f.opened.length,0);
 fail=false;f.choices.push('Return to Open Project');choose('Retry');await settle();assert.equal(reads,3);assert.equal(f.opened.length,1);assert.equal(f.opened[0].uri.toString(),bound.toString());
});
test('obsolete root verification retry cannot interfere after a later workspace change',async t=>{
 const f=fixture(t);await f.contribution.onStart();await settle();let reads=0,fail=true,choose;
 f.messages.error=()=>new Promise(resolve=>{choose=resolve;});Object.defineProperty(f.workspace,'roots',{get(){reads++;return fail?Promise.reject(Error('unavailable')):Promise.resolve([{resource:bound}]);}});
 f.change([wrong]);await settle();assert.equal(reads,2);fail=false;f.change([bound]);await settle();assert.equal(reads,3);choose('Retry');await settle();assert.equal(reads,3);assert.deepEqual(f.opened,[]);
});
test('root verification retry after project close does not access workspace',async t=>{
 const f=fixture(t);await f.contribution.onStart();await settle();let reads=0,choose;f.messages.error=()=>new Promise(resolve=>{choose=resolve;});
 Object.defineProperty(f.workspace,'roots',{get(){reads++;return Promise.reject(Error('unavailable'));}});
 f.change([wrong]);await settle();assert.equal(reads,2);f.contribution.onStop();choose('Retry');await settle();assert.equal(reads,2);assert.equal(f.listeners,0);
});
