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

const user='0x'+'12'.repeat(20);
const selected={...outcome(),operationSucceeded:true,firstCause:null,cleanupCause:null,cancelled:false,
  signEntered:true,restoreEntered:false,submitEntered:false,queryEntered:true,
  account:user,networkId:'0x'+'23'.repeat(32),requestDigest:'0x'+'34'.repeat(32),transactionHash:null};
function localRead(before:object,after:object,wait?:Promise<void>){
  const child=operation({copyOriginalPublicOutcome:()=>before,queryOriginal:()=>after,close:()=>({...selected,closed:true})});
  const f=fixture({async prepareSelectedOriginalQuery(...args:unknown[]){
    assert.equal(args.length,0);await wait;return child.value;
  }});
  f.host.initializePQNativeHost();
  return {host:f.host,actions:child.calls};
}
test('Android picker reads the original retained member or submission ACK without sending or inferring finality',async()=>{
  for(const submitEntered of [false,true]){
    const original={...selected,submitEntered,state:submitEntered?'submission-unknown':'signing-unknown',memberRetained:false,queryEntered:false};
    const {host,actions}=localRead(original,submitEntered?{...original,queryEntered:true,queryObserved:true}:selected);
    const result=await host.querySelectedOriginal(user,()=>{});
    assert.equal(result.consensusFinality,false);assert.equal(result.canRetry,false);
    assert.equal(result.localResponse,submitEntered);assert.equal(result.retainedSignature,!submitEntered);
    assert.equal(result.transactionHash,null);assert.equal(result.requestDigest,selected.requestDigest);
    assert.deepEqual(actions,['copyOriginalPublicOutcome','queryOriginal','copyOriginalPublicOutcome','cancel','retire','join','close']);
    assert.equal(host.readPQNativeHostStatus().retainedChildren,0);
  }
});
test('interrupted submission without local ACK retains its exact lookup hash, no new action',async()=>{
  const original={...selected,submitEntered:true,state:'submission-unknown',memberRetained:false,
    queryEntered:false,storageConfirmed:true,transactionHash:'0x'+'56'.repeat(32)};
  const observed={...original,queryEntered:true,queryObserved:false};
  const {host,actions}=localRead(original,observed);
  const result=await host.querySelectedOriginal(user,()=>{});
  assert.equal(result.transactionHash,original.transactionHash);
  assert.equal(result.submissionEntered,true);assert.equal(result.localResponse,false);
  assert.equal(result.consensusFinality,false);assert.equal(result.canRetry,false);
  assert.equal(host.readPQNativeHostStatus().retainedChildren,0);
  assert.deepEqual(actions,['copyOriginalPublicOutcome','queryOriginal','copyOriginalPublicOutcome','cancel','retire','join','close']);
  for(const change of [{transactionHash:'0x'+'78'.repeat(32)},{storageConfirmed:false},{queryObserved:undefined}]){
    const f=localRead(original,{...observed,...change});
    await assert.rejects(f.host.querySelectedOriginal(user,()=>{}));assert.ok(f.actions.includes('close'));
  }
  const missing=localRead({...original,transactionHash:null},observed);
  await assert.rejects(missing.host.querySelectedOriginal(user,()=>{}));
});

test('the original signer may return its retained hash before the outer journal acknowledged it',async()=>{
  const first={...selected,state:'signing-unknown',memberRetained:false,storageConfirmed:false,queryEntered:false};
  const hash='0x'+'78'.repeat(32);
  const f=localRead(first,{...selected,transactionHash:hash,queryObserved:false});
  const result=await f.host.querySelectedOriginal(user,()=>{});
  assert.equal(result.transactionHash,hash);assert.equal(result.submissionEntered,false);
  assert.equal(result.retainedSignature,true);assert.equal(result.canRetry,false);
  assert.equal(f.host.readPQNativeHostStatus().retainedChildren,0);
});

