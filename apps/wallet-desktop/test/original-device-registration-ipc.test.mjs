import test from'node:test';import assert from'node:assert/strict';import{readFileSync}from'node:fs';import{runInNewContext}from'node:vm';
const source=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8');
function fixture(publishFails=false){
 const handlers=new Map(),calls=[],selection={identityBinding:{deviceId:'PUBLIC-original'},publicPair:{},generation:'1'},request={id:'PUBLIC-registration-review',method:'ynx_registerProductDeviceV4',review:{productId:'developer'}};
 const context={refreshInstalledImage:async()=>{if(context.imageFailure)throw context.imageFailure;},handleWalletIPC:(n,f)=>handlers.set(n,f),sensitiveIPC:f=>f(),safeIPC:f=>f(),accountChangeInProgress:false,keyAccess:{current:()=>({assert(){}})},mainWindow:{isDestroyed:()=>false,webContents:{send(n,v){if(publishFails)throw Error('PUBLIC publish');calls.push(['publish',n,v]);}}},originalDeviceCreation:{readStatusDATA:()=>({requestId:'PUBLIC-create'}),readOriginalRegistrationSelectionDATA(id){assert.equal(id,'PUBLIC-create');calls.push(['select']);return selection;}},originalDeviceRegistration:{async prepareReview(value){assert.equal(value,selection);calls.push(['prepare']);return request;},async rejectOriginal(id){calls.push(['reject',id]);return{phase:'cancelled-before-account'};},readStatusDATA:()=>({requestId:request.id,phase:'review'})},Object,Error};
 const start=source.indexOf("handleWalletIPC('wallet:prepare-device-registration'"),end=source.indexOf("handleWalletIPC('wallet:query-original-device'",start);assert(start>=0&&end>start);runInNewContext(source.slice(start,end),context);return{handlers,calls,context,request};
}
test('normal Main registration opens a separate original review and refuses renderer terms',async()=>{const f=fixture(),fn=f.handlers.get('wallet:prepare-device-registration');assert.equal((await fn({})).requestId,f.request.id);assert.deepEqual(f.calls,[['select'],['prepare'],['publish','wallet:provider-request',f.request]]);await assert.rejects(fn({}, {approved:true}),e=>e.code==='DEVICE_REGISTRATION_ZERO_INPUT');const g=fixture();g.context.accountChangeInProgress=true;await assert.rejects(g.handlers.get('wallet:prepare-device-registration')({}));assert.equal(g.calls.length,0);});
test('failed normal confirmation delivery cancels only its exact registration review',async()=>{const f=fixture(true);await assert.rejects(f.handlers.get('wallet:prepare-device-registration')({}));assert.deepEqual(f.calls,[['select'],['prepare'],['reject',f.request.id]]);});
test('normal provider action passes the same event to separate registration approval without completing creation',async()=>{const from=source.indexOf('  if(originalDeviceRegistration?.isPendingReview(id))'),to=source.indexOf('  if(originalDeviceCreation?.isPendingReview(id))',from),calls=[],event={sender:'PUBLIC'};assert(from>=0&&to>from);const action=runInNewContext('(async(event,id,action)=>{'+source.slice(from,to)+'})',{originalDeviceRegistration:{isPendingReview:id=>id==='original',async approveOriginal(e,id){assert.equal(e,event);calls.push(['approve',id]);return{phase:'awaiting-original-challenge',registered:false};},async rejectOriginal(id){calls.push(['reject',id]);return{};}},accountChangeInProgress:false,Object,Error});const result=await action(event,'original','approve');assert.equal(result.deviceRegistration.registered,false);assert.deepEqual(calls,[['approve','original']]);assert.equal(await action(event,'unknown','approve'),undefined);});
test('normal shutdown drains registration before creation and keeps falsy cleanup failures',async()=>{const start=source.indexOf('async function shutdownOriginalPQWallet()'),end=source.indexOf('const originalAdmissionExit=',start),calls=[];let fn;const context={originalMainNamespaceStartup:{retire(){},shutdown:async()=>{},assertSafeToClose(){}},originalPayContextBridge:{invalidateAll(){},assertSafeToClose(){}},originalProductContextBridge:{invalidateAll(){},assertSafeToClose(){}},nativePayMainEntry:null,nativePayProduct:null,standalonePayNavigationSteps:null,pqTransactionSubmission:null,agentDelegationsService:{close:async()=>{},assertSafeToClose(){}},originalIDEIdentityPeerOwner:{shutdown:async()=>{}},pqFinalityCollection:null,walletAuthority:{shutdownPQReviews:async()=>{calls.push('authority');}},originalDeviceRegistration:{close:async()=>{calls.push('registration');throw false;}},originalDeviceCreation:{close:async()=>{calls.push('creation');}},originalDeviceQuery:null,originalDeviceFinalization:{close:async()=>{calls.push('finalization');}},originalIDEIdentityPeer:null,originalProjectControl:{shutdown:async()=>{calls.push('project');}},Promise};runInNewContext(source.slice(start,end)+'\nthis.run=shutdownOriginalPQWallet;',context);fn=context.run;await assert.rejects(fn(),e=>e===false);assert.equal(calls[0],'registration');assert(calls.includes('creation'));assert(calls.includes('authority'));assert(calls.indexOf('finalization')<calls.indexOf('creation'));});
test('registration preload methods accept no identity approval or endpoint parameters',()=>{const calls=[];let api;runInNewContext(readFileSync(new URL('../src/preload.cjs',import.meta.url),'utf8'),{require:()=>({contextBridge:{exposeInMainWorld:(_n,v)=>{api=v;}},ipcRenderer:{invoke:(...args)=>calls.push(args)}})});api.prepareDeviceRegistration({approved:true});api.cancelDeviceRegistration('different');assert.deepEqual(calls,[['wallet:prepare-device-registration'],['wallet:cancel-device-registration']]);});
test('normal cold history is selected-account metadata only and cannot project approval bytes or authority',async()=>{
 const f=fixture();f.context.keyAccess.current=()=>({account:'PUBLIC-account',assert(){}});f.context.walletAuthority={transactionSender:{submissions:{intentStore:{async sessionRecoverySummaries(account,guard){assert.equal(account,'PUBLIC-account');guard();return[{recordVersion:1},{recordVersion:2,requestDigest:'a'.repeat(64),productId:'developer',signed:false,pairEntered:true,registered:true,newSession:true,approval:'PUBLIC must not project',originalBody:'PUBLIC must not project'}];}}}}};
 const fn=f.handlers.get('wallet:device-registration-history'),rows=await fn({});assert.equal(rows.length,1);assert.equal(rows[0].queryOnly,true);assert.equal(rows[0].registered,false);assert.equal(rows[0].newSession,false);assert.equal(Object.hasOwn(rows[0],'approval'),false);assert.equal(Object.hasOwn(rows[0],'originalBody'),false);await assert.rejects(fn({},'other-account'),e=>e.code==='DEVICE_REGISTRATION_ZERO_INPUT');
});
test('normal completion IPC selects only a stored digest and opens another confirmation without reusing creation',async()=>{
 const f=fixture(),digest='c'.repeat(64),request={id:'PUBLIC-completion-review',method:'PUBLIC-completion'};f.context.originalDeviceRegistration.prepareCompletionReview=async(...args)=>{assert.deepEqual(args,[digest]);f.calls.push(['completion-review']);return request;};
 const fn=f.handlers.get('wallet:prepare-device-completion');assert.equal((await fn({},digest)).requestId,request.id);assert.deepEqual(f.calls,[['completion-review'],['publish','wallet:provider-request',request]]);
 await assert.rejects(fn({},digest,{registered:true}),e=>e.code==='DEVICE_REGISTRATION_ORIGINAL_REQUEST_REQUIRED');await assert.rejects(fn({},'not-original'),e=>e.code==='DEVICE_REGISTRATION_ORIGINAL_REQUEST_REQUIRED');assert.equal(f.calls.length,2);
 const failed=fixture(true);failed.context.originalDeviceRegistration.prepareCompletionReview=async()=>request;await assert.rejects(failed.handlers.get('wallet:prepare-device-completion')({},digest));assert.deepEqual(failed.calls,[['reject',request.id]]);
});
test('normal local-save IPC works while locked without acquiring a key or effect lease',async()=>{
 const f=fixture(),digest='d'.repeat(64);f.context.keyAccess.current=()=>{throw Error('PUBLIC no key lease');};f.context.sensitiveIPC=()=>{throw Error('PUBLIC no new sensitive operation');};
 f.context.originalDeviceRegistration.saveOriginalCompletionOutcome=async value=>{assert.equal(value,digest);f.calls.push(['local-save',value]);return{stored:true,queryOnly:true,canRetry:false};};
 const fn=f.handlers.get('wallet:save-device-completion-original');assert.equal((await fn({},digest)).stored,true);assert.deepEqual(f.calls,[['local-save',digest]]);await assert.rejects(fn({},digest,{retry:true}),e=>e.code==='DEVICE_REGISTRATION_ORIGINAL_REQUEST_REQUIRED');assert.equal(f.calls.length,1);
});

