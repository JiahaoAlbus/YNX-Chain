import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

// PUBLIC installer/JSI/operation doubles. Execute the actual frozen Native TS
// facade and Main host, without claiming Native/Root/account qualification.
const source=(p:string)=>readFileSync(new URL(p,import.meta.url),'utf8');
function evaluate(code:string,require:(id:string)=>unknown,globals:Record<string,unknown>={}){
  const module={exports:{} as any};
  runInNewContext(ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
    {module,exports:module.exports,require,...globals});
  return module.exports;
}
function fixture(overrides:Record<string,unknown>={}){
  const calls:string[]=[];
  const nativeAPI={prepare(){calls.push('prepare');throw Error('MUST_NOT_PREPARE');},
    assertRuntimeCurrent(){calls.push('current');},requestAppRetire(){calls.push('app-retire');},...overrides};
  const native=evaluate(source('../modules/ynx-pq-custody/index.ts'),id=>{
    assert.equal(id,'react-native');
    return {NativeModules:{YNXPQCustody:{install(){calls.push('install');return true;},readPublicStatus(){return {
      version:1,runtime:'ready',heldOperations:0,heldCoreUncertain:0,heldOSUncertain:0,
      heldOSRecorded:0,heldCleanupFaults:0,workerBusy:false};}}}};
  },{globalThis:{__ynxPQCustodyV1:nativeAPI}});
  const host=evaluate(source('../native/selected-original-host/runtime.ts'),id=>{assert.equal(id,'../../modules/ynx-pq-custody');return native;});
  return {host,calls,boot:()=>evaluate(source('../native/selected-original-host/appBoot.ts'),id=>{assert.equal(id,'./runtime');return host;})};
}
const outcome=(closed=false)=>({version:1,state:'signed-unsubmitted',closed,storageConfirmed:true,
  memberRetained:true,canRetry:false,consensusFinality:false,clearsOriginal:false});
function operation(changes:Record<string,()=>unknown>={}){
  const calls:string[]=[],value:any={};
  for(const action of ['copyOriginalPublicOutcome','cancel','retire','join','close','queryOriginal'])
    value[action]=()=>{calls.push(action);return changes[action]?.()??outcome(action==='close');};
  for(const action of ['signOnce','submitSignedOnce','restoreRegisteredEmptyOnce','captureOriginalReview','saveOriginal'])
    value[action]=()=>{calls.push(action);throw Error('NO_EFFECT_AUTHORIZED');};
  return {value,calls};
}

test('normal App entry uses the same explicit installer/cache before registering the root, with no preparation',()=>{
  const f=fixture();
  evaluate(source('../index.ts'),id=>{
    if(id==='./native/selected-original-host/appBoot')return f.boot();
    if(id==='expo')return {registerRootComponent(){f.calls.push('root');}};
    if(id==='./App')return {default:()=>null};
    if(id==='@walletconnect/react-native-compat'||id==='./src/walletConnect/nativeRelayDiagnosticsBootstrap')return {};
    throw Error(id);
  });
  f.host.initializePQNativeHost();f.host.assertPQNativeHostCurrent();
  assert.equal(f.calls.filter(x=>x==='install').length,1);
  assert(f.calls.indexOf('current')<f.calls.indexOf('root'));
  assert.equal(f.calls.includes('prepare'),false);
  assert.equal(f.host.readPQNativeHostStatus().native.canSign,false);
  assert.equal(f.calls.includes('app-retire'),false);
});

test('even undefined initialization failure remains failed and is not retried by ordinary boot/read/current',()=>{
  const f=fixture({assertRuntimeCurrent(){throw undefined;}});
  assert.equal(f.host.initializePQNativeHost().bootFailed,true);
  assert.equal(f.host.initializePQNativeHost().bootFailed,true);
  assert.throws(()=>f.host.assertPQNativeHostCurrent(),/PQ_MAIN_RUNTIME_UNAVAILABLE/);
  assert.equal(f.calls.filter(x=>x==='install').length,1);
});

test('explicit initialization recovery uses the same Native cache and retains prior failure metadata',()=>{
  let failed=true;const f=fixture({assertRuntimeCurrent(){if(failed)throw undefined;}});
  assert.equal(f.host.initializePQNativeHost().bootFailed,true);failed=false;
  assert.equal(f.host.initializePQNativeHost().bootFailed,true);
  const result=f.host.retryPQNativeHostInitialization();
  assert.equal(result.bootFailed,false);assert.equal(result.bootFailureCount,1);
  f.host.assertPQNativeHostCurrent();
  assert.equal(f.calls.filter(x=>x==='install').length,1);
});

