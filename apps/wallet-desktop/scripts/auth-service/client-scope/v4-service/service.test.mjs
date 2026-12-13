import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cpSync,symlinkSync,mkdtempSync,existsSync,writeFileSync,rmSync,mkdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {request} from 'node:http';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {inventory,verifiedWalletReview,file,sha} from '../../commissioning/stage.mjs';
import {prepare,reviewed} from './prepare.mjs';

async function isolatedDaemon(sdk,dir,work){
  const listener=createServer();
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  const child=spawn(process.execPath,['--no-addons',join(sdk,'scripts/ynx-wallet-gatewayd.mjs')],{
    cwd:dir,stdio:['ignore','pipe','pipe'],env:{HOME:dir,TMPDIR:dir,YNX_WALLET_GATEWAY_HTTP_ADDR:'127.0.0.1',
      YNX_WALLET_GATEWAY_HTTP_PORT:String(port),YNX_WALLET_GATEWAY_STATE_PATH:join(dir,'gateway-state.json')}
  });
  let errors='',events=[],shutdown,privateService,returnStatus;
  child.stderr.on('data',x=>{errors=(errors+x).slice(-1500);});
  const exit=once(child,'close');
  const lines=createInterface({input:child.stdout});
  const ready=new Promise((resolve,reject)=>{
    lines.on('line',line=>{
      let event; try{event=JSON.parse(line);}catch{return;}
      events.push(event.event);
      if(event.event==='shutdown_incomplete')shutdown=event;
      if(event.event==='original_private_service_unavailable')privateService=event.code;
      if(event.event==='listening'&&event.remoteDeployed===false&&event.url==='http://127.0.0.1:'+port)resolve();
    });
    exit.then(()=>reject(Error('no ready '+events+' '+errors)),reject);
  });
  const timer=setTimeout(()=>child.kill('SIGTERM'),15000);
  try{
    await ready;
    await work((method,path)=>new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,method,path,agent:false,timeout:3000,
          headers:method==='POST'?{'content-type':'application/json','content-length':'2'}:{}},
        res=>{let bytes='';res.on('data',c=>{bytes+=c;});res.on('end',()=>resolve({
          status:res.statusCode,cache:res.headers['cache-control'],bytes}));});
      req.on('timeout',()=>req.destroy(Error('test timeout')));req.on('error',reject);
      req.end(method==='POST'?'{}':undefined);
    }));
  }finally{
    clearTimeout(timer);
    if(child.exitCode===null && !child.signalCode)child.kill('SIGTERM');
    const [code,signal]=await exit;
    assert.equal(signal,null,errors);
    // build-nine lacks the independently commissioned private host. The
    // unchanged daemon fails startup yet serves its disabled endpoints. Never
    // promote exit 1 to clean shutdown or ignore a second cleanup failure.
    assert.equal(privateService,'ORIGINAL_RUNTIME_NOT_CONFIGURED',events+' '+errors);
    assert.equal(code,1);
    assert.ok(!events.includes('shutdown'));
    assert.deepEqual(shutdown,{event:'shutdown_incomplete',level:'error',service:'ynx-wallet-gatewayd',
      reason:'SIGTERM',startupFailurePresent:true,observerCleanupFailurePresent:false,
      httpStopFailurePresent:false,privateTerminalUnknown:false});
    returnStatus={code,privateService,shutdown};
  }
  return returnStatus;
}

