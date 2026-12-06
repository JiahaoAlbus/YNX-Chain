import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, Module } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { EventEmitter as NodeEmitter } from 'node:events';
const require = createRequire(import.meta.url);
// DOM boundary only. Real retained BaseWidget/Lumino lifecycle, nls, commands,
// key parser and the unchanged production constructor/render/dialog code below.
class Element {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.dataset = {}; this.style = {}; this.events = {}; this._text = ''; this._value = ''; this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} }; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(x => x.textContent).join(''); }
  set value(value) { this._value = value; }
  get value() { return this._value; }
  append(...nodes) { for (const node of nodes) { this.children.push(node); node.parentElement = this; if (this.tagName === 'SELECT' && this.children.length === 1) this.value = node.value; } }
  appendChild(node) { this.append(node); return node; }
  replaceChildren(...nodes) { this.children = []; this._text = ''; this.append(...nodes); }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key]; }
  removeAttribute(key) { delete this.attrs[key]; }
  addEventListener(key, callback) { (this.events[key] ||= []).push(callback); }
  removeEventListener(key, callback) { this.events[key] = (this.events[key] || []).filter(x => x !== callback); }
  fire(key, event = {}) { for (const callback of this.events[key] || []) callback(event); }
  matches(selector) { if (selector === 'option[value=Workspace]') return this.tagName === 'OPTION' && this.value === 'Workspace'; if (selector === '[role="alert"]') return this.attrs.role === 'alert'; return this.tagName.toLowerCase() === selector; }
  querySelector(selector) { return this.children.find(child => child.matches(selector)) || this.children.map(child => child.querySelector(selector)).find(Boolean); }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  getContext() { return {createLinearGradient:()=>({addColorStop(){}}), fillRect(){}, measureText:t=>({width:String(t).length*8}),getImageData:()=>({data:new Uint8ClampedArray([0,0,0,255])})}; }
  focus() {} select() {} showModal() { this.open = true; } close() { this.open = false; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this); }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
}
const document = { queryCommandSupported:()=>false, createElement: tag => { const node = new Element(tag); node.ownerDocument = document; return node; }, addEventListener() {}, removeEventListener() {} };
document.body = document.createElement('body'); document.documentElement = document.createElement('html');
globalThis.Element = Element; globalThis.HTMLElement = Element; globalThis.document = document;
globalThis.DragEvent = class {};
globalThis.window = { document, localStorage: { getItem: () => null }, addEventListener() {}, removeEventListener() {}, getComputedStyle: () => ({}) };
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel', userAgent: 'retained-node-test' }, configurable: true });
window.navigator = globalThis.navigator; globalThis.self=window;
require('reflect-metadata');
process.env.NODE_PATH = fileURLToPath(new URL('../node_modules', import.meta.url)); Module._initPaths();
Module._extensions['.css'] = module => {module.exports={};};
require('@theia/core/lib/browser/frontend-application-config-provider').FrontendApplicationConfigProvider.set({applicationName:'YNX Test'});
const { PythonTerminalWidget } = require('../../ynx-workbench/lib/python-terminal-widget');