test('selection failure, wrong account and changed original all fail closed and drain their own child',async()=>{
  for(const change of [{account:'0x'+'56'.repeat(20)},{firstCause:{code:1}},{networkId:null}]){
    const f=localRead({...selected,...change},selected);
    await assert.rejects(f.host.querySelectedOriginal(user,()=>{}));
    assert.ok(!f.actions.includes('queryOriginal'));assert.ok(f.actions.includes('close'));
  }
  for(const change of [{networkId:'0x'+'67'.repeat(32)},{requestDigest:'0x'+'89'.repeat(32)},{memberRetained:false},{consensusFinality:true}]){
    const f=localRead(selected,{...selected,...change});
    await assert.rejects(f.host.querySelectedOriginal(user,()=>{}));assert.ok(f.actions.includes('close'));
  }
});
test('single physical picker, lock or shutdown before return still drains late original without reading it',async()=>{
  for(const shutdown of [true,false]){
    let release!:()=>void,locked=false;
    const f=localRead(selected,selected,new Promise<void>(ok=>{release=ok}));
    const result=f.host.querySelectedOriginal(user,()=>{if(locked)throw Error('locked')});
    await Promise.resolve();assert.throws(()=>f.host.querySelectedOriginal(user,()=>{}));
    const end=shutdown?f.host.retirePQNativeHostForAppShutdown():null;
    locked=!shutdown;release();await assert.rejects(result);await end;
    assert.equal(f.actions.includes('queryOriginal'),false);assert.equal(f.actions.filter(x=>x==='close').length,1);
    assert.equal(f.host.readPQNativeHostStatus().retainedChildren,0);
  }
});