test('Main retains an ordinary Wallet request before presenting its review or cancels on any failure',async()=>{
 for(const fail of [false,true]){
  const f=fixture();f.request.review.productId='wallet';
  const pending={assertCurrent(){f.calls.push(['current']);}};
  f.context.originalDeviceRegistration.readWalletClientPending=(selection,id)=>{
   assert.equal(selection.generation,'1');assert.equal(id,f.request.id);return pending;
  };
  f.context.walletClient={async remember(original){
   assert.equal(original,pending);f.calls.push(['persist']);
   if(fail)throw Error('original unavailable');
  }};
  const call=f.handlers.get('wallet:prepare-device-registration')({});
  if(fail){
   await assert.rejects(call,/original unavailable/);
   assert.deepEqual(f.calls,[['select'],['prepare'],['persist'],['reject',f.request.id]]);
  }else{
   assert.equal((await call).requestId,f.request.id);
   assert.deepEqual(f.calls,[['select'],['prepare'],['persist'],['current'],['publish','wallet:provider-request',f.request]]);
  }
 }
});
test('a stale image stops before preparing a device review or effect',async()=>{
 const f=fixture(),error=Error('PUBLIC stale');
 f.context.imageFailure=error;
 await assert.rejects(f.handlers.get('wallet:prepare-device-registration')({}),error);
 assert.deepEqual(f.calls,[]);
});