const { PythonTerminalLifecycle, COMMANDS } = require('../../ynx-workbench/lib/python-terminal-lifecycle');
const { TerminalWatcher } = require('@theia/terminal/lib/common/terminal-watcher');
const { Emitter } = require('@theia/core/lib/common/event');
const { CommandRegistry } = require('@theia/core/lib/common/command');
const URI = require('@theia/core/lib/common/uri').default;
const nativeSource = readFileSync(require.resolve('@theia/terminal/lib/browser/terminal-widget-impl'), 'utf8');
// The production callback is executed verbatim against actual retained widget,
// watcher and BaseWidget/Lumino disposal. DOM rendering alone is headless.
const start = nativeSource.indexOf('this.terminalWatcher.onTerminalExit(');
const end = nativeSource.indexOf('}));', start) + 2;
const subscribeNativeExit = Function('this.' + nativeSource.slice(start + 5, end));
function fixture(mode = 'local') {
 const created = new Emitter(), watcher = new TerminalWatcher(), widgets = new Map();
 const sessions = new Map([['one',{ configuration:{type:'debugpy',request:'launch'},options:{workspaceFolderUri:'file:///private/tmp/project'} }],['two',{configuration:{type:'debugpy',request:'launch'},options:{workspaceFolderUri:'file:///private/tmp/project'}}]]);
 const service = {onDidCreateTerminal:created.event,getById:id=>widgets.get(id),get all(){return [...widgets.values()];}};
 const lifecycle = new PythonTerminalLifecycle({getContext:async()=>({mode,workspace:'/private/tmp/project'})},service,watcher,{getSession:id=>sessions.get(id)});
 const registry = new CommandRegistry({getContributions:()=>[]});lifecycle.registerCommands(registry);lifecycle.initialize();
 let nextId=1;
 const create = (capability,pseudo=true,opened=true) => {
  const widget = new PythonTerminalWidget();widget.id='plugin-terminal-'+nextId;widget._terminalId=opened?nextId:-1;nextId++;
  widget.options={isPseudoTerminal:pseudo,attributes:capability?{'ynx-debug-terminal-creation':capability}:{}};
  widget.terminalWatcher=watcher;widget.shellTerminalServer={close:()=>{widget.killCalls=(widget.killCalls||0)+1;}};
  subscribeNativeExit.call(widget);widgets.set(widget.id,widget);created.fire(widget);return widget;
 };
 return {lifecycle,registry,create,watcher,sessions,widgets};
}
test('a dispatched Python terminal remains owned when cancellation precedes its creation event',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one');let widget;
 try{
  // The plugin has sent its one create request; the main-side widget arrives later.
  assert.equal(f.lifecycle.beginCreation(cap),true);
  assert.throws(()=>f.lifecycle.abandon(cap),/creation.*unconfirmed/i);assert.equal(f.lifecycle.entries.has(cap),true);
  widget=f.create(cap,true,false);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(widget.isDisposed,false);assert.equal(f.lifecycle.entries.has(cap),true);assert.equal(widget.killCalls||0,0);
  widget.createTerminal=async()=>77;widget.resizeTerminalProcess=()=>{};widget.connectTerminalProcess=()=>{};widget.shellTerminalServer.onAttachAttempted=async()=>{};
  await widget.start();for(let i=0;i<10&&!widget.isDisposed;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(widget.isDisposed,true);assert.equal(f.lifecycle.entries.has(cap),false);assert.equal(widget.killCalls,1);
 }finally{if(widget&&!widget.isDisposed)widget.dispose();try{f.lifecycle.onStop();}catch{}}
});
test('cancellation after creation event retains the widget until its original start opens',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one');let widget;
 try{
  f.lifecycle.beginCreation(cap);widget=f.create(cap,true,false);
  assert.throws(()=>f.lifecycle.abandon(cap),/creation.*unconfirmed/i);
  assert.equal(widget.isDisposed,false);assert.equal(f.lifecycle.entries.has(cap),true);
  widget.createTerminal=async()=>77;widget.resizeTerminalProcess=()=>{};widget.connectTerminalProcess=()=>{};widget.shellTerminalServer.onAttachAttempted=async()=>{};
  await widget.start();for(let i=0;i<10&&!widget.isDisposed;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(widget.isDisposed,true);assert.equal(widget.killCalls,1);assert.equal(f.lifecycle.entries.has(cap),false);
 }finally{if(widget&&!widget.isDisposed)widget.dispose();try{f.lifecycle.onStop();}catch{}}
});
test('a late Python terminal whose original start fails is retained without a cleanup retry',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),failure=Error('original start outcome unknown');let widget,first;
 try{
  assert.equal(f.lifecycle.beginCreation(cap),true);assert.throws(()=>f.lifecycle.beginCreation(cap),/identity/i);
  assert.throws(()=>f.lifecycle.abandon(cap),error=>{first=error;return /creation.*unconfirmed/i.test(error.message);});
  widget=f.create(cap,true,false);widget.createTerminal=()=>Promise.reject(failure);
  await assert.rejects(widget.start(),error=>error===failure);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(widget.isDisposed,false);assert.equal(f.lifecycle.entries.has(cap),true);assert.equal(widget.killCalls||0,0);
  assert.throws(()=>f.lifecycle.abandon(cap),error=>error===first);
 }finally{if(widget&&!widget.isDisposed)widget.dispose();try{f.lifecycle.onStop();}catch{}}
});
test('a dispatched Python terminal remains observable after lifecycle shutdown until its late creation settles',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one');let widget;
 try{
  f.lifecycle.beginCreation(cap);assert.throws(()=>f.lifecycle.onStop(),error=>error instanceof AggregateError&&error.errors.some(value=>/creation.*unconfirmed/i.test(value.message)));assert.equal(f.lifecycle.entries.has(cap),true);
  widget=f.create(cap,true,false);assert.equal(f.lifecycle.entries.get(cap)?.widget,widget);assert.equal(widget.isDisposed,false);
  widget.createTerminal=async()=>77;widget.resizeTerminalProcess=()=>{};widget.connectTerminalProcess=()=>{};widget.shellTerminalServer.onAttachAttempted=async()=>{};
  await widget.start();for(let i=0;i<10&&!widget.isDisposed;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(widget.isDisposed,true);assert.equal(widget.killCalls,1);assert.equal(f.lifecycle.entries.has(cap),false);
 }finally{if(widget&&!widget.isDisposed)widget.dispose();try{f.lifecycle.onStop();}catch{}}
});
test('shutdown keeps the creation observer until every original late terminal is resolved',async()=>{
 const f=fixture(),first=await f.lifecycle.prepare('one'),second=await f.lifecycle.prepare('two'),widgets=[];
 try{
  f.lifecycle.beginCreation(first);f.lifecycle.beginCreation(second);assert.throws(()=>f.lifecycle.onStop(),AggregateError);
  for(const cap of [first,second]){
   const widget=f.create(cap,true,false);widgets.push(widget);assert.equal(f.lifecycle.entries.get(cap)?.widget,widget);
   widget.createTerminal=async()=>77+widgets.length;widget.resizeTerminalProcess=()=>{};widget.connectTerminalProcess=()=>{};widget.shellTerminalServer.onAttachAttempted=async()=>{};
   await widget.start();for(let i=0;i<10&&!widget.isDisposed;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(widget.isDisposed,true);
  }
  assert.equal(f.lifecycle.entries.size,0);assert.equal(f.lifecycle.creationListener,undefined);
 }finally{for(const widget of widgets)if(!widget.isDisposed)widget.dispose();try{f.lifecycle.onStop();}catch{}}
});
test('uncertain creation observer disposal is not attempted a second time',()=>{
 const f=fixture(),original=f.lifecycle.creationListener;let calls=0;
 f.lifecycle.creationListener={dispose(){calls++;throw undefined;}};
 try{for(let i=0;i<2;i++)assert.throws(()=>f.lifecycle.onStop(),error=>error instanceof AggregateError&&error.errors.length===1&&error.errors[0]===undefined);assert.equal(calls,1);}
 finally{original.dispose();}
});
test('Python terminal preparation cannot adopt a replacement debug session while context is pending',async()=>{
 const f=fixture();let release;f.lifecycle.context.getContext=()=>new Promise(resolve=>release=resolve);
 const pending=f.lifecycle.prepare('one');const old=f.sessions.get('one');f.sessions.set('one',{...old});release({mode:'local',workspace:'/private/tmp/project'});
 await assert.rejects(pending,/session/i);assert.equal(f.lifecycle.entries.size,0);f.lifecycle.onStop();
});
test('Python terminal preparation rejects a changed launch while its context is pending',async()=>{
 const f=fixture();let release;f.lifecycle.context.getContext=()=>new Promise(resolve=>release=resolve);
 const pending=f.lifecycle.prepare('one');f.sessions.get('one').configuration.program='/private/tmp/project/new.py';release({mode:'local',workspace:'/private/tmp/project'});
 await assert.rejects(pending,/original session/i);assert.equal(f.lifecycle.entries.size,0);f.lifecycle.onStop();
});
test('Python terminal preparation rejects a stale project context response',async()=>{
 const f=fixture();let release,reads=0;const first=new Promise(resolve=>release=resolve);
 f.lifecycle.context.getContext=()=>++reads===1?first:Promise.resolve({mode:'local',workspace:'/private/tmp/other',projectId:'other'});
 const pending=f.lifecycle.prepare('one');release({mode:'local',workspace:'/private/tmp/project',projectId:'original'});
 await assert.rejects(pending,/project.*changed/i);assert.equal(f.lifecycle.entries.size,0);f.lifecycle.onStop();
});
test('stalled Python context queries expire without admitting late preparation or advancing a bound terminal',async()=>{
 const f=fixture();f.lifecycle.contextTimeoutMs=20;let release;f.lifecycle.context.getContext=()=>new Promise(resolve=>release=resolve);
 await assert.rejects(f.lifecycle.prepare('one'),/timed out/i);release({mode:'local',workspace:'/private/tmp/project'});await new Promise(resolve=>setImmediate(resolve));assert.equal(f.lifecycle.entries.size,0);
 f.lifecycle.context.getContext=async()=>({mode:'local',workspace:'/private/tmp/project'});const cap=await f.lifecycle.prepare('one'),widget=f.create(cap);
 f.lifecycle.context.getContext=()=>new Promise(resolve=>release=resolve);await assert.rejects(f.lifecycle.bind(cap,widget.id),/timed out/i);release({mode:'local',workspace:'/private/tmp/project'});await new Promise(resolve=>setImmediate(resolve));assert.equal(f.lifecycle.entries.get(cap).phase,'prepared');
 f.lifecycle.context.getContext=async()=>({mode:'local',workspace:'/private/tmp/project'});await f.lifecycle.bind(cap,widget.id);
 f.lifecycle.context.getContext=()=>new Promise(resolve=>release=resolve);await assert.rejects(f.lifecycle.activate(cap),/timed out/i);release({mode:'local',workspace:'/private/tmp/project'});await new Promise(resolve=>setImmediate(resolve));assert.equal(f.lifecycle.entries.get(cap).phase,'bound');f.lifecycle.abandon(cap);f.lifecycle.onStop();
});
test('Python terminal accepts an equivalent project file URI without accepting another identity',async()=>{
 const root='/private/tmp/project-$literal',raw=pathToFileURL(root).href;
 const f=fixture();f.lifecycle.context.getContext=async()=>({mode:'local',workspace:root});f.sessions.get('one').options.workspaceFolderUri=raw;
 const cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);assert.equal(f.lifecycle.finish(cap,0),true);widget.close();f.lifecycle.onStop();
 for(const uri of [pathToFileURL(root+'-other').href,raw+'?foreign=1',raw+'#foreign','file://foreign'+root,'https://example.test'+root]){
  const other=fixture();other.lifecycle.context.getContext=async()=>({mode:'local',workspace:root});other.sessions.get('one').options.workspaceFolderUri=uri;
  await assert.rejects(other.lifecycle.prepare('one'),/current local project launch/i);assert.equal(other.lifecycle.entries.size,0);other.lifecycle.onStop();
 }
});
test('real native watcher and widget close retain actual Process exit0 and exit17 without repeated kill',async()=>{
 for(const code of [0,17]) {const f=fixture(),cap=await f.registry.executeCommand(COMMANDS.prepare,'one'),widget=f.create(cap);let close;
  widget.onTerminalDidClose(value=>close=value.exitStatus);
  await f.registry.executeCommand(COMMANDS.bind,cap,widget.id);await f.registry.executeCommand(COMMANDS.activate,cap);await f.registry.executeCommand(COMMANDS.finish,cap,code);
  assert.equal(widget.isDisposed,false);assert.deepEqual(widget.exitStatus,{code,reason:2});assert.equal(close,undefined);
  widget.close();assert.equal(widget.isDisposed,true);assert.deepEqual(close,{code,reason:2});assert.equal(widget.killCalls||0,0);assert.equal(f.lifecycle.entries.size,0);f.lifecycle.onStop();
 }
});
test('read-only Python exit status confirms only the exact completed terminal and code',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 assert.equal(await f.registry.executeCommand(COMMANDS.status,cap,17),false);await f.registry.executeCommand(COMMANDS.finish,cap,17);
 assert.equal(await f.registry.executeCommand(COMMANDS.status,cap,17),true);assert.equal(await f.registry.executeCommand(COMMANDS.status,cap,0),false);assert.equal(await f.registry.executeCommand(COMMANDS.status,'other',17),false);
 widget.close();assert.equal(await f.registry.executeCommand(COMMANDS.status,cap,17),false);f.lifecycle.onStop();
});
test('Python signalled-exit status survives the actual plugin RPC codec',async()=>{
 const {defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder'),round=value=>defaultMsgPack.decode(defaultMsgPack.encode(value));
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 const finishArgs=round([cap,undefined]);assert.equal(finishArgs[1],undefined);assert.equal(await f.registry.executeCommand(COMMANDS.finish,...finishArgs),true);
 const statusArgs=round([cap,undefined]);assert.equal(await f.registry.executeCommand(COMMANDS.status,...statusArgs),true);assert.equal(await f.registry.executeCommand(COMMANDS.status,...round([cap,0])),false);
 widget.close();assert.equal(widget.killCalls||0,0);f.lifecycle.onStop();
});
test('an unconfirmed Python exit notification retains its first error and is never replayed',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap),original=f.watcher.getTerminalClient.bind(f.watcher),failure=Error('exit notification outcome unknown');let deliveries=0;
 await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 f.watcher.getTerminalClient=()=>({onTerminalExitChanged(event){deliveries++;original().onTerminalExitChanged(event);throw failure;}});
 assert.throws(()=>f.lifecycle.finish(cap,17),error=>error===failure);assert.deepEqual(widget.exitStatus,{code:17,reason:2});
 assert.throws(()=>f.lifecycle.finish(cap,17),error=>error===failure);assert.equal(deliveries,1);f.lifecycle.onStop();
});
test('a failed Python terminal disposal retains its original owner without replay',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap),original=widget.dispose,failure=Error('original terminal disposal outcome unknown');let calls=0;
 widget.dispose=()=>{calls++;throw failure;};
 try{assert.throws(()=>f.lifecycle.abandon(cap),error=>error===failure);assert.equal(f.lifecycle.entries.get(cap)?.phase,'abandon-unknown');assert.throws(()=>f.lifecycle.abandon(cap),error=>error===failure);assert.equal(calls,1);f.lifecycle.onStop();assert.equal(calls,1);assert.ok(f.lifecycle.entries.has(cap));}
 finally{widget.dispose=original;widget.dispose();}
 assert.equal(f.lifecycle.entries.has(cap),false);
});
test('Python abandon waits for the original in-flight Theia terminal start',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap,true,false),original=widget.dispose;let resolve,observed,calls=0;widget.onDidOpen(()=>observed=widget.terminalId);widget.dispose=function(){calls++;return original.call(widget);};widget.createTerminal=()=>new Promise(done=>resolve=done);widget.resizeTerminalProcess=()=>{};widget.connectTerminalProcess=()=>{};widget.shellTerminalServer.onAttachAttempted=async()=>{};
 const start=widget.start();
 try{assert.throws(()=>f.lifecycle.abandon(cap),/start.*pending/i);assert.equal(widget.isDisposed,false);assert.equal(widget.killCalls||0,0);resolve(77);assert.equal(await start,77);for(let i=0;i<10&&!widget.isDisposed;i++)await new Promise(done=>setImmediate(done));assert.equal(observed,77);assert.equal(widget.isDisposed,true);assert.equal(calls,1);f.lifecycle.abandon(cap);assert.equal(calls,1);f.lifecycle.onStop();}
 finally{resolve(77);await start.catch(()=>{});widget.dispose=original;if(!widget.isDisposed)widget.dispose();}
});
test('synchronous reentry during Python terminal start cannot dispose before tracking begins',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap,true,false),original=widget.dispose;let resolve,failure,calls=0;widget.dispose=function(){calls++;return original.call(widget);};
 widget.createTerminal=()=>{try{f.lifecycle.abandon(cap);}catch(error){failure=error;}return new Promise(done=>resolve=done);};widget.resizeTerminalProcess=()=>{};widget.connectTerminalProcess=()=>{};widget.shellTerminalServer.onAttachAttempted=async()=>{};
 const start=widget.start();try{assert.match(failure?.message||'',/start.*pending/i);assert.equal(widget.isDisposed,false);assert.equal(calls,0);resolve(77);assert.equal(await start,77);for(let i=0;i<10&&!widget.isDisposed;i++)await new Promise(done=>setImmediate(done));assert.equal(widget.isDisposed,true);assert.equal(calls,1);f.lifecycle.onStop();}
 finally{resolve?.(77);await start.catch(()=>{});widget.dispose=original;if(!widget.isDisposed)widget.dispose();}
});
test('synchronous Python shutdown during terminal start retains and later closes the original widget',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap,true,false),original=widget.dispose;let resolve,failure,calls=0;widget.dispose=function(){calls++;return original.call(widget);};
 widget.createTerminal=()=>{try{f.lifecycle.onStop();}catch(error){failure=error;}return new Promise(done=>resolve=done);};widget.resizeTerminalProcess=()=>{};widget.connectTerminalProcess=()=>{};widget.shellTerminalServer.onAttachAttempted=async()=>{};
 const start=widget.start();try{assert.ok(failure instanceof AggregateError);assert.ok(failure.errors.some(error=>/start.*pending/i.test(error.message)));assert.equal(widget.isDisposed,false);assert.equal(calls,0);resolve(77);assert.equal(await start,77);for(let i=0;i<10&&!widget.isDisposed;i++)await new Promise(done=>setImmediate(done));assert.equal(widget.isDisposed,true);assert.equal(calls,1);}
 finally{resolve?.(77);await start.catch(()=>{});widget.dispose=original;if(!widget.isDisposed)widget.dispose();}
});
test('a failed in-flight Python start retains its original terminal without a disposal retry',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap,true,false),original=widget.dispose,log=console.error,failure=Error('original terminal creation outcome unknown');let reject,calls=0;console.error=()=>{};
 widget.dispose=function(){calls++;return original.call(widget);};widget.createTerminal=()=>new Promise((_,fail)=>reject=fail);const start=widget.start();
 try{assert.throws(()=>f.lifecycle.abandon(cap),/start.*pending/i);reject(failure);await assert.rejects(start,error=>error===failure);for(let i=0;i<10&&f.lifecycle.entries.get(cap)?.phase!=='abandon-unknown';i++)await new Promise(done=>setImmediate(done));assert.equal(f.lifecycle.entries.get(cap)?.phase,'abandon-unknown');assert.throws(()=>f.lifecycle.abandon(cap),error=>error===failure);assert.equal(calls,0);f.lifecycle.onStop();}
 finally{console.error=log;widget.dispose=original;if(!widget.isDisposed)widget.dispose();}
});
test('Python shutdown waits for its original in-flight start before disposing the terminal',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap,true,false),original=widget.dispose;let resolve,calls=0;widget.dispose=function(){calls++;return original.call(widget);};widget.createTerminal=()=>new Promise(done=>resolve=done);widget.resizeTerminalProcess=()=>{};widget.connectTerminalProcess=()=>{};widget.shellTerminalServer.onAttachAttempted=async()=>{};
 const start=widget.start();try{assert.throws(()=>f.lifecycle.onStop(),error=>error instanceof AggregateError&&error.errors.some(value=>/start.*pending/i.test(value.message)));assert.equal(widget.isDisposed,false);assert.equal(calls,0);resolve(77);await start;for(let i=0;i<10&&!widget.isDisposed;i++)await new Promise(done=>setImmediate(done));assert.equal(widget.isDisposed,true);assert.equal(calls,1);}
 finally{resolve(77);await start.catch(()=>{});widget.dispose=original;if(!widget.isDisposed)widget.dispose();}
});
for(const change of ['widget','capability','terminal-id','unobserved-terminal-id'])test('Python abandon preserves the original when '+change+' changes',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap,true,change!=='unobserved-terminal-id'),original=widget.dispose,terminalId=widget._terminalId,attribute=widget.options.attributes['ynx-debug-terminal-creation'];let calls=0,failure;
 widget.dispose=function(){calls++;return original.call(widget);};
 if(change==='widget')f.widgets.set(widget.id,{id:widget.id,isDisposed:false});else if(change==='capability')widget.options.attributes['ynx-debug-terminal-creation']='replacement';else widget._terminalId=42;
 try{assert.throws(()=>f.lifecycle.abandon(cap),error=>{failure=error;return /identity.*unconfirmed/i.test(error.message);});assert.equal(calls,0);assert.equal(widget.killCalls||0,0);assert.equal(f.lifecycle.entries.get(cap)?.phase,'abandon-unknown');assert.throws(()=>f.lifecycle.abandon(cap),error=>error===failure);assert.equal(calls,0);}
 finally{f.widgets.set(widget.id,widget);widget._terminalId=terminalId;widget.options.attributes['ynx-debug-terminal-creation']=attribute;widget.dispose=original;if(!widget.isDisposed)widget.dispose();f.lifecycle.onStop();}
});
test('a Python disposal without a disposal event stays unconfirmed',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap),original=widget.dispose;let calls=0,error;widget.dispose=()=>{calls++;};
 try{assert.throws(()=>f.lifecycle.abandon(cap),value=>{error=value;return /disposal is unconfirmed/i.test(value.message);});assert.equal(f.lifecycle.entries.get(cap)?.phase,'abandon-unknown');assert.throws(()=>f.lifecycle.abandon(cap),value=>value===error);assert.equal(calls,1);f.lifecycle.onStop();}
 finally{widget.dispose=original;widget.dispose();}
});
test('an observed Python disposal is not repeated when disposal subsequently throws',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap),original=widget.dispose,failure=Error('late disposal failure');let calls=0;
 widget.dispose=function(){calls++;original.call(widget);throw failure;};
 try{assert.throws(()=>f.lifecycle.abandon(cap),error=>error===failure);assert.equal(widget.isDisposed,true);assert.equal(f.lifecycle.entries.has(cap),false);f.lifecycle.abandon(cap);assert.equal(calls,1);f.lifecycle.onStop();}
 finally{widget.dispose=original;if(!widget.isDisposed)widget.dispose();}
});
test('Python shutdown continues other terminal cleanup after one uncertain disposal',async()=>{
 const f=fixture(),first=await f.lifecycle.prepare('one'),firstWidget=f.create(first),second=await f.lifecycle.prepare('two'),secondWidget=f.create(second),original=firstWidget.dispose,failure=Error('first disposal failed');let calls=0;
 firstWidget.dispose=()=>{calls++;throw failure;};
 try{assert.throws(()=>f.lifecycle.onStop(),error=>error instanceof AggregateError&&error.errors.includes(failure));assert.equal(calls,1);assert.equal(firstWidget.isDisposed,false);assert.equal(f.lifecycle.entries.get(first)?.phase,'abandon-unknown');assert.equal(secondWidget.isDisposed,true);assert.equal(f.lifecycle.entries.has(second),false);}
 finally{firstWidget.dispose=original;firstWidget.dispose();if(!secondWidget.isDisposed)secondWidget.dispose();}
});
test('Python preparation timeout retains a failed disposal without an uncaught exception',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap),original=widget.dispose,log=console.error,failure=Error('original timed disposal failure'),reported=[];let calls=0;
 widget.dispose=()=>{calls++;throw failure;};console.error=(...args)=>reported.push(args);
 try{const timeout=f.lifecycle.entries.get(cap).timeout;assert.doesNotThrow(()=>timeout._onTimeout());assert.equal(calls,1);assert.equal(f.lifecycle.entries.get(cap)?.phase,'abandon-unknown');assert.equal(f.lifecycle.entries.get(cap)?.timeout,undefined);assert.ok(reported.some(args=>args.includes(failure)));assert.throws(()=>f.lifecycle.abandon(cap),error=>error===failure);assert.equal(calls,1);f.lifecycle.onStop();}
 finally{console.error=log;widget.dispose=original;widget.dispose();}
});
test('reentrant Python shutdown does not dispose an already disposing terminal twice',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap),original=widget.dispose;let calls=0;
 widget.dispose=function(){calls++;f.lifecycle.onStop();return original.call(widget);};
 try{f.lifecycle.abandon(cap);assert.equal(calls,1);assert.equal(widget.isDisposed,true);assert.equal(f.lifecycle.entries.has(cap),false);}finally{widget.dispose=original;if(!widget.isDisposed)widget.dispose();}
});
test('a replaced terminal widget cannot receive the original Python exit notification',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 const client=f.watcher.getTerminalClient.bind(f.watcher);let deliveries=0;f.watcher.getTerminalClient=()=>({onTerminalExitChanged(event){deliveries++;client().onTerminalExitChanged(event);}});
 f.widgets.set(widget.id,{id:widget.id,terminalId:widget.terminalId,isDisposed:false});
 try{assert.throws(()=>f.lifecycle.finish(cap,0),/stale or invalid/i);assert.equal(deliveries,0);assert.equal(f.lifecycle.entries.get(cap).phase,'running');assert.equal(widget.exitStatus,undefined);}
 finally{f.widgets.set(widget.id,widget);f.lifecycle.abandon(cap);f.lifecycle.onStop();}
});
for(const change of ['capability','terminal-id'])test(`a Python exit cannot be delivered after the original ${change} changes`,async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 const originalId=widget._terminalId,originalCapability=widget.options.attributes['ynx-debug-terminal-creation'];let deliveries=0;
 f.watcher.getTerminalClient=()=>({onTerminalExitChanged(){deliveries++;}});
 if(change==='capability')widget.options.attributes['ynx-debug-terminal-creation']='replacement';else widget._terminalId=NaN;
 try{assert.throws(()=>f.lifecycle.finish(cap,0),/stale or invalid/i);assert.equal(deliveries,0);assert.equal(f.lifecycle.entries.get(cap).phase,'running');}
 finally{widget._terminalId=originalId;widget.options.attributes['ynx-debug-terminal-creation']=originalCapability;f.lifecycle.abandon(cap);f.lifecycle.onStop();}
});
test('a Python exit cannot be delivered after the original numeric terminal is replaced',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 const original=widget._terminalId;let deliveries=0;f.watcher.getTerminalClient=()=>({onTerminalExitChanged(){deliveries++;}});widget._terminalId=original+1;
 try{assert.throws(()=>f.lifecycle.finish(cap,0),/stale or invalid/i);assert.equal(deliveries,0);assert.equal(f.lifecycle.entries.get(cap).phase,'running');}
 finally{widget._terminalId=original;f.lifecycle.abandon(cap);f.lifecycle.onStop();}
});
test('a Python terminal can bind before its original numeric terminal opens',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap,true,false);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 widget._terminalId=51;widget.onDidOpenEmitter.fire();assert.equal(f.lifecycle.finish(cap,0),true);assert.equal(f.lifecycle.status(cap,0),true);widget.close();f.lifecycle.onStop();
});
test('a Python terminal does not infer an unobserved open or accept a later replacement',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap,true,false);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 widget._terminalId=51;assert.throws(()=>f.lifecycle.finish(cap,0),/stale or invalid/i);widget.onDidOpenEmitter.fire();
 widget._terminalId=52;widget.onDidOpenEmitter.fire();widget._terminalId=51;assert.throws(()=>f.lifecycle.finish(cap,0),/stale or invalid/i);
 assert.throws(()=>f.lifecycle.abandon(cap),/identity.*unconfirmed/i);assert.equal(widget.killCalls||0,0);widget.dispose();f.lifecycle.onStop();
});
test('a Python exit receipt cannot confirm a terminal whose numeric identity changed',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);f.lifecycle.finish(cap,0);
 const original=widget._terminalId;widget._terminalId=original+1;assert.equal(f.lifecycle.status(cap,0),false);widget._terminalId=original;widget.close();f.lifecycle.onStop();
});
test('terminal replacement during Python exit client lookup cannot receive the original result',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 const original=widget._terminalId;let delivered=0;f.watcher.getTerminalClient=()=>{widget._terminalId=original+1;return{onTerminalExitChanged(){delivered++;}};};
 try{assert.throws(()=>f.lifecycle.finish(cap,0),/identity|stale/i);assert.equal(delivered,0);assert.equal(f.lifecycle.entries.get(cap).phase,'running');}
 finally{widget._terminalId=original;widget.dispose();f.lifecycle.onStop();}
});
test('reentrant Python exit during client lookup does not deliver twice',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap),client=f.watcher.getTerminalClient.bind(f.watcher);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 let entered=false,delivered=0,reentrant;f.watcher.getTerminalClient=()=>{if(!entered){entered=true;try{f.lifecycle.finish(cap,0);}catch(error){reentrant=error;}}return{onTerminalExitChanged(event){delivered++;client().onTerminalExitChanged(event);}};};
 try{assert.equal(f.lifecycle.finish(cap,0),true);assert.match(reentrant?.message||'',/stale|progress/i);assert.equal(delivered,1);assert.equal(f.lifecycle.status(cap,0),true);}
 finally{widget.dispose();f.lifecycle.onStop();}
});
test('a Python terminal cannot be abandoned while its exit delivery is being prepared',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap),client=f.watcher.getTerminalClient.bind(f.watcher);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 let failure;f.watcher.getTerminalClient=()=>{try{f.lifecycle.abandon(cap);}catch(error){failure=error;}return client();};
 try{assert.equal(f.lifecycle.finish(cap,0),true);assert.match(failure?.message||'',/progress/i);assert.equal(widget.isDisposed,false);assert.equal(f.lifecycle.status(cap,0),true);}
 finally{widget.dispose();f.lifecycle.onStop();}
});
test('shutdown during Python exit client lookup preserves the terminal without delivering',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);let deliveries=0;
 f.watcher.getTerminalClient=()=>{f.lifecycle.onStop();return{onTerminalExitChanged(){deliveries++;}};};
 try{assert.throws(()=>f.lifecycle.finish(cap,0),/identity|stale/i);assert.equal(deliveries,0);assert.equal(widget.isDisposed,false);assert.equal(f.lifecycle.entries.has(cap),true);}
 finally{widget.dispose();}
});
test('a Python exit delivered before terminal replacement remains unconfirmed',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap),client=f.watcher.getTerminalClient.bind(f.watcher);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 const original=widget._terminalId;let delivered=0;f.watcher.getTerminalClient=()=>({onTerminalExitChanged(event){delivered++;client().onTerminalExitChanged(event);widget._terminalId=original+1;}});
 try{assert.throws(()=>f.lifecycle.finish(cap,0),/identity|stale/i);assert.equal(delivered,1);assert.equal(f.lifecycle.entries.get(cap).phase,'finish-unknown');assert.equal(f.lifecycle.status(cap,0),false);}
 finally{widget._terminalId=original;widget.dispose();f.lifecycle.onStop();}
});
test('unconfirmed Python exit zero cannot be abandoned or killed by lifecycle shutdown',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap),original=f.watcher.getTerminalClient.bind(f.watcher),failure=Error('zero exit outcome unknown');
 widget.closeOnDispose=true;await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 f.watcher.getTerminalClient=()=>({onTerminalExitChanged(event){original().onTerminalExitChanged(event);throw failure;}});
 assert.throws(()=>f.lifecycle.finish(cap,0),error=>error===failure);assert.throws(()=>f.lifecycle.abandon(cap),error=>error===failure);
 assert.equal(widget.isDisposed,false);assert.equal(widget.killCalls||0,0);assert.equal(f.lifecycle.entries.has(cap),true);
 f.lifecycle.onStop();assert.equal(widget.isDisposed,false);assert.equal(widget.killCalls||0,0);assert.equal(f.lifecycle.entries.has(cap),true);
});
test('a stopped Python terminal lifecycle never registers a new listener or requests context',async()=>{
 let listeners=0,lookups=0;const lifecycle=new PythonTerminalLifecycle({async getContext(){lookups++;return {mode:'local',workspace:'/tmp/project'};}},{onDidCreateTerminal(){listeners++;return {dispose(){}};}},{},{getSession(){}});
 lifecycle.onStop();lifecycle.initialize();await assert.rejects(lifecycle.prepare('one'),/retired|stopped/i);assert.equal(listeners,0);assert.equal(lookups,0);
});
test('signalled Python terminal keeps its exit code unknown through the native watcher and close',async()=>{
 const f=fixture(),cap=await f.registry.executeCommand(COMMANDS.prepare,'one'),widget=f.create(cap);let close;
 widget.onTerminalDidClose(value=>close=value.exitStatus);
 await f.registry.executeCommand(COMMANDS.bind,cap,widget.id);await f.registry.executeCommand(COMMANDS.activate,cap);await f.registry.executeCommand(COMMANDS.finish,cap,undefined);
 assert.deepEqual(widget.exitStatus,{code:undefined,reason:2});widget.close();
 assert.deepEqual(close,{code:undefined,reason:2});assert.equal(widget.killCalls||0,0);f.lifecycle.onStop();
});
test('two creation capabilities cannot bind old, ordinary, cross-session or repeated widgets',async()=>{
 const f=fixture(),old=f.create(undefined),a=await f.lifecycle.prepare('one'),b=await f.lifecycle.prepare('two'),ordinary=f.create(undefined),wrong=f.create(a,false),one=f.create(a),two=f.create(b);
 await assert.rejects(f.lifecycle.bind(a,old.id),/exact creation/);await assert.rejects(f.lifecycle.bind(a,ordinary.id),/exact creation/);await assert.rejects(f.lifecycle.bind(a,wrong.id),/exact creation/);await assert.rejects(f.lifecycle.bind(a,two.id),/exact creation/);
 await f.lifecycle.bind(a,one.id);await f.lifecycle.bind(b,two.id);await assert.rejects(f.lifecycle.bind(a,one.id),/exact creation/);await f.lifecycle.activate(a);await f.lifecycle.activate(b);
 f.lifecycle.finish(a,0);assert.equal(two.exitStatus,undefined);assert.throws(()=>f.lifecycle.finish(a,17),/stale/);assert.throws(()=>f.lifecycle.finish(b,'0'),/invalid/);
 two.close();assert.throws(()=>f.lifecycle.finish(b,0),/stale/);assert.equal(one.isDisposed,false);one.close();ordinary.close();old.close();wrong.close();f.lifecycle.onStop();
});
test('finished session still admits its bound trailing exit, but closed/foreign/nonlocal session cannot prepare',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);f.sessions.delete('one');f.lifecycle.finish(cap,0);assert.equal(widget.exitStatus.code,0);
 await assert.rejects(f.lifecycle.prepare('one'),/current local/);f.sessions.get('two').options.workspaceFolderUri='file:///private/tmp/foreign';await assert.rejects(f.lifecycle.prepare('two'),/current local/);widget.close();f.lifecycle.onStop();
 const hosted=fixture('hosted');await assert.rejects(hosted.lifecycle.prepare('one'),/current local/);hosted.lifecycle.onStop();
});
for(const replacement of [false,true])test(`Python terminal cannot bind after its original session ${replacement?'was replaced':'ended'}`,async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);
 if(replacement)f.sessions.set('one',{configuration:{type:'debugpy',request:'launch'},options:{workspaceFolderUri:'file:///private/tmp/project'}});
 else f.sessions.delete('one');
 await assert.rejects(f.lifecycle.bind(cap,widget.id),/original session/);assert.equal(f.lifecycle.entries.get(cap).phase,'prepared');
 f.lifecycle.abandon(cap);assert.equal(widget.isDisposed,true);f.lifecycle.onStop();
});
test('Python terminal binding rejects project changes and late original session retirement',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);
 f.lifecycle.context.getContext=async()=>({mode:'local',workspace:'/private/tmp/other'});
 await assert.rejects(f.lifecycle.bind(cap,widget.id),/project changed/);assert.equal(f.lifecycle.entries.get(cap).phase,'prepared');
 let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 f.lifecycle.context.getContext=async()=>{entered();return gate;};const pending=f.lifecycle.bind(cap,widget.id);await started;f.sessions.delete('one');release({mode:'local',workspace:'/private/tmp/project'});
 await assert.rejects(pending,/original session/);assert.equal(f.lifecycle.entries.get(cap).phase,'prepared');f.lifecycle.abandon(cap);f.lifecycle.onStop();
});
for(const phase of ['bind','activate'])test(`Python terminal ${phase} rejects a new project identity at the same workspace path`,async()=>{
 const f=fixture(),{localProjectContext}=require('../../ynx-workbench/lib/local-project-context'),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'/private/tmp/project',YNX_LOCAL_PROJECT_ID:'11111111-2222-4333-8444-555555555555'};f.lifecycle.context.getContext=async()=>localProjectContext(env,'darwin');
 const cap=await f.lifecycle.prepare('one'),widget=f.create(cap);if(phase==='activate')await f.lifecycle.bind(cap,widget.id);
 env.YNX_LOCAL_PROJECT_ID='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
 try{await assert.rejects(phase==='bind'?f.lifecycle.bind(cap,widget.id):f.lifecycle.activate(cap),/original project changed/i);assert.equal(f.lifecycle.entries.get(cap).phase,phase==='bind'?'prepared':'bound');}
 finally{f.lifecycle.abandon(cap);f.lifecycle.onStop();}
});
for(const phase of ['bind','activate']) for(const field of ['instanceId','platform','workspaceUri']) test(`Python terminal ${phase} refuses a changed ${field} on the same project`,async()=>{
 const f=fixture(),original={mode:'local',workspace:'/private/tmp/project',projectId:'original-project',instanceId:'original-host',platform:'darwin',workspaceUri:'file:///private/tmp/project'};
 let current={...original};f.lifecycle.context.getContext=async()=>({...current});
 const cap=await f.lifecycle.prepare('one'),widget=f.create(cap);if(phase==='activate')await f.lifecycle.bind(cap,widget.id);
 current={...current,[field]:field==='platform'?'win32':field==='instanceId'?'new-host':'file:///private/tmp/other'};
 try{await assert.rejects(phase==='bind'?f.lifecycle.bind(cap,widget.id):f.lifecycle.activate(cap),/original project changed/i);assert.equal(f.lifecycle.entries.get(cap).phase,phase==='bind'?'prepared':'bound');}
 finally{f.lifecycle.abandon(cap);f.lifecycle.onStop();}
});
for(const phase of ['bind','activate']) test(`Python terminal ${phase} rejects a restarted local project host`,async()=>{
 const f=fixture(),{createLocalProjectApi}=require('../../ynx-workbench/lib/local-project-context');
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'/private/tmp/project',YNX_LOCAL_PROJECT_ID:'11111111-2222-4333-8444-555555555555'};
 let host=createLocalProjectApi({},class TerminalProcess {},env,'darwin');f.lifecycle.context.getContext=async()=>host.getContext();
 const before=host.getContext(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);if(phase==='activate')await f.lifecycle.bind(cap,widget.id);
 host=createLocalProjectApi({},class TerminalProcess {},env,'darwin');const after=host.getContext();assert.equal(before.projectId,after.projectId);assert.notEqual(before.instanceId,after.instanceId);
 try{await assert.rejects(phase==='bind'?f.lifecycle.bind(cap,widget.id):f.lifecycle.activate(cap),/original project changed/i);assert.equal(f.lifecycle.entries.get(cap).phase,phase==='bind'?'prepared':'bound');}
 finally{f.lifecycle.abandon(cap);f.lifecycle.onStop();}
});
test('Python terminal exit cannot target a reused terminal ID after a host restart',async()=>{
 const f=fixture(),{createLocalProjectApi}=require('../../ynx-workbench/lib/local-project-context');
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'/private/tmp/project',YNX_LOCAL_PROJECT_ID:'11111111-2222-4333-8444-555555555555'};
 let host=createLocalProjectApi({},class TerminalProcess {},env,'darwin');f.lifecycle.context.getContext=async()=>host.getContext();
 const cap=await f.lifecycle.prepare('one'),original=f.create(cap);await f.lifecycle.bind(cap,original.id);await f.lifecycle.activate(cap);
 host=createLocalProjectApi({},class TerminalProcess {},env,'darwin');const newer=f.create(undefined);newer._terminalId=original.terminalId;
 try{await assert.rejects(f.registry.executeCommand(COMMANDS.finish,cap,0),/original project changed/i);assert.equal(newer.exitStatus,undefined);assert.equal(original.exitStatus,undefined);}
 finally{original.close();newer.close();f.lifecycle.onStop();}
});
test('Python terminal completion rejects a second live widget with the same terminal ID',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),original=f.create(cap);await f.lifecycle.bind(cap,original.id);await f.lifecycle.activate(cap);
 const newer=f.create(undefined);newer._terminalId=original.terminalId;
 try{await assert.rejects(f.registry.executeCommand(COMMANDS.finish,cap,0),/stale or invalid/i);assert.equal(newer.exitStatus,undefined);assert.equal(original.exitStatus,undefined);}
 finally{original.close();newer.close();f.lifecycle.onStop();}
});
test('Python terminal completion retains its original result when the terminal inventory is unavailable',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 Object.defineProperty(f.lifecycle.terminals,'all',{get(){return undefined;},configurable:true});
 try{await assert.rejects(f.registry.executeCommand(COMMANDS.finish,cap,0),/stale or invalid/i);assert.equal(widget.exitStatus,undefined);assert.equal(f.lifecycle.entries.get(cap).phase,'running');}
 finally{widget.close();f.lifecycle.onStop();}
});
test('Python terminal completion reserves its original request during a delayed host check',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 let release,entered,deliveries=0;const waiting=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});f.lifecycle.context.getContext=()=>{entered();return waiting;};
 const client=f.watcher.getTerminalClient.bind(f.watcher);f.watcher.getTerminalClient=()=>({onTerminalExitChanged(event){deliveries++;client().onTerminalExitChanged(event);}});
 const first=f.registry.executeCommand(COMMANDS.finish,cap,0);await started;
 try{await assert.rejects(f.registry.executeCommand(COMMANDS.finish,cap,0),/stale or invalid/i);assert.throws(()=>f.lifecycle.abandon(cap),/in progress/i);assert.equal(deliveries,0);
 release({mode:'local',workspace:'/private/tmp/project'});assert.equal(await first,true);assert.equal(deliveries,1);assert.equal(f.lifecycle.status(cap,0),true);
 }finally{release({mode:'local',workspace:'/private/tmp/project'});widget.close();f.lifecycle.onStop();}
});
test('Python terminal completion rejects a late host reply after its widget closes',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);await f.lifecycle.activate(cap);
 let release,entered,deliveries=0;const waiting=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});f.lifecycle.context.getContext=()=>{entered();return waiting;};
 f.watcher.getTerminalClient=()=>({onTerminalExitChanged(){deliveries++;}});const pending=f.registry.executeCommand(COMMANDS.finish,cap,0);await started;widget.close();release({mode:'local',workspace:'/private/tmp/project'});
 try{await assert.rejects(pending,/stale or invalid/i);assert.equal(deliveries,0);assert.equal(f.lifecycle.entries.has(cap),false);}finally{f.lifecycle.onStop();}
});
for(const [field,value] of [['type','node'],['request','attach'],['program','/private/tmp/project/other.py'],['cwd','/private/tmp/project/sub']])test(`Python terminal refuses a changed original launch ${field}`,async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);try{
  const session=f.sessions.get('one');session.configuration[field]=value;
  await assert.rejects(f.lifecycle.bind(cap,widget.id),/original session/);assert.equal(f.lifecycle.entries.get(cap).phase,'prepared');
 }finally{f.lifecycle.abandon(cap);f.lifecycle.onStop();}
});
test('Python terminal refuses a launch changed while activation context is pending',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);let release,entered;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);f.lifecycle.context.getContext=()=>{entered();return gate;};
 try{const pending=f.lifecycle.activate(cap);await started;f.sessions.get('one').configuration.program='/private/tmp/project/new.py';release({mode:'local',workspace:'/private/tmp/project'});
  await assert.rejects(pending,/original session/);assert.equal(f.lifecycle.entries.get(cap).phase,'bound');
 }finally{release({mode:'local',workspace:'/private/tmp/project'});f.lifecycle.abandon(cap);f.lifecycle.onStop();}
});
test('concurrent Python bindings cannot both accept one original capability',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);let release;
 const gate=new Promise(resolve=>release=resolve);f.lifecycle.context.getContext=()=>gate;
 const a=f.lifecycle.bind(cap,widget.id),b=f.lifecycle.bind(cap,widget.id);release({mode:'local',workspace:'/private/tmp/project'});
 const results=await Promise.allSettled([a,b]);assert.deepEqual(results.map(value=>value.status),['fulfilled','rejected']);assert.equal(results[0].value,true);assert.match(results[1].reason.message,/exact creation/);widget.close();f.lifecycle.onStop();
});
test('Python PTY cannot activate after its bound project changes',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);
 f.lifecycle.context.getContext=async()=>({mode:'local',workspace:'/private/tmp/other'});
 await assert.rejects(f.lifecycle.activate(cap),/project changed/);assert.equal(f.lifecycle.entries.get(cap).phase,'bound');f.lifecycle.abandon(cap);f.lifecycle.onStop();
});
test('one Python terminal capability cannot activate twice concurrently',async()=>{
 const f=fixture(),cap=await f.lifecycle.prepare('one'),widget=f.create(cap);await f.lifecycle.bind(cap,widget.id);let release;
 const gate=new Promise(resolve=>release=resolve);f.lifecycle.context.getContext=()=>gate;
 const a=f.lifecycle.activate(cap),b=f.lifecycle.activate(cap);release({mode:'local',workspace:'/private/tmp/project'});
 const results=await Promise.allSettled([a,b]);assert.deepEqual(results.map(value=>value.status),['fulfilled','rejected']);assert.equal(results[0].value,true);assert.match(results[1].reason.message,/stale/);widget.close();f.lifecycle.onStop();
});
test('official current-file Python command may omit folder but must resolve inside the admitted project',async()=>{
 const f=fixture(),session=f.sessions.get('one');
 session.options.workspaceFolderUri=undefined;
 session.configuration.program='/private/tmp/project/hello.py';
 const capability=await f.lifecycle.prepare('one');assert.ok(capability);f.lifecycle.abandon(capability);
 for(const program of ['/private/tmp/project-other/hello.py','/private/tmp/project/../foreign/hello.py','hello.py']) {
  session.configuration.program=program;await assert.rejects(f.lifecycle.prepare('one'),/current local/);
 }
 session.configuration.program='/private/tmp/project/hello.py';session.configuration.cwd='/private/tmp/foreign';
 await assert.rejects(f.lifecycle.prepare('one'),/current local/);
 session.configuration.cwd='/private/tmp/project';session.options.workspaceFolderUri='file:///private/tmp/foreign';
 await assert.rejects(f.lifecycle.prepare('one'),/current local/);f.lifecycle.onStop();
});
test('ordinary real terminal disposal retains upstream behavior; shutdown drops only owned pending UI',async()=>{
 const f=fixture(),normal=f.create(undefined),cap=await f.lifecycle.prepare('one'),pending=f.create(cap);await f.lifecycle.bind(cap,pending.id);
 let normalClose;normal.onTerminalDidClose(widget=>normalClose=widget.exitStatus);normal.dispose();assert.equal(normal.killCalls,1);assert.deepEqual(normalClose,{code:undefined,reason:4});
 f.lifecycle.onStop();assert.equal(pending.isDisposed,true);assert.equal(f.lifecycle.entries.size,0);assert.throws(()=>f.lifecycle.finish(cap,0),/stale/);
});

