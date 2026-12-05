import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../package.json', import.meta.url));
const module = {exports:{}};
const closeRequire = id => id === './bounded-project-context' ? require('../ynx-workbench/lib/bounded-project-context') : require(id);
vm.runInNewContext(await readFile(new URL('../../ynx-workbench/lib/native-window-close.js', import.meta.url),'utf8'),{module,require:closeRequire,setTimeout,clearTimeout});
const {NativeWindowClose}=module.exports;
test('close failure is visible without reporting a user veto as an error',async t=>{
 const target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage(){}}}}}, notices=[];
 let failure=true, shutdowns=0;
 const close=new NativeWindowClose({async isSafeToShutDown(){shutdowns++;return false;}},target,undefined,undefined,undefined,undefined,5000,undefined,async()=>{if(failure)throw Error('private draft failure');},1000,1000,1000,undefined,reason=>notices.push(reason));
 t.after(()=>close.onStop());close.onStart({});
 assert.equal(await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),false);
 assert.deepEqual(notices,['failed']);assert.equal(shutdowns,0);
 failure=false;
 assert.equal(await target.__ynxLocalWorkbenchClose('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),false);
 assert.deepEqual(notices,['failed']);assert.equal(shutdowns,1);
});
test('a close timeout reports once without retrying the original draft operation',async t=>{
 let release,flushes=0;const notices=[],gate=new Promise(resolve=>{release=resolve;}),target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage(){}}}}};
 const close=new NativeWindowClose({isSafeToShutDown:async()=>true},target,undefined,undefined,undefined,undefined,5000,undefined,()=>{flushes++;return gate;},1000,1000,20,undefined,reason=>notices.push(reason));
 t.after(()=>{release();close.onStop();});close.onStart({});
 assert.equal(await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),false);
 assert.deepEqual(notices,['timeout']);assert.equal(flushes,1);
 release();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(notices,['timeout']);assert.equal(flushes,1);
});
test('a debug listener disposal failure rejects close and restores the dirty-editor veto',async()=>{
 const messages=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}};
 const windows={allowVetoes:true,async isSafeToShutDown(){this.allowVetoes=false;return true;}};
 const persist=async()=>{const verify=()=>{};verify.dispose=()=>{throw Error('debug listener disposal failed');};return verify;};
 const close=new NativeWindowClose(windows,target,undefined,undefined,persist);close.onStart({});
 try {
  const result=await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa').then(value=>({value}),error=>({error}));
  assert.equal(result.value,false);assert.equal(windows.allowVetoes,true);assert.equal(messages.at(-1)?.accepted,false);
 } finally {close.onStop();}
});
test('native close preserves prior layout when actual Theia serialization fails',async()=>{
 const source=await readFile(require.resolve('@theia/core/lib/browser/shell/shell-layout-restorer'),'utf8');
 const part=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from))).trim();
 const methods=vm.runInNewContext('({'+part('    storeLayout(app) {','    storePerspectiveLayouts(app) {')+','+part('    storePerspectiveLayouts(app) {','    async restoreLayout(app) {')+'})',{exports:{PERSPECTIVE_LAYOUTS_STORAGE_KEY:'perspectives'}});
 for(const failureAt of ['active','inactive',undefined]){
  const writes=[],messages=[],failure=Error('original layout serialization failure');let decisions=0;
  const layout={...methods,shouldStoreLayout:true,storageKey:'layout',logger:{info(){},warn(){},error(){}},storageService:{setData(key,value){writes.push([key,value]);return Promise.resolve();}},
   perspectiveService:{defaultPerspectiveId:'default',getActivePerspectiveId:()=> 'default',getSavedPerspectiveIds:()=>['default','other'],getSavedLayout:()=>({id:'inactive'})},
   deflate(value){if(value.id===failureAt)throw failure;return JSON.stringify(value);}};
  const target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}},app={shell:{getLayoutData:()=>({id:'active'})}};
  const close=new NativeWindowClose({isSafeToShutDown:async()=>{decisions++;return true;}},target,layout,{flush:async()=>{}});
  try{close.onStart(app);close.onDidInitializeLayout();assert.equal(await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),failureAt===undefined);
   if(failureAt){assert.deepEqual(writes,[]);assert.equal(decisions,0);assert.equal(messages.at(-1).accepted,false);}
   else{assert.equal(decisions,1);assert.equal(writes.length,4);assert.equal(writes[0][1].layouts.default,'{"id":"active"}');assert.equal(writes[0][1].layouts.other,'{"id":"inactive"}');assert.equal(messages.at(-1).accepted,true);}}
  finally{close.onStop();}
 }
});
test('a stopped window does not continue an old close after draft flushing',async()=>{
 let release,shutdowns=0,flushes=0;const replies=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>replies.push(value)}}}},flushDrafts=()=>++flushes===1?new Promise(resolve=>{release=resolve;}):Promise.resolve();
 const close=new NativeWindowClose({isSafeToShutDown:async()=>{shutdowns++;return true;}},target,undefined,undefined,undefined,undefined,5000,undefined,flushDrafts);close.onStart({});const pending=target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');await new Promise(resolve=>setImmediate(resolve));close.onStop();release();
 assert.equal(await pending,false);assert.equal(shutdowns,0);assert.deepEqual(replies,[]);
});
test('a timed-out draft flush keeps the original close and never repeats it',async t=>{
 let release,flushes=0,shutdowns=0;const gate=new Promise(ok=>release=ok),target={chrome:{webview:{}}},windows={isSafeToShutDown:async()=>{shutdowns++;return true;}};
 const close=new NativeWindowClose(windows,target,undefined,undefined,undefined,undefined,5000,{getContext:async()=>({mode:'local',platform:'win32'})},()=>{flushes++;return gate;},1000,1000,20);t.after(()=>{release();close.onStop();});await close.onStart({});
 const first=target.__ynxWindowsWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),result=await Promise.race([first,new Promise(ok=>setTimeout(()=>ok('still pending'),80))]);
 if(result==='still pending')release();assert.notEqual(result,'still pending');assert.equal(result,false);assert.equal(await target.__ynxWindowsWorkbenchClose('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),false);assert.equal(flushes,1);assert.equal(shutdowns,0);
 release();await new Promise(ok=>setTimeout(ok,10));assert.equal(shutdowns,0);assert.equal(await target.__ynxWindowsWorkbenchClose('cccccccc-cccc-cccc-cccc-cccccccccccc'),true);assert.equal(shutdowns,1);
});
test('an interactive shutdown decision is not treated as cancelled by a background timeout',async t=>{
 let release,persisted=0,stops=0;const gate=new Promise(ok=>release=ok),target={chrome:{webview:{}}},windows={allowVetoes:true,async isSafeToShutDown(){windows.allowVetoes=false;await gate;return false;}};
 const manager={sessions:[{isStopping:false,configuration:{request:'launch'},sendRequest(){stops++;}}],onDidDestroyDebugSession(){return{dispose(){}};},debug:{terminateDebugSession(){stops++;}}};
 const close=new NativeWindowClose(windows,target,undefined,undefined,async()=>{persisted++;},()=>manager,5000,{getContext:async()=>({mode:'local',platform:'win32'})},undefined,1000,1000,20);t.after(()=>{release();close.onStop();});await close.onStart({});
 const first=target.__ynxWindowsWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),result=await Promise.race([first,new Promise(ok=>setTimeout(()=>ok('still pending'),60))]);
 assert.equal(result,'still pending');release();assert.equal(await first,false);assert.equal(persisted,0);assert.equal(stops,0);assert.equal(windows.allowVetoes,true);
});
test('a timed-out original debug disconnect is not followed by teardown or resent',async t=>{
 let release,disconnects=0,terminations=0,listener;const gate=new Promise(ok=>release=ok),target={chrome:{webview:{}}},session={id:'owned',isStopping:false,configuration:{request:'launch'},sendRequest(){disconnects++;return gate;}};
 const manager={sessions:[session],onDidDestroyDebugSession(fn){listener=fn;return{dispose(){}};},debug:{async terminateDebugSession(){terminations++;manager.sessions=[];listener?.(session);}}};
 const close=new NativeWindowClose({isSafeToShutDown:async()=>true},target,undefined,undefined,undefined,()=>manager,5000,{getContext:async()=>({mode:'local',platform:'win32'})},undefined,1000,1000,20);t.after(()=>{release();close.onStop();});await close.onStart({});
 assert.equal(await target.__ynxWindowsWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),false);assert.equal(disconnects,1);assert.equal(terminations,0);release();await new Promise(ok=>setTimeout(ok,10));assert.equal(terminations,0);assert.equal(session.isStopping,false);
 assert.equal(await target.__ynxWindowsWorkbenchClose('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),true);assert.equal(disconnects,1);assert.equal(terminations,1);
});
test('macOS close timeout replies false once and never sends a late acceptance',async t=>{
 let release;const gate=new Promise(ok=>release=ok),messages=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}};
 const close=new NativeWindowClose({isSafeToShutDown:async()=>true},target,undefined,undefined,undefined,undefined,5000,undefined,()=>gate,1000,1000,20);t.after(()=>{release();close.onStop();});close.onStart({});
 assert.equal(await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),false);assert.equal(messages.length,1);assert.equal(messages[0].accepted,false);release();await new Promise(ok=>setTimeout(ok,10));assert.equal(messages.length,1);
});
test('guarded macOS close waits for the native interactive permit and resumes its deadline',async t=>{
 let decisions=0,release;const gate=new Promise(ok=>release=ok),messages=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}},windows={async isSafeToShutDown(){decisions++;await gate;return false;}};
 const close=new NativeWindowClose(windows,target,undefined,undefined,undefined,undefined,5000,undefined,undefined,1000,1000,20);t.after(()=>{release();close.onStop();});close.onStart({});
 const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',pending=target.__ynxLocalWorkbenchClose(id,true);await new Promise(ok=>setImmediate(ok));assert.equal(decisions,0);assert.equal(messages[0].phase,'interactive');
 assert.equal(target.__ynxLocalCloseGateAck('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),false);assert.equal(decisions,0);assert.equal(target.__ynxLocalCloseGateAck(id),true);await new Promise(ok=>setTimeout(ok,35));assert.equal(decisions,1);
 release();assert.equal(await pending,false);assert.deepEqual(messages.map(row=>row.action),['close-phase','close-phase','close-result']);assert.equal(messages[1].phase,'background');assert.equal(messages[2].accepted,false);
});
test('a missing native close permit never starts the interactive decision',async t=>{
 let decisions=0;const messages=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}},close=new NativeWindowClose({async isSafeToShutDown(){decisions++;return true;}},target,undefined,undefined,undefined,undefined,5000,undefined,undefined,1000,1000,20);t.after(()=>close.onStop());close.onStart({});
 const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';assert.equal(await target.__ynxLocalWorkbenchClose(id,true),false);assert.equal(decisions,0);assert.equal(target.__ynxLocalCloseGateAck(id),false);assert.equal(messages.at(-1).accepted,false);
});
test('a different guarded close cannot join the pending original request',async t=>{
 let decisions=0;const messages=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}},close=new NativeWindowClose({async isSafeToShutDown(){decisions++;return false;}},target,undefined,undefined,undefined,undefined,5000,undefined,undefined,1000,1000,1000);t.after(()=>close.onStop());close.onStart({});
 const first='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',second='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',pending=target.__ynxLocalWorkbenchClose(first,true);await new Promise(ok=>setImmediate(ok));
 assert.equal(await target.__ynxLocalWorkbenchClose(second,true),false);assert.equal(decisions,0);assert.equal(messages.at(-1).requestId,second);assert.equal(messages.at(-1).accepted,false);
 assert.equal(target.__ynxLocalCloseGateAck(second),false);assert.equal(target.__ynxLocalCloseGateAck(first),true);assert.equal(await pending,false);assert.equal(decisions,1);assert.equal(messages.at(-1).requestId,first);
});
test('a guarded close resumes its deadline after the interactive decision',async t=>{
 let release,stops=0;const gate=new Promise(ok=>release=ok),messages=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}};
 const manager={sessions:[{isStopping:false,configuration:{request:'launch'},sendRequest(){stops++;}}],onDidDestroyDebugSession(){return{dispose(){}};},debug:{terminateDebugSession(){stops++;}}};
 const close=new NativeWindowClose({isSafeToShutDown:async()=>true},target,undefined,undefined,()=>gate,()=>manager,5000,undefined,undefined,1000,1000,20);t.after(()=>{release();close.onStop();});close.onStart({});
 const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',pending=target.__ynxLocalWorkbenchClose(id,true);await new Promise(ok=>setImmediate(ok));assert.equal(target.__ynxLocalCloseGateAck(id),true);
 assert.equal(await pending,false);assert.deepEqual(messages.map(row=>row.action),['close-phase','close-phase','close-result']);assert.equal(messages[1].phase,'background');assert.equal(stops,0);release();await new Promise(ok=>setTimeout(ok,10));assert.equal(stops,0);assert.equal(messages.length,3);
});
test('a stopped window restores dirty veto and does not persist after a late shutdown approval',async()=>{
 let release,persisted=0;const replies=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>replies.push(value)}}}},windows={allowVetoes:true,isSafeToShutDown:()=>new Promise(resolve=>{release=()=>{windows.allowVetoes=false;resolve(true);};})};
 const close=new NativeWindowClose(windows,target,undefined,undefined,async()=>{persisted++;});close.onStart({});const pending=target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');await new Promise(resolve=>setImmediate(resolve));close.onStop();release();
 assert.equal(await pending,false);assert.equal(windows.allowVetoes,true);assert.equal(persisted,0);assert.deepEqual(replies,[]);
});
test('native close waits for asynchronous layout storage before flushing',async()=>{
 let release,calls=0,flushes=0;const target={chrome:{webview:{}}},layout={shouldStoreLayout:true,storeLayout:()=>++calls===1?new Promise(resolve=>{release=resolve;}):Promise.resolve()},storage={async flush(){flushes++;}};
 const close=new NativeWindowClose({isSafeToShutDown:async()=>true},target,layout,storage,undefined,undefined,5000,{getContext:async()=>({mode:'local',platform:'win32'})});await close.onStart({});close.onDidInitializeLayout();const pending=target.__ynxWindowsWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);assert.equal(flushes,0);release();assert.equal(await pending,true);assert.equal(flushes,2);close.onStop();
});
test('stopping a window during debug disconnect does not dispatch a later adapter stop',async()=>{
 let release,terminations=0;const replies=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>replies.push(value)}}}},session={id:'owned',isStopping:false,configuration:{request:'launch'},sendRequest:()=>new Promise(resolve=>{release=resolve;})},manager={sessions:[session],onDidDestroyDebugSession(){return{dispose(){}};},debug:{async terminateDebugSession(){terminations++;}}};
 const close=new NativeWindowClose({isSafeToShutDown:async()=>true},target,undefined,undefined,undefined,()=>manager);close.onStart({});const pending=target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');await new Promise(resolve=>setImmediate(resolve));close.onStop();release();assert.equal(await pending,false);assert.equal(terminations,0);assert.deepEqual(replies,[]);
});
test('draft checkpoint failure prevents native shutdown before dirty editors are closed',async()=>{
 let shutdowns=0;const target={chrome:{webview:{}}};const failure=Error('draft outcome unknown');
 const close=new NativeWindowClose({isSafeToShutDown:async()=>{shutdowns++;return true;}},target,undefined,{flush:async()=>{}},undefined,undefined,5000,
  {getContext:async()=>({mode:'local',platform:'win32'})},async()=>{throw failure;});
 await close.onStart({});assert.equal(await target.__ynxWindowsWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),false);assert.equal(shutdowns,0);close.onStop();
});
test('macOS project upgrade cannot close while the original draft checkpoint is unresolved',async()=>{
 let shutdowns=0;const replies=[],failure=Error('original draft acknowledgement unknown');
 const target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:message=>replies.push(message)}}}};
 const close=new NativeWindowClose({isSafeToShutDown:async()=>{shutdowns++;return true;}},target,undefined,{flush:async()=>{}},undefined,undefined,5000,undefined,async()=>{throw failure;});
 close.onStart({});const result=await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
 assert.equal(result,false);assert.equal(shutdowns,0);assert.equal(replies.length,1);assert.equal(replies[0].accepted,false);close.onStop();
});
test('macOS close awaits draft preservation before and after the normal dirty-editor decision',async()=>{
 const events=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:message=>events.push(message.accepted?'accepted':'rejected')}}}};
 const close=new NativeWindowClose({async isSafeToShutDown(){events.push('decision');return true;}},target,undefined,{async flush(){events.push('layout');}},undefined,undefined,5000,undefined,async()=>{events.push('draft');});
 close.onStart({});assert.equal(await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),true);
 assert.deepEqual(events,['draft','layout','decision','draft','layout','accepted']);close.onStop();
});
test('macOS close rejects when the post-decision draft acknowledgement is unknown',async()=>{
 let count=0;const target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage(){}}}}};
 const close=new NativeWindowClose({async isSafeToShutDown(){return true;}},target,undefined,{async flush(){}},undefined,undefined,5000,undefined,async()=>{if(++count===2)throw Error('original outcome unknown');});
 close.onStart({});assert.equal(await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),false);assert.equal(count,2);close.onStop();
});
test('Windows local close waits for flush and dirty-editor confirmation and returns the original decision',async()=>{
 const events=[],target={chrome:{webview:{}}};let resolveFlush;
 const storage={flush:()=>{events.push('flush');return new Promise(resolve=>resolveFlush=resolve);}};
 const windows={isSafeToShutDown:async()=>{events.push('veto');return false;}};
 const close=new NativeWindowClose(windows,target,undefined,storage,undefined,undefined,5000,{getContext:async()=>({mode:'local',platform:'win32'})});
 await close.onStart({});assert.equal(typeof target.__ynxWindowsWorkbenchClose,'function');
 let finished=false;const pending=target.__ynxWindowsWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa').then(value=>{finished=true;return value;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);resolveFlush();assert.equal(await pending,false);assert.deepEqual(events,['flush','veto']);
 close.onStop();assert.equal(target.__ynxWindowsWorkbenchClose,undefined);
});
test('Windows hosted page and a stopped context lookup cannot install a local close handler',async()=>{
 const hosted={chrome:{webview:{}}};const first=new NativeWindowClose({},hosted,undefined,undefined,undefined,undefined,5000,{getContext:async()=>({mode:'hosted'})});
 await first.onStart({});assert.equal(hosted.__ynxWindowsWorkbenchClose,undefined);
 let reply;const target={chrome:{webview:{}}};const second=new NativeWindowClose({},target,undefined,undefined,undefined,undefined,5000,{getContext:()=>new Promise(resolve=>reply=resolve)});
 const pending=second.onStart({});await new Promise(resolve=>setImmediate(resolve));second.onStop();reply({mode:'local',platform:'win32'});await pending;
 assert.equal(target.__ynxWindowsWorkbenchClose,undefined);
});
test('Windows close saves the restored layout when initialization precedes the project-context reply',async()=>{
 let resolveContext;const target={chrome:{webview:{}}},events=[],layout={shouldStoreLayout:true,async storeLayout(){events.push('layout');}},storage={async flush(){events.push('flush');}};
 const close=new NativeWindowClose({isSafeToShutDown:async()=>{events.push('veto');return true;}},target,layout,storage,undefined,undefined,5000,{getContext:()=>new Promise(resolve=>resolveContext=resolve)});
 const starting=close.onStart({});await new Promise(resolve=>setImmediate(resolve));close.onDidInitializeLayout();resolveContext({mode:'local',platform:'win32'});await starting;
 assert.equal(layout.shouldStoreLayout,true);assert.equal(await target.__ynxWindowsWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),true);assert.deepEqual(events,['layout','flush','veto','layout','flush']);close.onStop();
});
test('Windows close hook recovers a transient project-context failure without installing for hosted content',async()=>{
 for(const next of [{mode:'local',platform:'win32'},{mode:'hosted'}]){
  let calls=0;const target={chrome:{webview:{}}};const close=new NativeWindowClose({},target,undefined,undefined,undefined,undefined,5000,{async getContext(){if(++calls===1)throw Error('temporary context failure');return next;}});
  await close.onStart({});assert.equal(calls,2);assert.equal(typeof target.__ynxWindowsWorkbenchClose,next.mode==='local'?'function':'undefined');close.onStop();
 }
});
test('concurrent Windows close startup shares the original context lookup and installs only once',async()=>{
 let calls=0,resolveContext;const target={chrome:{webview:{}}},layout={shouldStoreLayout:true},context={getContext(){calls++;return new Promise(resolve=>resolveContext=resolve);}};
 const close=new NativeWindowClose({},target,layout,undefined,undefined,undefined,5000,context),first=close.onStart({}),second=close.onStart({});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);resolveContext({mode:'local',platform:'win32'});await Promise.all([first,second]);const installed=target.__ynxWindowsWorkbenchClose;close.onDidInitializeLayout();await close.onStart({});assert.equal(calls,1);assert.equal(target.__ynxWindowsWorkbenchClose,installed);assert.equal(layout.shouldStoreLayout,true);close.onStop();
});
test('Windows close startup can retry after both context reads fail',async()=>{
 let calls=0;const target={chrome:{webview:{}}},close=new NativeWindowClose({},target,undefined,undefined,undefined,undefined,5000,{async getContext(){if(++calls<=2)throw Error('context unavailable');return {mode:'local',platform:'win32'};}});
 await assert.rejects(close.onStart({}),/context unavailable/);assert.equal(target.__ynxWindowsWorkbenchClose,undefined);await close.onStart({});assert.equal(calls,3);assert.equal(typeof target.__ynxWindowsWorkbenchClose,'function');close.onStop();
});
test('Windows close hook recovers automatically after initial context failure',async t=>{
 let calls=0;const target={chrome:{webview:{}}},context={async getContext(){if(++calls<=2)throw Error('context unavailable');return{mode:'local',platform:'win32'};}};
 const close=new NativeWindowClose({},target,undefined,undefined,undefined,undefined,5000,context,undefined,10,10);t.after(()=>close.onStop());
 await assert.rejects(close.onStart({}),/context unavailable/);for(let i=0;i<50&&!target.__ynxWindowsWorkbenchClose;i++)await new Promise(ok=>setTimeout(ok,5));
 assert.equal(calls,3);assert.equal(typeof target.__ynxWindowsWorkbenchClose,'function');
});
test('stopping before a Windows close retry prevents a new context query',async t=>{
 let calls=0;const target={chrome:{webview:{}}},close=new NativeWindowClose({},target,undefined,undefined,undefined,undefined,5000,{async getContext(){calls++;throw Error('context unavailable');}},undefined,10,20);t.after(()=>close.onStop());
 await assert.rejects(close.onStart({}),/context unavailable/);close.onStop();await new Promise(ok=>setTimeout(ok,60));assert.equal(calls,2);assert.equal(target.__ynxWindowsWorkbenchClose,undefined);
});
test('Windows close retry does not install a local hook on hosted content',async t=>{
 let calls=0;const target={chrome:{webview:{}}},context={async getContext(){if(++calls<=2)throw Error('offline');return{mode:'hosted'};}};
 const close=new NativeWindowClose({},target,undefined,undefined,undefined,undefined,5000,context,undefined,10,10);t.after(()=>close.onStop());
 await assert.rejects(close.onStart({}),/offline/);await new Promise(ok=>setTimeout(ok,60));assert.equal(calls,3);assert.equal(target.__ynxWindowsWorkbenchClose,undefined);
});
test('a stalled Windows close context read retries without trusting its late response',async()=>{
 const target={chrome:{webview:{}}};let calls=0,late;const context={getContext(){return ++calls===1?new Promise(ok=>late=ok):Promise.resolve({mode:'local',platform:'win32'});}};
 const close=new NativeWindowClose({},target,undefined,undefined,undefined,undefined,5000,context,undefined,10);
 await close.onStart({});const installed=target.__ynxWindowsWorkbenchClose;assert.equal(typeof installed,'function');assert.equal(calls,2);
 late({mode:'hosted'});await new Promise(ok=>setImmediate(ok));assert.equal(target.__ynxWindowsWorkbenchClose,installed);close.onStop();
});
test('two stalled Windows close context reads fail without installing a late handler',async()=>{
 const target={chrome:{webview:{}}},late=[];const context={getContext(){return new Promise(ok=>late.push(ok));}};
 const close=new NativeWindowClose({},target,undefined,undefined,undefined,undefined,5000,context,undefined,10);
 await assert.rejects(close.onStart({}),/timed out/);assert.equal(target.__ynxWindowsWorkbenchClose,undefined);
 for(const resolve of late)resolve({mode:'local',platform:'win32'});await new Promise(ok=>setImmediate(ok));assert.equal(target.__ynxWindowsWorkbenchClose,undefined);close.onStop();
});
test('the production close contribution loads its bounded context helper and installs the Windows hook',async()=>{
 const Module=require('node:module'),path=require('node:path'),filename=require.resolve('../ynx-workbench/lib/native-window-close'),loaded=new Module(filename);
 loaded.filename=filename;loaded.paths=Module._nodeModulePaths(path.dirname(require.resolve('./package.json')));loaded._compile(await readFile(filename,'utf8'),filename);
 const {NativeWindowClose:ProductionClose}=loaded.exports;
 const target={chrome:{webview:{}}},close=new ProductionClose({},target,undefined,undefined,undefined,undefined,5000,{async getContext(){return{mode:'local',platform:'win32'};}});
 await close.onStart({});assert.equal(typeof target.__ynxWindowsWorkbenchClose,'function');close.onStop();
});
test('Windows close startup retries malformed context without trusting it as hosted',async()=>{
 for(const invalid of [undefined,null,{}, {mode:'local'}, {mode:'unexpected'}]){
  let calls=0;const target={chrome:{webview:{}}},close=new NativeWindowClose({},target,undefined,undefined,undefined,undefined,5000,{async getContext(){return ++calls===1?invalid:{mode:'local',platform:'win32'};}});
  await close.onStart({});assert.equal(calls,2);assert.equal(typeof target.__ynxWindowsWorkbenchClose,'function');close.onStop();
 }
});
test('native close waits for standard shutdown and rejects cancellation or failure',async()=>{
  const messages=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}};
  let resolve,reason;const windows={isSafeToShutDown:value=>{reason=value;return new Promise(done=>resolve=done);}};
  const close=new NativeWindowClose(windows,target);close.onStart();
  const requestId='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',pending=target.__ynxLocalWorkbenchClose(requestId);
  await Promise.resolve();
  assert.equal(reason,require('@theia/core/lib/common/frontend-application-state').StopReason.Close);assert.equal(messages.length,0);
  resolve(false);await pending;assert.equal(messages[0].accepted,false);assert.equal(messages[0].requestId,requestId);
  windows.isSafeToShutDown=async()=>{throw Error('save failed');};await target.__ynxLocalWorkbenchClose(requestId);assert.equal(messages[1].accepted,false);
  windows.isSafeToShutDown=async()=>true;await target.__ynxLocalWorkbenchClose(requestId);assert.equal(messages[2].accepted,true);
  await target.__ynxLocalWorkbenchClose('untrusted request');assert.equal(messages.length,3);
  close.onStop();assert.equal(target.__ynxLocalWorkbenchClose,undefined);
});
test('ordinary browser workbench exposes no native close hook',()=>{
  const target={};new NativeWindowClose({},target).onStart();assert.equal(target.__ynxLocalWorkbenchClose,undefined);
});
test('native close persists layout before shutdown and after saved editor changes',async()=>{
  const events=[],messages=[],application={};
  const target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}};
  const storage={flush:async()=>events.push('flush')};
  const close=new NativeWindowClose({isSafeToShutDown:async()=>{events.push('shutdown');return true;}},target,{storeLayout:app=>{assert.equal(app,application);events.push('layout');}},storage);
  close.onStart(application);
  close.onDidInitializeLayout();
  await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  assert.deepEqual(events,['layout','flush','shutdown','layout','flush']);assert.equal(messages[0].accepted,true);
  events.length=0;storage.flush=async()=>{throw Error('profile write failed');};
  await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  assert.deepEqual(events,['layout']);assert.equal(messages[1].accepted,false);
});
test('closing during native startup preserves the previously saved layout',async()=>{
  const messages=[],target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}};
  const layout={shouldStoreLayout:true,storeLayout:()=>assert.fail('startup shell must not overwrite saved layout')};
  const close=new NativeWindowClose({isSafeToShutDown:async()=>true},target,layout,{flush:async()=>{}});
  close.onStart({});assert.equal(layout.shouldStoreLayout,false);
  await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  assert.equal(messages[0].accepted,true);assert.equal(layout.shouldStoreLayout,false);
  close.onDidInitializeLayout();assert.equal(layout.shouldStoreLayout,true);
});
function debugFixture({request='launch',reply=async()=>{},save=async()=>{},safe=true}={}) {
 const messages=[],events=[],listeners=new Set();
 const target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:m=>messages.push(m)}}}};
 const session={id:'owned',configuration:{request},isStopping:false,sendRequest:async(command,args)=>{events.push([command,args]);await reply();}};
 const manager={sessions:[session],onDidDestroyDebugSession:fn=>{listeners.add(fn);return{dispose:()=>listeners.delete(fn)};},debug:{terminateDebugSession:async()=>{events.push('adapter-stop');manager.sessions=[];for(const fn of listeners)fn(session);}}};
 const windows={allowVetoes:true,isSafeToShutDown:async()=>{windows.allowVetoes=false;return safe;}};
 const close=new NativeWindowClose(windows,target,undefined,{flush:save},undefined,()=>manager,20);close.onStart();
 return {messages,events,session,manager,windows,run:()=>target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')};
}
test('cancel and save failure never stop a debug session',async()=>{
 for(const options of [{safe:false},{save:async()=>{throw Error('save failed')}}]){const f=debugFixture(options);await f.run();assert.equal(f.messages[0].accepted,false);assert.equal(f.events.length,0);assert.equal(f.windows.allowVetoes,true);}
});
test('launch disconnect acknowledgement precedes adapter teardown and native acceptance',async()=>{
 let reply;const f=debugFixture({reply:()=>new Promise(r=>reply=r)}),pending=f.run();
 await new Promise(r=>setTimeout(r,1));assert.equal(f.messages.length,0);assert.equal(f.events[0][0],'disconnect');assert.equal(f.events[0][1].terminateDebuggee,true);assert.equal(f.events.length,1);
 reply();await pending;assert.equal(f.events[1],'adapter-stop');assert.equal(f.manager.sessions.length,0);assert.equal(f.messages[0].accepted,true);
});
test('attach disconnect preserves the external target',async()=>{
 const f=debugFixture({request:'attach'});await f.run();assert.equal(f.events[0][1].terminateDebuggee,false);assert.equal(f.messages[0].accepted,true);
});
test('unknown original debug disconnect is never resent on a repeated close',async()=>{
 for(const reply of [async()=>{throw Error('unknown')},()=>new Promise(()=>{})]){const f=debugFixture({reply});await f.run();assert.equal(f.messages[0].accepted,false);assert.equal(f.events.length,1);assert.equal(f.session.isStopping,false);assert.equal(f.windows.allowVetoes,true);await f.run();assert.equal(f.messages[1].accepted,false);assert.equal(f.events.length,1);}
});
test('a late original disconnect acknowledgement permits close without sending it twice',async()=>{
 let resolve;const f=debugFixture({reply:()=>new Promise(done=>resolve=done)});await f.run();assert.equal(f.messages[0].accepted,false);resolve();await f.run();
 assert.equal(f.messages[1].accepted,true);assert.equal(f.events.filter(event=>Array.isArray(event)&&event[0]==='disconnect').length,1);assert.equal(f.events.filter(event=>event==='adapter-stop').length,1);
});
test('a lost original adapter termination acknowledgement is never resent on repeated close',async()=>{
 const f=debugFixture();let attempts=0;f.manager.debug.terminateDebugSession=async()=>{attempts++;throw Error('termination unknown');};
 await f.run();await f.run();assert.equal(f.messages[0].accepted,false);assert.equal(f.messages[1].accepted,false);assert.equal(attempts,1);assert.equal(f.events.filter(event=>Array.isArray(event)&&event[0]==='disconnect').length,1);
});
test('a session removed during original disconnect is not terminated again',async()=>{
 const f=debugFixture();let termination=0;f.session.sendRequest=async()=>{f.manager.sessions=[];};f.manager.debug.terminateDebugSession=async()=>{termination++;};
 await f.run();assert.equal(f.messages[0].accepted,true);assert.equal(termination,0);
});
test('adapter acknowledgement alone does not claim a remaining session was removed',async()=>{
 const f=debugFixture();f.manager.debug.terminateDebugSession=async()=>{};await f.run();assert.equal(f.messages[0].accepted,false);assert.equal(f.manager.sessions.length,1);
});
