// Public application and negative return only. No authority is established.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {readFileSync,writeFileSync,realpathSync,rmSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonicalJSON,createProductSessionRequest,productSessionRequestDigest,createProductSessionReturnURL} from '@ynx-chain/wallet-auth';
import {PQ_PROTOCOL_VERSION,PQ_SUITE} from '@ynx-chain/wallet-auth/pq-wallet-contract';
import {inspectProductSessionDeviceRegistrationOriginalV4Data} from '@ynx-chain/wallet-auth/product-session-device-registration-v4';
import {walletDeviceLedger,walletClientSession} from '../src/wallet-client-session.mjs';
import {originalJournal} from '../src/wallet-client-ledger.mjs';
import {installedClientRegistry,clientNetwork,walletApplication} from '../src/wallet-client-application.mjs';

const publicOnly=JSON.parse(readFileSync(new URL('./fixtures/pq-account-initial-public.json',import.meta.url))).expected;
const account=publicOnly.owner,guard={account,assert(){}};
function storage(key=randomBytes(32)){
  return {isEncryptionAvailable:()=>true,encryptString(raw){
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
    return Buffer.concat([iv,cipher.update(raw),cipher.final(),cipher.getAuthTag()]);
  },decryptString(raw){
    const cipher=createDecipheriv('aes-256-gcm',key,raw.subarray(0,12));cipher.setAuthTag(raw.subarray(-16));
    return Buffer.concat([cipher.update(raw.subarray(12,-16)),cipher.final()]).toString();
  }};
}
function space(t){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'public-application-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;
}
const only={skip:process.platform==='win32'||!process.getuid()};
test('private request state survives cold read, a pending stop, changes of profile and corruption',only,async t=>{
  const dir=space(t),safe=storage(),open=()=>walletDeviceLedger(dir,safe);
  const key='d'.repeat(64),request={nonce:'A'.repeat(32),state:'S'.repeat(32)};
  const row={version:1,account,networkId:clientNetwork,phase:'review',requestDigest:key,
    requestOriginal:canonicalJSON(request),registrationOriginal:'public registration bytes',sessionOriginal:null,localRevocation:null};
  await open().remember(row,guard);
  assert.deepEqual(await open().lookup(request.nonce,request.state,guard),row);
  assert.equal(await open().lookup(request.state,request.nonce,guard),null);
  await assert.rejects(open().remember(row,guard));
  const path=join(dir,'wallet-device-sessions-v1','state-'+key+'.json');
  const before=readFileSync(path,'utf8');
  for(const field of [request.nonce,row.registrationOriginal,account])assert.ok(!before.includes(field));
  const held=await open().load(key,guard);
  await assert.rejects(walletDeviceLedger(dir,storage()).load(key,guard));
  await assert.rejects(open().load(key,{account:'0x'+'f'.repeat(40),assert(){}}));
  await assert.rejects(open().transition(held,'bound','forged',guard));
  const reserved=await open().transition(held,'finalizing','original',guard);
  assert.equal((await open().load(key,guard)).row.sessionOriginal,'original');
  await assert.rejects(open().transition(reserved,'bound','other',guard));
  const pendingBytes=readFileSync(path);
  await assert.rejects(open().transition(held,'bound','stale',guard));
  const stopped=await open().transition(reserved,'stopped',null,guard);
  assert.equal((await open().load(key,guard)).row.phase,'stopped');
  await assert.rejects(open().transition(stopped,'finalizing',null,guard));
  await assert.rejects(open().transition(reserved,'bound','late',guard));
  writeFileSync(path,pendingBytes);
  assert.equal((await open().load(key,guard)).row.phase,'stopped');
  await assert.rejects(open().transition(reserved,'bound','original',guard),{code:'WALLET_V4_REVOCATION_UNRESOLVED'});
  const changed=JSON.parse(readFileSync(path,'utf8'));changed.iv=randomBytes(12).toString('base64url');
  writeFileSync(path,JSON.stringify(changed)+'\n');
  await assert.rejects(open().load(key,guard));
});