// TEST_ONLY transport/command scheduling, with the actual production adapter
// and its owned creation helper. This is not native Python or GUI acceptance.
async function asyncPythonAdapterFixture(options={}) {
 const helper=require('../../ynx-workbench/lib/python-terminal-creation');helper.registerCompiledCreationContract(helper.CONTRACT);
 const sockets=[],factories=new Map(),calls=[],errors=[],events=new Emitter();let sessionNumber=0;
 const socketFactory=()=>{const socket=new NodeEmitter();socket.destroyed=false;socket.writableLength=0;socket.setEncoding=()=>{};socket.write=raw=>{const message=JSON.parse(raw);calls.push({id:message.op,socket,...(message.op==='input'?{data:message.data}:{})});options.onWrite?.(message,socket);if(message.op==='start')queueMicrotask(()=>socket.emit('data',JSON.stringify({kind:'ready'})+'\n'));if(message.op==='stop'&&!options.manualStop)socket.emit('data',JSON.stringify({kind:'stop-result'})+'\n');};socket.end=()=>{socket.destroyed=true;};sockets.push(socket);if(!options.manualConnect)queueMicrotask(()=>socket.emit('connect'));return socket;};
 const api={EventEmitter:Emitter,DebugAdapterInlineImplementation:class{constructor(value){Object.assign(this,value);}},debug:{registerDebugAdapterDescriptorFactory(type,factory){factories.set(type,factory);return{dispose(){}};},onDidTerminateDebugSession:events.event},commands:{executeCommand(id,...args){calls.push({id,args});return options.command?.(id,args)??Promise.resolve(true);}},window:{showErrorMessage:message=>options.onNotice?.(message),createTerminal(input){helper.takeCreationAttributes(input);calls.push({id:'createTerminal'});options.onPty?.(input.pty);if(options.openImmediately)input.pty.open({columns:80,rows:24});const terminal={id:{promise:options.idPromise??Promise.resolve('OWNED_TERMINAL')},show(){calls.push({id:'showTerminal'});}};return terminal;}}};
 const module={exports:{}},source=readFileSync(new URL('../../ynx-workbench/lib/plugin-vscode-init-adapter.js',import.meta.url),'utf8');
 vm.runInNewContext(source,{module,exports:module.exports,require:id=>id==='node:net'?{connect:socketFactory}:id==='./python-terminal-creation'?helper:require(id),process,Buffer,setTimeout,clearTimeout,console:{error:(...args)=>errors.push(args)}});
 module.exports.adaptLocalDebugging(api,{YNX_WORKSPACE_MODE:'local',YNX_DEBUG_SOCKET:'/TEST_ONLY/debug.sock',YNX_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_DEBUG_PROJECT:'TEST_ONLY',YNX_LOCAL_PROJECT_ID:'TEST_ONLY'});
 const registration=api.debug.registerDebugAdapterDescriptorFactory('debugpy',{createDebugAdapterDescriptor:options.descriptor??(async()=>({command:'/TEST_ONLY/python',args:[]}))});
 const open=async(session={id:'OWNED_SESSION_'+(++sessionNumber),configuration:{type:'debugpy',request:'launch',console:'integratedTerminal'}})=>{const adapter=await factories.get('debugpy').createDebugAdapterDescriptor(session);return {session,adapter,socket:sockets.at(-1),request(){this.socket.emit('data',JSON.stringify({kind:'dap',message:{type:'request',seq:1,command:'runInTerminal',arguments:{kind:'integrated'}}})+'\n');},cancel(){events.fire(session);}};};
 return{open,calls,errors,sockets,registration,terminate:session=>events.fire(session),dispose(){registration.dispose();for(const socket of sockets)socket.end();events.dispose();}};
}
const flushPythonCallbacks=async()=>{await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));};