test('synchronous child failure cannot skip sibling drains; App retire waits for actual child closed witnesses',async()=>{
  const f=fixture();f.boot();let finish!:(v:unknown)=>void;
  const a=operation({cancel(){throw Error('PUBLIC_CANCEL_FAILURE');},join:()=>new Promise(r=>{finish=r;})}),b=operation();
  f.host.retainIssuedPQOperation(a.value);f.host.retainIssuedPQOperation(b.value);
  const one=f.host.retirePQNativeHostForAppShutdown(),two=f.host.retirePQNativeHostForAppShutdown();
  assert.equal(one,two);
  for(let i=0;i<12;i++)await Promise.resolve();
  assert.equal(f.calls.includes('app-retire'),false);assert(b.calls.includes('close'));
  assert.throws(()=>f.host.retainIssuedPQOperation(operation().value),/PQ_MAIN_RUNTIME_UNAVAILABLE/);
  finish(outcome());const result=await one;
  assert.equal(result.retainedChildren,0);assert.equal(result.historicalFailures,1);
  assert.equal(result.appRetireRequested,true);assert.equal(result.cleanupConfirmed,false);
  assert.equal(f.calls.filter(x=>x==='app-retire').length,1);
  assert.equal(a.calls.includes('signOnce'),false);assert.equal(b.calls.includes('submitSignedOnce'),false);
});

test('explicit cleanup recovery closes only the same UNKNOWN child, with no repeated cancellation or business operation',async()=>{
  const f=fixture();f.boot();let closed=false;
  const child=operation({close:()=>outcome(closed),copyOriginalPublicOutcome:()=>outcome(closed),queryOriginal:()=>outcome(closed)});
  f.host.retainIssuedPQOperation(child.value);
  const first=await f.host.retirePQNativeHostForAppShutdown();
  assert.equal(first.retainedChildren,1);assert.equal(first.appRetireRequested,false);
  await f.host.queryRetainedPQOriginal(child.value);closed=true;
  const retry=f.host.retryPQNativeHostShutdownCleanup();assert.equal(retry,f.host.retryPQNativeHostShutdownCleanup());
  const result=await retry;assert.equal(result.retainedChildren,0);assert.equal(result.appRetireRequested,true);
  assert.equal(child.calls.filter(x=>x==='close').length,2);
  assert.equal(child.calls.filter(x=>x==='cancel').length,1);
  assert.equal(child.calls.filter(x=>x==='retire').length,1);
  assert.equal(child.calls.includes('signOnce'),false);assert.equal(f.calls.includes('prepare'),false);
});

test('an explicit original query resolving closed cleanup lets App retirement finish without another close',async()=>{
  const f=fixture();f.boot();const child=operation({close:()=>outcome(false),copyOriginalPublicOutcome:()=>outcome(false),queryOriginal:()=>outcome(true)});
  f.host.retainIssuedPQOperation(child.value);await f.host.retirePQNativeHostForAppShutdown();
  await f.host.queryRetainedPQOriginal(child.value);const again=await f.host.retirePQNativeHostForAppShutdown();
  assert.equal(again.retainedChildren,0);assert.equal(again.appRetireRequested,true);
  assert.equal(child.calls.filter(x=>x==='close').length,1);
  assert.equal(f.calls.filter(x=>x==='app-retire').length,1);
});

test('64 closed historical owners do not block a 65th child, while 64 unclosed owners still bound capacity',async()=>{
  const f=fixture();f.boot();
  for(let i=0;i<64;i++){
    const child=operation({queryOriginal:()=>outcome(true)});
    f.host.retainIssuedPQOperation(child.value);await f.host.queryRetainedPQOriginal(child.value);
  }
  assert.equal(f.host.readPQNativeHostStatus().retainedChildren,0);
  for(let i=0;i<64;i++)f.host.retainIssuedPQOperation(operation().value);
  assert.equal(f.host.readPQNativeHostStatus().retainedChildren,64);
  assert.throws(()=>f.host.retainIssuedPQOperation(operation().value),/PQ_MAIN_RETAINED_CAPACITY/);
});

test('undefined App retire failure remains unconfirmed and explicit child recovery never replays global retirement',async()=>{
  let retires=0;const f=fixture({requestAppRetire(){retires++;throw undefined;}});f.boot();
  const result=await f.host.retirePQNativeHostForAppShutdown();
  assert.equal(result.appRetireRequested,false);assert.equal(result.appRetireFailed,true);
  assert.equal((await f.host.retryPQNativeHostShutdownCleanup()).cleanupConfirmed,false);
  assert.equal(retires,1);
});