const pinned=(()=>{try{return installedClientRegistry();}catch{return null;}})();
test('ordinary macOS identity, original nonce and device bind the negative return after a cold restart',
  {skip:only.skip||!pinned},async t=>{
  const {dir,safe,at,deviceId,binding,application,registrationOriginal,request}=publicRequest(t);
  const raw=createProductSessionReturnURL(pinned,request,{result:'rejected',reason:'user_rejected'},at);
  let currentDevice=deviceId;
  const vault={authorization:{current:()=>guard},readWalletApplicationBinding:async()=>({deviceId:currentDevice,publicBinding:binding})};
  const open=()=>walletClientSession({vault,profilePath:dir,safe,checkInstallation(){},
    store:{readSessionOriginal:async()=>null},finalization:{finalizeWalletOriginal(){assert.fail('no issuer')}}});
  const requestDigest=productSessionRequestDigest(pinned,request,at);
  const pending={requestOriginal:canonicalJSON(request),requestDigest,registrationOriginal,account,networkId:clientNetwork,assertCurrent(){}};
  await assert.rejects(open().remember(pending));
  const intake=originalJournal(join(dir,'wallet-client-applications-v1'));
  intake.claim('request',application.operationId,application.original);
  intake.claim('receipt',application.operationId,canonicalJSON({version:1,operationId:application.operationId,digest:application.digest,received:true}));
  await assert.rejects(open().remember({...pending,account:'0x'+(account[2]==='2'?'3':'2').repeat(40)}));
  assert.equal(await open().remember(pending),requestDigest);
  await assert.rejects(open().remember(pending),{code:'WALLET_CLIENT_QUERY_ONLY'});
  const view=await open().callback(raw);
  assert.equal(view.code,'WALLET_CLIENT_REJECTION_REPORTED');assert.equal(view.matched,true);
  assert.equal(view.transactionAuthorized,false);assert.equal(view.authorityGranted,false);
  assert.equal((await open().callback(raw+'&other=1')).matched,false);
  assert.equal((await open().callback(raw.replace('N'.repeat(32),'B'.repeat(32)))).matched,false);
  currentDevice='wm-'+'11'.repeat(32);await assert.rejects(open().callback(raw));currentDevice=deviceId;
  await assert.rejects(open().manage('finish',requestDigest));
  await assert.rejects(open().prepareTransfer({account},()=>{}),{code:'WALLET_CLIENT_CHECK_CURRENT_FIRST'});
  await assert.rejects(open().manage('current',requestDigest,{marker:{account}}),{code:'WALLET_CLIENT_BAD_ACTION'});
  await assert.rejects(open().manage('current',requestDigest));
  const stopped=await open().manage('stop',requestDigest);
  assert.equal(stopped.remoteRevocationConfirmed,false);
  assert.equal((await open().manage('current',requestDigest)).phase,'stopped');
  assert.equal((await open().callback(raw)).matched,false);
});

function publicRequest(t,safe=storage()){
  const dir=space(t),at=new Date(),deviceId='wm-'+'89'.repeat(32);
  const binding={protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,chainId:clientNetwork,owner:account,
    pkA:Buffer.from(publicOnly.pkA,'hex').toString('base64url'),pkB:Buffer.from(publicOnly.pkB,'hex').toString('base64url')};
  const application=walletApplication(binding,deviceId,'installed-application');
  const {account:address,...identity}=application.body.identity;
  const registrationOriginal=canonicalJSON({...identity,version:'4',registrationId:'00000000-0000-4000-8000-000000000002',
    generation:'1',revision:'1',pkA:'33'.repeat(2592),pkB:'44'.repeat(64),registeredAt:new Date(+at-1000).toISOString(),
    expiresAt:new Date(+at+600000).toISOString(),revokedAt:null});
  const {record,registrationDigest}=inspectProductSessionDeviceRegistrationOriginalV4Data(Buffer.from(registrationOriginal));
  const request=createProductSessionRequest(pinned,{productId:'wallet',platform:'macos',deviceId,
    deviceAlgorithm:PQ_SUITE,deviceRegistrationId:record.registrationId,deviceRegistrationRevision:'1',
    deviceRegistrationDigest:registrationDigest,nonce:'N'.repeat(32),state:'S'.repeat(32),purpose:'Public client reference only',
    scopes:['account:read']},at);
  return {dir,safe,at,deviceId,binding,application,registrationOriginal,request};
}
import {inspectWalletClientOriginalDATA,readWalletCurrent} from '../src/wallet-v4-current.mjs';