// Control only the TS lifecycle and call count. No native approval, signed
// bytes, credentials or network are involved in this suite.
const intent={network:selected.networkId,from:user,to:'0x'+'45'.repeat(20),amount:'5',fee:'1',chainId:'6423'};
function transferControl(change:Record<string,unknown>={},ack=true){
  const calls:string[]=[];
  const original={...selected,queryEntered:false,primitiveCleanup:2,primitiveStatus:0,reviewAvailable:true};
  const controls=operation();
  const api={reviewedTransferNetwork(){return intent.network},prepareSelectedTransfer(...args:string[]){
    assert.deepEqual(args,[intent.from,intent.to,'5','1','6423']);calls.push('prepare');
    return {...controls.value,
      captureOriginalReview(){calls.push('review');return {...original,state:'prepared',signEntered:false,memberRetained:false,storageConfirmed:false,...change}},
      signOnce(){calls.push('sign');return {...original,storageConfirmed:ack}},
      submitSignedOnce(){calls.push('submit');return {...original,state:'submission-unknown',submitEntered:true,submissionObserved:true}},
      async cancel(){calls.push('cancel');return original},
      close(){calls.push('close');return {...original,closed:true}}};
  }};
  const {host}=fixture(api);host.initializePQNativeHost();
  return {host,calls};
}
test('cancel the pending transfer itself before first review; wait for the original late child even on shutdown',async()=>{
  for(const phase of ['picker','returning','shutdown','reentrant','hook-error','legacy','close-pending']){
    const abort=new AbortController();
    const child=operation({close:()=>outcome(phase!=='close-pending')});
    let deliver!:(value:unknown)=>void,stops=0,finished=false;
    const pending=Object.assign(new Promise(resolve=>{deliver=resolve}),phase==='legacy'?{}:{
      cancelPendingSelection(){
        assert.equal(this,pending);
        ++stops;
        if(phase==='hook-error')throw Error('PUBLIC_DISMISS_UNCONFIRMED');
      }
    });
    const {host}=fixture({reviewedTransferNetwork:()=>intent.network,prepareSelectedTransfer(){
      if(phase==='reentrant')abort.abort();
      return pending;
    }});
    host.initializePQNativeHost();
    const work=host.reviewSelectedTransfer(intent,()=>{},abort.signal,()=>assert.fail())
      .finally(()=>{finished=true});
    await Promise.resolve();
    if(phase==='returning')deliver(child.value);
    const shutdown=phase==='shutdown'?host.retirePQNativeHostForAppShutdown():null;
    if(!shutdown)abort.abort();
    if(phase!=='returning')await Promise.resolve();
    assert.equal(stops,phase==='legacy'?0:1,phase);
    assert.equal(finished,false);
    assert.deepEqual(child.calls,[]);
    assert.throws(()=>host.reviewSelectedTransfer(intent,()=>{},new AbortController().signal,()=>{}),/PQ_TRANSFER_BUSY/);
    deliver(child.value);
    await assert.rejects(work,/PQ_TRANSFER_STALE/);
    await shutdown;
    const drain=['copyOriginalPublicOutcome','cancel','retire','join','close'];
    if(phase==='close-pending')drain.push('copyOriginalPublicOutcome');
    assert.deepEqual(child.calls,drain);
    assert.equal(host.readPQNativeHostStatus().retainedChildren,phase==='close-pending'?1:0);
  }
});
test('a failed pending native selection still reports the original error after revocation',async()=>{
  const abort=new AbortController();
  const {host}=fixture({reviewedTransferNetwork:()=>intent.network,prepareSelectedTransfer(){
    let reject!:(cause:Error)=>void;
    return Object.assign(new Promise((_,fail)=>{reject=fail}),{
      cancelPendingSelection(){reject(Error('PQ_NATIVE_OPERATION_RETAINED'))}
    });
  }});
  host.initializePQNativeHost();
  const work=host.reviewSelectedTransfer(intent,()=>{},abort.signal,()=>assert.fail());
  await Promise.resolve();
  abort.abort();
  await assert.rejects(work,/PQ_NATIVE_OPERATION_RETAINED/);
});
test('original device approval and separate submission gesture stay on the selected child; no finality from ACK',async()=>{
  const {host,calls}=transferControl();
  const result=await host.reviewSelectedTransfer(intent,()=>{},new AbortController().signal,(_:unknown,request:()=>void)=>{
    assert.deepEqual(calls,['prepare','review','sign']);
    assert.throws(()=>host.reviewSelectedTransfer(intent,()=>{},new AbortController().signal,()=>{}));
    request();request();
  });
  assert.deepEqual(calls,['prepare','review','sign','submit','cancel','close']);
  assert.equal(result.state,'submission-unknown');assert.equal(result.canRetry,false);assert.equal(result.consensusFinality,false);
});
test('no registered network, wrong account, mismatched review and missing storage ACK cannot lead to submission',async()=>{
  const f=fixture();f.host.initializePQNativeHost();assert.equal(f.host.selectedTransferNetwork(),null);
  assert.throws(()=>f.host.reviewSelectedTransfer(intent,()=>{},new AbortController().signal,()=>{}));
  assert.ok(!f.calls.includes('prepare'));
  for(const change of [{account:intent.to},{networkId:'0x'+'13'.repeat(32)},{reviewAvailable:false},{firstCause:{code:9}},null]){
    const {host,calls}=transferControl(change??{},change!==null);
    await assert.rejects(host.reviewSelectedTransfer(intent,()=>{},new AbortController().signal,()=>assert.fail()));
    assert.equal(calls.includes('sign'),change===null);assert.ok(!calls.includes('submit'));assert.equal(calls.at(-1),'close');
  }
});
test('lock, expiry or user closing the signed view drains the same child; late gestures cannot submit',async()=>{
  for(const event of ['lock','shutdown','expiry']){
    const {host,calls}=transferControl(),abort=new AbortController();
    let stale=false;
    const work=host.reviewSelectedTransfer(intent,()=>{if(stale)throw Error('stale')},abort.signal,(_:unknown,request:()=>void)=>{
      if(event==='shutdown')void host.retirePQNativeHostForAppShutdown();
      if(event==='expiry')stale=true;
      if(event==='lock')abort.abort();
      request();
    });
    await assert.rejects(work);
    assert.equal(calls.includes('submit'),false);
    assert.equal(calls.filter(c=>c==='close').length,1);
  }
});

