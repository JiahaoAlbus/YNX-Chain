import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
const require = createRequire(new URL('../package.json', import.meta.url));
require('reflect-metadata');
const { trackLoad, trackConfigurationSave, guardWatchRestore, guardBreakpointRestore, persistDebugState } = require('../ynx-workbench/lib/debug-state-persistence');
const { LocalWorkbenchStorageStore } = require('../ynx-workbench/lib/local-workbench-storage-store');
const { LocalWorkbenchStorage } = require('../ynx-workbench/lib/local-workbench-storage');
const { DebugWatchManager } = require('@theia/debug/lib/browser/debug-watch-manager');
const module = { exports: {} };
vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/native-window-close.js', import.meta.url), 'utf8'), { module, require, setTimeout, clearTimeout });
const { NativeWindowClose } = module.exports;
const target = messages => ({ webkit: { messageHandlers: { ynxLocalWorkbench: { postMessage: value => messages.push(value) } } } });
const requestId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

test('debug persistence disposes every listener and retains the original save failure', async () => {
 const disposed=[],cleanupFailure=Error('listener disposal failed'),saveFailure=Error('original save failed');
 class Manager {
  constructor(name,failSave=false){this.name=name;this.failSave=failSave;}
  async load(){}
  onDidChange(){return {dispose:()=>{disposed.push(this.name);if(this.name==='first')throw cleanupFailure;}};}
  async save(){if(this.failSave)throw saveFailure;}
 }
 trackLoad(Manager.prototype);
 for (const failSave of [false,true]) {
  disposed.length=0;const first=new Manager('first'),second=new Manager('second',failSave);await first.load();await second.load();
  if(failSave) await assert.rejects(persistDebugState([first,second]),error=>error===saveFailure);
  else {const verify=await persistDebugState([first,second]);assert.throws(()=>verify.dispose(),error=>error===cleanupFailure);}
  assert.deepEqual(disposed,['first','second']);
 }
});