test('the V4 journal cannot replace a selected completion before inspection or a current read',only,async t=>{
  const {registrationOriginal,request,at}=publicRequest(t);
  const requestDigest=productSessionRequestDigest(pinned,request,at);
  const row={request,registrationOriginal,completionSubmission:{responseOriginal:'public original'}};
  const expectedOriginal=canonicalJSON(row);
  let reads=0,checks=0;
  const assertCurrent=()=>{checks++;};
  const store={async readSessionOriginal(a,key,check){
    assert.equal(a,account);
    assert.equal(key,requestDigest);
    check();reads++;
    return {...row,completionSubmission:{responseOriginal:'a different original'}};
  }};
  // No proof acquisition, storage access or device challenge is needed to
  // identify substitution. This comparison precedes parsing the next row.
  await assert.rejects(inspectWalletClientOriginalDATA(store,account,requestDigest,assertCurrent,expectedOriginal),
    {code:'WALLET_V4_ORIGINAL_CHANGED'});
  assert.equal(reads,1);
  const controller=new AbortController();
  await assert.rejects(readWalletCurrent({store,account,requestDigest,assertCurrent,expectedOriginal,
    signal:controller.signal,storage:{get(){assert.fail('no session storage read');}}}),
    {code:'WALLET_V4_ORIGINAL_CHANGED'});
  assert.equal(reads,2);
  assert.ok(checks>=6);
  assert.equal(controller.signal.aborted,false);
});

import {registerHooks} from 'node:module';
import {DesktopKeyLifecycle} from '../src/key-lifecycle.mjs';
test('separate Main IPCs borrow a current selection, never a completed guard or signing permission',
  {skip:only.skip||!pinned},async t=>{
  // The OS, current service and cryptographic session are not modeled as
  // grants here. Stop at the real consumer boundary before device acquisition.
  const {dir,safe,at,deviceId,binding,application,registrationOriginal,request}=publicRequest(t);
  const key=productSessionRequestDigest(pinned,request,at),expiry=new Date(+at+60000).toISOString();
  const path=new URL('../src/wallet-client-session.mjs?selection-test',import.meta.url).href;
  const boundary=`
    export const walletV4StorageKey='PUBLIC';
    export async function inspectWalletClientOriginalDATA(){return {outcomeUnknown:false,expiresAt:'${expiry}'};}
    export async function readWalletCurrent({requestDigest,assertCurrent}){
      assertCurrent();return {requestDigest,currentObserved:true,transactionAuthorized:false,expiresAt:'${expiry}'};
    }
    export async function prepareWalletTransferObservation({assertCurrent}){
      assertCurrent();throw Error('PUBLIC reached independent device check');
    }
  `;
  const hook=registerHooks({resolve(name,ctx,next){
    if(ctx.parentURL===path&&name==='./wallet-v4-current.mjs')return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(boundary)};
    return next(name,ctx);
  }});
  t.after(()=>hook.deregister());
  const {walletClientSession:create}=await import(path);
  const lifecycle=new DesktopKeyLifecycle({focused:()=>true,authorizer:{available:()=>true,async authenticate(){}}});
  t.after(()=>lifecycle.lock());lifecycle.setAccount(account);await lifecycle.unlock();
  const inbox=originalJournal(join(dir,'wallet-client-applications-v1'));
  inbox.claim('request',application.operationId,application.original);
  inbox.claim('receipt',application.operationId,canonicalJSON({version:1,operationId:application.operationId,digest:application.digest,received:true}));
  const vault={authorization:lifecycle,readWalletApplicationBinding:async()=>({deviceId,publicBinding:binding})};
  // Public selection data at the isolated observer boundary. These are
  // account PQ keys. The registered device uses its own, different pair.
  const accountAuthorization={canonicalOwner:account,networkId:clientNetwork,pkA:publicOnly.pkA,pkB:publicOnly.pkB};
  const data={account:application.body.identity.account,deviceId,accountAuthorization,requestDigest:key};
  const session=canonicalJSON(data);
  let returned=session,attempts=0;
  const client=create({vault,profilePath:dir,safe,checkInstallation(){},finalization:{
    async finalizeWalletOriginal(){attempts++;throw Error('PUBLIC crossed the device boundary');}
  },store:{async readSessionOriginal(){
    return {request,registrationOriginal,completionSubmission:{responseOriginal:returned}};
  }}});
  const ledger=walletDeviceLedger(dir,safe);
  let prior;
  await lifecycle.run(async g=>{
    await client.remember({requestOriginal:canonicalJSON(request),requestDigest:key,registrationOriginal,account,
      networkId:clientNetwork,assertCurrent:g.assert});
  });
  for(const slot of ['pkA','pkB']){
    await t.test('different '+slot+' on the same account cannot enter finalization',async()=>{
      const registered=JSON.parse(registrationOriginal);
      returned=canonicalJSON({...data,accountAuthorization:{...accountAuthorization,[slot]:registered[slot]}});
      await assert.rejects(lifecycle.run(()=>client.manage('finish',key)),{code:'WALLET_CLIENT_ACCOUNT_PAIR_CHANGED'});
      assert.equal(attempts,0);
      assert.equal(await lifecycle.run(async g=>(await ledger.load(key,g)).row.phase),'review');
    });
  }
  returned=session;
  await lifecycle.run(async g=>{
    const saved=await ledger.load(key,g),pending=await ledger.transition(saved,'finalizing',session,g);
    await ledger.transition(pending,'bound',session,g);
  });
  await lifecycle.run(async g=>{
    prior=g;
    const current=await client.manage('current',key);
    assert.equal(current.phase,'observed');assert.equal(current.transactionAuthorized,false);
    client.assertTransferDevice();
  });
  assert.throws(()=>prior.assert());
  await lifecycle.run(async g=>{
    client.assertTransferDevice();
    await assert.rejects(client.prepareTransfer({account},g.assert),/reached independent device check/);
  });
  await t.test('failed fresh device observation removes the previous session selection',async ()=>{
    await assert.rejects(lifecycle.run(()=>client.assertTransferDevice()),{code:'WALLET_CLIENT_CHECK_CURRENT_FIRST'});
  });
  await t.test('a missing second original cannot leave the first selected for this account',async ()=>{
    await lifecycle.run(()=>client.manage('current',key));
    const missing=(key[0]==='a'?'b':'a')+key.slice(1);
    await assert.rejects(lifecycle.run(()=>client.manage('current',missing)));
    await assert.rejects(lifecycle.run(()=>client.assertTransferDevice()),{code:'WALLET_CLIENT_CHECK_CURRENT_FIRST'});
  });
  await lifecycle.run(()=>client.manage('current',key));
  lifecycle.lock();await lifecycle.unlock();
  await assert.rejects(lifecycle.run(()=>client.assertTransferDevice()));
  await lifecycle.run(()=>client.manage('current',key));
  lifecycle.cancelOperations();
  await assert.rejects(lifecycle.run(()=>client.assertTransferDevice()));
  await lifecycle.run(()=>client.manage('current',key));
  await lifecycle.run(()=>client.manage('stop',key));
  await assert.rejects(lifecycle.run(()=>client.assertTransferDevice()));
});