test('explicit original network check uses one exact retained selection without passing a hash, URL or authorization',async()=>{
  const hash='0x'+'78'.repeat(32);
  const first={...selected,state:'submission-unknown',submitEntered:true,transactionHash:hash,queryEntered:false};
  const retained={...first,operationDigest:'0x'+'19'.repeat(32),queryEntered:true,queryObserved:false};
  const prior=await localRead(first,retained).host.querySelectedOriginal(user,()=>{});
  assert.equal(prior.gateway,undefined);
  for(const variant of ['match','miss','legacy','hash','account','network','request','operation','missing-operation','unsigned','cancel','late','late-operation','closing']){
    const abort=new AbortController();
    let reads=0,copies=0;
    const before={...first,...(variant==='hash'?{transactionHash:'0x'+'91'.repeat(32)}:
      variant==='account'?{account:'0x'+'45'.repeat(20)}:
      variant==='network'?{networkId:'0x'+'56'.repeat(32)}:
      variant==='request'?{requestDigest:'0x'+'67'.repeat(32)}:{})};
    const child=operation({
      copyOriginalPublicOutcome:()=>copies++===0?before:variant==='late'?{...retained,transactionHash:null}:
        variant==='late-operation'?{...retained,operationDigest:'0x'+'28'.repeat(32)}:retained,
      queryOriginal:()=>({...retained,memberRetained:variant!=='unsigned',
        operationDigest:variant==='operation'?'0x'+'28'.repeat(32):variant==='missing-operation'?null:retained.operationDigest}),
      close:()=>({...retained,closed:true})});
    const f=fixture({prepareSelectedOriginalQuery(){return child.value}});
    f.host.initializePQNativeHost();
    if(variant!=='legacy')child.value.checkSubmittedNetwork=async(...args:unknown[])=>{
      assert.deepEqual(args,[]);reads++;
      if(variant==='cancel')abort.abort();
      if(variant==='closing')void f.host.retirePQNativeHostForAppShutdown();
      return variant!=='miss';
    };
    const pending=f.host.querySelectedOriginal(user,()=>{},{prior,signal:abort.signal});
    if(variant==='match'||variant==='miss'){
      const result=await pending;
      assert.deepEqual({...result},{...prior,gateway:variant==='match'?'matched':'unknown'});
    }else await assert.rejects(pending);
    if(variant==='closing')await f.host.retirePQNativeHostForAppShutdown();
    assert.equal(reads,['match','miss','late','late-operation','cancel','closing'].includes(variant)?1:0);
    assert.equal(child.calls.filter(action=>action==='close').length,1);
    assert.equal(child.calls.some(action=>/signOnce|submitSignedOnce|saveOriginal/.test(action)),false);
  }
});

test('an original network recheck cannot lose a previously observed submission receipt or suppress a late one',async()=>{
  const first={...selected,state:'submission-unknown',submitEntered:true,transactionHash:'0x'+'78'.repeat(32),
    queryEntered:false,memberRetained:false,queryObserved:false};
  const retained={...first,operationDigest:'0x'+'19'.repeat(32),memberRetained:true,queryEntered:true};
  for(const [saved,returned] of [[true,false],[true,true],[false,true],[false,false]]){
    const prior=await localRead(first,{...retained,queryObserved:saved}).host.querySelectedOriginal(user,()=>{});
    const next={...retained,queryObserved:returned};
    let reads=0,copies=0;
    const child=operation({copyOriginalPublicOutcome:()=>copies++===0?first:next,
      queryOriginal:()=>next,close:()=>({...next,closed:true})});
    child.value.checkSubmittedNetwork=async()=>{reads++;return false};
    const {host}=fixture({prepareSelectedOriginalQuery(){return child.value}});
    host.initializePQNativeHost();
    const pending=host.querySelectedOriginal(user,()=>{},{prior,signal:new AbortController().signal});
    if(saved&&!returned){
      await assert.rejects(pending,/PQ_ORIGINAL_CHANGED/);
      assert.equal(reads,0);
    }else{
      assert.deepEqual({...await pending},{...prior,localResponse:returned,gateway:'unknown'});
      assert.equal(reads,1);
    }
    assert.equal(prior.localResponse,saved);
    assert.equal(child.calls.filter(a=>a==='close').length,1);
    assert.equal(host.readPQNativeHostStatus().retainedChildren,0);
    assert.equal(child.calls.some(a=>/signOnce|submitSignedOnce|saveOriginal/.test(a)),false);
  }
});