test('changing a real watch expression during final flush prevents closing with the old snapshot', async () => {
 let release, entered, flushes = 0;
 const waiting = new Promise(resolve => { entered = resolve; });
 const watch = new DebugWatchManager(), writes = [];
 watch.storage = { async getData() { return { expressions: [] }; }, setData(_key, data) { writes.push(data); } };
 trackLoad(DebugWatchManager.prototype); await watch.load(); watch.addWatchExpression('first');
 const messages = [], ui = target(messages);
 const storage = { flush() { if (++flushes === 2) { entered(); return new Promise(resolve => { release = resolve; }); } return Promise.resolve(); } };
 const close = new NativeWindowClose({ isSafeToShutDown: async () => true }, ui, undefined, storage, current => persistDebugState([watch], current));
 try {
  close.onStart({}); const closing = ui.__ynxLocalWorkbenchClose(requestId); await waiting;
  assert.deepEqual(writes[0].expressions, ['first']); watch.addWatchExpression('second'); release();
  assert.equal(await closing, false); assert.equal(messages.at(-1).accepted, false);
  assert.deepEqual([...watch.watchExpressions].map(([, expression]) => expression), ['first', 'second']);
  assert.equal(await ui.__ynxLocalWorkbenchClose(requestId), true);
  assert.deepEqual(writes.at(-1).expressions, ['first', 'second']);
 } finally { release?.(); close.onStop(); }
});
test('clearing real watch expressions during startup is not undone by a late saved state',async()=>{
 class Watch extends DebugWatchManager {load(){return super.load();}}
 guardWatchRestore(Watch.prototype);
 let release;const watch=new Watch();watch.storage={getData:()=>new Promise(resolve=>{release=resolve;})};
 const pending=watch.load();watch.addWatchExpression('temporary');watch.removeWatchExpressions();release({expressions:['old saved watch']});await pending;
 assert.deepEqual([...watch.watchExpressions],[]);
});
test('watch restoration preserves additions and stops if a user clears during restoration',async()=>{
 class Watch extends DebugWatchManager {load(){return super.load();}} guardWatchRestore(Watch.prototype);
 let release;const watch=new Watch();watch.storage={getData:()=>new Promise(resolve=>{release=resolve;})};
 let pending=watch.load();watch.addWatchExpression('new');release({expressions:['saved']});await pending;
 assert.deepEqual([...watch.watchExpressions].map(([,value])=>value),['new','saved']);
 const other=new Watch();other.storage={getData:async()=>({expressions:['first','second']})};other.onDidChange(()=>other.removeWatchExpressions());await other.load();assert.deepEqual([...other.watchExpressions],[]);
});
test('an older watch restore cannot overwrite a newer completed restore',async()=>{
 class Watch extends DebugWatchManager {load(){return super.load();}} guardWatchRestore(Watch.prototype);
 const replies=[];const watch=new Watch();watch.storage={getData:()=>new Promise(resolve=>replies.push(resolve))};
 const old=watch.load(),fresh=watch.load();replies[1]({expressions:['fresh']});await fresh;replies[0]({expressions:['old']});await old;
 assert.deepEqual([...watch.watchExpressions].map(([,value])=>value),['fresh']);
});
test('the product load tracker observes a watch clear immediately after startup begins',async()=>{
 class Watch extends DebugWatchManager {load(){return super.load();}} guardWatchRestore(Watch.prototype);trackLoad(Watch.prototype);
 let release;const watch=new Watch();watch.storage={getData:()=>new Promise(resolve=>{release=resolve;})};
 const pending=watch.load();watch.removeWatchExpressions();release({expressions:['old']});await pending;assert.deepEqual([...watch.watchExpressions],[]);
});
test('a watch clear before startup restore is also preserved',async()=>{
 class Watch extends DebugWatchManager {load(){return super.load();}} guardWatchRestore(Watch.prototype);trackLoad(Watch.prototype);
 const watch=new Watch();watch.storage={getData:async()=>({expressions:['old']})};watch.removeWatchExpressions();await watch.load();assert.deepEqual([...watch.watchExpressions],[]);
});
test('a source breakpoint added during a delayed restore survives alongside saved breakpoints',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,{create:bp=>({id:bp.id,origin:bp})});trackLoad(Manager.prototype);
 const manager=new Manager(),uri=new URI('file:///project/main.c'),origin=(id,line)=>({id,uri:uri.toString(),enabled:true,raw:{line}});
 manager.toDebugSourceBreakpoint=bp=>({id:bp.id,uri,origin:bp,get line(){return this.origin.raw.line;},get column(){return this.origin.raw.column;}});
 let release;manager.storage={getData:()=>new Promise(resolve=>{release=resolve;})};const loading=manager.load();manager.addBreakpoint(origin('new',8));
 release({breakpointsEnabled:true,breakpoints:{[uri.toString()]:[origin('saved',3)]}});await loading;
 assert.deepEqual(manager.getBreakpoints(uri).map(bp=>bp.origin.raw.line),[3,8]);
});
test('breakpoint restore preserves clears, removals, same-line edits and the user enable setting',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,{create:bp=>({id:bp.id,origin:bp})});trackLoad(Manager.prototype);
 const uri=new URI('file:///project/main.c'),other=new URI('file:///project/other.c'),origin=(id,line,target=uri)=>({id,uri:target.toString(),enabled:true,raw:{line}});
 function make(){const manager=new Manager();manager.toDebugSourceBreakpoint=bp=>({id:bp.id,uri:new URI(bp.uri),origin:bp,get line(){return this.origin.raw.line;},get column(){return this.origin.raw.column;}});return manager;}
 for(const action of ['clear-all','clear-file','remove','same-line']){
  const manager=make();if(action==='remove')manager.addBreakpoint(origin('old',3));let release;manager.storage={getData:()=>new Promise(resolve=>{release=resolve;})};const loading=manager.load();
  if(action==='clear-all')manager.removeBreakpoints();if(action==='clear-file')manager.setBreakpoints(uri,[]);if(action==='remove')manager.removeBreakpoint(manager.getBreakpoints(uri)[0]);if(action==='same-line')manager.addBreakpoint(origin('new',3));manager.breakpointsEnabled=false;
  release({breakpointsEnabled:true,breakpoints:{[uri.toString()]:[origin('old',3)],[other.toString()]:[origin('other',4,other)]}});await loading;
  assert.equal(manager.breakpointsEnabled,false);assert.deepEqual(manager.getBreakpoints(uri).map(bp=>bp.id),action==='same-line'?['new']:[]);
  assert.deepEqual(manager.getBreakpoints(other).map(bp=>bp.id),action==='clear-all'?[]:['other']);
 }
});
test('function breakpoint additions and clears survive a delayed restore',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,{create:bp=>({id:bp.id,origin:bp})});trackLoad(Manager.prototype);
 const origin=(id)=>({id,enabled:true,raw:{name:id}});
 for(const clear of [false,true]){let release;const manager=new Manager();manager.storage={getData:()=>new Promise(resolve=>{release=resolve;})};const pending=manager.load();
  manager.setFunctionBreakpoints([origin('new')]);if(clear)manager.setFunctionBreakpoints([]);
  release({breakpointsEnabled:true,breakpoints:{},functionBreakpoints:[origin('saved')]});await pending;
  assert.deepEqual(manager.getFunctionBreakpoints().map(bp=>bp.id),clear?[]:['saved','new']);
 }
});
test('instruction and data breakpoints retain saved and newly added entries',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,{create:bp=>({id:bp.id,origin:bp})});trackLoad(Manager.prototype);
 const instruction=id=>({id,enabled:true,raw:{instructionReference:id}}),data=id=>({id,enabled:true,raw:{dataId:id},info:{canPersist:true,description:id}});let release;
 const manager=new Manager();manager.storage={getData:()=>new Promise(resolve=>{release=resolve;})};const pending=manager.load();
 manager.setInstructionBreakpoints([instruction('new-i')]);manager.setDataBreakpoints([data('new-d')]);
 release({breakpointsEnabled:true,breakpoints:{},instructionBreakpoints:[instruction('saved-i')],dataBreakpoints:[data('saved-d')]});await pending;
 assert.deepEqual(manager.getInstructionBreakpoints().map(bp=>bp.id),['saved-i','new-i']);assert.deepEqual(manager.getDataBreakpoints().map(bp=>bp.id),['saved-d','new-d']);
});
test('only the newest pending breakpoint restore can update the manager',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,{create:bp=>({id:bp.id,origin:bp})});trackLoad(Manager.prototype);
 const uri=new URI('file:///project/main.c'),origin=(id,line)=>({id,uri:uri.toString(),enabled:true,raw:{line}}),manager=new Manager(),replies=[];
 manager.toDebugSourceBreakpoint=bp=>({id:bp.id,uri,origin:bp});manager.storage={getData:()=>new Promise(resolve=>replies.push(resolve))};
 const old=manager.load(),fresh=manager.load();replies[1]({breakpointsEnabled:true,breakpoints:{[uri.toString()]:[origin('fresh',2)]}});await fresh;replies[0]({breakpointsEnabled:true,breakpoints:{[uri.toString()]:[origin('old',1)]}});await old;
 assert.deepEqual(manager.getBreakpoints(uri).map(bp=>bp.id),['fresh']);
});
test('removing ordinary breakpoints during restore preserves saved exception filters and enabled state',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,{create:bp=>({id:bp.id,origin:bp,setPersistentVisibility(){}})});trackLoad(Manager.prototype);
 let release;const manager=new Manager();manager.storage={getData:()=>new Promise(resolve=>{release=resolve;})};const pending=manager.load();manager.removeBreakpoints();
 release({breakpointsEnabled:false,breakpoints:{},exceptionBreakpoints:[{id:'saved-exception',enabled:true,raw:{filter:'raised'}}]});await pending;
 assert.equal(manager.breakpointsEnabled,false);assert.deepEqual(manager.getExceptionBreakpoints().map(bp=>bp.id),['saved-exception']);
});
test('disabling all breakpoints updates every breakpoint in the same file',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,{create:bp=>({id:bp.id,origin:bp})});
 const manager=new Manager(),uri=new URI('file:///project/main.c'),events=[];manager.toDebugSourceBreakpoint=bp=>({id:bp.id,uri,origin:bp});manager.onDidChangeBreakpoints(event=>events.push(event));
 manager.setBreakpoints(uri,[{id:'one',uri:uri.toString(),enabled:true,raw:{line:1}},{id:'two',uri:uri.toString(),enabled:true,raw:{line:2}}]);manager.enableAllBreakpoints(false);
 assert.deepEqual(manager.getBreakpoints(uri).map(bp=>bp.origin.enabled),[false,false]);
 assert.equal(events.at(-1).changed.length,2);manager.enableAllBreakpoints(true);assert.deepEqual(manager.getBreakpoints(uri).map(bp=>bp.origin.enabled),[true,true]);
 manager.setFunctionBreakpoints([{id:'fn',enabled:true,raw:{name:'fn'}}]);manager.setInstructionBreakpoints([{id:'instruction',enabled:true,raw:{instructionReference:'0x1'}}]);manager.setDataBreakpoints([{id:'data',enabled:true,raw:{dataId:'data'},info:{canPersist:true,description:'data'}}]);
 const notified=[];manager.onDidChangeFunctionBreakpoints(()=>notified.push('function'));manager.onDidChangeInstructionBreakpoints(()=>notified.push('instruction'));manager.onDidChangeDataBreakpoints(()=>notified.push('data'));
 manager.enableAllBreakpoints(false);assert.deepEqual([manager.getFunctionBreakpoints()[0].origin.enabled,manager.getInstructionBreakpoints()[0].origin.enabled,manager.getDataBreakpoints()[0].origin.enabled],[false,false,false]);assert.deepEqual(notified,['function','instruction','data']);
});
test('bulk disable while breakpoint restore is pending also applies to restored ordinary breakpoints',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,{create:bp=>({id:bp.id,origin:bp})});trackLoad(Manager.prototype);
 const manager=new Manager(),uri=new URI('file:///project/main.c');manager.toDebugSourceBreakpoint=bp=>({id:bp.id,uri,origin:bp});let release;
 manager.storage={getData:()=>new Promise(resolve=>{release=resolve;})};const pending=manager.load();manager.enableAllBreakpoints(false);
 release({breakpointsEnabled:true,breakpoints:{[uri.toString()]:[{id:'saved',uri:uri.toString(),enabled:true,raw:{line:1}}]},functionBreakpoints:[{id:'fn',enabled:true,raw:{name:'fn'}}]});await pending;
 assert.equal(manager.getBreakpoints(uri)[0].origin.enabled,false);assert.equal(manager.getFunctionBreakpoints()[0].origin.enabled,false);
});
test('exception breakpoint condition edits reach the actual debug protocol request',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),{DebugExceptionBreakpoint}=require('@theia/debug/lib/browser/view/debug-exception-breakpoint'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,DebugExceptionBreakpoint);
 const manager=new Manager();manager.addExceptionBreakpoints([{filter:'raised',label:'Raised',default:true,supportsCondition:true}],'debug-session');const exception=manager.getExceptionBreakpoints()[0];let saved,changes=0;manager.storage={setData(_key,value){saved=value;}};manager.onDidChangeMarkers(()=>changes++);
 const text=readFileSync(require.resolve('@theia/debug/lib/browser/debug-session'),'utf8'),start=text.indexOf('    async sendExceptionBreakpoints() {'),end=text.indexOf('    async sendFunctionBreakpoints(',start);
 const {sendExceptionBreakpoints}=vm.runInNewContext(`({${text.slice(start,end).trim()}})`),sent=[];manager.updateSessionData=()=>{};
 const session={id:'debug-session',breakpoints:manager,capabilities:{supportsExceptionFilterOptions:true},async sendRequest(command,body){sent.push({command,body});return{};}};
 const dialogs=require('@theia/core/lib/browser/dialogs'),originalDialog=dialogs.SingleTextInputDialog,answers=['value > 3',''];
 try{dialogs.SingleTextInputDialog=class {async open(){return answers.shift();}};
  await exception.editCondition();await sendExceptionBreakpoints.call(session);
  assert.equal(sent[0].command,'setExceptionBreakpoints');assert.equal(sent[0].body.filterOptions[0].condition,'value > 3');assert.equal(exception.origin.condition,'value > 3');manager.save();assert.equal(saved.exceptionBreakpoints[0].condition,'value > 3');
  await exception.editCondition();await sendExceptionBreakpoints.call(session);assert.equal(sent[1].body.filterOptions[0].condition,undefined);assert.equal(changes,2);
 }finally{dialogs.SingleTextInputDialog=originalDialog;}
 const uri=new URI('file:///project/source.c');manager.toDebugSourceBreakpoint=bp=>({id:bp.id,uri,origin:bp});manager.setBreakpoints(uri,[{id:'source',uri:uri.toString(),enabled:true,raw:{line:1}}]);const source=manager.getBreakpoints(uri)[0];manager.updateBreakpoint(source,{condition:'x == 1'});assert.equal(source.origin.raw.condition,'x == 1');
});
test('exception breakpoint requests contain only the active session filters and respect global disable',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager');const manager=new BreakpointManager();
 const filterA={filter:'cpp_throw',label:'C++ Throw',default:true},filterB={filter:'python_raised',label:'Python Raised',default:true},shared={filter:'shared',label:'Shared',default:true};
 manager.addExceptionBreakpoints([filterA,shared],'cpp');manager.addExceptionBreakpoints([filterB,shared],'python');let updates;manager.updateSessionData=(_id,_capabilities,value)=>{updates=value;};
 const text=readFileSync(require.resolve('@theia/debug/lib/browser/debug-session'),'utf8'),start=text.indexOf('    async sendExceptionBreakpoints() {'),end=text.indexOf('    async sendFunctionBreakpoints(',start),proto=vm.runInNewContext(`({${text.slice(start,end).trim()}})`);
 require('../ynx-workbench/lib/debug-state-persistence').guardExceptionSession?.(proto);
 const sent=[],session={id:'cpp',breakpoints:manager,capabilities:{supportsExceptionFilterOptions:true},async sendRequest(command,body){sent.push({command,body});return{body:{breakpoints:[{verified:true},{verified:false}]}};}};
 await proto.sendExceptionBreakpoints.call(session);assert.deepEqual(Array.from(sent[0].body.filterOptions,value=>value.filterId),['cpp_throw','shared']);
 assert.equal(updates.get(manager.getExceptionBreakpoint(filterA).id).verified,true);assert.equal(updates.get(manager.getExceptionBreakpoint(shared).id).verified,false);assert.equal(updates.has(manager.getExceptionBreakpoint(filterB).id),false);
 manager.breakpointsEnabled=false;await proto.sendExceptionBreakpoints.call(session);assert.equal(sent[1].body.filterOptions.length,0);
 session.id='python';session.capabilities.supportsExceptionFilterOptions=false;manager.breakpointsEnabled=true;await proto.sendExceptionBreakpoints.call(session);assert.deepEqual(Array.from(sent[2].body.filters),['shared','python_raised']);
 const failure=Error('adapter rejected filter');let logged;session.id='cpp';session.logger={error(_message,error){logged=error;}};session.sendRequest=async()=>{throw failure;};await proto.sendExceptionBreakpoints.call(session);
 assert.equal(logged,failure);assert.equal(updates.get(manager.getExceptionBreakpoint(filterA).id).verified,false);assert.equal(updates.get(manager.getExceptionBreakpoint(shared).id).message,failure.message);assert.equal(updates.has(manager.getExceptionBreakpoint(filterB).id),false);
});
test('the production debug-state installation connects session-scoped exception filtering',async()=>{
 const fixture=new URL('./python-terminal-test-fixture.mjs',import.meta.url).href,pkg=new URL('../package.json',import.meta.url).href;
 const script=`await import(${JSON.stringify(fixture)});window.location={href:'http://127.0.0.1:43119'};globalThis.UIEvent=class{};const {createRequire,registerHooks}=await import('node:module');registerHooks({load(url,context,next){return url.endsWith('.css')?{format:'module',source:'export {};',shortCircuit:true}:next(url,context);}});const r=createRequire(${JSON.stringify(pkg)});r('reflect-metadata');const {DebugSession}=r('@theia/debug/lib/browser/debug-session');const before=DebugSession.prototype.sendExceptionBreakpoints;r('../ynx-workbench/lib/debug-state-persistence').install();if(DebugSession.prototype.sendExceptionBreakpoints===before)throw Error('Debug session was not connected');`;
 await promisify(execFile)(process.execPath,['--input-type=module','-e',script],{timeout:15000});
});
test('real LLDB honors exception conditions sent by the Theia debug session',{skip:process.platform!=='darwin'||!process.env.YNX_TEST_LLDB_DAP,timeout:60000},async()=>{
 assert.equal(process.env.YNX_TEST_LLDB_DAP,'/Library/Developer/CommandLineTools/usr/bin/lldb-dap','Use the specified Apple Command Line Tools adapter.');
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),{DebugExceptionBreakpoint}=require('@theia/debug/lib/browser/view/debug-exception-breakpoint'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,DebugExceptionBreakpoint);
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-lldb-exception-'))),source=join(root,'main.cpp'),binary=join(root,'debug-target'),cleanup=join(root,'owned-process-tree'),traces=[];let completed=false;
 const text=readFileSync(require.resolve('@theia/debug/lib/browser/debug-session'),'utf8'),start=text.indexOf('    async sendExceptionBreakpoints() {'),end=text.indexOf('    async sendFunctionBreakpoints(',start),sessionPrototype=vm.runInNewContext(`({${text.slice(start,end).trim()}})`);
 require('../ynx-workbench/lib/debug-state-persistence').guardExceptionSession(sessionPrototype);
 try{
  await writeFile(source,'int main(){ try { throw 42; } catch (...) {} return 0; }\n');await promisify(execFile)('/Library/Developer/CommandLineTools/usr/bin/clang++',['-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk','-g','-O0',source,'-o',binary],{cwd:root,timeout:30000});
  await promisify(execFile)('/Library/Developer/CommandLineTools/usr/bin/clang',['-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url)),'-o',cleanup],{cwd:root,timeout:30000});
  for(const condition of ['false','true']){
   const child=spawn(process.env.YNX_TEST_LLDB_DAP,[],{cwd:root,stdio:['pipe','pipe','pipe']});let buffer=Buffer.alloc(0),sequence=0,stderr='';const pending=new Map(),events=[],waiters=[],trace={condition,messages:[]};traces.push(trace);
   const closed=new Promise(resolve=>child.once('close',(code,signal)=>{for(const entry of pending.values())entry.reject(Error(`LLDB closed ${code}/${signal}: ${stderr}`));pending.clear();resolve({code,signal});}));
   child.on('error',error=>{trace.spawnError=error.message;for(const entry of pending.values())entry.reject(error);pending.clear();});
   child.stderr.on('data',value=>{stderr+=value;trace.stderr=stderr.slice(0,4096);});child.stdout.on('data',chunk=>{buffer=Buffer.concat([buffer,chunk]);for(;;){const end=buffer.indexOf('\r\n\r\n');if(end<0)return;const size=Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0,end).toString())?.[1]);if(!Number.isSafeInteger(size)||buffer.length<end+4+size)return;const message=JSON.parse(buffer.subarray(end+4,end+4+size));buffer=buffer.subarray(end+4+size);trace.messages.push({type:message.type,event:message.event,command:message.command,success:message.success});if(message.type==='response'){pending.get(message.request_seq)?.resolve(message);pending.delete(message.request_seq);}else if(message.type==='event'){const index=waiters.findIndex(value=>value.names.includes(message.event));if(index<0)events.push(message);else waiters.splice(index,1)[0].resolve(message);}}});
   const bounded=(promise,label)=>{let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(`LLDB ${label} timed out: ${stderr}`)),12000);})]).finally(()=>clearTimeout(timer));};
   const request=(command,args={})=>{const seq=++sequence,body=Buffer.from(JSON.stringify({seq,type:'request',command,arguments:args}));const response=new Promise((resolve,reject)=>pending.set(seq,{resolve,reject}));child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);child.stdin.write(body);return bounded(response,command);};
   const success=async(command,args)=>{const result=await request(command,args);assert.equal(result.success,true,JSON.stringify(result));return result.body||{};};
   const event=names=>{const index=events.findIndex(value=>names.includes(value.event));return index<0?bounded(new Promise(resolve=>waiters.push({names,resolve})),names.join('/')):Promise.resolve(events.splice(index,1)[0]);};
   try{
    const capabilities=await success('initialize',{adapterID:'lldb-dap',linesStartAt1:true,columnsStartAt1:true,pathFormat:'path'});assert.equal(capabilities.supportsExceptionFilterOptions,true);
    await success('launch',{name:'YNX exception fixture',type:'lldb-dap',request:'launch',program:binary,cwd:root,stopOnEntry:false,console:'internalConsole'});await event(['initialized']);
    const filter=capabilities.exceptionBreakpointFilters.find(value=>value.filter==='cpp_throw');assert.ok(filter?.supportsCondition);const manager=new Manager();manager.addExceptionBreakpoints([filter],'session');const bp=manager.getExceptionBreakpoints()[0];manager.enableBreakpoint(bp,true);manager.updateBreakpoint(bp,{condition});manager.updateSessionData=()=>{};
    await sessionPrototype.sendExceptionBreakpoints.call({id:'session',breakpoints:manager,capabilities,sendRequest:request,logger:{error(error){throw error;}}});await success('configurationDone');
    const result=await event(['stopped','exited']);if(condition==='true'){assert.equal(result.event,'stopped');await success('continue',{threadId:result.body.threadId});assert.equal((await event(['exited'])).body.exitCode,0);}else{assert.equal(result.event,'exited');assert.equal(result.body.exitCode,0);}
    await success('disconnect',{terminateDebuggee:true});assert.equal((await closed).code,0);
   }finally{if(child.exitCode===null&&child.signalCode===null&&Number.isSafeInteger(child.pid)){await promisify(execFile)(cleanup,[String(child.pid),'--force-snapshot'],{timeout:8000});await bounded(closed,'cleanup exit');}}
  }
  completed=true;
 }finally{if(completed)await rm(root,{recursive:true,force:true});else {try{await writeFile(join(root,'lldb-dap-trace.json'),JSON.stringify(traces,null,2));}catch(error){console.error('LLDB trace could not be saved:',error);}console.error(`LLDB fixture retained: ${root}`);}}
});
test('a live exception filter and its saved configuration restore as one session-bound breakpoint',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),{DebugExceptionBreakpoint}=require('@theia/debug/lib/browser/view/debug-exception-breakpoint'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,DebugExceptionBreakpoint);trackLoad(Manager.prototype);
 const filter={filter:'raised',label:'Raised',default:true,supportsCondition:true};
 for(const edited of [false,true]){let release;const manager=new Manager();manager.storage={getData:()=>new Promise(resolve=>{release=resolve;})};const pending=manager.load();
  manager.addExceptionBreakpoints([filter],'debug-session');const live=manager.getExceptionBreakpoints()[0];if(edited){manager.enableBreakpoint(live,false);manager.updateBreakpoint(live,{condition:'new condition'});}
  release({breakpointsEnabled:true,breakpoints:{},exceptionBreakpoints:[{id:'saved',enabled:edited,condition:'saved condition',raw:filter}]});await pending;
  const values=manager.getExceptionBreakpoints();assert.equal(values.length,1);assert.equal(values[0],live);assert.equal(live.isEnabledForSession('debug-session'),true);
  assert.equal(live.origin.enabled,false);assert.equal(live.origin.condition,edited?'new condition':'saved condition');
 }
});
test('editing one exception setting during restore preserves the other saved setting',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),{DebugExceptionBreakpoint}=require('@theia/debug/lib/browser/view/debug-exception-breakpoint'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,DebugExceptionBreakpoint);trackLoad(Manager.prototype);
 const filter={filter:'raised',label:'Raised',default:true,supportsCondition:true};
 const text=readFileSync(require.resolve('@theia/debug/lib/browser/debug-session'),'utf8'),start=text.indexOf('    async sendExceptionBreakpoints() {'),end=text.indexOf('    async sendFunctionBreakpoints(',start),{sendExceptionBreakpoints}=vm.runInNewContext(`({${text.slice(start,end).trim()}})`);
 for(const changed of ['condition','enabled']){let release;const manager=new Manager();manager.storage={getData:()=>new Promise(resolve=>{release=resolve;})};const pending=manager.load();manager.addExceptionBreakpoints([filter],'debug-session');const live=manager.getExceptionBreakpoints()[0];
  if(changed==='condition')manager.updateBreakpoint(live,{condition:'new'});else manager.enableBreakpoint(live,false);
  release({breakpointsEnabled:true,breakpoints:{},exceptionBreakpoints:[{id:'saved',enabled:changed==='enabled',condition:'saved',raw:filter}]});await pending;
  assert.equal(manager.getExceptionBreakpoints().length,1);assert.equal(live.origin.enabled,false);assert.equal(live.origin.condition,changed==='condition'?'new':'saved');assert.equal(live.isEnabledForSession('debug-session'),true);
  let request;manager.enableBreakpoint(live,true);manager.updateSessionData=()=>{};await sendExceptionBreakpoints.call({id:'debug-session',breakpoints:manager,capabilities:{supportsExceptionFilterOptions:true},async sendRequest(_command,body){request=body;return{};}});assert.equal(request.filterOptions[0].condition,changed==='condition'?'new':'saved');
 }
});
test('exception updates wait for the previous adapter request and use the latest condition',async()=>{
 const {guardExceptionSession}=require('../ynx-workbench/lib/debug-state-persistence');class Session{sendExceptionBreakpoints(){}}guardExceptionSession(Session.prototype);
 let finish;const requests=[],updates=[],bp={id:'one',enabled:true,isEnabledForSession:()=>true,origin:{raw:{filter:'raised'},condition:'old'}};
 const session=new Session();Object.assign(session,{id:'s',capabilities:{supportsExceptionFilterOptions:true},breakpoints:{getExceptionBreakpoints:()=>[bp],updateSessionData:(_id,_caps,value)=>updates.push(value)},logger:{error:assert.fail},sendRequest:(_name,body)=>{requests.push(body);return requests.length===1?new Promise(resolve=>{finish=resolve;}):Promise.resolve({});}});
 const first=session.sendExceptionBreakpoints();await Promise.resolve();bp.origin.condition='new';const second=session.sendExceptionBreakpoints();await Promise.resolve();assert.equal(requests.length,1);
 finish({});await Promise.all([first,second]);assert.deepEqual(requests.map(body=>body.filterOptions[0].condition),['old','new']);assert.equal(updates.length,2);
});
test('queued exception updates do not dispatch after the debug session closes',async()=>{
 const {guardExceptionSession}=require('../ynx-workbench/lib/debug-state-persistence');class Session{sendExceptionBreakpoints(){}}guardExceptionSession(Session.prototype);
 let finish,calls=0;const bp={id:'one',enabled:true,isEnabledForSession:()=>true,origin:{raw:{filter:'raised'}}},session=new Session();
 Object.assign(session,{id:'s',toDispose:{disposed:false},capabilities:{},breakpoints:{getExceptionBreakpoints:()=>[bp],updateSessionData(){}},logger:{error:assert.fail},sendRequest:()=>{calls++;return new Promise(resolve=>{finish=resolve;});}});
 const first=session.sendExceptionBreakpoints(),second=session.sendExceptionBreakpoints();session.toDispose.disposed=true;finish({});await Promise.all([first,second]);assert.equal(calls,1);
});
test('closing a debug session releases queued callers even when the original request never replies',async()=>{
 const {guardExceptionSession}=require('../ynx-workbench/lib/debug-state-persistence');class Session{sendExceptionBreakpoints(){}}guardExceptionSession(Session.prototype);
 let onDispose,calls=0;const bp={id:'one',enabled:true,isEnabledForSession:()=>true,origin:{raw:{filter:'raised'}}},session=new Session();
 const toDispose={disposed:false,onDispose(callback){onDispose=callback;return {dispose(){}};}};
 Object.assign(session,{id:'s',toDispose,capabilities:{},breakpoints:{getExceptionBreakpoints:()=>[bp],updateSessionData(){}},logger:{error:assert.fail},sendRequest:()=>{calls++;return new Promise(()=>{});}});
 void session.sendExceptionBreakpoints();const queued=session.sendExceptionBreakpoints();toDispose.disposed=true;onDispose?.();
 let timer;try{await Promise.race([queued,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('queued request remained pending')),100);})]);}finally{clearTimeout(timer);}assert.equal(calls,1);
});
test('switching debug adapters retains previously saved exception settings',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),{DebugExceptionBreakpoint}=require('@theia/debug/lib/browser/view/debug-exception-breakpoint'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,DebugExceptionBreakpoint);trackLoad(Manager.prototype);
 let saved;const manager=new Manager(),cpp={filter:'cpp_throw',label:'C++ throw',supportsCondition:true},python={filter:'python_raise',label:'Python raise',supportsCondition:true};manager.storage={getData:async()=>({breakpointsEnabled:true,breakpoints:{},exceptionBreakpoints:[{id:'cpp',enabled:true,condition:'value > 3',raw:cpp}]}),setData:(_key,data)=>{saved=data;}};
 await manager.load();manager.addExceptionBreakpoints([python],'python-session');manager.save();
 assert.deepEqual(saved.exceptionBreakpoints.map(bp=>[bp.raw.filter,bp.condition]),[['cpp_throw','value > 3'],['python_raise',undefined]]);
 assert.equal(manager.getExceptionBreakpoints().find(bp=>bp.origin.raw.filter==='cpp_throw').isEnabledForSession('python-session'),false);
});
test('a session ending during exception restore does not make saved settings disappear',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),{DebugExceptionBreakpoint}=require('@theia/debug/lib/browser/view/debug-exception-breakpoint'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,DebugExceptionBreakpoint);trackLoad(Manager.prototype);
 let release,saved;const manager=new Manager(),filter={filter:'raised',label:'Raised',default:true,supportsCondition:true};manager.storage={getData:()=>new Promise(resolve=>{release=resolve;}),setData:(_key,data)=>{saved=data;}};
 const pending=manager.load();manager.addExceptionBreakpoints([filter],'session');const live=manager.getExceptionBreakpoints()[0];live.setSessionEnablement('session',false);live.setPersistentVisibility(false);
 release({breakpointsEnabled:true,breakpoints:{},exceptionBreakpoints:[{id:'saved',enabled:true,condition:'value > 3',raw:filter}]});await pending;manager.save();
 assert.equal(manager.getExceptionBreakpoints()[0],live);assert.equal(live.isEnabledForSession('session'),false);assert.equal(saved.exceptionBreakpoints[0].condition,'value > 3');
});
test('ambiguous saved exception filters are retained instead of guessed away',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),{DebugExceptionBreakpoint}=require('@theia/debug/lib/browser/view/debug-exception-breakpoint'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,DebugExceptionBreakpoint);trackLoad(Manager.prototype);
 let release;const manager=new Manager(),filter={filter:'raised',label:'Raised',default:true};manager.storage={getData:()=>new Promise(resolve=>{release=resolve;})};const pending=manager.load();manager.addExceptionBreakpoints([filter],'debug-session');const live=manager.getExceptionBreakpoints()[0];
 release({breakpointsEnabled:true,breakpoints:{},exceptionBreakpoints:[{id:'saved-a',enabled:true,raw:filter},{id:'saved-b',enabled:false,raw:filter}]});await pending;
 assert.deepEqual(manager.getExceptionBreakpoints().map(value=>value.id),['saved-a','saved-b',live.id]);assert.equal(live.isEnabledForSession('debug-session'),true);
});
test('saved exception conditions survive reopening and closing without a debug session',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),{DebugExceptionBreakpoint}=require('@theia/debug/lib/browser/view/debug-exception-breakpoint'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,DebugExceptionBreakpoint);trackLoad(Manager.prototype);
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-exception-reopen-')));
 try{
  const workspace=join(root,'project'),profile=join(root,'profile'),projectId=randomUUID();await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
  await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
  const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},ui=target([]);
  const open=()=>new LocalWorkbenchStorage({},new LocalWorkbenchStorageStore(env),{error:assert.fail},ui);
  const initial=open();await initial.setData('breakpoints',{breakpointsEnabled:true,breakpoints:{},exceptionBreakpoints:[{id:'saved',enabled:true,condition:'value > 3',raw:{filter:'raised',label:'Raised',supportsCondition:true}}]});await initial.flush();
  const storage=open(),manager=new Manager();manager.storage=storage;await manager.load();
  assert.equal(manager.getExceptionBreakpoints()[0].isPersistentlyVisible(),true);
  const verify=await persistDebugState([manager]);await storage.flush();verify();verify.dispose();
  const next=new Manager();next.storage=open();await next.load();assert.equal(next.getExceptionBreakpoints()[0].origin.condition,'value > 3');assert.equal(next.getExceptionBreakpoints()[0].origin.enabled,true);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('merged breakpoint changes persist through the original project store and reopen',async()=>{
 await import('./python-terminal-test-fixture.mjs');const {BreakpointManager}=require('@theia/debug/lib/browser/breakpoint/breakpoint-manager'),URI=require('@theia/core/lib/common/uri').default;
 class Manager extends BreakpointManager {} Object.defineProperty(Manager.prototype,'breakpointsEnabled',Object.getOwnPropertyDescriptor(BreakpointManager.prototype,'breakpointsEnabled'));guardBreakpointRestore(Manager.prototype,URI,{create:bp=>({id:bp.id,origin:bp})});trackLoad(Manager.prototype);
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-breakpoint-reopen-')));
 try{
  const workspace=join(root,'project'),profile=join(root,'profile'),projectId=randomUUID();await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
  await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
  const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},ui=target([]),storage=new LocalWorkbenchStorage({},new LocalWorkbenchStorageStore(env),{error:assert.fail},ui);
  const uri=URI.fromFilePath(join(workspace,'main.c')),origin=(id,line)=>({id,uri:uri.toString(),enabled:true,raw:{line}});
  await storage.setData('breakpoints',{breakpointsEnabled:true,breakpoints:{[uri.toString()]:[origin('saved',3)]}});await storage.flush();
  const create=()=>{const value=new Manager();value.toDebugSourceBreakpoint=bp=>({id:bp.id,uri,origin:bp,get line(){return this.origin.raw.line;},get column(){return this.origin.raw.column;}});return value;};
  let release,entered;const gate=new Promise(resolve=>release=resolve),reading=new Promise(resolve=>entered=resolve),manager=create();
  manager.storage={async getData(...args){const data=await storage.getData(...args);entered();await gate;return data;},setData:(...args)=>storage.setData(...args)};
  const pending=manager.load();await reading;manager.addBreakpoint(origin('new',8));manager.enableAllBreakpoints(false);release();await pending;
  const verify=await persistDebugState([manager]);await storage.flush();verify();verify.dispose();
  const reopened=new LocalWorkbenchStorage({},new LocalWorkbenchStorageStore(env),{error:assert.fail},ui),next=create();next.storage=reopened;await next.load();
  assert.deepEqual(next.getBreakpoints(uri).map(bp=>[bp.origin.raw.line,bp.origin.enabled]),[[3,false],[8,false]]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('breakpoint mutations during close are preserved while transient marker events do not veto close', async () => {
 const source = readFileSync(require.resolve('@theia/debug/lib/browser/breakpoint/breakpoint-manager'), 'utf8');
 const method = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
 const methods = vm.runInNewContext('({' + method('    applySourceBreakpoints(', '    removeBreakpoints()').trim() + ',' + method('    save() {', '\n};\nexports.BreakpointManager').trim() + '})');
 const { Emitter } = require('@theia/core/lib/common/event');
 class Breakpoints {
  constructor() { this.markers = new Emitter(); this.onDidChangeBreakpointsEmitter = new Emitter(); this.sourceBreakpoints = new Map(); this._breakpointsEnabled = true; this.functionBreakpoints = []; this.exceptionBreakpoints = []; this.instructionBreakpoints = []; this.dataBreakpoints = []; }
  get onDidChangeMarkers() { return this.markers.event; }
  fireOnDidChangeMarkers(uri) { this.markers.fire(uri); }
  getUris() { return this.sourceBreakpoints.keys(); }
  async load() {}
 }
 Object.assign(Breakpoints.prototype, methods); trackLoad(Breakpoints.prototype);
 for (const mutation of [true, false]) {
  let release, entered, flushes = 0; const waiting = new Promise(resolve => { entered = resolve; });
  const bp = new Breakpoints(), writes = []; bp.storage = { setData(_key, data) { writes.push(JSON.parse(JSON.stringify(data))); } }; await bp.load();
  const uri = 'file:///project/main.cpp'; bp.applySourceBreakpoints(uri, [{ id: 'first', origin: { id: 'first', raw: { line: 1 } } }], []);
  const messages = [], ui = target(messages), storage = { flush() { if (++flushes === 2) { entered(); return new Promise(resolve => { release = resolve; }); } return Promise.resolve(); } };
  const close = new NativeWindowClose({ isSafeToShutDown: async () => true }, ui, undefined, storage, current => persistDebugState([bp], current));
  try {
   close.onStart({}); const closing = ui.__ynxLocalWorkbenchClose(requestId); await waiting;
   if (mutation) bp.applySourceBreakpoints(uri, [{ id: 'second', origin: { id: 'second', raw: { line: 2 } } }], bp.sourceBreakpoints.get(uri));
   else bp.fireOnDidChangeMarkers(uri);
   release(); assert.equal(await closing, !mutation);
   if (mutation) { assert.equal(await ui.__ynxLocalWorkbenchClose(requestId), true); assert.equal(writes.at(-1).breakpoints[uri][0].raw.line, 2); }
  } finally { release?.(); close.onStop(); }
 }
});

test('clearing the last debug configuration persists an empty selection across restart', async () => {
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-debug-empty-')));
 try {
  const workspace=join(root,'project'),profile=join(root,'profile'),projectId=randomUUID();await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
  await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
  const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile};
  const ui=target([]),storage=new LocalWorkbenchStorage({},new LocalWorkbenchStorageStore(env),{error:assert.fail},ui);
  const source=readFileSync(require.resolve('@theia/debug/lib/browser/debug-configuration-manager'),'utf8');
  const methods=source.slice(source.indexOf('    async load() {'),source.indexOf('\n};\nexports.DebugConfigurationManager'));
  const options={isConfiguration:value=>!!value?.configuration,isCompound:()=>false,isDynamic:()=>false};
  const persistence=vm.runInNewContext('({' + methods.replace('    resolveRecentDynamicOptionsFromData(', ', resolveRecentDynamicOptionsFromData(').replace('    save() {', ', save() {') + '})',{debug_session_options_1:{DebugSessionOptions:options}});
  class Config { constructor(store){this.storage=store;this.initialized=Promise.resolve();this.recentDynamicOptionsTracker=[];} find(value){return {configuration:value};} }
  Object.assign(Config.prototype,persistence);trackLoad(Config.prototype);trackConfigurationSave(Config.prototype);
  const manager=new Config(storage);await manager.load();manager.current={configuration:{name:'old'}};await persistDebugState([manager]);await storage.flush();
  manager.current=undefined;await persistDebugState([manager]);await storage.flush();
  const nextStorage=new LocalWorkbenchStorage({},new LocalWorkbenchStorageStore(env),{error:assert.fail},ui),next=new Config(nextStorage);await next.load();
  assert.equal(next.current,undefined);assert.deepEqual(await nextStorage.getData('debug.configurations'),{});
 } finally {await rm(root,{recursive:true,force:true});}
});

test('configuration save before its original load does not clear existing data',async()=>{
 let finish, writes=0,upstream=0;
 class Config { constructor(){this.current=undefined;this.recentDynamicOptionsTracker=[];this.storage={setData(){writes++;}};} load(){return new Promise(resolve=>finish=resolve);} save(){upstream++;} }
 trackLoad(Config.prototype);trackConfigurationSave(Config.prototype);const manager=new Config();manager.save();assert.equal(upstream,1);assert.equal(writes,0);
 const loading=manager.load();await new Promise(resolve=>setImmediate(resolve));manager.save();assert.equal(upstream,2);assert.equal(writes,0);finish();await loading;manager.save();assert.equal(writes,1);
});

test('a recent dynamic configuration keeps the upstream save path',async()=>{
 let calls=0;class Config { constructor(){this.current=undefined;this.recentDynamicOptionsTracker=[{providerType:'python'}];this.storage={setData(){assert.fail('must retain recent dynamic configuration');}};} async load(){} save(){calls++;} }
 trackLoad(Config.prototype);trackConfigurationSave(Config.prototype);const manager=new Config();await manager.load();await persistDebugState([manager]);assert.equal(calls,1);
});

test('empty configuration persistence waits for storage and preserves failure at native close',async()=>{
 const failure=Error('original configuration write failed');let rejectWrite,writeStarted;
 const started=new Promise(resolve=>writeStarted=resolve),write=new Promise((_,reject)=>rejectWrite=reject);
 class Config { constructor(){this.current=undefined;this.recentDynamicOptionsTracker=[];this.storage={setData(key,value){assert.equal(key,'debug.configurations');assert.deepEqual(value,{});writeStarted();return write;}};} async load(){} save(){assert.fail('empty upstream save cannot persist');} }
 trackLoad(Config.prototype);trackConfigurationSave(Config.prototype);const manager=new Config();await manager.load();
 const messages=[],ui=target(messages),close=new NativeWindowClose({isSafeToShutDown:async()=>true},ui,undefined,{flush:async()=>{}},()=>persistDebugState([manager]));close.onStart({});
 const closing=ui.__ynxLocalWorkbenchClose(requestId);await started;assert.equal(messages.length,0);rejectWrite(failure);assert.equal(await closing,false);assert.equal(messages[0].accepted,false);
});

test('real Theia Watch and breakpoint serialization survive native close and a fresh storage instance', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ynx-debug-save-')));
  try {
    const workspace = join(root, 'project'), profile = join(root, 'profile'), projectId = randomUUID();
    await mkdir(workspace, { mode: 0o700 }); await mkdir(profile, { mode: 0o700 });
    await writeFile(join(profile, 'ynx-local-project.json'), JSON.stringify({ schemaVersion: 1, workspace, profile, projectId }), { mode: 0o600 });
    const env = { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: workspace, YNX_LOCAL_PROFILE: profile, YNX_LOCAL_PROJECT_ID: projectId, THEIA_CONFIG_DIR: profile };
    const messages = [], ui = target(messages), api = new LocalWorkbenchStorageStore(env);
    const storage = new LocalWorkbenchStorage({}, api, { error: assert.fail }, ui);
    // Execute the installed Theia manager's actual persistence methods, without
    // importing its browser-only widget graph into the Node test process.
    const source = readFileSync(require.resolve('@theia/debug/lib/browser/breakpoint/breakpoint-manager'), 'utf8');
    const methods = source.slice(source.indexOf('    async load() {'), source.indexOf('\n};\nexports.BreakpointManager'));
    const persistence = vm.runInNewContext('({' + methods.replace('    save() {', ', save() {') + '})', { uri_1: { default: require('@theia/core/lib/common/uri').default } });
    class Breakpoints {
      constructor() { this.storage = storage; this.sourceBreakpoints = new Map(); this.functionBreakpoints = []; this.exceptionBreakpoints = []; this.instructionBreakpoints = []; this.dataBreakpoints = []; }
      getUris() { return this.sourceBreakpoints.keys(); }
      setBreakpoints(uri, origins) { this.sourceBreakpoints.set(String(uri), origins.map(origin => ({ origin }))); }
    }
    Object.assign(Breakpoints.prototype, persistence); trackLoad(Breakpoints.prototype); trackLoad(DebugWatchManager.prototype);
    const breakpoints = new Breakpoints(), watch = new DebugWatchManager(); watch.storage = storage;
    await Promise.all([breakpoints.load(), watch.load()]);
    breakpoints.setBreakpoints('file:///project/hello.cpp', [{ id: 'cpp', enabled: true, raw: { line: 4 } }]);
    breakpoints.setBreakpoints('file:///project/hello.py', [{ id: 'python', enabled: true, raw: { line: 2 } }]);
    watch.addWatchExpression('value');
    const close = new NativeWindowClose({ isSafeToShutDown: async () => true }, ui, undefined, storage, () => persistDebugState([breakpoints, watch])); close.onStart({});
    await ui.__ynxLocalWorkbenchClose(requestId); assert.equal(messages[0].accepted, true);
    const reopened = new LocalWorkbenchStorage({}, new LocalWorkbenchStorageStore(env), { error: assert.fail }, ui);
    const next = new Breakpoints(); next.storage = reopened; const nextWatch = new DebugWatchManager(); nextWatch.storage = reopened;
    await Promise.all([next.load(), nextWatch.load()]);
    assert.equal(next.sourceBreakpoints.get('file:///project/hello.cpp')[0].origin.raw.line, 4);
    assert.equal(next.sourceBreakpoints.get('file:///project/hello.py')[0].origin.raw.line, 2);
    assert.deepEqual([...nextWatch.watchExpressions].map(([, value]) => value), ['value']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('load barrier prevents empty overwrite, cancellation saves nothing, flush failure vetoes close, concurrent close shares work', async () => {
  let finishLoad, saves = 0, flushes = 0, veto = true;
  class State { load() { return new Promise(resolve => { finishLoad = resolve; }); } save() { saves++; } }
  trackLoad(State.prototype); const state = new State(); const loading = state.load();
  const messages = [], ui = target(messages), storage = { flush: async () => { flushes++; } };
  const close = new NativeWindowClose({ isSafeToShutDown: async () => !veto }, ui, undefined, storage, () => persistDebugState([state])); close.onStart({});
  await ui.__ynxLocalWorkbenchClose(requestId); assert.equal(messages.pop().accepted, false); assert.equal(saves, 0);
  veto = false;
  const first = ui.__ynxLocalWorkbenchClose(requestId), duplicate = ui.__ynxLocalWorkbenchClose(requestId);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(saves, 0); assert.equal(messages.length, 0);
  finishLoad(); await loading; await Promise.all([first, duplicate]); assert.equal(saves, 1); assert.ok(messages.every(m => m.accepted));
  storage.flush = async () => { throw Error('disk unavailable'); };
  await ui.__ynxLocalWorkbenchClose(requestId); assert.equal(messages.at(-1).accepted, false); assert.equal(saves, 1);
  assert.ok(flushes >= 3);
  const beforeStart = new State(); await persistDebugState([beforeStart]); assert.equal(saves, 1);
});

test('failed initial restore cannot be overwritten by a fresh default snapshot', async () => {
  class Failed { async load() { throw Error('invalid saved state'); } save() { assert.fail('must preserve previous state'); } }
  trackLoad(Failed.prototype); const state = new Failed(); await assert.rejects(state.load(), /invalid saved state/);
  await assert.rejects(persistDebugState([state]), /invalid saved state/);
});

test('an expired close does not save debug state after its pending load settles',async()=>{
 let release,started,saves=0;const entered=new Promise(resolve=>started=resolve);
 class State {load(){started();return new Promise(resolve=>release=resolve);}save(){saves++;}}
 trackLoad(State.prototype);const state=new State(),loading=state.load();await entered;
 const messages=[],ui=target(messages),close=new NativeWindowClose({isSafeToShutDown:async()=>true},ui,undefined,undefined,current=>persistDebugState([state],current),undefined,5000,undefined,undefined,1000,1000,20);
 try{close.onStart({});assert.equal(await ui.__ynxLocalWorkbenchClose(requestId),false);release();await loading;await new Promise(resolve=>setImmediate(resolve));assert.equal(saves,0);}
 finally{release();close.onStop();}
});
test('an expired close does not dispatch another debug save after the original save settles',async()=>{
 let release,entered,second=0;const started=new Promise(resolve=>entered=resolve);
 class First {async load(){}save(){entered();return new Promise(resolve=>release=resolve);}}
 class Second {async load(){}save(){second++;}}
 trackLoad(First.prototype);trackLoad(Second.prototype);const first=new First(),next=new Second();await Promise.all([first.load(),next.load()]);
 const messages=[],ui=target(messages),close=new NativeWindowClose({isSafeToShutDown:async()=>true},ui,undefined,undefined,current=>persistDebugState([first,next],current),undefined,5000,undefined,undefined,1000,1000,20);
 try{close.onStart({});const closing=ui.__ynxLocalWorkbenchClose(requestId);await started;assert.equal(await closing,false);release();await new Promise(resolve=>setImmediate(resolve));assert.equal(second,0);}
 finally{release();close.onStop();}
});
test('a newer debug restore during an in-flight save prevents close approval',async()=>{
 let releaseSave,entered,releaseLoad,loads=0;const started=new Promise(resolve=>entered=resolve);
 class State {load(){return ++loads===1?Promise.resolve():new Promise(resolve=>releaseLoad=resolve);}save(){entered();return new Promise(resolve=>releaseSave=resolve);}}
 trackLoad(State.prototype);const state=new State();await state.load();
 const messages=[],ui=target(messages),close=new NativeWindowClose({isSafeToShutDown:async()=>true},ui,undefined,undefined,current=>persistDebugState([state],current));
 try{close.onStart({});const closing=ui.__ynxLocalWorkbenchClose(requestId);await started;const newer=state.load();await new Promise(resolve=>setImmediate(resolve));releaseSave();assert.equal(await closing,false);releaseLoad();await newer;}
 finally{releaseSave?.();releaseLoad?.();close.onStop();}
});
test('a new debug restore during the final storage flush prevents close approval',async()=>{
 let releaseFlush,entered,releaseLoad,loads=0,flushes=0;const started=new Promise(resolve=>entered=resolve);
 class State {load(){return ++loads===1?Promise.resolve():new Promise(resolve=>releaseLoad=resolve);}save(){}}
 trackLoad(State.prototype);const state=new State();await state.load();
 const messages=[],ui=target(messages),storage={flush(){if(++flushes===2){entered();return new Promise(resolve=>releaseFlush=resolve);}return Promise.resolve();}};
 const close=new NativeWindowClose({isSafeToShutDown:async()=>true},ui,undefined,storage,current=>persistDebugState([state],current));
 try{close.onStart({});const closing=ui.__ynxLocalWorkbenchClose(requestId);await started;const newer=state.load();await new Promise(resolve=>setImmediate(resolve));releaseFlush();assert.equal(await closing,false);releaseLoad();await newer;}
 finally{releaseFlush?.();releaseLoad?.();close.onStop();}
});

test('real DefaultWindowService restores dirty-editor veto after approved close fails persistence or final flush', async () => {
  const path = require.resolve('@theia/core/lib/browser/window/default-window-service');
  const localRequire = createRequire(path), upstream = { exports: {} };
  // Only the unused confirm-exit dialog UI is substituted; the complete actual
  // DefaultWindowService class, veto collection and shutdown method execute.
  vm.runInNewContext(readFileSync(path, 'utf8'), {
    exports: upstream.exports,
    require: name => name === '../dialogs' ? { confirmExit: () => assert.fail('unexpected generic dialog') } : localRequire(name),
  });
  const { DefaultWindowService } = upstream.exports;
  for (const failure of ['persist', 'flush']) {
    const windows = new DefaultWindowService(); let prompts = 0, persistCalls = 0, flushCalls = 0;
    windows.corePreferences = { 'application.confirmExit': 'ifRequired' };
    windows.logger = { debug() {}, error() {} };
    windows.contributions = { getContributions: () => [{ onWillStop: () => ({ reason: 'dirty-editor', action: async () => ++prompts === 1 }) }] };
    const messages = [], ui = target(messages);
    const storage = { flush: async () => { if (++flushCalls === 2 && failure === 'flush') throw Error('final disk flush failed'); } };
    const close = new NativeWindowClose(windows, ui, undefined, storage, async () => {
      persistCalls++; if (failure === 'persist') throw Error('debug state save failed');
    }); close.onStart({});
    await ui.__ynxLocalWorkbenchClose(requestId);
    assert.equal(messages[0].accepted, false); assert.equal(prompts, 1);
    assert.equal(windows.allowVetoes, true, 'failed close must restore ordinary editor protection');
    // User continues editing and chooses Cancel at the next dirty prompt.
    await ui.__ynxLocalWorkbenchClose(requestId);
    assert.equal(prompts, 2); assert.equal(messages[1].accepted, false); assert.equal(persistCalls, 1);
  }
});
test('native close refuses a falsy local storage failure after its original write settled', async () => {
 for (const cause of [undefined, null, false, 0, '']) {
  const messages = [], ui = target(messages); let flushCalls = 0, shutdownCalls = 0;
  const storage = new LocalWorkbenchStorage({}, {setData: () => Promise.reject(cause), async flush() { flushCalls++; }}, {error() {}}, ui);
  const result = await storage.setData('layout', {}).then(() => ({ok:true}), error => ({error}));
  assert.equal(Object.hasOwn(result, 'error'), true); assert.equal(result.error, cause);
  const close = new NativeWindowClose({isSafeToShutDown: async () => {shutdownCalls++; return true;}}, ui, undefined, storage); close.onStart({});
  await ui.__ynxLocalWorkbenchClose(requestId);
  assert.equal(messages.at(-1).accepted, false); assert.equal(shutdownCalls, 0); assert.equal(flushCalls, 0);
 }
});
function configurationRestoreFixture(){
 const source=readFileSync(require.resolve('@theia/debug/lib/browser/debug-configuration-manager'),'utf8'),start=source.indexOf('    async load() {'),end=source.indexOf('    resolveRecentDynamicOptionsFromData(',start),options=require('@theia/debug/lib/browser/debug-session-options').DebugSessionOptions;
 const body=source.slice(start,end);assert.ok(body.includes("this.storage.getData('debug.configurations'"));assert.ok(body.includes('this.resolveRecentDynamicOptionsFromData(data.recentDynamicOptions)'));
 const original=vm.runInNewContext('({'+body+'})',{debug_session_options_1:{DebugSessionOptions:options}}).load;
 class Configuration {constructor(){this.initialized=Promise.resolve();this._current=undefined;this.recentDynamicOptionsTracker=[];}get current(){return this._current;}set current(value){this._current=value;}find(configuration){return {configuration};}resolveRecentDynamicOptionsFromData(values){if(values&&!this.recentDynamicOptionsTracker.length)this.recentDynamicOptionsTracker=values;}}
 Configuration.prototype.load=original;return {Configuration,options};
}
test('a pending saved configuration cannot replace a newer user selection or clear',async()=>{
 const {Configuration,options}=configurationRestoreFixture(),guard=require('../ynx-workbench/lib/debug-state-persistence').guardConfigurationRestore;guard(Configuration.prototype,options);
 for(const selected of [{configuration:{name:'user-selected'}},undefined]){let release;const manager=new Configuration();manager.storage={getData:()=>new Promise(resolve=>{release=resolve;})};const pending=manager.load();await new Promise(resolve=>setImmediate(resolve));manager.current=selected;release({current:{configuration:{name:'saved-before-open'}}});await pending;assert.equal(manager.current,selected);}
});
test('the latest configuration restore wins while an older read finishes late',async()=>{
 const {Configuration,options}=configurationRestoreFixture(),guard=require('../ynx-workbench/lib/debug-state-persistence').guardConfigurationRestore;guard(Configuration.prototype,options);const replies=[],manager=new Configuration();manager.storage={getData:()=>new Promise(resolve=>replies.push(resolve))};
 const first=manager.load(),second=manager.load();await new Promise(resolve=>setImmediate(resolve));replies[1]({current:{configuration:{name:'newest'}}});await second;replies[0]({current:{configuration:{name:'older'}}});await first;assert.equal(manager.current.configuration.name,'newest');
});
test('configuration restore still restores a normal saved selection and dynamic options',async()=>{
 const {Configuration,options}=configurationRestoreFixture(),guard=require('../ynx-workbench/lib/debug-state-persistence').guardConfigurationRestore;guard(Configuration.prototype,options);const manager=new Configuration();manager.storage={async getData(){return {current:{configuration:{name:'saved'}},recentDynamicOptions:[{providerType:'python'}]};}};await manager.load();assert.equal(manager.current.configuration.name,'saved');assert.equal(manager.recentDynamicOptionsTracker[0].providerType,'python');
});
test('a user selection made before startup load is not replaced by a saved one',async()=>{
 const {Configuration,options}=configurationRestoreFixture(),guard=require('../ynx-workbench/lib/debug-state-persistence').guardConfigurationRestore;guard(Configuration.prototype,options);const manager=new Configuration(),selected={configuration:{name:'before-start'}};manager.current=selected;manager.storage={async getData(){return {current:{configuration:{name:'old'}}};}};await manager.load();assert.equal(manager.current,selected);
});
test('configuration restore keeps the original compound resolution contract',async()=>{
 const {Configuration,options}=configurationRestoreFixture(),guard=require('../ynx-workbench/lib/debug-state-persistence').guardConfigurationRestore;guard(Configuration.prototype,options);const manager=new Configuration(),seen=[];manager.find=(...args)=>{seen.push(args);return {compound:{name:args[0]},workspaceFolderUri:args[1]};};manager.storage={async getData(){return {current:{compound:{name:'both'},name:'both',workspaceFolderUri:'file:///project'}};}};await manager.load();assert.deepEqual(seen,[['both','file:///project']]);assert.equal(manager.current.compound.name,'both');
});
test('native close persists the user configuration chosen during a pending restore',async()=>{
 const {Configuration,options}=configurationRestoreFixture(),guard=require('../ynx-workbench/lib/debug-state-persistence').guardConfigurationRestore;guard(Configuration.prototype,options);
 Configuration.prototype.save=function(){return this.storage.setData('debug.configurations',{current:this.current});};trackLoad(Configuration.prototype);trackConfigurationSave(Configuration.prototype);
 let release;const saved=[],manager=new Configuration();manager.storage={getData:()=>new Promise(resolve=>{release=resolve;}),async setData(key,value){saved.push({key,value});}};
 const loading=manager.load();await new Promise(resolve=>setImmediate(resolve));manager.current={configuration:{name:'chosen'}};const closing=persistDebugState([manager]);assert.equal(saved.length,0);
 release({current:{configuration:{name:'stale'}}});await Promise.all([loading,closing]);assert.deepEqual(saved,[{key:'debug.configurations',value:{current:{configuration:{name:'chosen'}}}}]);
});
test('user debug selection during a delayed restore survives real RPC and project-storage reopen',async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-debug-choice-')));
 try{
  const workspace=join(root,'project'),profile=join(root,'profile'),projectId=randomUUID();await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
  const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},store=new LocalWorkbenchStorageStore(env);await store.setData('debug.configurations',{current:{configuration:{name:'previous'}}});
  const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder'),round=value=>defaultMsgPack.decode(defaultMsgPack.encode(value));let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
  const rpc=new RpcProxyFactory({async getData(key){entered();await gate;return store.getData(key);},setData:(key,value,remove)=>store.setData(key,value,remove),flush:()=>store.flush()}),call=method=>(...args)=>Promise.resolve(rpc.onRequest(method,...round(args))).then(round);
  const storage=new LocalWorkbenchStorage({}, {getData:call('getData'),setData:call('setData'),flush:call('flush')},{error:assert.fail},target([])),{Configuration,options}=configurationRestoreFixture();
  const source=readFileSync(require.resolve('@theia/debug/lib/browser/debug-configuration-manager'),'utf8'),saveStart=source.indexOf('    save() {',source.indexOf('    async load() {')),saveEnd=source.indexOf('\n};\nexports.DebugConfigurationManager',saveStart);Configuration.prototype.save=vm.runInNewContext('({'+source.slice(saveStart,saveEnd)+'})').save;
  require('../ynx-workbench/lib/debug-state-persistence').guardConfigurationRestore(Configuration.prototype,options);trackLoad(Configuration.prototype);trackConfigurationSave(Configuration.prototype);
  const manager=new Configuration();manager.storage=storage;const loading=manager.load();await started;manager.current={configuration:{name:'chosen'}};const closing=persistDebugState([manager]);release();await Promise.all([loading,closing]);await storage.flush();
  assert.deepEqual((await new LocalWorkbenchStorageStore(env).getData('debug.configurations')).value,{current:{configuration:{name:'chosen'}}});
 }finally{await rm(root,{recursive:true,force:true});}
});
test('failed latest configuration restore retains its error and ignores a late older result',async()=>{
 const {Configuration,options}=configurationRestoreFixture(),guard=require('../ynx-workbench/lib/debug-state-persistence').guardConfigurationRestore;guard(Configuration.prototype,options);Configuration.prototype.save=function(){assert.fail('failed latest read cannot be saved');};trackLoad(Configuration.prototype);
 const replies=[],manager=new Configuration(),failure=Error('latest restore unavailable');manager.storage={getData:()=>new Promise((resolve,reject)=>replies.push({resolve,reject}))};
 const first=manager.load(),second=manager.load(),secondResult=second.then(()=>undefined,error=>error);await new Promise(resolve=>setImmediate(resolve));assert.equal(replies.length,2);replies[1].reject(failure);assert.equal(await secondResult,failure);
 replies[0].resolve({current:{configuration:{name:'obsolete'}}});await first;assert.equal(manager.current,undefined);await assert.rejects(persistDebugState([manager]),error=>error===failure);
});
test('selection during pending debug initialization is preserved by later restore',async()=>{
 const {Configuration,options}=configurationRestoreFixture(),guard=require('../ynx-workbench/lib/debug-state-persistence').guardConfigurationRestore;guard(Configuration.prototype,options);const manager=new Configuration();let initialized;manager.initialized=new Promise(resolve=>{initialized=resolve;});manager.storage={async getData(){return {current:{configuration:{name:'saved'}}};}};
 const loading=manager.load(),chosen={configuration:{name:'chosen-during-initialization'}};manager.current=chosen;initialized();await loading;assert.equal(manager.current,chosen);
});
test('a selection made synchronously by a restore listener survives later loads',async()=>{
 const {Configuration,options}=configurationRestoreFixture(),descriptor=Object.getOwnPropertyDescriptor(Configuration.prototype,'current');Object.defineProperty(Configuration.prototype,'current',{...descriptor,set(value){descriptor.set.call(this,value);this.selectionListener?.(value);}});
 require('../ynx-workbench/lib/debug-state-persistence').guardConfigurationRestore(Configuration.prototype,options);const manager=new Configuration(),chosen={configuration:{name:'chosen-by-listener'}};let changed=false;
 manager.selectionListener=value=>{if(!changed&&value?.configuration?.name==='saved'){changed=true;manager.current=chosen;}};manager.storage={async getData(){return {current:{configuration:{name:'saved'}}};}};
 await manager.load();assert.equal(manager.current,chosen);await manager.load();assert.equal(manager.current,chosen);
});