import {runInNewContext} from 'node:vm';
function coldHistory(client,rows=[],lease=guard){
  const main=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8');
  const start=main.indexOf("handleWalletIPC('wallet:device-registration-history'");
  const end=main.indexOf("handleWalletIPC('wallet:device-registration-outcome'",start);
  assert.ok(start>=0&&end>start);
  let handler;
  runInNewContext(main.slice(start,end),{
    handleWalletIPC:(_,fn)=>{handler=fn;},sensitiveIPC:fn=>fn(),keyAccess:{current:()=>lease},
    accountChangeInProgress:false,walletClient:client,walletAuthority:{transactionSender:{submissions:{intentStore:{
      async sessionRecoverySummaries(owner,current){assert.equal(owner,lease.account);current();return rows;}
    }}}}
  });
  return handler({});
}

// Existing public fixtures only. No authorizer, issuer, Native or network.
async function rememberedPublicRequest(t,wrapper){
  const {dir,safe,at,deviceId,binding,application,registrationOriginal,request}=publicRequest(t,wrapper);
  const requestDigest=productSessionRequestDigest(pinned,request,at);
  const pending={requestOriginal:canonicalJSON(request),requestDigest,registrationOriginal,
    account,networkId:clientNetwork,assertCurrent(){}};
  const inbox=originalJournal(join(dir,'wallet-client-applications-v1'));
  inbox.claim('request',application.operationId,application.original);
  inbox.claim('receipt',application.operationId,canonicalJSON({
    version:1,operationId:application.operationId,digest:application.digest,received:true}));
  const readBinding=async()=>({deviceId,publicBinding:binding});
  const session=(read=readBinding,lease=guard)=>walletClientSession({
    vault:{authorization:{current:()=>lease},readWalletApplicationBinding:read},
    profilePath:dir,safe,checkInstallation(){},
    store:{readSessionOriginal(){assert.fail('never enter session completion');}},
    finalization:{finalizeWalletOriginal(){assert.fail('never finalize');}}
  });
  await session().remember(pending);
  const raw=createProductSessionReturnURL(pinned,request,{result:'rejected',reason:'user_rejected'},at);
  return {session,readBinding,requestDigest,pending,raw,dir,safe,request,application};
}