test('Python supervisor start write failure rejects the original session without escaping the socket callback',async()=>{
 const original=Error('start transport failed'),f=await asyncPythonAdapterFixture({manualConnect:true,onWrite(message){if(message.op==='start')throw original;}});
 try{const pending=f.open();const outcome=pending.then(()=>undefined,error=>error);await flushPythonCallbacks();
  assert.doesNotThrow(()=>f.sockets[0].emit('connect'));assert.equal(await outcome,original);assert.equal(f.calls.filter(call=>call.id==='start').length,1);
 }finally{f.dispose();}
});
test('Python DAP write failure answers the pending request and closes the original session',async()=>{
 const original=Error('DAP transport failed'),f=await asyncPythonAdapterFixture({onWrite(message){if(message.op==='dap')throw original;}});
 try{const run=await f.open(),messages=[];run.adapter.onDidSendMessage(message=>messages.push(message));
  assert.doesNotThrow(()=>run.adapter.handleMessage({type:'request',seq:41,command:'next'}));await flushPythonCallbacks();
  assert.equal(messages.filter(message=>message.type==='response'&&message.request_seq===41&&message.success===false).length,1);
  assert.equal(messages.filter(message=>message.event==='terminated').length,1);assert.ok(f.errors.some(args=>args.includes(original)));assert.equal(f.calls.filter(call=>call.id==='dap').length,1);
 }finally{f.dispose();}
});
test('a closed Python debug transport fails the pending DAP request without dispatch',async()=>{
 for(const field of ['destroyed','writableEnded']){const f=await asyncPythonAdapterFixture();
  try{const run=await f.open(),messages=[];run.adapter.onDidSendMessage(message=>messages.push(message));run.socket[field]=true;
   run.adapter.handleMessage({type:'request',seq:42,command:'continue'});await flushPythonCallbacks();
   assert.equal(messages.filter(message=>message.type==='response'&&message.request_seq===42&&message.success===false).length,1);
   assert.equal(messages.filter(message=>message.event==='terminated').length,1);assert.equal(f.calls.filter(call=>call.id==='dap').length,0);
  }finally{f.dispose();}
 }
});
test('an oversized Python DAP request is rejected before supervisor dispatch',async()=>{
 const f=await asyncPythonAdapterFixture();
 try{const run=await f.open(),messages=[];run.adapter.onDidSendMessage(message=>messages.push(message));
  run.adapter.handleMessage({type:'request',seq:43,command:'evaluate',arguments:{expression:'x'.repeat(8*1024*1024)}});await flushPythonCallbacks();
  assert.equal(f.calls.filter(call=>call.id==='dap').length,0);assert.equal(messages.filter(message=>message.type==='response'&&message.request_seq===43&&message.success===false).length,1);
 }finally{f.dispose();}
});
test('a saturated Python DAP transport stops without replaying the request',async()=>{
 const f=await asyncPythonAdapterFixture({onWrite(message,socket){if(message.op==='dap')socket.writableLength=8*1024*1024+1;}});
 try{const run=await f.open(),messages=[];run.adapter.onDidSendMessage(message=>messages.push(message));
  run.adapter.handleMessage({type:'request',seq:44,command:'continue'});await flushPythonCallbacks();
  assert.equal(f.calls.filter(call=>call.id==='dap').length,1);assert.equal(messages.filter(message=>message.type==='response'&&message.request_seq===44&&message.success===false).length,1);
  assert.equal(messages.filter(message=>message.event==='terminated').length,1);
 }finally{f.dispose();}
});

test('Python cancellation before connection never dispatches start or stop',async()=>{
 const notices=[],f=await asyncPythonAdapterFixture({manualConnect:true,onNotice:message=>notices.push(message)}),session={id:'before-connect',configuration:{type:'debugpy',request:'launch',console:'internalConsole'}};
 try{const pending=f.open(session),rejected=assert.rejects(pending,/cancelled/i);await flushPythonCallbacks();assert.equal(f.sockets.length,1);f.terminate(session);await rejected;assert.equal(f.sockets[0].destroyed,true);f.sockets[0].emit('connect');await flushPythonCallbacks();assert.equal(f.calls.filter(item=>item.id==='start'||item.id==='stop').length,0);assert.deepEqual(notices,[]);}
 finally{f.dispose();}
});
test('Python adapter waits for the original stop response and surfaces cleanup failure',async()=>{
 for(const result of ['stop-result','error']){const notices=[],f=await asyncPythonAdapterFixture({manualStop:true,onNotice:message=>notices.push(message)});
  try{const run=await f.open();run.adapter.dispose();assert.equal(run.socket.destroyed,false);assert.equal(f.calls.filter(item=>item.id==='stop').length,1);
   run.socket.emit('data',JSON.stringify(result==='error'?{kind:'error',message:'cleanup failed'}:{kind:'stop-result'})+'\n');await flushPythonCallbacks();assert.equal(run.socket.destroyed,true);assert.equal(f.calls.filter(item=>item.id==='stop').length,1);assert.equal(notices.length,result==='error'?1:0);
  }finally{f.dispose();}
 }
});
test('Python stop transport loss reports an unconfirmed result without replay',async()=>{
 const notices=[],f=await asyncPythonAdapterFixture({manualStop:true,onNotice:message=>notices.push(message)});
 try{const run=await f.open();run.adapter.dispose();assert.equal(run.socket.destroyed,false);run.socket.emit('close');await flushPythonCallbacks();assert.equal(run.socket.destroyed,true);assert.equal(f.calls.filter(item=>item.id==='stop').length,1);assert.equal(notices.length,1);assert.match(notices[0],/unconfirmed/i);
  run.socket.emit('data','{"kind":"stop-result"}\n');assert.equal(f.calls.filter(item=>item.id==='stop').length,1);
 }finally{f.dispose();}
});
test('actual Python lifecycle rejection stops the adapter before it creates or starts a terminal',async()=>{
 for(const reason of ['replacement','timeout']){
  const owner=fixture();owner.lifecycle.contextTimeoutMs=20;let release,entered;const waiting=new Promise(resolve=>entered=resolve);
  owner.lifecycle.context.getContext=()=>{entered();return new Promise(resolve=>release=resolve);};
  const f=await asyncPythonAdapterFixture({command(id,args){if(id===COMMANDS.prepare)return owner.lifecycle.prepare(...args);}});
  try{
   const run=await f.open({id:'one',configuration:{type:'debugpy',request:'launch',console:'integratedTerminal'}});let terminated;const ended=new Promise(resolve=>terminated=resolve),messages=[];
   run.adapter.onDidSendMessage(value=>{messages.push(value);if(value.event==='terminated')terminated();});run.request();await waiting;
   if(reason==='replacement'){owner.sessions.set('one',{...owner.sessions.get('one')});release({mode:'local',workspace:'/private/tmp/project'});}
   await ended;if(reason==='timeout')release({mode:'local',workspace:'/private/tmp/project'});await flushPythonCallbacks();
   assert.equal(owner.lifecycle.entries.size,0);assert.equal(f.calls.some(value=>['createTerminal','showTerminal','terminal'].includes(value.id)),false);
   assert.equal(f.calls.filter(value=>value.id==='stop').length,1);assert.ok(messages.some(value=>value.event==='output'&&/session|timed out/i.test(value.body.output)));
  }finally{f.dispose();owner.lifecycle.onStop();}
 }
});