test('a late local ACK survives a retained lookup failure only after same-child current, copy and explicit close',async()=>{
  const first={...selected,state:'submission-unknown',submitEntered:true,transactionHash:'0x'+'78'.repeat(32),
    queryEntered:false,memberRetained:false,queryObserved:false};
  const stored={...first,operationDigest:'0x'+'19'.repeat(32),memberRetained:true,queryEntered:true,
    primitiveStatus:0,primitiveCleanup:2};
  const prior=await localRead(first,stored).host.querySelectedOriginal(user,()=>{});
  const failure='PQ_NATIVE_OPERATION_RETAINED';
  for(const scenario of ['late','no-ack','other-error','sync','aborted','no-current','changed-operation','read-failed',
      'expired','wrong-account','lost-ack','already-closed','changed-close','failed-close','still-open','late-close-copy','cleanup','cancel-error']){
    const signal=new AbortController();
    const receipt={...stored,queryObserved:scenario!=='no-ack'};
    let copies=0,queries=0,lookups=0,active=true;
    const closed={...receipt,cancelled:true,closed:true};
    let closedSeen!:()=>void,releaseClose!:()=>void;
    const closing=new Promise<void>(resolve=>{closedSeen=resolve});
    const waiting=new Promise<void>(resolve=>{releaseClose=resolve});
    const child=operation({
      queryOriginal:()=>{
        if(!queries++)return receipt;
        // CustodySession::queryOriginal rechecks current and returns the
        // completed querySucceeded_ on re-entry, without reading the journal.
        if(scenario==='no-current')return {...receipt,operationSucceeded:false};
        if(scenario==='changed-operation')return {...receipt,operationDigest:'0x'+'18'.repeat(32)};
        if(scenario==='read-failed')throw Error('CACHE_UNAVAILABLE');
        return receipt;
      },
      copyOriginalPublicOutcome:()=>{
        if(!copies++)return first;
        if(scenario==='wrong-account')return {...receipt,account:intent.to};
        if(scenario==='already-closed')return closed;
        if(scenario==='late-close-copy'&&copies===4)return closed;
        if(scenario==='lost-ack')return {...receipt,queryObserved:false};
        return receipt;
      },
      cancel:()=>{if(scenario==='cancel-error')throw Error('CANCEL_FAILED');return {...receipt,cancelled:true}},
      close:()=>scenario==='late'?(closedSeen(),waiting.then(()=>closed)):
        scenario==='changed-close'?{...closed,requestDigest:'0x'+'22'.repeat(32)}:
        scenario==='failed-close'?{...closed,operationSucceeded:false}:
        scenario==='still-open'||scenario==='late-close-copy'?{...closed,closed:false}:
        scenario==='cleanup'?{...closed,cleanupCause:{kind:'native-code',code:7}}:closed
    });
    child.value.checkSubmittedNetwork=()=>{
      lookups++;
      if(scenario==='sync')throw failure;
      if(scenario==='aborted')signal.abort();
      if(scenario==='expired')active=false;
      return Promise.reject(scenario==='other-error'?'PQ_RUNTIME_CLOSED':failure);
    };
    const {host}=fixture({prepareSelectedOriginalQuery(){return child.value}});
    host.initializePQNativeHost();
    const result=host.querySelectedOriginal(user,()=>{if(!active)throw Error('STALE')},{prior,signal:signal.signal});
    if(scenario==='late'){
      assert.equal(await Promise.race([closing.then(()=>true),result.then(()=>false)]),true);
      assert.equal(host.readPQNativeHostStatus().retainedChildren,1);
      assert.throws(()=>host.querySelectedOriginal(user,()=>{}),/PQ_ORIGINAL_SELECTION_UNAVAILABLE/);
      releaseClose();
      assert.deepEqual({...await result},{...prior,localResponse:true,gateway:'unknown',gatewayFailure:failure});
      assert.equal(prior.localResponse,false);
    }else await assert.rejects(result,(err:unknown)=>err===(scenario==='other-error'?'PQ_RUNTIME_CLOSED':failure),scenario);
    assert.equal(queries,['no-ack','other-error','sync','aborted','expired'].includes(scenario)?1:2,scenario);
    assert.equal(lookups,1);
    assert.equal(child.calls.filter(a=>a==='close').length,scenario==='already-closed'?0:1,scenario);
    assert.equal(child.calls.some(a=>/signOnce|submitSignedOnce|saveOriginal/.test(a)),false);
    assert.equal(host.readPQNativeHostStatus().retainedChildren,scenario==='still-open'?1:0,scenario);
  }
});