test('ordinary Wallet Main cold history retains a pre-approval reference without a later session row',
  {skip:only.skip||!pinned},async t=>{
  const {session,requestDigest,pending,request,application}=await rememberedPublicRequest(t);
  const app=session();
  const rows=await coldHistory(app);
  assert.equal(rows.length,1);
  const row=rows[0];
  assert.equal(row.productId,'wallet');
  assert.equal(row.localReferenceOnly,true);
  assert.equal(row.requestDigest,requestDigest);
  assert.equal(row.applicationOperationId,application.operationId);
  assert.equal(row.createdAt,request.issuedAt);
  assert.equal(row.expiresAt,request.expiresAt);
  assert.equal(row.queryOnly,true);
  for(const name of ['registered','newSession','transactionAuthorized','retryAuthorized','remoteRevocationConfirmed'])
    assert.equal(row[name],false,name);
  for(const name of ['registrationOriginal','requestOriginal','sessionOriginal','nonce','state','deviceId',
     'signed','completionResponseRetained','recordVersion','account'])assert.equal(Object.hasOwn(row,name),false,name);
  const read=await app.manage('reference',requestDigest);
  assert.equal(read.account,account);assert.equal(read.phase,'unknown');assert.equal(read.requestDigest,requestDigest);
  assert.equal(read.applicationOperationId,row.applicationOperationId);assert.equal(read.outcomeUnknown,true);
  assert.equal(read.transactionAuthorized,false);assert.equal(read.retryAuthorized,false);
  await assert.rejects(session().remember(pending),{code:'WALLET_CLIENT_QUERY_ONLY'});
  const later=await coldHistory(session(),[{recordVersion:2,productId:'wallet',requestDigest,pairEntered:false}]);
  assert.equal(later.length,1);assert.equal(later[0].recordVersion,2);
  await session().manage('stop',requestDigest);
  const stopped=await session().manage('reference',requestDigest);
  assert.equal(stopped.phase,'stopped');assert.equal(stopped.remoteRevocationConfirmed,false);
  assert.equal((await coldHistory(session()))[0].requestDigest,requestDigest);
});

test('a local stop while a return waits for its device invalidates the in-flight callback after cold lookup',
  {skip:only.skip||!pinned},async t=>{
  const {session,requestDigest,readBinding,raw}=await rememberedPublicRequest(t);
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  const waiting=session(async()=>{entered.resolve();await resume.promise;return readBinding();});
  const callback=waiting.callback(raw);
  await entered.promise;
  // Simulate the same local veto already committed by the original owner.
  // The delayed callback must see that veto before displaying a match.
  await session().manage('stop',requestDigest);
  resume.resolve();
  const result=await callback;
  assert.equal(result.matched,false);
  assert.equal(result.authorityGranted,false);
  assert.equal(result.outcomeUnknown,true);
  assert.equal((await session().manage('status',requestDigest)).phase,'stopped');
});


import {readdirSync} from 'node:fs';
import {isWalletClientReturn,consumeWalletClientReturn} from '../src/wallet-client-return.mjs';