test('Python PTY opening waits for the original frontend binding before dispatch',async()=>{
 let release,entered;const waiting=new Promise(resolve=>entered=resolve),cap='55555555-5555-4555-8555-555555555555';
 const f=await asyncPythonAdapterFixture({openImmediately:true,command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.bind){entered();return new Promise(resolve=>release=resolve);}}});
 try{const run=await f.open();run.request();await waiting;assert.equal(f.calls.filter(x=>x.id==='terminal').length,0);assert.equal(f.calls.filter(x=>x.id==='resize').length,0);
  release(true);await flushPythonCallbacks();assert.equal(f.calls.filter(x=>x.id==='terminal').length,1);assert.equal(f.calls.filter(x=>x.id==='resize').length,1);run.cancel();
 }finally{f.dispose();}
});
test('rejected or cancelled Python binding never dispatches its already opened PTY',async()=>{
 for(const action of ['reject','cancel']){
  let release,entered;const waiting=new Promise(resolve=>entered=resolve),cap='66666666-6666-4666-8666-666666666666';
  const f=await asyncPythonAdapterFixture({openImmediately:true,command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.bind){entered();return new Promise(resolve=>release=resolve);}}});
  try{const run=await f.open();run.request();await waiting;if(action==='cancel')run.cancel();release(action==='reject'?false:true);await flushPythonCallbacks();
   assert.equal(f.calls.filter(x=>x.id==='terminal').length,0);assert.equal(f.calls.filter(x=>x.id==='resize').length,0);assert.equal(f.calls.filter(x=>x.id===COMMANDS.abandon).length,1);
  }finally{f.dispose();}
 }
});
test('Python PTY waits for original activation and cancellation never sends terminal',async()=>{
 for(const cancelled of [false,true]){
  let release,entered;const waiting=new Promise(resolve=>entered=resolve),cap='77777777-7777-4777-8777-777777777777';
  const f=await asyncPythonAdapterFixture({openImmediately:true,command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.activate){entered();return new Promise(resolve=>release=resolve);}}});
  try{const run=await f.open();run.request();await waiting;assert.equal(f.calls.filter(x=>x.id==='terminal').length,0);if(cancelled)run.cancel();release(true);await flushPythonCallbacks();
   assert.equal(f.calls.filter(x=>x.id==='terminal').length,cancelled?0:1);assert.equal(f.calls.filter(x=>x.id==='resize').length,cancelled?0:1);if(!cancelled)run.cancel();
  }finally{f.dispose();}
 }
});
test('Python terminal preserves typed input while original activation is pending',async()=>{
 let release,entered,pty;const waiting=new Promise(resolve=>entered=resolve),cap='88888888-8888-4888-8888-888888888888';
 const f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.activate){entered();return new Promise(resolve=>release=resolve);}}});
 try{const run=await f.open();run.request();await waiting;pty.handleInput('first');pty.handleInput('用户\n');assert.deepEqual(f.calls.filter(x=>x.id==='input'),[]);
  release(true);await flushPythonCallbacks();pty.handleInput('last');assert.deepEqual(f.calls.filter(x=>x.id==='input').map(x=>x.data),['first','用户\n','last']);run.cancel();
 }finally{f.dispose();}
});
test('Python terminal forwards a large Unicode input in protocol-sized chunks',async()=>{
 let pty;const cap='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();const text='a'.repeat(65535)+'😀末尾';pty.handleInput(text);
  const chunks=f.calls.filter(x=>x.id==='input').map(x=>x.data);assert.equal(run.socket.destroyed,false);assert.equal(chunks.join(''),text);assert.ok(chunks.every(chunk=>chunk.length<=65536&&!/[\uD800-\uDBFF]$/.test(chunk)));run.cancel();
 }finally{f.dispose();}
});
test('an active Python terminal accepts input larger than the pre-activation queue limit',async()=>{
 let pty;const cap='abcdefab-abcd-4abc-8abc-123456789abc',f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();const text='a'.repeat(1048576)+'😀';pty.handleInput(text);
  const chunks=f.calls.filter(x=>x.id==='input').map(x=>x.data);assert.equal(run.socket.destroyed,false);assert.equal(chunks.join(''),text);assert.ok(chunks.every(chunk=>chunk.length<=65536));run.cancel();
 }finally{f.dispose();}
});
test('Python input events splitting a Unicode character are joined before PTY transport',async()=>{
 let pty;const cap='12345678-abcd-4abc-8abc-123456789abc',f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();pty.handleInput('start\ud83d');pty.handleInput('\ude00end');
  const chunks=f.calls.filter(x=>x.id==='input').map(x=>x.data);assert.equal(chunks.join(''),'start😀end');assert.ok(chunks.every(chunk=>!/[\uD800-\uDBFF]$/.test(chunk)&&! /^[\uDC00-\uDFFF]/.test(chunk)));run.cancel();
 }finally{f.dispose();}
});
test('a Unicode character split across Python activation is not corrupted',async()=>{
 let pty,release,entered;const waiting=new Promise(resolve=>entered=resolve),cap='12345678-abcd-4abc-8abc-23456789abcd';
 const f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.activate){entered();return new Promise(resolve=>release=resolve);}}});
 try{const run=await f.open();run.request();await waiting;pty.handleInput('start\ud83d');release(true);await flushPythonCallbacks();pty.handleInput('\ude00end');
  const chunks=f.calls.filter(x=>x.id==='input').map(x=>x.data);assert.equal(chunks.join(''),'start😀end');assert.ok(chunks.every(chunk=>!/[\uD800-\uDBFF]$/.test(chunk)&&! /^[\uDC00-\uDFFF]/.test(chunk)));run.cancel();
 }finally{f.dispose();}
});
test('production Python input chunks reach a real PTY and child process without Unicode loss',{skip:process.platform==='win32',timeout:30000},async()=>{
 const {createHash}=await import('node:crypto'),nodePty=require('node-pty'),payload='a'.repeat(65535)+'😀用户'+'b'.repeat(2031500)+'\n',bytes=Buffer.byteLength(payload);
 const program=`import sys,tty,hashlib\ntty.setraw(0)\nsys.stdout.write('READY\\n');sys.stdout.flush()\ndata=sys.stdin.buffer.read(${bytes})\nsys.stdout.write('HASH:'+hashlib.sha256(data).hexdigest()+'\\n');sys.stdout.flush()\n`;
 const child=nodePty.spawn('/usr/bin/python3',['-u','-c',program],{name:'xterm-256color',cols:80,rows:24,env:{PATH:'/usr/bin:/bin',TERM:'xterm-256color'}});let output='',editorPty,exited=false;
 const exit=new Promise(resolve=>child.onExit(value=>{exited=true;resolve(value);}));
 const ready=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('real PTY input timed out')),10000);child.onData(data=>{output+=data;if(output.includes('READY\n')){clearTimeout(timer);resolve();}});});
 const cap='dddddddd-dddd-4ddd-8ddd-dddddddddddd',f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>editorPty=value,onWrite(message){if(message.op==='input')child.write(message.data);},command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{await ready;const run=await f.open();run.request();await flushPythonCallbacks();editorPty.handleInput(payload.slice(0,65536));editorPty.handleInput(payload.slice(65536));
  const expected='HASH:'+createHash('sha256').update(payload).digest('hex');await new Promise((resolve,reject)=>{if(output.includes(expected))return resolve();const timer=setTimeout(()=>reject(Error('real PTY did not confirm original input')),10000);const subscription=child.onData(data=>{if(output.includes(expected)||data.includes(expected)){clearTimeout(timer);subscription.dispose();resolve();}});});
  assert.ok(output.includes(expected));assert.equal((await exit).exitCode,0);run.cancel();
 }finally{f.dispose();if(!exited)try{child.kill();}catch{}}
});
test('large Python input queued during activation is sent once in order',async()=>{
 let pty,release,entered;const cap='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',waiting=new Promise(resolve=>entered=resolve);
 const f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.activate){entered();return new Promise(resolve=>release=resolve);}}});
 try{const run=await f.open();run.request();await waiting;const text='a'.repeat(65535)+'😀末尾';pty.handleInput(text);pty.handleInput('后');assert.equal(f.calls.filter(x=>x.id==='input').length,0);
  release(true);await flushPythonCallbacks();const chunks=f.calls.filter(x=>x.id==='input').map(x=>x.data);assert.equal(chunks.join(''),text+'后');assert.ok(chunks.every(chunk=>chunk.length<=65536&&!/[\uD800-\uDBFF]$/.test(chunk)));run.cancel();
 }finally{f.dispose();}
});
test('a partial Python input transport failure closes without replaying earlier chunks',async()=>{
 let pty,writes=0;const failure=Error('original input transport unknown'),cap='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
 const f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,onWrite(message){if(message.op==='input'&&++writes===2)throw failure;},command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();pty.handleInput('a'.repeat(65537));pty.handleInput('must not replay');await flushPythonCallbacks();
  assert.equal(writes,2);assert.equal(run.socket.destroyed,true);assert.deepEqual(f.calls.filter(x=>x.id==='input').map(x=>x.data.length),[65536,1]);
 }finally{f.dispose();}
});
test('Python input and stop transport failures retain the original error and still close the session',async()=>{
 let pty,inputs=0,stops=0;const primary=Error('original input failed'),cleanup=Error('original stop failed'),cap='bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
 const f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,onWrite(message){if(message.op==='input'){inputs++;throw primary;}if(message.op==='stop'){stops++;throw cleanup;}},command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open(),events=[];run.adapter.onDidSendMessage(value=>events.push(value));run.request();await flushPythonCallbacks();assert.doesNotThrow(()=>pty.handleInput('original'));await flushPythonCallbacks();
  assert.equal(inputs,1);assert.equal(stops,1);assert.equal(run.socket.destroyed,true);assert.ok(events.some(value=>value.event==='output'&&value.body.output.includes(primary.message)));assert.ok(f.errors.some(args=>args.includes(cleanup)));
 }finally{f.dispose();}
});
test('Python terminal stops an unbounded transport backlog without replaying input',async()=>{
 for(const queued of [false,true]){
  let pty,release,entered;const cap='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',waiting=new Promise(resolve=>entered=resolve);
  const f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,onWrite(message,socket){if(message.op==='input')socket.writableLength=8*1024*1024+1;},command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.activate&&queued){entered();return new Promise(resolve=>release=resolve);}}});
  try{const run=await f.open(),events=[];run.adapter.onDidSendMessage(value=>events.push(value));run.request();if(queued)await waiting;else await flushPythonCallbacks();pty.handleInput('a'.repeat(65537));if(queued)release(true);await flushPythonCallbacks();pty.handleInput('must not replay');await flushPythonCallbacks();
   assert.equal(f.calls.filter(x=>x.id==='input').length,1);assert.equal(run.socket.destroyed,true);assert.ok(events.some(value=>value.event==='output'&&/backlog/i.test(value.body.output)));
  }finally{f.dispose();}
 }
});
test('Python input on a closed transport ends the original session instead of disappearing',async()=>{
 let pty;const cap='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open(),events=[];run.adapter.onDidSendMessage(value=>events.push(value));run.request();await flushPythonCallbacks();
  run.socket.destroyed=true;pty.handleInput('must not disappear');await flushPythonCallbacks();
  assert.equal(f.calls.filter(x=>x.id==='input').length,0);assert.ok(events.some(value=>value.event==='output'&&/transport.*closed/i.test(value.body.output)));assert.ok(events.some(value=>value.event==='terminated'));
 }finally{f.dispose();}
});
test('Python terminal controls cannot write to an already ended transport',async()=>{
 for(const control of ['input','resize']){
  let pty;const cap='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
  try{const run=await f.open(),events=[];run.adapter.onDidSendMessage(value=>events.push(value));run.request();await flushPythonCallbacks();
   const before=f.calls.filter(call=>call.id===control).length;run.socket.writableEnded=true;
   if(control==='input')pty.handleInput('original input');else pty.setDimensions({columns:101,rows:30});await flushPythonCallbacks();
   assert.equal(f.calls.filter(call=>call.id===control).length,before);assert.ok(events.some(value=>value.event==='output'&&/transport.*closed/i.test(value.body.output)));assert.ok(events.some(value=>value.event==='terminated'));
  }finally{f.dispose();}
 }
});
test('a Python activation completing on a closed transport cannot appear to start',async()=>{
 let release,entered;const waiting=new Promise(resolve=>entered=resolve),cap='ffffffff-ffff-4fff-8fff-ffffffffffff';
 const f=await asyncPythonAdapterFixture({openImmediately:true,command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.activate){entered();return new Promise(resolve=>release=resolve);}}});
 try{const run=await f.open(),events=[];run.adapter.onDidSendMessage(value=>events.push(value));run.request();await waiting;run.socket.destroyed=true;release(true);await flushPythonCallbacks();
  assert.equal(f.calls.filter(x=>x.id==='terminal').length,0);assert.ok(events.some(value=>value.event==='output'&&/transport.*closed/i.test(value.body.output)));assert.ok(events.some(value=>value.event==='terminated'));
 }finally{f.dispose();}
});
test('cancelled or oversized pending Python input is never dispatched',async()=>{
 for(const mode of ['cancel','overflow']){
  let release,entered,pty;const waiting=new Promise(resolve=>entered=resolve),cap='99999999-9999-4999-8999-999999999999';
  const f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.activate){entered();return new Promise(resolve=>release=resolve);}}});
  try{const run=await f.open();run.request();await waiting;pty.handleInput('retained until admission');
   if(mode==='cancel')run.cancel();else pty.handleInput('x'.repeat(1048576));release(true);await flushPythonCallbacks();
   assert.equal(f.calls.filter(x=>x.id==='terminal'||x.id==='input').length,0);assert.equal(run.socket.destroyed,true);
  }finally{f.dispose();}
 }
});

test('Python descriptor cancellation or factory disposal prevents late supervisor startup',async()=>{
 for(const retire of ['session','factory']){
  let reply,entered;
  const descriptor=new Promise(resolve=>reply=resolve);
  const creating=new Promise(resolve=>entered=resolve);
  const f=await asyncPythonAdapterFixture({descriptor:()=>{entered();return descriptor;}});
  try{
   const session={id:'pending',configuration:{type:'debugpy',request:'launch',console:'internalConsole'}};
   const launch=f.open(session);
   await creating;
   f.terminate({...session,id:'unrelated'});
   if(retire==='session')f.terminate(session);
   else f.registration.dispose();
   await assert.rejects(launch,/cancelled|retired/);
   reply({command:'/TEST_ONLY/python',args:[]});
   await flushPythonCallbacks();
   assert.deepEqual(f.calls,[]);
  }finally{f.dispose();}
 }
});

test('an unrelated Python termination leaves the descriptor request and running factory intact',async()=>{
 let reply,entered;
 const descriptor=new Promise(resolve=>reply=resolve),creating=new Promise(resolve=>entered=resolve);
 const f=await asyncPythonAdapterFixture({descriptor:()=>{entered();return descriptor;}});
 try{
  const launch=f.open();
  await creating;
  f.terminate({id:'unrelated'});
  reply({command:'/TEST_ONLY/python',args:[]});
  const run=await launch;
  assert.equal(f.calls.filter(x=>x.id==='start').length,1);
  f.registration.dispose();
  assert.equal(f.calls.filter(x=>x.id==='stop').length,1);
  assert.equal(run.socket.destroyed,true);
 }finally{f.dispose();}
});