test('pre-approval Wallet references are projected once and cannot carry a grant or obscure older rows',async()=>{
 const f=fixture(),old='f'.repeat(64),requestDigest='b'.repeat(64);
 const handler=f.handlers.get('wallet:device-registration-history');
 f.context.keyAccess.current=()=>({account:'PUBLIC-account',assert(){}});
 f.context.walletAuthority={transactionSender:{submissions:{intentStore:{
  async sessionRecoverySummaries(){return [{recordVersion:2,requestDigest:old,productId:'developer'}];}
 }}}};
 const metadata={productId:'wallet',localReferenceOnly:true,requestDigest,applicationOperationId:'a'.repeat(64),
  createdAt:'2026-12-19T12:30:00.000Z',expiresAt:'2026-12-19T12:33:00.000Z',phase:'unknown',queryOnly:true,
  registered:false,newSession:false,transactionAuthorized:false,retryAuthorized:false,remoteRevocationConfirmed:false,
  outcomeUnknown:true,nonce:'PUBLIC_DO_NOT_PROJECT',requestOriginal:'PUBLIC_DO_NOT_PROJECT'};
 let patch={};
 f.context.walletClient={async localReferences(known){
  assert.equal(known.size,1);assert.ok(known.has(old));
  return {complete:true,rows:[{...metadata,requestDigest:old},{...metadata,...patch},{...metadata}]};
 }};
 const rows=await handler({});
 assert.equal(rows.length,2);
 assert.equal(rows[0].recordVersion,2);assert.equal(rows[1].requestDigest,requestDigest);
 assert.ok(!JSON.stringify(rows).includes('PUBLIC_DO_NOT_PROJECT'));
 for(const bad of [{phase:'observed'},{retryAuthorized:true},{productId:'developer'},{remoteRevocationConfirmed:true},
    {transactionAuthorized:true},{applicationOperationId:'unbound'},{createdAt:metadata.expiresAt}]){
  patch=bad;
  const refused=await handler({});
  assert.equal(refused.length,2);assert.equal(refused[0].requestDigest,old);
  assert.equal(refused[1].localReferenceUnavailable,true);assert.equal(refused[1].outcomeUnknown,true);
  assert.equal(Object.hasOwn(refused[1],'requestDigest'),false);
 }
 f.context.walletClient.localReferences=async()=>{f.context.accountChangeInProgress=true;return {complete:true,rows:[]};};
 await assert.rejects(handler({}),/WALLET_CLIENT_CHANGED/);
});