test('a cold request remains local to the selected ordinary Wallet application and never repairs a broken index',
  {skip:only.skip||!pinned},async t=>{
  const {session,readBinding,requestDigest,dir,pending}=await rememberedPublicRequest(t);
  const foreign={account:'0x'+(account[2]==='b'?'c':'b').repeat(40),assert(){}};
  const other=session(()=>assert.fail('foreign device lookup'),foreign);
  assert.equal((await coldHistory(other,[],foreign)).length,0);
  await assert.rejects(other.manage('reference',requestDigest));
  const changed=session(async()=>({...await readBinding(),deviceId:'wm-'+'00'.repeat(32)}));
  const prior=await coldHistory(changed);
  assert.equal(prior.length,1);assert.equal(prior[0].localReferenceUnavailable,true);
  assert.ok(!JSON.stringify(prior).includes(requestDigest));
  await assert.rejects(changed.manage('reference',requestDigest));
  const root=join(dir,'wallet-device-sessions-v1');
  const originalPath=join(root,'state-'+requestDigest+'.json');
  const original=readFileSync(originalPath);
  const index=join(root,readdirSync(root).find(name=>name.startsWith('return-')));
  const damaged=(requestDigest[0]==='c'?'e':'c').repeat(64);
  writeFileSync(index,damaged);
  const unavailable=await coldHistory(session());
  assert.equal(unavailable.length,1);assert.equal(unavailable[0].localReferenceUnavailable,true);
  assert.ok(!JSON.stringify(unavailable).includes(requestDigest));
  await assert.rejects(session().manage('reference',requestDigest));
  await assert.rejects(session().remember(pending),{code:'WALLET_CLIENT_QUERY_ONLY'});
  assert.equal(readFileSync(index,'utf8'),damaged);
  assert.deepEqual(readFileSync(originalPath),original);
});

test('ordinary Wallet callback and local history both retire across cancellation and encrypted generation changes',
  {skip:only.skip||!pinned},async t=>{
  for(const reason of ['cancel','revision']){
    const {session,requestDigest,readBinding,raw,dir,safe}=await rememberedPublicRequest(t);
    const entered=Promise.withResolvers(),resume=Promise.withResolvers();
    const waiting=session(async()=>{entered.resolve();await resume.promise;return readBinding();});
    const callback=waiting.callback(raw);
    await entered.promise;
    if(reason==='cancel')waiting.cancel();
    else{
      const ledger=walletDeviceLedger(dir,safe);
      const saved=await ledger.load(requestDigest,guard);
      await ledger.transition(saved,'finalizing',null,guard);
    }
    resume.resolve();
    const result=await callback;
    assert.equal(result.matched,false);assert.equal(result.outcomeUnknown,true);
    assert.equal(result.authorityGranted,false);
    const history=await coldHistory(session());
    assert.equal(history.length,1);assert.equal(history[0].requestDigest,requestDigest);
    assert.equal(history[0].phase,'unknown');
    assert.equal((await session().manage('status',requestDigest)).phase,reason==='cancel'?'review':'finalizing');
  }
});

test('Main routes an ordinary cold rejection only to the client consumer without exposing callback data',
  {skip:only.skip||!pinned},async t=>{
  const {session,raw,requestDigest,request}=await rememberedPublicRequest(t);
  const main=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8');
  const begin=main.indexOf('async function handleCallback(rawValue)');
  const end=main.indexOf('  const payInvoice =',begin);
  assert.ok(begin>=0&&end>begin);
  const messages=[],client=session();
  const context={Buffer,consumeWalletClientReturn,isWalletClientReturn,walletClient:client,localAccountQA:false,
    keyAccess:{status:()=>({locked:false,authenticating:false}),run:read=>read()},
    mainWindow:{isDestroyed:()=>false,webContents:{send:(name,message)=>messages.push([name,message])}}};
  const handle=runInNewContext(main.slice(begin,end)+'}\nhandleCallback',context);
  await handle(raw);
  assert.equal(messages.length,1);
  const [channel,result]=messages[0];
  assert.equal(channel,'wallet:authorization-error');
  assert.equal(result.code,'WALLET_CLIENT_REJECTION_REPORTED');
  assert.equal(result.matched,true);assert.equal(result.outcomeUnknown,true);
  for(const k of ['transactionAuthorized','authorityGranted','retryAuthorized','sessionCreated','acceptedForReview','callbackEmitted'])
    assert.equal(result[k],false,k);
  const rawReference=request.callback+'?'+new URLSearchParams({result:'reference',
    reference:'ynxpsr1_'+'P'.repeat(43),nonce:request.nonce,state:request.state});
  await handle(rawReference);
  assert.equal(messages[1][1].code,'WALLET_CLIENT_REFERENCE_UNKNOWN');
  assert.equal(messages[1][1].authorityGranted,false);
  assert.equal(messages[1][1].outcomeUnknown,true);
  assert.equal(messages[1][1].matched,false);
  for(const secret of [request.nonce,request.state,requestDigest,'ynxpsr1_'])assert.ok(!JSON.stringify(messages).includes(secret));
  assert.equal((await session().manage('status',requestDigest)).phase,'review');
  assert.equal((await coldHistory(session()))[0].requestDigest,requestDigest);
});


