import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { WindowsLocalReadiness } = require('../../ynx-workbench/lib/windows-local-readiness');
test('Windows readiness waits for the original project and accessible draft recovery',async()=>{
 const target={chrome:{webview:{}}};let release;const ready=new Promise(resolve=>release=resolve);
 const binding={mode:'local',platform:'win32',workspace:'C:\\project'};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},{list:async()=>({status:'ready',entries:[]})},{reachedState:()=>ready},target);
 await contribution.onStart();let finished=false;const check=target.__ynxWindowsWorkbenchReady().then(value=>{finished=true;return value;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);release();assert.equal(await check,true);
 contribution.onStop();assert.equal(target.__ynxWindowsWorkbenchReady,undefined);
});
test('a transient initial project context failure does not strand the Windows startup shield',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};let calls=0;
 const contribution=new WindowsLocalReadiness({async getContext(){if(++calls===1)throw Error('temporary context failure');return binding;}},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target);
 await contribution.onStart();assert.equal(typeof target.__ynxWindowsWorkbenchReady,'function');assert.equal(await target.__ynxWindowsWorkbenchReady(),true);assert.equal(calls,4);contribution.onStop();
});
test('a stalled initial project query retries without trusting its late result',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};let calls=0,late;
 const contribution=new WindowsLocalReadiness({getContext(){if(++calls===1)return new Promise(resolve=>late=resolve);return Promise.resolve(binding);}},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target,undefined,{contextTimeoutMs:10});
 await contribution.onStart();late({mode:'local',platform:'win32',workspace:'C:\\other'});await new Promise(resolve=>setImmediate(resolve));assert.equal(await target.__ynxWindowsWorkbenchReady(),true);assert.equal(calls,4);contribution.onStop();
});
test('a stalled project check cannot present the Windows editor or consume its late result',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};let calls=0,late;
 const contribution=new WindowsLocalReadiness({getContext(){if(++calls===2)return new Promise(resolve=>late=resolve);return Promise.resolve(binding);}},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target,undefined,{contextTimeoutMs:10});
 await contribution.onStart();await assert.rejects(target.__ynxWindowsWorkbenchReady(),/timed out/);late(binding);await new Promise(resolve=>setImmediate(resolve));assert.equal(await target.__ynxWindowsWorkbenchReady(),true);contribution.onStop();
});
test('malformed initial Windows context is retried before installing readiness',async()=>{
 for(const invalid of [undefined,null,{}, {mode:'local',platform:'win32'}, {mode:'unexpected'}]){
  const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};let calls=0;
  const contribution=new WindowsLocalReadiness({async getContext(){return ++calls===1?invalid:binding;}},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target);
  await contribution.onStart();assert.equal(calls,2);assert.equal(typeof target.__ynxWindowsWorkbenchReady,'function');assert.equal(await target.__ynxWindowsWorkbenchReady(),true);contribution.onStop();
 }
});
test('stopping during the initial context retry cannot install Windows readiness hooks',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};let calls=0,release;const pending=new Promise(resolve=>release=resolve);
 const contribution=new WindowsLocalReadiness({async getContext(){if(++calls===1)throw Error('temporary context failure');return pending;}},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target);
 const starting=contribution.onStart();await new Promise(resolve=>setImmediate(resolve));contribution.onStop();release(binding);await starting;assert.equal(target.__ynxWindowsWorkbenchReady,undefined);
});
test('two failed initial context reads preserve both causes and install no local hook',async()=>{
 const target={chrome:{webview:{}}},first=Error('first context failure'),second=Error('second context failure');let calls=0;
 const contribution=new WindowsLocalReadiness({async getContext(){throw ++calls===1?first:second;}},{},{},target);
 await assert.rejects(contribution.onStart(),error=>error instanceof AggregateError&&error.cause===first&&error.errors[1]===second);assert.equal(calls,2);assert.equal(target.__ynxWindowsWorkbenchReady,undefined);contribution.onStop();
});
test('Windows readiness automatically recovers after both initial context reads fail',async t=>{
 let calls=0;const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'},context={async getContext(){if(++calls<=2)throw Error('offline');return binding;}};
 const contribution=new WindowsLocalReadiness(context,{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target,undefined,{contextTimeoutMs:10,retryDelayMs:10});t.after(()=>contribution.onStop());
 await assert.rejects(contribution.onStart(),/context is unavailable/);for(let i=0;i<50&&!target.__ynxWindowsWorkbenchReady;i++)await new Promise(ok=>setTimeout(ok,5));assert.equal(typeof target.__ynxWindowsWorkbenchReady,'function');assert.equal(await target.__ynxWindowsWorkbenchReady(),true);
});
test('stopping before readiness retry prevents another context read',async t=>{
 let calls=0;const target={chrome:{webview:{}}},contribution=new WindowsLocalReadiness({async getContext(){calls++;throw Error('offline');}},{},{},target,undefined,{contextTimeoutMs:10,retryDelayMs:20});t.after(()=>contribution.onStop());
 await assert.rejects(contribution.onStart(),/context is unavailable/);contribution.onStop();await new Promise(ok=>setTimeout(ok,60));assert.equal(calls,2);assert.equal(target.__ynxWindowsWorkbenchReady,undefined);
});
test('readiness and native terminal commands recover together after a project context outage',async t=>{
 const {NativeWorkbenchCommands}=require('../../ynx-workbench/lib/native-workbench-commands'),{CommandRegistry}=require('@theia/core/lib/common/command'),target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};
 let readyCalls=0,commandCalls=0,executed=0;const commands=new CommandRegistry({getContributions:()=>[]});commands.registerCommand({id:'terminal:new'},{execute:()=>executed++});
 const readiness=new WindowsLocalReadiness({async getContext(){if(++readyCalls<=2)throw Error('offline');return binding;}},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target,undefined,{contextTimeoutMs:10,retryDelayMs:10});
 const native=new NativeWorkbenchCommands(commands,target,'en',{async getContext(){if(++commandCalls<=2)throw Error('offline');return binding;}},{contextTimeoutMs:10,retryDelayMs:10});t.after(()=>{readiness.onStop();native.onStop();});
 await Promise.all([readiness.onStart().catch(()=>{}),native.onStart()]);for(let i=0;i<50&&(!target.__ynxWindowsWorkbenchReady||!target.__ynxWindowsWorkbenchCommand);i++)await new Promise(ok=>setTimeout(ok,5));
 assert.equal(await target.__ynxWindowsWorkbenchReady(),true);assert.equal((await target.__ynxWindowsWorkbenchCommand('terminal:new','fbcf6585-a642-40b7-bc06-57d8f7aff876')).accepted,true);assert.equal(executed,1);
});
test('readiness retry never gives a hosted page a local hook',async t=>{
 let calls=0;const target={chrome:{webview:{}}},contribution=new WindowsLocalReadiness({async getContext(){if(++calls<=2)throw Error('offline');return{mode:'hosted'};}},{},{},target,undefined,{contextTimeoutMs:10,retryDelayMs:10});t.after(()=>contribution.onStop());
 await assert.rejects(contribution.onStart(),/context is unavailable/);await new Promise(ok=>setTimeout(ok,60));assert.equal(calls,3);assert.equal(target.__ynxWindowsWorkbenchReady,undefined);assert.equal(target.__ynxWindowsWorkbenchRetryDraft,undefined);
});
test('missing draft recovery fails readiness without creating a fallback',async()=>{
 const target={chrome:{webview:{}}};const contribution=new WindowsLocalReadiness({getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\project'})},
  {list:async()=>({status:'unavailable',entries:[]})},{reachedState:async()=>{}},target);
 await contribution.onStart();await assert.rejects(target.__ynxWindowsWorkbenchReady(),/draft recovery/);contribution.onStop();
});
test('hosted content never receives a local readiness hook',async()=>{
 const target={chrome:{webview:{}}};const contribution=new WindowsLocalReadiness({getContext:async()=>({mode:'hosted'})},{},{},target);
 await contribution.onStart();assert.equal(target.__ynxWindowsWorkbenchReady,undefined);
});
test('Windows readiness waits for the original draft restoration to complete',async()=>{
 const target={chrome:{webview:{}}};let release;const restoring=new Promise(resolve=>release=resolve);
 const binding={mode:'local',platform:'win32',workspace:'C:\\project'};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target,{whenRestored:()=>restoring});
 await contribution.onStart();let done=false;const check=target.__ynxWindowsWorkbenchReady().then(value=>{done=true;return value;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(done,false);release();assert.equal(await check,true);contribution.onStop();
});
test('Windows can retry the same unavailable draft restoration without presenting it early',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};let restored=false,retries=0;
 const recovery={async whenRestored(){if(!restored)throw Error('unavailable');},async retryRestoration(){retries++;restored=true;return'ready';}};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},{list:async()=>({status:restored?'ready':'unavailable',entries:[]})},{reachedState:async()=>{}},target,recovery);await contribution.onStart();await assert.rejects(target.__ynxWindowsWorkbenchReady(),/unavailable/);assert.equal(await target.__ynxWindowsWorkbenchRetryDraft(),true);assert.equal(retries,1);assert.equal(await target.__ynxWindowsWorkbenchReady(),true);contribution.onStop();assert.equal(target.__ynxWindowsWorkbenchRetryDraft,undefined);
});
for(const phase of ['before-check','during-inventory','before-retry'])test(`Windows draft readiness rejects a different project identity at the same path ${phase}`,async t=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project',projectId:'original'};let retries=0,lists=0;
 const drafts={async list(){lists++;if(phase==='during-inventory')binding.projectId='replacement';return{status:'ready',entries:[]};}};
 const recovery={async whenRestored(){},async retryRestoration(){retries++;return'ready';}};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},drafts,{reachedState:async()=>{}},target,recovery);t.after(()=>contribution.onStop());await contribution.onStart();
 if(phase!=='during-inventory')binding.projectId='replacement';
 if(phase==='before-retry'){assert.equal(await target.__ynxWindowsWorkbenchRetryDraft(),false);assert.equal(retries,0);}
 else{assert.equal(await target.__ynxWindowsWorkbenchReady(),false);assert.equal(lists,phase==='during-inventory'?1:0);}
});
test('Windows draft retry refuses a changed local project before touching recovery',async()=>{
 const target={chrome:{webview:{}}};let binding={mode:'local',platform:'win32',workspace:'C:\\original'},retries=0;const contribution=new WindowsLocalReadiness({getContext:async()=>binding},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target,{async whenRestored(){},async retryRestoration(){retries++;return'ready';}});await contribution.onStart();binding={...binding,workspace:'C:\\other'};assert.equal(await target.__ynxWindowsWorkbenchRetryDraft(),false);assert.equal(retries,0);contribution.onStop();
});
test('a project switch during draft inventory cannot present the original editor',async()=>{
 const target={chrome:{webview:{}}};let binding={mode:'local',platform:'win32',workspace:'C:\\original'},release,entered;
 const pending=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),drafts={async list(){entered();return pending;}};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},drafts,{reachedState:async()=>{}},target,{async whenRestored(){}});
 await contribution.onStart();const check=target.__ynxWindowsWorkbenchReady();await started;binding={...binding,workspace:'C:\\other'};release({status:'ready',entries:[]});assert.equal(await check,false);contribution.onStop();
});
test('mutating the original context object cannot change the project being verified',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\original'};let release,entered;
 const pending=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),drafts={async list(){entered();return pending;}};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},drafts,{reachedState:async()=>{}},target,{async whenRestored(){}});
 await contribution.onStart();const check=target.__ynxWindowsWorkbenchReady();await started;binding.workspace='C:\\other';release({status:'ready',entries:[]});assert.equal(await check,false);contribution.onStop();
});
test('stopping during the final project verification cannot present the editor',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\original'};let calls=0,release,entered;
 const pending=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),context={async getContext(){if(++calls===3){entered();return pending;}return binding;}};
 const contribution=new WindowsLocalReadiness(context,{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target,{async whenRestored(){}});
 await contribution.onStart();const check=target.__ynxWindowsWorkbenchReady();await started;contribution.onStop();release(binding);assert.equal(await check,false);
});
test('a draft retry that finishes after the Windows workbench stops cannot present the editor',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};let release;const pending=new Promise(ok=>release=ok),recovery={async whenRestored(){},retryRestoration:()=>pending};const contribution=new WindowsLocalReadiness({getContext:async()=>binding},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target,recovery);await contribution.onStart();const retry=target.__ynxWindowsWorkbenchRetryDraft();await new Promise(ok=>setImmediate(ok));contribution.onStop();release('ready');assert.equal(await retry,false);assert.equal(target.__ynxWindowsWorkbenchReady,undefined);
});
test('a project switch during Windows draft retry prevents readiness',async()=>{
 const target={chrome:{webview:{}}};let binding={mode:'local',platform:'win32',workspace:'C:\\original'},release;const pending=new Promise(ok=>release=ok),contribution=new WindowsLocalReadiness({getContext:async()=>binding},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target,{async whenRestored(){},retryRestoration:()=>pending});await contribution.onStart();const retry=target.__ynxWindowsWorkbenchRetryDraft();await new Promise(ok=>setImmediate(ok));binding={...binding,workspace:'C:\\other'};release('ready');assert.equal(await retry,false);contribution.onStop();
});
test('Windows readiness retries the actual workbench recovery contribution',async()=>{
 const vm=await import('node:vm'),{readFile}=await import('node:fs/promises'),source=await readFile(new URL('../../ynx-workbench/lib/draft-recovery.js',import.meta.url),'utf8'),module={exports:{}};
 const resolve=name=>name==='./draft-recovery-rpc'?{isRetryableError:()=>false,isConflictError:()=>false}:require(name);vm.runInNewContext(source,{module,require:resolve,setTimeout,clearTimeout,Date});const {DraftRecoveryContribution}=module.exports;
 let available=false,lists=0;const service={async list(){lists++;return available?{status:'ready',entries:[],generation:0}:{status:'unavailable',entries:[],warning:'Profile unavailable'};}},recovery=new DraftRecoveryContribution({all:[],onCreated(){}},service,{warn(){}},{reachedState:async()=>{}});recovery.onStart();await assert.rejects(recovery.whenRestored(),/unavailable/);
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'},readiness=new WindowsLocalReadiness({getContext:async()=>binding},service,{reachedState:async()=>{}},target,recovery);await readiness.onStart();available=true;assert.equal(await target.__ynxWindowsWorkbenchRetryDraft(),true);assert.ok(lists>=3);readiness.onStop();
});
test('a stalled draft inventory releases the startup shield without accepting its late result',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};let release,calls=0;
 const pending=new Promise(ok=>release=ok),drafts={list(){return ++calls===1?pending:Promise.resolve({status:'ready',entries:[]});}};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},drafts,{reachedState:async()=>{}},target,{async whenRestored(){},async retryRestoration(){throw Error('must not restart recovery');}},{readinessTimeoutMs:10});
 await contribution.onStart();const first=target.__ynxWindowsWorkbenchReady();await assert.rejects(first,/timed out/);release({status:'ready',entries:[]});await new Promise(ok=>setImmediate(ok));
 assert.equal(await target.__ynxWindowsWorkbenchRetryDraft(),true);assert.equal(calls,2);contribution.onStop();
});
test('a stalled restoration is not restarted and can be rechecked after it settles',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};let release,retries=0,lists=0;
 const pending=new Promise(ok=>release=ok),recovery={whenRestored:()=>pending,async retryRestoration(){retries++;throw Error('must not restart pending recovery');}};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},{async list(){lists++;return{status:'ready',entries:[]};}},{reachedState:async()=>{}},target,recovery,{readinessTimeoutMs:10});
 await contribution.onStart();await assert.rejects(target.__ynxWindowsWorkbenchReady(),/timed out/);await assert.rejects(target.__ynxWindowsWorkbenchRetryDraft(),/timed out/);assert.equal(retries,0);assert.equal(lists,0);
 release();assert.equal(await target.__ynxWindowsWorkbenchRetryDraft(),true);assert.equal(retries,0);assert.equal(lists,1);contribution.onStop();
});
test('a stalled explicit restoration retry keeps its original operation and releases the UI',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'};let release,retries=0,restored=false;
 const pending=new Promise(ok=>release=ok),recovery={async whenRestored(){if(!restored)throw Error('unavailable');},retryRestoration(){retries++;return pending;}};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},{async list(){return{status:'ready',entries:[]};}},{reachedState:async()=>{}},target,recovery,{readinessTimeoutMs:10});
 await contribution.onStart();await assert.rejects(target.__ynxWindowsWorkbenchReady(),/unavailable/);
 await assert.rejects(target.__ynxWindowsWorkbenchRetryDraft(),/timed out/);await assert.rejects(target.__ynxWindowsWorkbenchRetryDraft(),/timed out/);assert.equal(retries,1);
 restored=true;release('ready');await new Promise(ok=>setImmediate(ok));assert.equal(await target.__ynxWindowsWorkbenchRetryDraft(),true);assert.equal(retries,1);contribution.onStop();
});
test('a failed restoration retry remains the original unknown operation',async()=>{
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'},failure=Error('retry receipt lost');let retries=0;
 const recovery={async whenRestored(){throw Error('unavailable');},async retryRestoration(){retries++;throw failure;}};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},{async list(){return{status:'ready',entries:[]};}},{reachedState:async()=>{}},target,recovery,{readinessTimeoutMs:10});
 await contribution.onStart();await assert.rejects(target.__ynxWindowsWorkbenchRetryDraft(),error=>error===failure);await assert.rejects(target.__ynxWindowsWorkbenchRetryDraft(),error=>error===failure);assert.equal(retries,1);contribution.onStop();
});
test('the real draft recovery retries the same delayed inventory only once',async()=>{
 const vm=await import('node:vm'),{readFile}=await import('node:fs/promises'),source=await readFile(new URL('../../ynx-workbench/lib/draft-recovery.js',import.meta.url),'utf8'),module={exports:{}};
 const resolve=name=>name==='./draft-recovery-rpc'?{isRetryableError:()=>false,isConflictError:()=>false}:require(name);vm.runInNewContext(source,{module,require:resolve,setTimeout,clearTimeout,Date});
 let release,calls=0;const pending=new Promise(ok=>release=ok),service={list(){calls++;return calls===1?Promise.resolve({status:'unavailable',entries:[]}):calls===2?pending:Promise.resolve({status:'ready',entries:[],generation:0});}};
 const recovery=new module.exports.DraftRecoveryContribution({all:[],onCreated(){}},service,{warn(){}},{reachedState:async()=>{}});recovery.onStart();await assert.rejects(recovery.whenRestored(),/unavailable/);
 const target={chrome:{webview:{}}},binding={mode:'local',platform:'win32',workspace:'C:\\project'},contribution=new WindowsLocalReadiness({getContext:async()=>binding},service,{reachedState:async()=>{}},target,recovery,{readinessTimeoutMs:10});
 await contribution.onStart();await assert.rejects(target.__ynxWindowsWorkbenchRetryDraft(),/timed out/);await assert.rejects(target.__ynxWindowsWorkbenchRetryDraft(),/timed out/);assert.equal(calls,2);
 release({status:'ready',entries:[],generation:0});await new Promise(ok=>setImmediate(ok));assert.equal(await target.__ynxWindowsWorkbenchRetryDraft(),true);assert.equal(calls,3);contribution.onStop();
});