test('cancelled Python late terminal preparation cannot create or show a Running widget',async()=>{
 let reply,entered;const preparing=new Promise(resolve=>entered=resolve),capability='11111111-1111-4111-8111-111111111111';
 const f=await asyncPythonAdapterFixture({command(id){if(id===COMMANDS.prepare){entered();return new Promise(resolve=>reply=resolve);}}});
 try{const run=await f.open();run.request();await preparing;run.cancel();reply(capability);await flushPythonCallbacks();
  assert.equal(f.calls.some(x=>x.id==='createTerminal'),false);assert.equal(f.calls.some(x=>x.id==='showTerminal'),false);
  assert.deepEqual(f.calls.filter(x=>x.id===COMMANDS.abandon).map(x=>x.args),[[capability]]);
 }finally{f.dispose();}
});
test('Python cancellation while creation admission is pending never sends the creation request',async()=>{
 let reply,entered;const admitting=new Promise(resolve=>entered=resolve),capability='55555555-5555-4555-8555-555555555555';
 const f=await asyncPythonAdapterFixture({command(id){if(id===COMMANDS.prepare)return Promise.resolve(capability);if(id===COMMANDS.beginCreation){entered();return new Promise(resolve=>reply=resolve);}}});
 try{const run=await f.open();run.request();await admitting;run.cancel();reply(true);await flushPythonCallbacks();
  assert.equal(f.calls.filter(x=>x.id===COMMANDS.beginCreation).length,1);assert.equal(f.calls.some(x=>x.id==='createTerminal'),false);assert.equal(f.calls.some(x=>x.id==='showTerminal'),false);
  assert.deepEqual(f.calls.filter(x=>x.id===COMMANDS.cancelCreation).map(x=>x.args),[[capability]]);
 }finally{f.dispose();}
});
test('confirmed admission cancelled before creation releases the original unused capability',async()=>{
 const owner=fixture(),notices=[];let cap,reply,entered;
 const admitted=new Promise(resolve=>entered=resolve);
 const f=await asyncPythonAdapterFixture({onNotice:message=>notices.push(message),command(id,args){
  if(id===COMMANDS.prepare)return owner.lifecycle.prepare('one').then(value=>(cap=value));
  if(id===COMMANDS.beginCreation){owner.lifecycle.beginCreation(...args);entered();return new Promise(resolve=>reply=resolve);}
  if(id===COMMANDS.abandon)return owner.lifecycle.abandon(...args);
  if(id===COMMANDS.cancelCreation)return owner.lifecycle.cancelCreation(...args);
 }});
 try{
  const run=await f.open();run.request();await admitted;run.cancel();reply(true);await flushPythonCallbacks();
  assert.equal(f.calls.some(call=>call.id==='createTerminal'),false);
  assert.equal(owner.lifecycle.entries.has(cap),false);assert.deepEqual(notices,[]);
 }finally{f.dispose();try{owner.lifecycle.onStop();}catch{}}
});
test('lost admission reply retains the original creation as unknown without replay',async()=>{
 const owner=fixture(),notices=[];let cap,reject,entered;
 const admitted=new Promise(resolve=>entered=resolve),lost=Error('admission reply lost');
 const f=await asyncPythonAdapterFixture({onNotice:message=>notices.push(message),command(id,args){
  if(id===COMMANDS.prepare)return owner.lifecycle.prepare('one').then(value=>(cap=value));
  if(id===COMMANDS.beginCreation){owner.lifecycle.beginCreation(...args);entered();return new Promise((_,fail)=>reject=fail);}
  if(id===COMMANDS.abandon)return owner.lifecycle.abandon(...args);
  if(id===COMMANDS.cancelCreation)return owner.lifecycle.cancelCreation(...args);
 }});
 try{
  const run=await f.open();run.request();await admitted;run.cancel();reject(lost);await flushPythonCallbacks();
  assert.equal(f.calls.some(call=>call.id==='createTerminal'),false);
  assert.equal(f.calls.some(call=>call.id===COMMANDS.cancelCreation),false);
  assert.equal(owner.lifecycle.entries.get(cap)?.phase,'creation-unknown');assert.equal(notices.length,1);
 }finally{f.dispose();try{owner.lifecycle.onStop();}catch{}}
});
test('stalled admission reports uncertainty once and later retires a confirmed unused capability',{timeout:4000},async()=>{
 const owner=fixture(),notices=[];let cap,reply,entered;
 const admitted=new Promise(resolve=>entered=resolve);
 const f=await asyncPythonAdapterFixture({onNotice:message=>notices.push(message),command(id,args){
  if(id===COMMANDS.prepare)return owner.lifecycle.prepare('one').then(value=>(cap=value));
  if(id===COMMANDS.beginCreation){owner.lifecycle.beginCreation(...args);entered();return new Promise(resolve=>reply=resolve);}
  if(id===COMMANDS.abandon)return owner.lifecycle.abandon(...args);
  if(id===COMMANDS.cancelCreation)return owner.lifecycle.cancelCreation(...args);
 }});
 try{
  const run=await f.open();run.request();await admitted;run.cancel();await new Promise(resolve=>setTimeout(resolve,1650));
  assert.equal(notices.length,1);assert.match(notices[0],/unconfirmed/i);assert.equal(owner.lifecycle.entries.has(cap),true);
  reply(true);await flushPythonCallbacks();assert.equal(owner.lifecycle.entries.has(cap),false);assert.equal(notices.length,1);
 }finally{f.dispose();try{owner.lifecycle.onStop();}catch{}}
});
test('unused creation cancellation cannot retire an observed or unknown terminal',async()=>{
 const owner=fixture(),cap=await owner.lifecycle.prepare('one'),unknown=await owner.lifecycle.prepare('two');let widget;
 try{
  owner.lifecycle.beginCreation(cap);widget=owner.create(cap,true,false);
  assert.throws(()=>owner.lifecycle.cancelCreation(cap),/unconfirmed/);
  assert.equal(widget.isDisposed,false);assert.equal(owner.lifecycle.entries.has(cap),true);
  owner.lifecycle.beginCreation(unknown);assert.throws(()=>owner.lifecycle.abandon(unknown),/unconfirmed/);
  assert.throws(()=>owner.lifecycle.cancelCreation(unknown),/unconfirmed/);assert.equal(owner.lifecycle.entries.has(unknown),true);
 }finally{if(widget&&!widget.isDisposed)widget.dispose();try{owner.lifecycle.onStop();}catch{}}
});
test('Python terminal creation admission precedes its single create and bind calls',async()=>{
 const capability='66666666-6666-4666-8666-666666666666',f=await asyncPythonAdapterFixture({command:id=>id===COMMANDS.prepare?Promise.resolve(capability):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();const ids=f.calls.map(call=>call.id);
  assert.equal(ids.filter(id=>id===COMMANDS.beginCreation).length,1);assert.equal(ids.filter(id=>id==='createTerminal').length,1);
  assert.ok(ids.indexOf(COMMANDS.prepare)<ids.indexOf(COMMANDS.beginCreation));assert.ok(ids.indexOf(COMMANDS.beginCreation)<ids.indexOf('createTerminal'));assert.ok(ids.indexOf('createTerminal')<ids.indexOf(COMMANDS.bind));run.cancel();
 }finally{f.dispose();}
});

test('cancel after plugin creation retains the original late widget until its start settles',async()=>{
 const owner=fixture();let cap,widget;
 const f=await asyncPythonAdapterFixture({idPromise:new Promise(()=>{}),command(id,args){
  if(id===COMMANDS.prepare)return owner.lifecycle.prepare('one').then(value=>(cap=value));
  if(id===COMMANDS.beginCreation)return owner.lifecycle.beginCreation(...args);
  if(id===COMMANDS.abandon)return owner.lifecycle.abandon(...args);
 }});
 try{
  const run=await f.open();run.request();await flushPythonCallbacks();
  assert.equal(f.calls.filter(call=>call.id==='createTerminal').length,1);run.cancel();await flushPythonCallbacks();
  assert.equal(owner.lifecycle.entries.get(cap)?.phase,'creation-unknown');
  widget=owner.create(cap,true,false);assert.equal(widget.isDisposed,false);
  widget.createTerminal=async()=>77;widget.resizeTerminalProcess=()=>{};widget.connectTerminalProcess=()=>{};widget.shellTerminalServer.onAttachAttempted=async()=>{};
  await widget.start();for(let i=0;i<10&&!widget.isDisposed;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(widget.isDisposed,true);assert.equal(widget.killCalls,1);assert.equal(owner.lifecycle.entries.has(cap),false);
  assert.equal(f.calls.some(call=>call.id==='showTerminal'),false);
 }finally{if(widget&&!widget.isDisposed)widget.dispose();f.dispose();try{owner.lifecycle.onStop();}catch{}}
});
test('plugin cancellation after the widget arrives does not race its undispatched start',async()=>{
 const owner=fixture();let cap,widget;
 const f=await asyncPythonAdapterFixture({idPromise:new Promise(()=>{}),onPty(){widget=owner.create(cap,true,false);},command(id,args){
  if(id===COMMANDS.prepare)return owner.lifecycle.prepare('one').then(value=>(cap=value));
  if(id===COMMANDS.beginCreation)return owner.lifecycle.beginCreation(...args);
  if(id===COMMANDS.abandon)return owner.lifecycle.abandon(...args);
 }});
 try{
  const run=await f.open();run.request();await flushPythonCallbacks();assert.ok(widget);run.cancel();await flushPythonCallbacks();
  assert.equal(widget.isDisposed,false);assert.equal(owner.lifecycle.entries.get(cap)?.phase,'creation-unknown');
  widget.createTerminal=async()=>77;widget.resizeTerminalProcess=()=>{};widget.connectTerminalProcess=()=>{};widget.shellTerminalServer.onAttachAttempted=async()=>{};
  await widget.start();for(let i=0;i<10&&!widget.isDisposed;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(widget.isDisposed,true);assert.equal(widget.killCalls,1);assert.equal(owner.lifecycle.entries.has(cap),false);
  assert.equal(f.calls.some(call=>call.id==='showTerminal'),false);
 }finally{if(widget&&!widget.isDisposed)widget.dispose();f.dispose();try{owner.lifecycle.onStop();}catch{}}
});

test('Python cancellation during terminal identity resolution cannot bind or show its old widget',async()=>{
 let reply;const identity=new Promise(resolve=>reply=resolve),cap='22222222-2222-4222-8222-222222222222';
 const f=await asyncPythonAdapterFixture({idPromise:identity,command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();assert.equal(f.calls.filter(x=>x.id==='createTerminal').length,1);run.cancel();reply('OLD_TERMINAL');await flushPythonCallbacks();
  assert.equal(f.calls.some(x=>x.id===COMMANDS.bind),false);assert.equal(f.calls.some(x=>x.id==='showTerminal'),false);assert.deepEqual(f.calls.filter(x=>x.id===COMMANDS.abandon).map(x=>x.args),[[cap]]);
 }finally{f.dispose();}
});

test('Python cancellation during bind ignores queued data and exit without completing another run',async()=>{
 let reply,entered;const binding=new Promise(resolve=>entered=resolve),cap='33333333-3333-4333-8333-333333333333';
 const f=await asyncPythonAdapterFixture({command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.bind){entered();return new Promise(resolve=>reply=resolve);}}});
 try{const old=await f.open();old.request();await binding;
  old.socket.emit('data',JSON.stringify({kind:'terminalData',data:'obsolete output'})+'\n'+JSON.stringify({kind:'terminalExit',exitCode:0})+'\n');
  old.cancel();const newer=await f.open();const messages=[];newer.adapter.onDidSendMessage(m=>messages.push(m));reply(true);await flushPythonCallbacks();
  assert.equal(f.calls.some(x=>x.id==='showTerminal'),false);assert.equal(f.calls.some(x=>x.id===COMMANDS.finish),false);assert.deepEqual(messages,[]);assert.equal(newer.socket.destroyed,false);
  assert.deepEqual(f.calls.filter(x=>x.id===COMMANDS.abandon).map(x=>x.args),[[cap]]);newer.cancel();
 }finally{f.dispose();}
});

for(const terminal of [false,true])test(`Python debugger reports termination once when adapter exits ${terminal?'after terminal drain':'without a terminal'}`,async()=>{
 const cap='44444444-4444-4444-8444-444444444444',f=await asyncPythonAdapterFixture({command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open(),messages=[];run.adapter.onDidSendMessage(value=>messages.push(value));
  if(terminal){run.request();await flushPythonCallbacks();}
  const frames=[{kind:'dap',message:{type:'event',seq:0,event:'terminated'}},...(terminal?[{kind:'terminalExit',exitCode:0}]:[]),{kind:'exit',code:0}];
  run.socket.emit('data',frames.map(frame=>JSON.stringify(frame)).join('\n')+'\n');await flushPythonCallbacks();
  assert.equal(messages.filter(value=>value.event==='terminated').length,1);
  if(terminal)assert.equal(f.calls.filter(value=>value.id===COMMANDS.finish).length,1);
 }finally{f.dispose();}
});
test('Python graceful debugger termination still drains real terminal tail and its exit status',async()=>{
 const cap='44444444-4444-4444-8444-444444444444';const f=await asyncPythonAdapterFixture({command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();const messages=[];run.adapter.onDidSendMessage(m=>messages.push(m));run.request();await flushPythonCallbacks();assert.equal(f.calls.filter(x=>x.id==='showTerminal').length,1);
  run.socket.emit('data',JSON.stringify({kind:'dap',message:{type:'event',seq:0,event:'terminated'}})+'\n'+JSON.stringify({kind:'terminalData',data:'final output'})+'\n'+JSON.stringify({kind:'terminalExit',exitCode:17})+'\n');await flushPythonCallbacks();
  assert.deepEqual(f.calls.filter(x=>x.id===COMMANDS.finish).map(x=>x.args),[[cap,17]]);assert.ok(messages.some(x=>x.event==='terminated'));run.adapter.dispose();
  assert.equal(f.calls.some(x=>x.id===COMMANDS.abandon),false);
 }finally{f.dispose();}
});
test('a falsy Python terminal finish failure ends the debug session and preserves its original failure',async()=>{
 const cap='44444444-4444-4444-8444-444444444444',f=await asyncPythonAdapterFixture({command:id=>id===COMMANDS.prepare?Promise.resolve(cap):id===COMMANDS.finish?Promise.reject(null):id===COMMANDS.status?Promise.resolve(false):undefined});
 try{const run=await f.open(),messages=[];run.adapter.onDidSendMessage(value=>messages.push(value));run.request();await flushPythonCallbacks();run.socket.emit('data',JSON.stringify({kind:'terminalExit',exitCode:0})+'\n');await flushPythonCallbacks();
  assert.ok(messages.some(value=>value.event==='output' && /unconfirmed/i.test(value.body.output)));assert.ok(messages.some(value=>value.event==='terminated'));assert.ok(f.errors.some(args=>args.includes(null)));assert.equal(f.calls.filter(value=>value.id===COMMANDS.finish).length,1);
 }finally{f.dispose();}
});
test('Python terminal exit requires an explicit acknowledgement and never abandons an unknown outcome',async()=>{
 for(const receipt of [false,undefined]){
  const cap='44444444-4444-4444-8444-444444444444',f=await asyncPythonAdapterFixture({command:id=>id===COMMANDS.prepare?Promise.resolve(cap):id===COMMANDS.finish?Promise.resolve(receipt):id===COMMANDS.status?Promise.resolve(false):undefined});
  try{const run=await f.open(),messages=[];run.adapter.onDidSendMessage(value=>messages.push(value));run.request();await flushPythonCallbacks();run.socket.emit('data',JSON.stringify({kind:'terminalExit',exitCode:0})+'\n');await flushPythonCallbacks();
   assert.ok(messages.some(value=>value.event==='output' && /unconfirmed|not.*confirm/i.test(value.body.output)));assert.ok(messages.some(value=>value.event==='terminated'));assert.equal(f.calls.filter(value=>value.id===COMMANDS.finish).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.abandon).length,0);
  }finally{f.dispose();}
 }
});
test('lost Python finish reply is reconciled by a read-only exact-terminal status without replay',async()=>{
 const cap='44444444-4444-4444-8444-444444444444',lost=Error('original reply lost');let completed=false;
 const f=await asyncPythonAdapterFixture({command(id,args){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.finish){completed=true;return Promise.reject(lost);}if(id===COMMANDS.status){assert.deepEqual(args,[cap,17]);return Promise.resolve(completed);}}});
 try{const run=await f.open(),messages=[];run.adapter.onDidSendMessage(value=>messages.push(value));run.request();await flushPythonCallbacks();run.socket.emit('data',JSON.stringify({kind:'dap',message:{type:'event',event:'terminated'}})+'\n'+JSON.stringify({kind:'terminalExit',exitCode:17})+'\n');await flushPythonCallbacks();
  assert.equal(f.calls.filter(value=>value.id===COMMANDS.finish).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.status).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.abandon).length,0);assert.ok(messages.some(value=>value.event==='terminated'));assert.equal(messages.some(value=>value.event==='output' && /unconfirmed/i.test(value.body.output)),false);
 }finally{f.dispose();}
});
test('actual Python widget recovers a lost finish reply through the lifecycle status command',async()=>{
 const owner=fixture(),lost=Error('finish reply lost');let cap,widget;
 const f=await asyncPythonAdapterFixture({openImmediately:true,idPromise:Promise.resolve('plugin-terminal-1'),onPty(){widget=owner.create(cap);},command(id,args){
  if(id===COMMANDS.prepare)return owner.lifecycle.prepare('one').then(value=>(cap=value));
  if(id===COMMANDS.beginCreation)return owner.lifecycle.beginCreation(...args);
  if(id===COMMANDS.bind)return owner.lifecycle.bind(...args);
  if(id===COMMANDS.activate)return owner.lifecycle.activate(...args);
  if(id===COMMANDS.finish)return owner.registry.executeCommand(id,...args).then(()=>Promise.reject(lost));
  if(id===COMMANDS.status)return Promise.resolve(owner.lifecycle.status(...args));
 }});
 try{const run=await f.open(),messages=[];run.adapter.onDidSendMessage(value=>messages.push(value));run.request();await flushPythonCallbacks();
  run.socket.emit('data',JSON.stringify({kind:'dap',message:{type:'event',event:'terminated'}})+'\n'+JSON.stringify({kind:'terminalExit',exitCode:0})+'\n');await flushPythonCallbacks();
  assert.deepEqual(widget.exitStatus,{code:0,reason:2});assert.equal(owner.lifecycle.status(cap,0),true);assert.equal(f.calls.filter(value=>value.id===COMMANDS.finish).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.status).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.abandon).length,0);assert.ok(messages.some(value=>value.event==='terminated'));
  widget.close();assert.equal(widget.killCalls||0,0);
 }finally{f.dispose();owner.lifecycle.onStop();}
});
test('Python adapter retains its original terminal when the local host restarts before exit',async()=>{
 const owner=fixture(),{createLocalProjectApi}=require('../../ynx-workbench/lib/local-project-context');
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'/private/tmp/project',YNX_LOCAL_PROJECT_ID:'11111111-2222-4333-8444-555555555555'};
 let host=createLocalProjectApi({},class TerminalProcess {},env,'darwin'),cap,widget;owner.lifecycle.context.getContext=async()=>host.getContext();
 const f=await asyncPythonAdapterFixture({openImmediately:true,idPromise:Promise.resolve('plugin-terminal-1'),onPty(){widget=owner.create(cap);},command(id,args){
  if(id===COMMANDS.prepare)return owner.registry.executeCommand(id,'one').then(value=>(cap=value));
  if([COMMANDS.beginCreation,COMMANDS.bind,COMMANDS.activate,COMMANDS.finish,COMMANDS.status].includes(id))return owner.registry.executeCommand(id,...args);
 }});
 try{const run=await f.open(),messages=[];run.adapter.onDidSendMessage(value=>messages.push(value));run.request();await flushPythonCallbacks();
  assert.equal(owner.lifecycle.entries.get(cap).phase,'running');host=createLocalProjectApi({},class TerminalProcess {},env,'darwin');
  run.socket.emit('data',JSON.stringify({kind:'terminalExit',exitCode:0})+'\n');await flushPythonCallbacks();
  assert.equal(widget.exitStatus,undefined);assert.equal(widget.isDisposed,false);assert.equal(owner.lifecycle.entries.get(cap).phase,'running');
  assert.equal(f.calls.filter(value=>value.id===COMMANDS.finish).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.status).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.abandon).length,0);
  assert.ok(messages.some(value=>value.event==='output'&&/unconfirmed/i.test(value.body.output)),JSON.stringify(messages));widget.close();
 }finally{f.dispose();owner.lifecycle.onStop();}
});
test('a stalled Python status query reports an unconfirmed outcome without replay', {timeout:4000},async()=>{
 const cap='44444444-4444-4444-8444-444444444444',f=await asyncPythonAdapterFixture({command:id=>id===COMMANDS.prepare?Promise.resolve(cap):id===COMMANDS.finish?Promise.resolve(false):id===COMMANDS.status?new Promise(()=>{}):undefined});
 try{const run=await f.open();let completed;const ended=new Promise(resolve=>completed=resolve);run.adapter.onDidSendMessage(value=>{if(value.event==='terminated')completed();});run.request();await flushPythonCallbacks();run.socket.emit('data',JSON.stringify({kind:'terminalExit',exitCode:0})+'\n');await ended;
  assert.equal(f.calls.filter(value=>value.id===COMMANDS.finish).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.status).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.abandon).length,0);
 }finally{f.dispose();}
});
test('a stalled Python finish reply can be checked once without replaying it', {timeout:4000},async()=>{
 const cap='44444444-4444-4444-8444-444444444444',f=await asyncPythonAdapterFixture({command:id=>id===COMMANDS.prepare?Promise.resolve(cap):id===COMMANDS.finish?new Promise(()=>{}):id===COMMANDS.status?Promise.resolve(true):undefined});
 try{const run=await f.open();let completed;const ended=new Promise(resolve=>completed=resolve);run.adapter.onDidSendMessage(value=>{if(value.event==='terminated')completed();});run.request();await flushPythonCallbacks();run.socket.emit('data',JSON.stringify({kind:'dap',message:{type:'event',event:'terminated'}})+'\n'+JSON.stringify({kind:'terminalExit',exitCode:0})+'\n');await ended;
  assert.equal(f.calls.filter(value=>value.id===COMMANDS.finish).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.status).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.abandon).length,0);
 }finally{f.dispose();}
});
test('disposing during Python exit acknowledgement does not abandon or resend the original finish',async()=>{
 let resolve,entered;const waiting=new Promise(ok=>entered=ok),cap='44444444-4444-4444-8444-444444444444';
 const f=await asyncPythonAdapterFixture({command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.finish){entered();return new Promise(ok=>resolve=ok);}}});
 try{const run=await f.open();run.request();await flushPythonCallbacks();run.socket.emit('data',JSON.stringify({kind:'terminalExit',exitCode:0})+'\n');await waiting;run.adapter.dispose();await flushPythonCallbacks();
  assert.equal(f.calls.filter(value=>value.id===COMMANDS.abandon).length,0);resolve(true);await flushPythonCallbacks();assert.equal(f.calls.filter(value=>value.id===COMMANDS.finish).length,1);assert.equal(f.calls.filter(value=>value.id===COMMANDS.abandon).length,0);
 }finally{f.dispose();}
});

