// Offline public syntax only. Use the actual ledger and SDK validators. No
// valid device signatures, identity, transport, or system approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,cpSync,rmSync,mkdirSync,symlinkSync,realpathSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {mountWalletV4Management} from '../src/wallet-v4-management-ui.mjs';
const sdk=process.env.YNX_WALLET_MANAGEMENT_SDK;
const sha=v=>createHash('sha256').update(v).digest('hex');
const iso=t=>new Date(t).toISOString();
const net='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const publicOnly=JSON.parse(readFileSync(new URL('./fixtures/pq-account-initial-public.json',import.meta.url))).expected;
const account=publicOnly.owner;
const deviceId='wm-'+'42'.repeat(32);
const safe={isEncryptionAvailable:()=>true,
  encryptString:v=>Buffer.from('public-test '+v),
  decryptString:v=>{assert.ok(v.toString().startsWith('public-test '));return v.toString().slice(12);}};

async function setup(t){
  const base=mkdtempSync(join(realpathSync(tmpdir()),'wallet-management-test-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const staged=join(base,'node_modules/@ynx-chain');
  mkdirSync(staged,{recursive:true});symlinkSync(realpathSync(sdk),join(staged,'wallet-auth'),'dir');
  cpSync(new URL('../src/',import.meta.url),join(base,'src'),{recursive:true});
  const load=rel=>import(pathToFileURL(join(base,'src',rel)));
  const auth=rel=>import(pathToFileURL(join(realpathSync(sdk),'src',rel)));
  const {walletApplication,installedClientRegistry}=await load('wallet-client-application.mjs');
  const {walletDeviceLedger}=await load('wallet-client-session.mjs');
  const {originalJournal}=await load('wallet-client-ledger.mjs');
  const {DesktopKeyLifecycle}=await load('key-lifecycle.mjs');
  const {createWalletV4Management}=await load('wallet-v4-management.mjs');
  const {PQ_PROTOCOL_VERSION,PQ_SUITE}=await auth('pq-wallet-contract.js');
  const {canonicalJSON:raw,createProductSessionRequest,productSessionRequestDigest,
    deriveProductSessionV4TargetData,productSessionApprovalDigest}=await auth('index.js');
  const {inspectProductSessionDeviceRegistrationOriginalV4Data:registration}=await auth('product-session-device-registration-v4.js');
  const publicBinding={protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,chainId:net,owner:account,
    pkA:Buffer.from(publicOnly.pkA,'hex').toString('base64url'),pkB:Buffer.from(publicOnly.pkB,'hex').toString('base64url')};
  const app=walletApplication(publicBinding,deviceId,'installed-application');
  const {account:address,...identity}=app.body.identity;
  const reg=installedClientRegistry();
  return async function session(age=0){
    const profilePath=mkdtempSync(join(base,'profile-')),at=Date.now()-2000-age;
    const registrationOriginal=raw({...identity,version:'4',registrationId:'11111111-1111-4111-8111-111111111111',
      generation:'1',revision:'1',pkA:'33'.repeat(2592),pkB:'44'.repeat(64),registeredAt:iso(at-1000),
      expiresAt:iso(at+600000),revokedAt:null});
    const {record,registrationDigest}=registration(Buffer.from(registrationOriginal));
    const request=createProductSessionRequest(reg,{productId:'wallet',platform:'macos',deviceId,
      deviceAlgorithm:PQ_SUITE,deviceRegistrationId:record.registrationId,deviceRegistrationRevision:'1',
      deviceRegistrationDigest:registrationDigest,nonce:'N'.repeat(32),state:'S'.repeat(32),purpose:'Public offline format only',
      scopes:['account:read']},new Date(at));
    const {purpose,issuedAt,expiresAt,...terms}=request;
    const requestDigest=productSessionRequestDigest(reg,request,new Date(at));
    const shared={...terms,account:address,requestDigest,accountAuthorization:{policyVersion:'YNX-ACCOUNT-POLICY/v1',
      algorithmVersion:'YNX-BATCH/v0.1',networkId:net,canonicalOwner:account,revision:'1',registeredAt:'0',
      activeFrom:'1',pkA:publicOnly.pkA,pkB:publicOnly.pkB}};
    const approval={...shared,result:'approved',issuedAt,expiresAt,walletProof:'PUBLIC'};
    const approvalDigest=productSessionApprovalDigest(approval);
    const challenge={...shared,challenge:'c'.repeat(32),approvalDigest,issuedAt:iso(at+500),
      expiresAt:iso(at+20000),sessionExpiresAt:iso(at+60000)};
    const sessionOriginal=raw(deriveProductSessionV4TargetData(reg,request,approval,challenge).session);
    const common={cleanupComplete:true,storageCause:null,firstCause:null,cleanupCause:null};
    const body={request,registrationOriginal,approval};
    const row={...common,version:3,account,requestId:'PUBLIC',requestDigest,request,createdAt:issuedAt,
      registrationOriginal,approval:{version:'4',original:raw(approval)},deliveryAttempted:false,operationId:'PAIR',
      pairSubmission:{operationId:'PAIR',requestDigest,entered:true,
        originalBody:raw({...body,operationId:'PAIR',registrationMember:'AQ'}),
        responseOriginal:raw({registrationOriginal,challenge})},
      completionSubmission:{...common,operationId:'COMPLETE',requestDigest,approvalDigest,challengeOriginal:raw(challenge),
        entered:true,memberOriginal:null,responseOriginal:sessionOriginal,
        originalBody:raw({...body,operationId:'COMPLETE',completion:{challenge,deviceMember:'Ag'}})}};
    const inbox=originalJournal(join(profilePath,'wallet-client-applications-v1'));
    inbox.claim('request',app.operationId,app.original);
    inbox.claim('receipt',app.operationId,raw({version:1,operationId:app.operationId,digest:app.digest,received:true}));
    const ledger=walletDeviceLedger(profilePath,safe);
    const guard={assert(){},account};
    await ledger.remember({version:1,phase:'review',requestDigest,account,networkId:net,application:app.operationId,
      requestOriginal:raw(request),registrationOriginal,sessionOriginal:null},guard);
    const first=await ledger.load(requestDigest,guard);
    const reserved=await ledger.transition(first,'finalizing',sessionOriginal,guard);
    const bound=await ledger.transition(reserved,'bound',sessionOriginal,guard);
    const note=join(profilePath,'wallet-device-sessions-v1','revoke-intent-'+requestDigest+'.json');
    // The synthetic guard provides local UI context only. Its active lease
    // actually expires after each IPC. No real user credential is requested.
    const security=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>({account})}});
    security.setFocused(true);await security.unlock();
    const vault={authorization:security,readWalletApplicationBinding:async()=>({publicBinding,deviceId})};
    const store={readSessionOriginal:async(a,d,guard)=>{guard();assert.equal(a,account);assert.equal(d,requestDigest);return row;}};
    const create=confirmReview=>createWalletV4Management({vault,safe,store,profilePath,checkInstallation(){},confirmReview});
    const call=(m,verb)=>security.run(()=>m.manage('revocation-'+verb,requestDigest));
    return {call,create,note,security,row,vault,requestDigest,stop:()=>ledger.transition(bound,'stopped',null,guard)};
  };
}