import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('a fresh Node process can query the retained same request before and after local stop',
  {skip:only.skip||!pinned},async t=>{
  // Fixed public test bytes stand in only for the OS storage wrapper in
  // these isolated processes. No account secret, issuer or device is opened.
  const safe=storage(Buffer.alloc(32,42));
  const {session,dir,readBinding,requestDigest}=await rememberedPublicRequest(t,safe);
  const input=JSON.stringify({dir,account,requestDigest,binding:await readBinding()});
  const program=[
    "import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';",
    "import {readFileSync} from 'node:fs';",
    "import {walletClientSession} from './src/wallet-client-session.mjs';",
    "import assert from 'node:assert/strict';",
    storage.toString(),
    "const {dir,account,binding,requestDigest}=JSON.parse(readFileSync(0,'utf8'));",
    "const uncalled=()=>assert.fail('no new operation');",
    "const api=walletClientSession({profilePath:dir,safe:storage(Buffer.alloc(32,42)),checkInstallation(){},",
    "  vault:{authorization:{current:()=>({account,assert(){}})},readWalletApplicationBinding:async()=>binding},",
    "  store:{readSessionOriginal:uncalled},finalization:{finalizeWalletOriginal:uncalled}});",
    "const {complete,rows}=await api.localReferences(new Set());",
    "assert.ok(complete);assert.equal(rows.length,1);assert.equal(rows[0].requestDigest,requestDigest);",
    "const read=await api.manage('reference',rows[0].requestDigest);",
    "assert.equal(read.applicationOperationId,rows[0].applicationOperationId);",
    "assert.equal(read.outcomeUnknown,true);assert.equal(read.transactionAuthorized,false);",
    "assert.equal(read.remoteRevocationConfirmed,false);assert.equal(read.retryAuthorized,false);",
    "process.stdout.write(read.phase);"
  ].join('\n');
  const query=()=>{
    const result=spawnSync(process.execPath,['--no-addons','--input-type=module','-e',program],{
      cwd:fileURLToPath(new URL('..',import.meta.url)),input,encoding:'utf8',env:{},maxBuffer:16384,timeout:15000
    });
    assert.equal(result.status,0,result.stderr);return result.stdout;
  };
  assert.equal(query(),'unknown');
  await session().manage('stop',requestDigest);
  assert.equal(query(),'stopped');
});

test('reading before a first application creates no account, inbox or session store',only,async t=>{
  const dir=space(t);
  const app=walletClientSession({profilePath:dir,safe:storage(),checkInstallation(){},
    vault:{authorization:{current:()=>guard},readWalletApplicationBinding(){assert.fail('no device read');}}});
  assert.equal((await coldHistory(app)).length,0);
  await assert.rejects(app.manage('reference','b'.repeat(64)));
  assert.equal(existsSync(join(dir,'wallet-device-sessions-v1')),false);
  assert.equal(existsSync(join(dir,'wallet-client-applications-v1')),false);
});

test('an interrupted local history check never projects a previous owner or opens a new review',
  {skip:only.skip||!pinned},async t=>{
  const {session,requestDigest,readBinding}=await rememberedPublicRequest(t);
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  const waiting=session(async()=>{entered.resolve();await resume.promise;return readBinding();});
  const history=coldHistory(waiting);
  await entered.promise;waiting.cancel();resume.resolve();
  const rows=await history;
  assert.equal(rows.length,1);
  assert.equal(rows[0].localReferenceUnavailable,true);
  assert.ok(!JSON.stringify(rows).includes(requestDigest));
  assert.equal((await coldHistory(session()))[0].requestDigest,requestDigest);
});


import {renameSync} from 'node:fs';
test('losing a previously read application directory never resets it to an empty first run',
  {skip:only.skip||!pinned},async t=>{
  const {session,dir,pending,requestDigest}=await rememberedPublicRequest(t);
  assert.equal((await coldHistory(session()))[0].requestDigest,requestDigest);
  const root=join(dir,'wallet-device-sessions-v1');
  renameSync(root,join(dir,'retained-public-history'));
  const rows=await coldHistory(session());
  assert.equal(rows.length,1);
  assert.equal(rows[0].localReferenceUnavailable,true);
  await assert.rejects(session().manage('reference',requestDigest));
  await assert.rejects(session().remember(pending));
  assert.equal(existsSync(root),false);
});