test('late Python prepare UNKNOWN is retained as the original error without affecting a newer session',async()=>{
 let reject,entered;const preparing=new Promise(resolve=>entered=resolve),unknown=Object.assign(Error('original prepare outcome UNKNOWN'),{code:'UNKNOWN'});
 const f=await asyncPythonAdapterFixture({command(id){if(id===COMMANDS.prepare){entered();return new Promise((_,bad)=>reject=bad);}}});
 try{const old=await f.open();old.request();await preparing;old.cancel();const newer=await f.open(),messages=[];newer.adapter.onDidSendMessage(m=>messages.push(m));reject(unknown);await flushPythonCallbacks();
  assert.ok(f.errors.some(args=>args.includes(unknown)));assert.deepEqual(messages,[]);assert.equal(newer.socket.destroyed,false);assert.equal(f.calls.some(x=>x.id==='createTerminal'),false);newer.cancel();
 }finally{f.dispose();}
});

test('late Python creation cleanup UNKNOWN is retained and is not retried or reported as process success',async()=>{
 let reply,entered;const preparing=new Promise(resolve=>entered=resolve),unknown=Object.assign(Error('original abandonment UNKNOWN'),{code:'UNKNOWN'}),cap='55555555-5555-4555-8555-555555555555';
 const f=await asyncPythonAdapterFixture({command(id){if(id===COMMANDS.prepare){entered();return new Promise(resolve=>reply=resolve);}if(id===COMMANDS.abandon)return Promise.reject(unknown);}});
 try{const run=await f.open();run.request();await preparing;run.cancel();reply(cap);await flushPythonCallbacks();run.adapter.dispose();await flushPythonCallbacks();
  assert.ok(f.errors.some(args=>args.includes(unknown)));assert.equal(f.calls.filter(x=>x.id===COMMANDS.abandon).length,1);assert.equal(f.calls.some(x=>x.id==='createTerminal'||x.id===COMMANDS.finish),false);
 }finally{f.dispose();}
});
test('Python session retirement restores thread handlers even when an observer cannot be disposed',async()=>{
 const f=fixture(),session=f.sessions.get('one'),failure=Error('observer cleanup failed'),disposed=[];
 const handle=()=>{},schedule=()=>{};session.handleThread=handle;session.scheduleUpdateThreads=schedule;session.updateThreads=()=>{};
 session.connection={on(name){return {dispose(){disposed.push(name);if(name==='exited')throw failure;}};}};
 f.lifecycle.installThreadLifecycle(session);assert.notEqual(session.handleThread,handle);
 assert.throws(()=>f.lifecycle.releaseThreadLifecycle(session),error=>error===failure);
 assert.deepEqual(disposed,['exited','terminated']);assert.equal(session.handleThread,handle);assert.equal(session.scheduleUpdateThreads,schedule);
 assert.throws(()=>f.lifecycle.installThreadLifecycle(session),error=>error===failure);assert.equal(session.handleThread,handle);
 session.connection=undefined;assert.throws(()=>f.lifecycle.onStop(),/not fully confirmed/);assert.equal(session.handleThread,handle);
});
test('Python coalesced thread refresh propagates synchronous failure to every waiter and permits retry',async()=>{
 const f=fixture(),session=f.sessions.get('one'),failure=Error('original thread refresh failure');let calls=0;
 session.handleThread=()=>{};session.scheduleUpdateThreads=()=>{};session.updateThreads=()=>{calls++;if(calls===1)throw failure;return Promise.resolve('retried');};
 f.lifecycle.installThreadLifecycle(session);
 try {
  const first=session.scheduleUpdateThreads(),second=session.scheduleUpdateThreads();
  const results=await Promise.allSettled([first,second]);
  assert.deepEqual(results.map(value=>value.status),['rejected','rejected']);assert.equal(results[0].reason,failure);assert.equal(results[1].reason,failure);
  assert.equal(await session.scheduleUpdateThreads(),'retried');assert.equal(calls,2);
 } finally {f.lifecycle.onStop();}
});
test('Python thread exit does not cancel a refresh while an existing thread remains',async()=>{
 const f=fixture(),session=f.sessions.get('one'),threads=new Map([[1,{}],[2,{}]]);let calls=0;
 Object.defineProperty(session,'threadCount',{get:()=>threads.size});
 session.handleThread=({body})=>{if(body.reason==='exited')threads.delete(body.threadId);};
 session.scheduleUpdateThreads=()=>{};session.updateThreads=()=>{calls++;return Promise.resolve('live');};
 f.lifecycle.installThreadLifecycle(session);
 try {
  const pending=session.scheduleUpdateThreads();session.handleThread({body:{reason:'exited',threadId:1}});
  assert.equal(await pending,'live');assert.equal(calls,1);assert.equal(session.threadCount,1);
  const obsolete=session.scheduleUpdateThreads();session.handleThread({body:{reason:'exited',threadId:2}});
  assert.equal(await obsolete,undefined);assert.equal(calls,1);
 } finally {f.lifecycle.onStop();}
});
test('Python terminal ignores transient zero sizes and bounds oversized resize requests',async()=>{
 let pty;const messages=[],cap='abcdefab-abcd-4abc-8abc-abcdefabcdef',f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,onWrite:message=>{if(message.op==='resize')messages.push(message);},command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();assert.equal(messages.length,1);messages.length=0;
  pty.setDimensions({columns:0,rows:24});pty.setDimensions({columns:80,rows:0});pty.setDimensions({columns:NaN,rows:24});assert.equal(messages.length,0);
  pty.setDimensions({columns:1400,rows:1200});pty.setDimensions({columns:101,rows:37});assert.deepEqual(messages,[{op:'resize',columns:1000,rows:1000},{op:'resize',columns:101,rows:37}]);assert.equal(run.socket.destroyed,false);run.cancel();
 }finally{f.dispose();}
});
test('Python PTY retains its last valid size while binding is pending',async()=>{
 let pty,release,entered;const messages=[],waiting=new Promise(resolve=>{entered=resolve;}),cap='abcdefab-abcd-4abc-8abc-123456abcdef';
 const f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,onWrite:message=>{if(message.op==='resize')messages.push(message);},command(id){if(id===COMMANDS.prepare)return Promise.resolve(cap);if(id===COMMANDS.bind){entered();return new Promise(resolve=>{release=resolve;});}}});
 try{const run=await f.open();run.request();await waiting;pty.setDimensions({columns:120,rows:30});pty.setDimensions({columns:0,rows:0});release(true);await flushPythonCallbacks();assert.deepEqual(messages,[{op:'resize',columns:120,rows:30}]);run.cancel();}finally{f.dispose();}
});
test('Python PTY can start with no valid initial size and accepts a later resize',async()=>{
 let pty;const messages=[],cap='abcdefab-abcd-4abc-8abc-123456fedcba',f=await asyncPythonAdapterFixture({onPty:value=>pty=value,onWrite:message=>{if(message.op==='resize')messages.push(message);},command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();pty.open({columns:0,rows:0});await flushPythonCallbacks();assert.equal(f.calls.filter(x=>x.id==='terminal').length,1);assert.deepEqual(messages,[]);pty.setDimensions({columns:90,rows:25});assert.deepEqual(messages,[{op:'resize',columns:90,rows:25}]);run.cancel();}finally{f.dispose();}
});
test('Python terminal adapter and host controls drive a real macOS PTY',{skip:process.platform!=='darwin',timeout:10000},async t=>{
 const {forwardDebugTerminalControl}=await import('../../../desktop/local-debug-session.mjs'),native=require('node-pty'),cap='12345678-abcd-4abc-8abc-123456abcdef';let ended=false,output='',pty;const sizes=[];
 const child=native.spawn(process.execPath,['-e',"process.stdin.once('data',d=>{process.stdout.write('PTY_RESULT '+process.stdout.columns+' '+process.stdout.rows+' '+d.toString().trim(),()=>process.exit(7));});"],{name:'xterm',cols:80,rows:24,env:{PATH:'/usr/bin:/bin',TERM:'xterm'}});t.after(()=>{if(!ended)child.kill();});child.onData(data=>{output+=data;});const exited=new Promise(resolve=>child.onExit(event=>{ended=true;resolve(event);}));
 const f=await asyncPythonAdapterFixture({openImmediately:true,onPty:value=>pty=value,onWrite(message){if(message.op==='resize')sizes.push([message.columns,message.rows]);if(message.op==='resize'||message.op==='input')forwardDebugTerminalControl(message,child,ended);},command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();pty.setDimensions({columns:0,rows:24});pty.setDimensions({columns:1400,rows:1200});pty.setDimensions({columns:101,rows:37});pty.handleInput('hello\n');const result=await exited;
  assert.equal(result.exitCode,7);assert.match(output,/PTY_RESULT 101 37 hello/);assert.deepEqual(sizes,[[80,24],[1000,1000],[101,37]]);assert.equal(forwardDebugTerminalControl({op:'resize',columns:80,rows:24},child,true),true);run.cancel();
 }finally{f.dispose();}
});
test('Python terminal does not report exit zero when an older host reports a termination signal',async()=>{
 const cap='12345678-abcd-4abc-8abc-abcdef123456',f=await asyncPythonAdapterFixture({openImmediately:true,command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();run.socket.emit('data',JSON.stringify({kind:'terminalExit',exitCode:0,signal:15})+'\n');await flushPythonCallbacks();const finish=f.calls.find(item=>item.id===COMMANDS.finish);assert.ok(finish);assert.deepEqual(finish.args,[cap,undefined]);run.cancel();}finally{f.dispose();}
});
test('Python terminal preserves a normal zero exit when the PTY reports no signal',async()=>{
 const cap='12345678-abcd-4abc-8abc-abcdef654321',f=await asyncPythonAdapterFixture({openImmediately:true,command:id=>id===COMMANDS.prepare?Promise.resolve(cap):undefined});
 try{const run=await f.open();run.request();await flushPythonCallbacks();run.socket.emit('data',JSON.stringify({kind:'terminalExit',exitCode:0,signal:0})+'\n');await flushPythonCallbacks();const finish=f.calls.find(item=>item.id===COMMANDS.finish);assert.ok(finish);assert.deepEqual(finish.args,[cap,0]);run.cancel();}finally{f.dispose();}
});
test('an ignored Python thread-refresh failure does not terminate the frontend process',{timeout:10000},async()=>{
 const {spawnSync}=await import('node:child_process'),lifecyclePath=fileURLToPath(new URL('../../ynx-workbench/lib/python-terminal-lifecycle.js',import.meta.url)),nodePath=fileURLToPath(new URL('../node_modules',import.meta.url));
 const code=`const Module=require('module'),load=Module._load;Module._load=function(id,...args){if(id==='./python-terminal-widget')return{PythonTerminalWidget:class{}};return load.call(this,id,...args);};const {PythonTerminalLifecycle}=require(process.argv[1]);const lifecycle=new PythonTerminalLifecycle({}, {}, {}, {});const session={handleThread(){this.scheduleUpdateThreads();},scheduleUpdateThreads(){},updateThreads(){return Promise.reject(Error('original refresh failure'));}};lifecycle.installThreadLifecycle(session);session.handleThread({body:{reason:'started',threadId:1}});setTimeout(()=>{lifecycle.onStop();process.stdout.write('retained');},200);`;
 const child=spawnSync(process.execPath,['--unhandled-rejections=strict','-e',code,lifecyclePath],{encoding:'utf8',env:{...process.env,NODE_PATH:nodePath},timeout:5000});
 assert.equal(child.status,0,child.stderr);assert.equal(child.stdout,'retained');assert.match(child.stderr,/original refresh failure/);
});
test('Python terminal retirement disposes both listeners when the first cleanup fails',()=>{
 const f=fixture(),capability='44444444-4444-4444-8444-444444444444',failure=Error('original close listener cleanup failed'),disposed=[];
 f.lifecycle.entries.set(capability,{close:{dispose(){disposed.push('close');throw failure;}},open:{dispose(){disposed.push('open');}}});
 assert.throws(()=>f.lifecycle.release(capability),error=>error===failure);assert.deepEqual(disposed,['close','open']);assert.equal(f.lifecycle.entries.has(capability),false);f.lifecycle.onStop();
});
test('Python terminal retirement retains both cleanup failures and its original first cause',()=>{
 const f=fixture(),capability='55555555-5555-4555-8555-555555555555',first=Error('first listener failed'),second=Error('second listener failed'),disposed=[];
 f.lifecycle.entries.set(capability,{close:{dispose(){disposed.push('close');throw first;}},open:{dispose(){disposed.push('open');throw second;}}});
 assert.throws(()=>f.lifecycle.release(capability),error=>error instanceof AggregateError&&error.cause===first&&error.errors[0]===first&&error.errors[1]===second);assert.deepEqual(disposed,['close','open']);assert.equal(f.lifecycle.entries.has(capability),false);f.lifecycle.onStop();
});
test('a Python thread hook registration failure restores earlier hooks and retains its first cause',()=>{
 const f=fixture(),session=f.sessions.get('one'),failure=Error('original event registration failed'),disposed=[];const handle=()=>{},schedule=()=>{};
 session.handleThread=handle;session.scheduleUpdateThreads=schedule;session.updateThreads=()=>{};session.connection={on(name){if(name==='terminated')throw failure;return{dispose(){disposed.push(name);}};}};
 try{assert.throws(()=>f.lifecycle.installThreadLifecycle(session),error=>error===failure);assert.equal(session.handleThread,handle);assert.equal(session.scheduleUpdateThreads,schedule);assert.deepEqual(disposed,['exited']);assert.throws(()=>f.lifecycle.installThreadLifecycle(session),error=>error===failure);assert.deepEqual(disposed,['exited']);}finally{f.lifecycle.onStop();}
});
test('a falsy Python hook registration failure remains blocked during and after rollback',()=>{
 const f=fixture(),session=f.sessions.get('one'),disposed=[];let reentrant='not called',count=0;
 const handle=()=>{},schedule=()=>{};session.handleThread=handle;session.scheduleUpdateThreads=schedule;session.updateThreads=()=>{};
 session.connection={on(name){count++;if(name==='terminated')throw undefined;return{dispose(){disposed.push(name);try{f.lifecycle.installThreadLifecycle(session);reentrant='accepted';}catch(error){reentrant=error;}}};}};
 try{let rejected=false;try{f.lifecycle.installThreadLifecycle(session);}catch(error){rejected=true;assert.equal(error,undefined);}assert.equal(rejected,true);assert.equal(reentrant,undefined);assert.equal(session.handleThread,handle);assert.equal(session.scheduleUpdateThreads,schedule);assert.deepEqual(disposed,['exited']);
  rejected=false;try{f.lifecycle.installThreadLifecycle(session);}catch(error){rejected=true;assert.equal(error,undefined);}assert.equal(rejected,true);assert.equal(count,2);
 }finally{f.lifecycle.onStop();}
});
test('Python hook admission retains registration and cleanup failures without repeating either',()=>{
 const f=fixture(),session=f.sessions.get('one'),first=Error('registration failed'),cleanup=Error('rollback failed');let registrations=0,cleanups=0;
 const handle=()=>{},schedule=()=>{};session.handleThread=handle;session.scheduleUpdateThreads=schedule;session.updateThreads=()=>{};
 session.connection={on(name){registrations++;if(name==='terminated')throw first;return{dispose(){cleanups++;throw cleanup;}};}};
 let original;try{f.lifecycle.installThreadLifecycle(session);assert.fail('failed admission accepted');}catch(error){original=error;}
 assert.ok(original instanceof AggregateError);assert.equal(original.cause,first);assert.equal(original.errors[1],cleanup);assert.equal(session.handleThread,handle);assert.equal(session.scheduleUpdateThreads,schedule);
 assert.throws(()=>f.lifecycle.installThreadLifecycle(session),error=>error===original);f.lifecycle.onStop();assert.equal(registrations,2);assert.equal(cleanups,1);
});
test('an unconfirmed Python thread hook removal blocks duplicate registration',()=>{
 const f=fixture(),session=f.sessions.get('one'),failure=Error('original listener removal failed');let registrations=0,disposals=0;
 session.handleThread=()=>{};session.scheduleUpdateThreads=()=>{};session.updateThreads=()=>{};session.connection={on(){registrations++;return{dispose(){disposals++;if(disposals===1)throw failure;}};}};
 f.lifecycle.installThreadLifecycle(session);assert.throws(()=>f.lifecycle.releaseThreadLifecycle(session),error=>error===failure);
 assert.throws(()=>f.lifecycle.installThreadLifecycle(session),error=>error===failure);assert.equal(registrations,2);assert.equal(disposals,2);assert.throws(()=>f.lifecycle.onStop(),/not fully confirmed/);
});
test('Python terminal preparation rejects a session that exits during thread hook admission',async()=>{
 const f=fixture(),session=f.sessions.get('one'),disposed=[];const handle=()=>{},schedule=()=>{};session.handleThread=handle;session.scheduleUpdateThreads=schedule;session.updateThreads=()=>{};
 session.connection={on(name,listener){if(name==='exited')listener({body:{}});return{dispose(){disposed.push(name);}};}};
 try{await assert.rejects(f.lifecycle.prepare('one'),/ended during/i);assert.equal(f.lifecycle.entries.size,0);assert.equal(session.handleThread,handle);assert.equal(session.scheduleUpdateThreads,schedule);assert.ok(disposed.includes('exited'));}finally{f.lifecycle.onStop();}
});
test('Python terminal preparation rejects synchronous disposal during hook admission',async()=>{
 const f=fixture(),session=f.sessions.get('one'),disposed=[];const handle=()=>{},schedule=()=>{};session.handleThread=handle;session.scheduleUpdateThreads=schedule;session.updateThreads=()=>{};
 session.connection={on(name){return{dispose(){disposed.push(name);}};}};session.onDispose=listener=>{listener();return{dispose(){disposed.push('session');}};};
 try{await assert.rejects(f.lifecycle.prepare('one'),/ended during/i);assert.equal(f.lifecycle.entries.size,0);assert.equal(session.handleThread,handle);assert.equal(session.scheduleUpdateThreads,schedule);assert.deepEqual(disposed,['exited','terminated','session']);}finally{f.lifecycle.onStop();}
});
test('Python terminal preparation cannot reuse an ended thread lifecycle',async()=>{
 const f=fixture(),session=f.sessions.get('one'),listeners=new Map();session.handleThread=()=>{};session.scheduleUpdateThreads=()=>{};session.updateThreads=()=>{};
 session.connection={on(name,listener){listeners.set(name,listener);return{dispose(){listeners.delete(name);}};}};
 try{const capability=await f.lifecycle.prepare('one');f.lifecycle.abandon(capability);listeners.get('terminated')({body:{}});await assert.rejects(f.lifecycle.prepare('one'),/ended during/i);assert.equal(f.lifecycle.entries.size,0);}finally{f.lifecycle.onStop();}
});
test('Python terminal shutdown during hook admission retires the returned subscription once',async()=>{
 const f=fixture(),session=f.sessions.get('one'),disposed=[];const handle=()=>{},schedule=()=>{};session.handleThread=handle;session.scheduleUpdateThreads=schedule;session.updateThreads=()=>{};
 session.connection={on(name){f.lifecycle.onStop();return{dispose(){disposed.push(name);}};}};
 await assert.rejects(f.lifecycle.prepare('one'),/ended during/i);assert.equal(f.lifecycle.entries.size,0);assert.equal(session.handleThread,handle);assert.equal(session.scheduleUpdateThreads,schedule);assert.deepEqual(disposed,['exited']);f.lifecycle.onStop();assert.deepEqual(disposed,['exited']);
});
test('Python terminal preparation rejects a replaced session during thread hook registration',async()=>{
 const f=fixture(),session=f.sessions.get('one'),disposed=[];const handle=()=>{},schedule=()=>{};session.handleThread=handle;session.scheduleUpdateThreads=schedule;session.updateThreads=()=>{};
 session.connection={on(name){if(name==='exited')f.sessions.set('one',{...session});return{dispose(){disposed.push(name);}};}};
 try{await assert.rejects(f.lifecycle.prepare('one'),/original session/i);assert.equal(f.lifecycle.entries.size,0);assert.equal(session.handleThread,handle);assert.equal(session.scheduleUpdateThreads,schedule);assert.deepEqual(disposed,['exited','terminated']);}finally{f.lifecycle.onStop();}
});
test('Python terminal preparation rejects a changed launch during thread hook registration',async()=>{
 const f=fixture(),session=f.sessions.get('one'),disposed=[];session.handleThread=()=>{};session.scheduleUpdateThreads=()=>{};session.updateThreads=()=>{};
 session.connection={on(name){if(name==='exited')session.configuration.program='/private/tmp/project/replacement.py';return{dispose(){disposed.push(name);}};}};
 try{await assert.rejects(f.lifecycle.prepare('one'),/original session/i);assert.equal(f.lifecycle.entries.size,0);assert.deepEqual(disposed,['exited','terminated']);}finally{f.lifecycle.onStop();}
});
test('Python terminal preparation rejects a changed project binding during hook registration',async()=>{
 for(const change of ['projectId','mode']){
  const f=fixture(),session=f.sessions.get('one'),disposed=[],context={mode:'local',workspace:'/private/tmp/project',projectId:'original'};f.lifecycle.context.getContext=async()=>context;session.handleThread=()=>{};session.scheduleUpdateThreads=()=>{};session.updateThreads=()=>{};
  session.connection={on(name){if(name==='exited'){if(change==='mode')context.mode='hosted';else context.projectId='replacement';}return{dispose(){disposed.push(name);}};}};
  try{await assert.rejects(f.lifecycle.prepare('one'),/original session or project/i);assert.equal(f.lifecycle.entries.size,0);assert.deepEqual(disposed,['exited','terminated']);}finally{f.lifecycle.onStop();}
 }
});
test('Python preparation failure does not retire an existing session lifecycle',async()=>{
 const f=fixture(),session=f.sessions.get('one'),disposed=[];session.handleThread=()=>{};session.scheduleUpdateThreads=()=>{};session.updateThreads=()=>{};
 session.connection={on(name){return{dispose(){disposed.push(name);}};}};f.lifecycle.installThreadLifecycle(session);const owned=session.handleThread;let calls=0;f.lifecycle.sessions.getSession=()=>++calls===3?{...session}:session;
 try{await assert.rejects(f.lifecycle.prepare('one'),/original session/i);assert.equal(f.lifecycle.entries.size,0);assert.equal(session.handleThread,owned);assert.deepEqual(disposed,[]);}finally{f.lifecycle.onStop();}
 assert.deepEqual(disposed,['exited','terminated']);
});
test('Python preparation retains an uncertain cleanup after its original session changes',async()=>{
 const f=fixture(),session=f.sessions.get('one'),cleanup=Error('original hook cleanup failed');let disposals=0;session.handleThread=()=>{};session.scheduleUpdateThreads=()=>{};session.updateThreads=()=>{};
 session.connection={on(name){if(name==='exited')f.sessions.set('one',{...session});return{dispose(){disposals++;if(name==='exited')throw cleanup;}};}};
 let failure;try{await f.lifecycle.prepare('one');assert.fail('stale session accepted');}catch(error){failure=error;}
 assert.ok(failure instanceof AggregateError);assert.match(failure.cause.message,/original session/i);assert.equal(failure.errors[1],cleanup);assert.equal(f.lifecycle.entries.size,0);assert.equal(disposals,2);
 f.sessions.set('one',session);await assert.rejects(f.lifecycle.prepare('one'),error=>error===cleanup);assert.throws(()=>f.lifecycle.onStop(),/not fully confirmed/);assert.equal(disposals,2);
});
test('a late unconfirmed Python terminal cleanup is shown to the user without replay',async()=>{
 let reply,entered;const notices=[],preparing=new Promise(resolve=>{entered=resolve;}),unknown=Error('original cleanup result unknown'),cap='66666666-6666-4666-8666-666666666666';
 const f=await asyncPythonAdapterFixture({onNotice:message=>notices.push(message),command(id){if(id===COMMANDS.prepare){entered();return new Promise(resolve=>{reply=resolve;});}if(id===COMMANDS.abandon)return Promise.reject(unknown);}});
 try{const run=await f.open();run.request();await preparing;run.cancel();reply(cap);await flushPythonCallbacks();assert.ok(f.errors.some(args=>args.includes(unknown)));assert.equal(f.calls.filter(item=>item.id===COMMANDS.abandon).length,1);assert.ok(notices.some(message=>/cleanup is unconfirmed/i.test(message)));assert.equal(f.calls.some(item=>item.id==='createTerminal'),false);}finally{f.dispose();}
});
test('a Python cleanup notice failure does not repeat the original cleanup',async()=>{
 let reply,entered;const preparing=new Promise(resolve=>{entered=resolve;}),unknown=Error('original cleanup result unknown'),cap='77777777-7777-4777-8777-777777777777';
 const f=await asyncPythonAdapterFixture({onNotice(){throw Error('notification unavailable');},command(id){if(id===COMMANDS.prepare){entered();return new Promise(resolve=>{reply=resolve;});}if(id===COMMANDS.abandon)return Promise.reject(unknown);}});
 try{const run=await f.open();run.request();await preparing;run.cancel();reply(cap);await flushPythonCallbacks();assert.ok(f.errors.some(args=>args.includes(unknown)));assert.equal(f.calls.filter(item=>item.id===COMMANDS.abandon).length,1);assert.equal(f.calls.some(item=>item.id==='createTerminal'),false);}finally{f.dispose();}
});
test('a late unknown Python preparation is shown without affecting a newer session',async()=>{
 let reject,entered;const notices=[],preparing=new Promise(resolve=>{entered=resolve;}),unknown=Object.assign(Error('original preparation unknown'),{code:'UNKNOWN'});
 const f=await asyncPythonAdapterFixture({onNotice:message=>notices.push(message),command(id){if(id===COMMANDS.prepare){entered();return new Promise((_,fail)=>{reject=fail;});}}});
 try{const old=await f.open();old.request();await preparing;old.cancel();const newer=await f.open();reject(unknown);await flushPythonCallbacks();assert.ok(notices.some(message=>/preparation is unconfirmed/i.test(message)));assert.ok(f.errors.some(args=>args.includes(unknown)));assert.equal(newer.socket.destroyed,false);assert.equal(f.calls.some(item=>item.id==='createTerminal'),false);newer.cancel();}finally{f.dispose();}
});
test('an already confirmed Python supervisor exit is not stopped again',async()=>{
 const notices=[],f=await asyncPythonAdapterFixture({manualStop:true,onNotice:message=>notices.push(message)});
 try{const run=await f.open(),events=[];run.adapter.onDidSendMessage(event=>events.push(event));run.socket.emit('data',JSON.stringify({kind:'dap',message:{type:'event',event:'terminated'}})+'\n'+JSON.stringify({kind:'exit',code:0})+'\n');await flushPythonCallbacks();assert.equal(events.filter(event=>event.event==='terminated').length,1);assert.equal(f.calls.filter(item=>item.id==='stop').length,0);assert.deepEqual(notices,[]);assert.equal(run.socket.destroyed,true);}finally{f.dispose();}
});
test('an already failed Python supervisor is not stopped again and remains unconfirmed',async()=>{
 const notices=[],f=await asyncPythonAdapterFixture({manualStop:true,onNotice:message=>notices.push(message)});
 try{const run=await f.open();run.socket.emit('data',JSON.stringify({kind:'error',message:'original cleanup unknown'})+'\n');await flushPythonCallbacks();assert.equal(f.calls.filter(item=>item.id==='stop').length,0);assert.ok(notices.some(message=>/cleanup is unconfirmed/i.test(message)));assert.ok(f.errors.some(args=>args.some(value=>/original cleanup unknown/.test(value?.message||''))));}finally{f.dispose();}
});
test('a lost Python supervisor connection after start reports unconfirmed cleanup without replay',async()=>{
 const notices=[],f=await asyncPythonAdapterFixture({manualStop:true,onNotice:message=>notices.push(message)});
 try{const run=await f.open();run.socket.destroyed=true;run.socket.emit('close');await flushPythonCallbacks();assert.equal(f.calls.filter(item=>item.id==='stop').length,0);assert.ok(notices.some(message=>/cleanup is unconfirmed/i.test(message)));}finally{f.dispose();}
});
test('actual Python supervisor completion messages do not cause a second stop',async()=>{
 const {finishPythonDebugAdapter}=await import('../../../desktop/local-debug-session.mjs');
 for(const failCleanup of [false,true]){
  const notices=[],f=await asyncPythonAdapterFixture({manualStop:true,onNotice:message=>notices.push(message)});let cleanupCalls=0;
  try{const run=await f.open();run.socket.emit('data',JSON.stringify({kind:'dap',message:{type:'event',event:'terminated'}})+'\n');
   await finishPythonDebugAdapter(0,null,async()=>{cleanupCalls++;if(failCleanup)throw Error('original cleanup failed');},message=>run.socket.emit('data',JSON.stringify(message)+'\n'),()=>{run.socket.destroyed=true;run.socket.emit('close');});await flushPythonCallbacks();
   assert.equal(cleanupCalls,1);assert.equal(f.calls.filter(item=>item.id==='stop').length,0);assert.equal(notices.length,failCleanup?1:0);if(failCleanup)assert.match(notices[0],/unconfirmed/i);
  }finally{f.dispose();}
 }
});
test('a confirmed supervisor exit racing a Python stop is accepted as cleanup proof',async()=>{
 const {finishPythonDebugAdapter}=await import('../../../desktop/local-debug-session.mjs');
 const notices=[],f=await asyncPythonAdapterFixture({manualStop:true,onNotice:message=>notices.push(message)});let cleanups=0;
 try{const run=await f.open();run.cancel();assert.equal(f.calls.filter(item=>item.id==='stop').length,1);
  await finishPythonDebugAdapter(0,null,async()=>{cleanups++;},message=>run.socket.emit('data',JSON.stringify(message)+'\n'),()=>{run.socket.destroyed=true;run.socket.emit('close');});
  await flushPythonCallbacks();assert.equal(cleanups,1);assert.equal(f.calls.filter(item=>item.id==='stop').length,1);assert.deepEqual(notices,[]);
 }finally{f.dispose();}
});
test('a failed supervisor cleanup racing a Python stop remains unconfirmed',async()=>{
 const {finishPythonDebugAdapter}=await import('../../../desktop/local-debug-session.mjs');
 const notices=[],f=await asyncPythonAdapterFixture({manualStop:true,onNotice:message=>notices.push(message)});let cleanups=0;
 try{const run=await f.open();run.cancel();
  await finishPythonDebugAdapter(0,null,async()=>{cleanups++;throw Error('original cleanup failed');},message=>run.socket.emit('data',JSON.stringify(message)+'\n'),()=>{run.socket.destroyed=true;run.socket.emit('close');});
  await flushPythonCallbacks();assert.equal(cleanups,1);assert.equal(f.calls.filter(item=>item.id==='stop').length,1);assert.equal(notices.length,1);assert.match(notices[0],/unconfirmed/i);
 }finally{f.dispose();}
});