test('isolated ordinary macOS management intent, two independent IPC leases, same original only',
  {skip:!sdk||process.platform==='win32'},async t=>{
  const session=await setup(t);
  const {call,create,note,security,row,stop}=await session();
  let reviews=0;
  const management=create(async summary=>{reviews++;assert.equal(summary.deviceId,deviceId);return true;});
  await assert.rejects(call(management,'save'),{code:'WALLET_V4_MANAGEMENT_REVIEW_REQUIRED'});
  const view=await call(management,'review');
  assert.equal(view.phase,'review');assert.equal(view.remoteRevocationConfirmed,false);
  assert.equal(existsSync(note),false);
  const saved=await call(management,'save');
  assert.equal(saved.phase,'retained');assert.equal(saved.operationId,view.operationId);
  assert.equal(saved.managementApproved,false);assert.equal(saved.outcomeUnknown,true);
  const bytes=readFileSync(note);
  const reopened=create(()=>assert.fail('no new save'));
  assert.deepEqual(await call(reopened,'history'),saved);
  assert.deepEqual(await call(reopened,'save'),saved);
  await stop();
  assert.equal((await call(reopened,'history')).localStopped,true);
  assert.equal(reviews,1);
  row.completionSubmission.responseOriginal+=' ';
  await assert.rejects(call(reopened,'history'));
  assert.deepEqual(readFileSync(note),bytes);
  row.completionSubmission.responseOriginal=row.completionSubmission.responseOriginal.trim();
  writeFileSync(note,'corrupt-test-record');
  await assert.rejects(call(reopened,'history'));await assert.rejects(call(reopened,'review'));
  assert.equal(readFileSync(note,'utf8'),'corrupt-test-record');
  security.lock();
  for(const fault of ['decline','lock','stop','cancel','different','expired']){
    const f=await session(fault==='expired'?600000:0);
    let prompts=0;
    const m=f.create(async()=>{
      prompts++;
      if(fault==='stop')await f.stop();
      if(fault==='cancel')m.cancel();
      if(fault==='lock')f.security.lock();
      if(fault==='different')f.vault.readWalletApplicationBinding=async()=>({deviceId:'wm-'+'11'.repeat(32)});
      return fault!=='decline';
    });
    const review=await f.call(m,'review');
    if(fault==='expired'){
      assert.equal(review.phase,'unavailable');assert.equal(review.expired,true);assert.equal(prompts,0);
    }else if(fault==='decline'){
      assert.equal((await f.call(m,'save')).phase,'declined');
      await assert.rejects(f.call(m,'save'));
    }else await assert.rejects(f.call(m,'save'));
    assert.equal(existsSync(f.note),false);f.security.lock();
  }
});