test('Wallet V4 readback on the fixed joint SDK',{timeout:60000},async t=>{
  const root=process.env.YNX_WALLET_V4_STAGE;
  assert.ok(root,'set YNX_WALLET_V4_STAGE to the verified compose output');
  const dir=mkdtempSync(fileURLToPath(new URL('./.checks-',import.meta.url)));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const out=join(dir,'review'),sdk=join(out,'packages/wallet-auth');
  const report=await prepare(root,out);
  const load=rel=>import(pathToFileURL(join(sdk,rel)));
  const service=await load('src/wallet-v4-route.mjs');
  const registry=JSON.parse(readFileSync(join(sdk,'product-session-registry.json')));
  const {canonicalJSON}=await load('src/canonical.js');
  const {createProductSessionRequest,productSessionRequestDigest}=await load('src/product-session-v2.js');
  const {PQ_SUITE}=await load('src/pq-wallet-contract.js');
  const {encodeProductSessionProofHeaderV4}=await load('src/product-session-proof-v4.js');
  const {ynxAddressFromEVM}=await load('src/crypto.js');
  const {openProductPairSessionV4Store,openProductPairSessionV4CurrentStore}=await load('src/product-pair-session-v4-store.js');
  const launch=await load('scripts/original-device-v4-server-current-launcher.mjs');
  const routes=await load('src/product-pair-session-v4-daemon.js');
  const current='/v4/product-sessions/current',revoke='/v4/product-sessions/revoke';
  const canonicalOwner='0x'+'1'.repeat(40),account=ynxAddressFromEVM(canonicalOwner);
  const at=new Date('2020-01-01T00:00:00.000Z');
  const binding=service.checkRegistry(registry);
  assert.equal(binding.productId,'wallet');assert.equal(binding.platform,'macos');
  assert.deepEqual(binding.scopes,['account:read']);
  const request=createProductSessionRequest(registry,{productId:'wallet',platform:'macos',deviceId:'PUBLIC-SYNTAX',
    deviceAlgorithm:PQ_SUITE,deviceRegistrationId:'00000000-0000-4000-8000-000000000000',
    deviceRegistrationRevision:'1',deviceRegistrationDigest:'0'.repeat(64),nonce:'N'.repeat(32),
    state:'S'.repeat(32),purpose:'Expired refusal syntax only',scopes:['account:read']},at);
  const sessionBinding='0'.repeat(64);
  await t.test('packaged Main consumes the fixed V4 Node SDK without inventing a device',async()=>{
    const app=join(out,'apps/wallet-desktop'),src=join(app,'src');
    const modules=join(app,'node_modules/@ynx-chain');
    mkdirSync(src);mkdirSync(modules,{recursive:true});
    symlinkSync(sdk,join(modules,'wallet-auth'),'dir');
    for(const file of ['wallet-auth-contract.mjs','wallet-session-original.mjs','wallet-v4-current.mjs'])
      cpSync(fileURLToPath(new URL('../../../../src/'+file,import.meta.url)),join(src,file));
    const client=await import(pathToFileURL(join(src,'wallet-v4-current.mjs')));
    const {inspectWalletClientOriginalDATA:inspect,readWalletCurrent:read,revokeWalletSession}=client;
    assert.equal(client.walletV4StorageKey,'ynx.product-session.v2:wallet:macos:com.ynxweb4.wallet.macos');
    const requestDigest=productSessionRequestDigest(registry,request,at);
    let reads=0;
    const store={async readSessionOriginal(owner,digest,guard){
      guard();assert.equal(owner,canonicalOwner);assert.equal(digest,requestDigest);reads++;return null;
    }};
    const ctrl=new AbortController();
    const args={store,account:canonicalOwner,requestDigest,assertCurrent(){},signal:ctrl.signal};
    await assert.rejects(inspect(store,canonicalOwner,requestDigest,args.assertCurrent),
      {code:'WALLET_V4_ORIGINAL_MISSING'});
    await assert.rejects(read(args),{code:'WALLET_V4_ORIGINAL_MISSING'});
    await assert.rejects(read({...args,assertCurrent:()=>true}),{code:'WALLET_V4_CONTEXT_CHANGED'});
    await assert.rejects(read({...args,assertCurrent:async()=>{throw Error('retired');}}),
      {code:'WALLET_V4_CONTEXT_CHANGED'});
    await assert.rejects(read({...args,requestDigest:'x'}),{code:'WALLET_V4_ORIGINAL_REQUIRED'});
    await assert.rejects(read({...args,store:{async readSessionOriginal(){return {version:1};}}}),
      {code:'SESSION_ORIGINAL_INVALID'});
    let locked=false;
    await assert.rejects(read({...args,store:{async readSessionOriginal(){locked=true;return null;}},
      assertCurrent(){if(locked)throw Error('lock');}}),{code:'WALLET_V4_CONTEXT_CHANGED'});
    ctrl.abort();
    await assert.rejects(read(args),{code:'WALLET_V4_EVENT_ABORTED'});
    await assert.rejects(revokeWalletSession(args),{code:'WALLET_V4_MANAGEMENT_PROOF_NOT_SUPPLIED'});
    assert.equal(reads,2);
    // Exercise the actual Desktop journal on an isolated owned path, without
    // issuing approvals, invoking any Native operation or writing an account.
    const {FileTransactionIntentStore}=await import('../../../../src/transaction-intent-store.mjs');
    const filePath=join(dir,'session-originals.json');
    for(let i=0;i<2;i++){
      await assert.rejects(inspect(new FileTransactionIntentStore({filePath}),canonicalOwner,
        requestDigest,args.assertCurrent),{code:'WALLET_V4_ORIGINAL_MISSING'});
      assert.equal(existsSync(filePath),false);
    }
    writeFileSync(filePath,'{',{flag:'wx',mode:0o600});
    await assert.rejects(inspect(new FileTransactionIntentStore({filePath}),canonicalOwner,
      requestDigest,args.assertCurrent),{code:4900,data:{code:'TRANSACTION_JOURNAL_INVALID'}});
    assert.equal(readFileSync(filePath,'utf8'),'{');

  });
  await t.test('first contact keeps developer role, absent authority and stale tables closed',async()=>{
    const {checkRequest,matchDevice}=await import('./pair-release.mjs');
    const {commissionStableReviewedPairCurrentSDK}=await load('scripts/pair-current-commissioning/commission-sdk.mjs');
    const {acquireOriginalProductPairSessionV4Issuer}=await load('src/product-pair-session-v4-source.js');
    const {assertReleaseSelectedRootReadCurrentPlanV3}=await load('src/root-current-v3/root-read-current-owner-v3.mjs');
    assert.throws(()=>commissionStableReviewedPairCurrentSDK(),{code:'PAIR_V4_SOURCE_NOT_CONFIGURED'});
    assert.throws(()=>assertReleaseSelectedRootReadCurrentPlanV3({}),{code:'ROOT_V3_READ_RELEASE_NOT_CONFIGURED'});
    // With no release entry the fixed SDK rejects before allocating resources.
    await assert.rejects(acquireOriginalProductPairSessionV4Issuer(),{code:'PAIR_V4_SOURCE_NOT_CONFIGURED'});
    assert.throws(()=>checkRequest(null,{productId:'developer',platform:'macos'}),
      {code:'WALLET_PAIR_ROLE_MISMATCH'});
    assert.throws(()=>checkRequest(null,{purpose:'wallet-product-session-v2-admission-publisher/v1'}),
      {code:'WALLET_PAIR_ROLE_MISMATCH'});
    const none=[];
    assert.throws(()=>matchDevice(none,{},new Set(),binding),{code:'WALLET_PAIR_MAP'});
    const row={canonicalOwner,deviceId:'PUBLIC-SYNTAX',globalDeviceId:'PUBLIC-SYNTAX',generation:'1'};
    assert.throws(()=>matchDevice([row],{...binding,...row,productId:'developer'},new Set(),binding),
      {code:'WALLET_PAIR_MAP_BINDING'});
    assert.throws(()=>matchDevice([row],row,new Set([0]),binding),{code:'WALLET_PAIR_MAP'});
    // Run the actual operator preflight in fresh processes. The same disabled
    // graph cannot acquire an issuer, modify a table or create an identity.
    for(let i=0;i<2;i++){
      const child=spawn(process.execPath,['--no-addons',fileURLToPath(new URL('./pair-release.mjs',import.meta.url)),root,out],
        {env:{PATH:process.env.PATH},stdio:['ignore','pipe','pipe']});
      let stdout='',stderr='';
      child.stdout.on('data',s=>{stdout+=s;});
      child.stderr.on('data',s=>{stderr+=s;});
      const [code,signal]=await once(child,'close');
      assert.equal(signal,null);
      assert.equal(code,1,stderr);assert.equal(stdout,'');
      assert.deepEqual(JSON.parse(stderr),{code:'WALLET_PAIR_INDEPENDENT_INPUT_REQUIRED',installed:false,
        authorized:false,identityIssued:false,SourceAdmission:false,RootAdmission:false,finiteCheckpointCompiled:false});
    }
  });
  await t.test('exact registry, original owner and current startup are mandatory',async()=>{
    const wrong=structuredClone(registry);wrong.products.pop();
    assert.throws(()=>service.checkRegistry(wrong),{code:'WALLET_V4_REGISTRY'});
    await assert.rejects(service.walletRoute({},{},null,{},{}),{code:'WALLET_V4_OWNER_REQUIRED'});
    const daemon=await routes.openOriginalProductPairSessionV4Daemon();
    const ref=await launch.openOriginalDeviceV4ServerCurrentBeforeHost();
    try{
      assert.throws(()=>routes.retainOriginalWalletV4Startup(daemon,{},registry),
        {code:'DEVICE_V4_SERVER_CURRENT_STARTUP_REQUIRED'});
      routes.retainOriginalWalletV4Startup(daemon,ref,registry);
      assert.throws(()=>routes.retainOriginalWalletV4Startup(daemon,ref,registry),
        {code:'WALLET_V4_ALREADY_SELECTED'});
      assert.equal(routes.originalProductPairSessionV4DaemonStatus(daemon).disabled,true);
      assert.equal(launch.originalDeviceV4ServerCurrentStartupStatus(ref).configured,false);
    }finally{
      await routes.closeOriginalProductPairSessionV4Daemon(daemon);
      await launch.closeOriginalDeviceV4ServerCurrentAfterHost(ref);
    }
  });
  await t.test('expired public syntax cannot cross methods, paths, timelines or products',()=>{
    // One invalid byte tests envelope syntax only. No member or proof is issued.
    const h='x-ynx-product-session-proof-v4';
    const fields=['productId','clientId','applicationId','bundleId','packageId','origin','callback',
      'deviceId','deviceRegistrationId','deviceRegistrationRevision','deviceRegistrationDigest'];
    const unsigned={version:'4',sessionBinding,account,canonicalOwner,method:'GET',path:current,
      ...Object.fromEntries(fields.map(k=>[k,request[k]])),bodyDigest:sha(''),nonce:'P'.repeat(32),
      issuedAt:at.toISOString(),expiresAt:new Date(+at+1000).toISOString()};
    const header=patch=>encodeProductSessionProofHeaderV4({...unsigned,...patch},new Uint8Array(1));
    const get={url:current,method:'GET',rawHeaders:[h,header({})]};
    assert.equal(service.inspectWalletHeader(get,at).revoke,false);
    for(const req of [{...get,method:'POST'},{...get,url:revoke},{...get,method:'POST',url:revoke},
      {...get,rawHeaders:[h,header({productId:'developer'})]}, {...get,rawHeaders:[h,'bad']},
      {...get,rawHeaders:['x-ynx-wallet-control-proof-v2','rejected']}])
      assert.throws(()=>service.inspectWalletHeader(req,at));
    assert.throws(()=>service.inspectWalletHeader(get,new Date()),{code:'WALLET_V4_BINDING'});
  });
  await t.test('revoke targets exactly the retained original, no all-device or foreign target',()=>{
    const session={sessionBinding,account,requestDigest:productSessionRequestDigest(registry,request,at),
      nonce:request.nonce,state:request.state,deviceRegistrationDigest:request.deviceRegistrationDigest};
    const original={session,row:{registration:'PUBLIC-SYNTAX'}};
    const body={operationId:'2'.repeat(64),request,account,sessionBinding,registrationOriginal:'PUBLIC-SYNTAX'};
    const inspect=patch=>service.inspectRevokeBody(canonicalJSON({...body,...patch}),registry,original,at);
    assert.equal(inspect({}),undefined);
    for(const patch of [{sessionBinding:null},{sessionBinding:'3'.repeat(64)},{operationId:'x'},
      {account:ynxAddressFromEVM('0x'+'2'.repeat(40))},{registrationOriginal:'OTHER'},
      {request:{...request,state:'X'.repeat(32)}},{request:{...request,productId:'developer'}},
      {request:{...request,scopes:['wallet:sessions']}}])assert.throws(()=>inspect(patch));
  });
  await t.test('a commissioned restart must not create a missing database or namespace',()=>{
    const db={path:join(dir,'commissioned.sqlite'),namespace:'existing'};
    assert.throws(()=>openProductPairSessionV4CurrentStore(db),{code:'ENOENT'});
    assert.throws(()=>openProductPairSessionV4Store(db,true),{code:'ENOENT'});
    assert.equal(existsSync(db.path),false);
    // The unmodified provisioning API is for explicit initialization only.
    openProductPairSessionV4Store(db).close();
    const other={...db,namespace:'missing'};
    assert.throws(()=>openProductPairSessionV4Store(other,true),{code:'PAIR_V4_CURRENT_NAMESPACE'});
    assert.throws(()=>openProductPairSessionV4CurrentStore(other),{code:'PAIR_V4_CURRENT_NAMESPACE'});
    for(let n=0;n<2;n++){
      const current=openProductPairSessionV4CurrentStore(db);
      let writer;
      try{
        writer=openProductPairSessionV4Store(db,true);
        current.assertCurrent();
        assert.throws(()=>writer.walletSessionLocator(sessionBinding,+at),{code:'WALLET_V4_INACTIVE'});
        current.assertCurrent();
      }finally{try{current.close();}finally{writer?.close();}}
    }
  });
  await t.test('same issuer database requires existing active pair and session after reopen',()=>{
    const db={path:join(dir,'empty.sqlite'),namespace:'public-test'};
    for(let i=0;i<2;i++){
      const store=openProductPairSessionV4Store(db);
      try{
        assert.throws(()=>store.walletSessionLocator(sessionBinding,+at),{code:'WALLET_V4_INACTIVE'});
        assert.equal(store.recover({actor:'a'.repeat(64),operation:'b'.repeat(64)}),null);
      }finally{store.close();}
    }
  });
  const parentState=join(dir,'baseline');mkdirSync(parentState,{mode:0o700});
  const before=await isolatedDaemon(join(root,'packages/wallet-auth'),parentState,async request=>{
    for(const [method,path] of [['GET',current],['POST',revoke]]){
      const r=await request(method,path);
      assert.notEqual(r.status,200);
      assert.ok(!r.bytes.includes('PAIR_V4_SOURCE_NOT_CONFIGURED'));
    }
  });
  const state=join(dir,'state');mkdirSync(state,{mode:0o700});
  for(const label of ['initial','cold restart'])await t.test('real loopback daemon '+label,async()=>{
    const after=await isolatedDaemon(sdk,state,async request=>{
      for(const [method,path] of [['GET',current],['POST',revoke],['POST','/v4/product-pairs'],
        ['POST','/v4/product-sessions'],['POST','/v4/product-session-challenges']]){
        const r=await request(method,path);
        assert.equal(r.status,503);assert.equal(r.cache,'no-store');
        assert.deepEqual(JSON.parse(r.bytes),{code:'PAIR_V4_SOURCE_NOT_CONFIGURED',authorized:false,newSession:false});
      }
    });
    assert.deepEqual(after,before);
    t.diagnostic(JSON.stringify(after));
  });
  assert.equal(report.stamp.digest,reviewed);
  assert.deepEqual(inventory(sdk),report.stamp);
  const prior=await verifiedWalletReview(root);
  assert.equal(prior.inputs.walletCurrentReaderSHA256,report.adapter);
  assert.equal(sha(file(join(out,'apps/wallet-desktop/scripts/auth-service/client-scope/wallet-current.mjs'))),report.adapter);
});