class Element {
  children=[];listeners={};style={};
  constructor(tag){this.tag=tag;}
  addEventListener(type,fn){this.listeners[type]=fn;}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(){this.children=[];}
  setAttribute(name,value){this[name]=value;}
  get text(){return [this.textContent,...this.children.map(c=>c.text)].join(' ');}
}
function ui(api,here=()=>true){
  const item=new Element('article');
  const row={requestDigest:sha('original'),productId:'wallet',recordVersion:3,completionResponseRetained:true};
  const root={documentElement:{lang:'zh-CN'},createElement:tag=>new Element(tag)};
  mountWalletV4Management({root,api,item,row,selected:{account},here,isBusy:()=>false});
  const panel=item.children[0];panel.open=true;
  const area=panel.children[1];
  const control=label=>area.children.find(n=>n.tag==='button'&&n.textContent.includes(label));
  return {panel,area,control};
}
test('history UI exposes only local note actions, hides late, wrong or elevated results',async()=>{
  const action=[];
  const answer={account,requestDigest:sha('original'),operationId:sha('op'),address:'ynx1'+'q'.repeat(38),
    deviceId,managementStatus:'WALLET_V4_MANAGEMENT_PROOF_NOT_SUPPLIED',outcomeUnknown:true,
    authorized:false,remoteRevocationConfirmed:false,remoteLookupAvailable:false,globalRevocation:false,
    transactionAuthorized:false,managementApproved:false,retryAuthorized:false,newSession:false,
    expired:false,localStopped:false,originalUnresolved:false,expiresAt:iso(Date.now()+60000),savedAt:null};
  const {control,area}=ui({async manageOriginalSession(verb,key){
    action.push(verb);assert.equal(key,answer.requestDigest);
    return {ok:true,value:{...answer,...(verb==='revocation-review'?{phase:'review'}:{phase:'retained',savedAt:iso(Date.now())})}};
  }});
  assert.equal(action.length,0);
  const review=control('查看撤销对象');
  await review.listeners.click();
  assert.match(area.text,/不会停用/);
  await review.listeners.click();
  await control('仅保存本机').listeners.click();
  assert.match(area.text,/本机已保存/);assert.equal(control('仅保存本机'),undefined);
  await control('查询本机').listeners.click();
  assert.deepEqual(action,['revocation-review','revocation-save','revocation-history']);
  for(const change of [{remoteRevocationConfirmed:true},{managementApproved:true},{transactionAuthorized:true},
    {requestDigest:sha('other')},{account:'another'},{phase:'revoked'},{localStopped:true},{expired:true}]){
    const guard=ui({manageOriginalSession:async()=>({ok:true,value:{...answer,phase:'review',...change}})});
    await guard.control('查看撤销对象').listeners.click();
    assert.equal(guard.control('仅保存本机'),undefined);assert.match(guard.area.text,/无法核实/);
  }
  let current=true;
  const stale=ui({manageOriginalSession:async()=>{current=false;return {ok:true,value:{...answer,phase:'review'}};}},()=>current);
  await stale.control('查看撤销对象').listeners.click();assert.equal(stale.control('仅保存本机'),undefined);
  assert.equal(stale.area.text.includes(answer.address),false);
});
