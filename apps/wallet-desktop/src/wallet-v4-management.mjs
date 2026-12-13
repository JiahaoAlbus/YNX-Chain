// Private Main / issuer DATA. No transport, consent, session creation, signing
// capability or local stop semantics. Never pass these originals to renderer.
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {types} from 'node:util';
import {canonicalJSON,evmAddressFromYNX,parseProductSession,parseProductSessionRequest,
  productPlatformBinding,productSessionRequestDigest} from '@ynx-chain/wallet-auth';
import {inspectProductSessionDeviceRegistrationOriginalV4Data,
  inspectProductSessionHTTPProofForDeviceRecordV4Data} from '@ynx-chain/wallet-auth/product-session-device-registration-v4';
import {encodeProductSessionHTTPProofV4Message,parseProductSessionHTTPProofV4Unsigned}
  from '@ynx-chain/wallet-auth/product-session-proof-v4';

const networkId='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const path='/v4/product-sessions/revoke';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const dataOnly=Object.freeze({dataOnly:true,authorized:false,managementApproved:false,
  retryAuthorized:false,transactionAuthorized:false,newSession:false,globalRevocation:false});
const fail=code=>{throw Object.assign(Error(code),{code});};
const check=value=>{if(!value)fail('WALLET_V4_MANAGEMENT_TARGET');};
const scope=['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback'];
const snapshotKeys=['requestOriginal','registrationOriginal','sessionOriginal','operationId'];
function installed(){
  const bytes=readFileSync(new URL('../product-session-registry.json',import.meta.resolve('@ynx-chain/wallet-auth')));
  if(sha(bytes)!=='5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6')
    fail('WALLET_V4_REGISTRY_NOT_SUPPLIED');
  const registry=JSON.parse(bytes);
  if(sha(canonicalJSON(registry))!=='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68')
    fail('WALLET_V4_REGISTRY_NOT_SUPPLIED');
  return registry;
}
function clock(at){
  if(!Number.isSafeInteger(at)||at<0||at>8640000000000000)fail('WALLET_V4_MANAGEMENT_CLOCK');
  return new Date(at);
}
function target(input,at){
  const now=clock(at);
  const registry=installed(),binding=productPlatformBinding(registry,'wallet','macos');
  check(input&&!types.isProxy(input)&&Object.getPrototypeOf(input)===Object.prototype&&
    Reflect.ownKeys(input).length===snapshotKeys.length&&snapshotKeys.every(k=>
      typeof Object.getOwnPropertyDescriptor(input,k)?.value==='string'&&Buffer.byteLength(input[k])<=16384));
  const {operationId,requestOriginal,registrationOriginal,sessionOriginal}=input;
  check(/^[a-f0-9]{64}$/.test(operationId));
  const request=parseProductSessionRequest(registry,JSON.parse(requestOriginal),now);
  const session=parseProductSession(JSON.parse(sessionOriginal));
  const {record,registrationDigest}=inspectProductSessionDeviceRegistrationOriginalV4Data(Buffer.from(registrationOriginal));
  const requestDigest=productSessionRequestDigest(registry,request,now);
  const {sessionBinding,account}=session;
  const issued=Date.parse(session.issuedAt);
  const deadline=Math.min(...[request,session,record].map(item=>Date.parse(item.expiresAt)));
  check(request.version==='4'&&session.version==='4'&&requestOriginal===canonicalJSON(request)&&
    sessionOriginal===canonicalJSON(session)&&record.networkId===networkId&&record.revokedAt===null&&
    session.accountAuthorization.networkId===networkId&&session.accountAuthorization.canonicalOwner===record.canonicalOwner&&
    evmAddressFromYNX(account)===record.canonicalOwner&&session.chainId===binding.chainId&&
    scope.every(k=>session[k]===binding[k]&&request[k]===binding[k]&&record[k]===binding[k])&&
    [request,session].every(item=>canonicalJSON(item.scopes)==='["account:read"]'&&
      item.deviceRegistrationDigest===registrationDigest&&item.deviceRegistrationId===record.registrationId&&
      item.deviceRegistrationRevision===record.revision&&item.deviceId===record.deviceId)&&
    request.nonce===session.nonce&&request.state===session.state&&session.requestDigest===requestDigest&&
    record.registeredAt<=request.issuedAt&&request.issuedAt<=session.issuedAt&&issued<=at&&deadline>at);
  const body=canonicalJSON({operationId,request,registrationOriginal,account,sessionBinding});
  check(Buffer.byteLength(body)<=32768);
  const recover=canonicalJSON({operationId,request,registrationOriginal,account});
  const result=canonicalJSON({registrationId:record.registrationId,sessionBinding,revoked:true});
  return {session,record,requestDigest,operationId,sessionBinding,body,recover,result,issued,deadline,registrationDigest};
}

// Strict target formatting only. The operation locator must come from the
// original durable action. Never generate a second one to recover a response.
export function walletManagementTargetDATA(input,at){
  const t=target(input,at);
  return Object.freeze({...dataOnly,operationId:t.operationId,sessionBinding:t.sessionBinding,
    requestDigest:t.requestDigest,registrationDigest:t.registrationDigest,deadlineMs:t.deadline,
    revokeOriginal:t.body,recoverOriginal:t.recover});
}

// Produce only the canonical E5 input for independent review. The existing
// native read lease cannot consume this POST and must remain GET-only.
export function walletManagementHTTPInputDATA(input,at){
  const t=target(input,at),s=t.session;
  const unsigned=parseProductSessionHTTPProofV4Unsigned({version:'4',sessionBinding:t.sessionBinding,
    ...Object.fromEntries(['productId','clientId','applicationId','bundleId','packageId','origin','callback',
      'account','deviceId','deviceRegistrationId','deviceRegistrationRevision','deviceRegistrationDigest'].map(k=>[k,s[k]])),
    canonicalOwner:t.record.canonicalOwner,method:'POST',path,bodyDigest:sha(t.body),
    nonce:randomBytes(32).toString('base64url'),issuedAt:clock(at).toISOString(),
    expiresAt:clock(Math.min(t.deadline,at+30000)).toISOString()});
  const message=encodeProductSessionHTTPProofV4Message(unsigned,networkId);
  return Object.freeze({...dataOnly,operationId:t.operationId,body:t.body,unsignedOriginal:canonicalJSON(unsigned),
    messageSHA256:sha(message),managementStatus:'WALLET_V4_MANAGEMENT_PROOF_NOT_SUPPLIED'});
}

// Bind a separately supplied HTTP proof to the exact previously constructed
// message. Even a valid device signature is only proof of HTTP origin.
export function inspectWalletManagementHTTPProofDATA(input,packet,proofHeader,at){
  const t=target(input,at);
  check(packet?.operationId===t.operationId&&packet.body===t.body&&typeof packet.unsignedOriginal==='string'&&
    Buffer.byteLength(packet.unsignedOriginal)<=16384);
  const unsigned=parseProductSessionHTTPProofV4Unsigned(JSON.parse(packet.unsignedOriginal));
  check(canonicalJSON(unsigned)===packet.unsignedOriginal&&unsigned.method==='POST'&&unsigned.path===path&&
    unsigned.bodyDigest===sha(t.body)&&unsigned.sessionBinding===t.sessionBinding&&unsigned.account===t.session.account&&
    unsigned.canonicalOwner===t.record.canonicalOwner&&unsigned.deviceRegistrationDigest===t.registrationDigest&&
    Date.parse(unsigned.issuedAt)>=t.issued&&Date.parse(unsigned.issuedAt)<=at&&
    Date.parse(unsigned.expiresAt)<=t.deadline&&Date.parse(unsigned.expiresAt)>at&&
    packet.messageSHA256===sha(encodeProductSessionHTTPProofV4Message(unsigned,networkId)));
  const view=inspectProductSessionHTTPProofForDeviceRecordV4Data(proofHeader,Buffer.from(input.registrationOriginal),
    {networkId,unsigned,at:clock(at).toISOString()});
  check(view.signatureVerified===true);
  return Object.freeze({...dataOnly,operationId:t.operationId,httpSignatureVerified:true});
}

// Pure data inspection. Never let the device decide its own revocation status
// from a stored response. Only the service may obtain an original from Auth.
export function inspectWalletManagementRecoveryDATA(input,response,at){
  const t=target(input,at);
  check(response?.recoverOnly===true&&response.newSession===false&&
    response.sourceAdmission===false&&response.nativeAdmission===false);
  const record=response.record;
  const data={...dataOnly,operationId:t.operationId,sessionBinding:t.sessionBinding};
  if(record===null)return Object.freeze({...data,outcomeUnknown:true,observation:'missing'});
  check(record?.input===t.body);
  if(record.phase==='UNKNOWN'&&record.original===null)
    return Object.freeze({...data,outcomeUnknown:true,observation:'entered'});
  check(record.phase==='COMMITTED'&&record.original===t.result);
  return Object.freeze({...data,outcomeUnknown:false,observation:'matching-committed-record'});
}

// Main-only staging. Keep the same immutable session selection over all reads.
// No network or SDK signing call and no persistent state changes.
export async function prepareWalletRevocationDATA({store,storage,account,requestDigest,assertCurrent,signal,operationId}){
  const context=()=>{
    if(!(signal instanceof AbortSignal)||signal.aborted||typeof assertCurrent!=='function')
      fail('WALLET_V4_CONTEXT_REQUIRED');
    const c=assertCurrent();
    if(types.isPromise(c))Promise.prototype.catch.call(c,()=>{});
    if(c!==undefined)fail('WALLET_V4_CONTEXT_CHANGED');
  };
  context();
  const {inspectWalletClientOriginalDATA, walletV4StorageKey}=await import('./wallet-v4-current.mjs');
  context();
  const read=store?.readSessionOriginal,get=storage?.get,revoked=storage?.revocationRequested;
  const level=storage?.securityLevel;
  check(['os-protected','hardware-backed'].includes(level)&&typeof read==='function'&&
    typeof get==='function'&&typeof revoked==='function');
  let floor=Date.now();
  const live=()=>{
    context();
    const now=Date.now();
    if(now<floor||storage.securityLevel!==level||storage.get!==get||storage.revocationRequested!==revoked||
        store.readSessionOriginal!==read||revoked.call(storage)!==false)fail('WALLET_V4_CONTEXT_CHANGED');
    floor=now;
  };
  live();
  const initial=await inspectWalletClientOriginalDATA(store,account,requestDigest,live);
  live();
  check(!initial.outcomeUnknown&&initial.requestDigest===requestDigest);
  const row=await read.call(store,account,requestDigest,live);
  live();
  const snapshot=canonicalJSON(row);
  const input=Object.freeze({operationId,requestOriginal:canonicalJSON(row.request),
    registrationOriginal:row.registrationOriginal,sessionOriginal:row.completionSubmission.responseOriginal});
  const expected=walletManagementTargetDATA(input,floor);
  check(expected.requestDigest===requestDigest&&expected.sessionBinding===initial.sessionBinding&&
    expected.registrationDigest===initial.registrationDigest);
  for(const key of [walletV4StorageKey+':revoke',walletV4StorageKey,walletV4StorageKey+':revoke']){
    live();
    const value=await get.call(storage,key);
    live();
    check(value===(key===walletV4StorageKey?input.sessionOriginal:null));
  }
  const latest=await read.call(store,account,requestDigest,live);
  live();
  check(canonicalJSON(latest)===snapshot);
  const packet=walletManagementHTTPInputDATA(input,floor);
  live();
  if(floor>=Date.parse(JSON.parse(packet.unsignedOriginal).expiresAt))fail('WALLET_V4_EXPIRED');
  return Object.freeze({...dataOnly,input,packet});
}

// A local review note can never be consumed as a release, user signature,
// device proof or permission to retry. The renderer selects one history row.
// Original session bytes and proof material stay inside Main.
export function createWalletV4Management({vault,store,profilePath,safe,checkInstallation,confirmReview}){
  const reviews=new Map(),busy=new Set();
  let epoch=0;
  function cancel(){++epoch;reviews.clear();}
  async function manage(action,key){
    if(arguments.length!==2||!['revocation-history','revocation-review','revocation-save'].includes(action)||
      typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))fail('WALLET_CLIENT_BAD_ACTION');
    if(busy.has(key))fail('WALLET_CLIENT_BUSY');
    const before=epoch,guard=vault.authorization.current(),account=guard.account;
    const generation=vault.authorization.status().revision;
    const ticket=reviews.get(key);
    reviews.delete(key);
    const start=Date.now(),mono=performance.now();
    let floor=start;
    function live(){
      guard.assert();
      const state=vault.authorization.status();
      if(before!==epoch||account!==guard.account||checkInstallation()!==undefined||
         !Number.isSafeInteger(generation)||state.revision!==generation||state.account!==account||state.locked||state.authenticating||
         safe.isEncryptionAvailable()!==true)fail('WALLET_V4_CONTEXT_CHANGED');
      const n=Date.now(),elapsed=performance.now()-mono;
      if(n<floor||elapsed<0)fail('WALLET_V4_MANAGEMENT_CLOCK');
      floor=n;
      guard.assert();
      return Math.max(n,Math.ceil(start+elapsed));
    }
    busy.add(key);
    try{
      live();
      const [{join},{walletDeviceLedger},{walletApplication},{originalJournal,readWalletJournalRecord},
        {inspectWalletClientOriginalDATA}]=await Promise.all([
        import('node:path'),import('./wallet-client-session.mjs'),import('./wallet-client-application.mjs'),
        import('./wallet-client-ledger.mjs'),import('./wallet-v4-current.mjs')]);
      const ledger=walletDeviceLedger(profilePath,safe),dir=join(profilePath,'wallet-device-sessions-v1');
      const read=()=>{live();return readWalletJournalRecord(dir,'revoke-intent',key);};
      const first=read();
      const saved=await ledger.load(key,guard);live();
      if(!saved||!['bound','stopped'].includes(saved.row.phase)||!saved.row.sessionOriginal)
        fail('WALLET_V4_MANAGEMENT_NOT_BOUND');
      const {row}=saved;
      const {sessionOriginal,requestOriginal,registrationOriginal}=row;
      const op=sha(canonicalJSON(['YNX-WALLET-SESSION-REVOCATION-INTENT/v1',networkId,account,
        key,row.application,sha(registrationOriginal),sha(sessionOriginal)]));
      const input=Object.freeze({operationId:op,sessionOriginal,requestOriginal,registrationOriginal});
      // Parse at issuance solely to reconstruct an expired history entry.
      // All new reviews and writes require a live window below.
      const issued=Date.parse(JSON.parse(sessionOriginal).issuedAt);
      const bound=target(input,issued);
      check(bound.requestDigest===key&&bound.record.canonicalOwner===account&&
        /^wm-[a-f0-9]{64}$/.test(bound.record.deviceId)&&issued<=floor);
      const {deviceId}=bound.record;
      const readOriginal=async()=>{
        const held=await inspectWalletClientOriginalDATA(store,account,key,()=>{live();});
        live();
        check(held.registrationDigest===bound.registrationDigest&&held.sessionBinding===bound.sessionBinding&&
          held.requestDigest===key&&held.operationId!==op&&held.completionOperationId!==op);
        const latest=await ledger.load(key,guard);live();
        check(latest&&latest.digest===saved.digest&&latest.row.phase===row.phase&&
          canonicalJSON(latest.row)===canonicalJSON(row));
        return held;
      };
      const original=await readOriginal();
      const note=at=>canonicalJSON({version:'YNX-WALLET-LOCAL-REVOCATION-NOTE/v1',
        operationId:op,requestDigest:key,bodyDigest:sha(bound.body),savedAt:at});
      const retained=encoded=>{
        check(typeof encoded==='string'&&/^[a-zA-Z0-9_-]{1,16384}$/.test(encoded));
        const bytes=Buffer.from(encoded,'base64url');check(bytes.toString('base64url')===encoded);
        const text=safe.decryptString(bytes),{savedAt}=JSON.parse(text);
        check(Number.isSafeInteger(savedAt)&&issued<=savedAt&&savedAt<bound.deadline&&
          savedAt<=live()&&text===note(savedAt));
        return savedAt;
      };
      const expiresAt=clock(bound.deadline).toISOString();
      const summary=Object.freeze({account,address:bound.session.account,deviceId,operationId:op,requestDigest:key,expiresAt});
      const view=(phase,savedAt=null)=>Object.freeze({...dataOnly,...summary,phase,
        savedAt:savedAt===null?null:clock(savedAt).toISOString(),expired:live()>=bound.deadline,
        localStopped:row.phase==='stopped',originalUnresolved:original.outcomeUnknown,
        remoteRevocationConfirmed:false,outcomeUnknown:true,remoteLookupAvailable:false,
        managementStatus:'WALLET_V4_MANAGEMENT_PROOF_NOT_SUPPLIED'});
      check(read()===first);
      if(first!==null)return view('retained',retained(first));
      if(action==='revocation-history')return view('no-record');
      if(original.outcomeUnknown||row.phase!=='bound'||live()>=bound.deadline)return view('unavailable');

      // Check the original installation and delivery receipt before and after
      // the native dialog. No information from that dialog is a remote grant.
      const eligible=async()=>{
        live();
        const {deviceId:selected,publicBinding}=await vault.readWalletApplicationBinding(networkId,'installed-application');
        live();
        const app=walletApplication(publicBinding,selected,'installed-application');
        check(app.operationId===row.application&&selected===deviceId&&app.body.identity.canonicalOwner===account);
        const inbox=join(profilePath,'wallet-client-applications-v1');
        check(readWalletJournalRecord(inbox,'request',app.operationId)===app.original&&
          readWalletJournalRecord(inbox,'receipt',app.operationId)===canonicalJSON({
            version:1,operationId:app.operationId,digest:app.digest,received:true}));
        const again=await readOriginal();
        check(canonicalJSON(again)===canonicalJSON(original)&&read()===null&&!ledger.isStopped(key));
        target(input,live());
      };
      await eligible();
      if(action==='revocation-review'){
        if(typeof confirmReview!=='function')return view('unavailable');
        if(reviews.size>=16)reviews.delete(reviews.keys().next().value);
        // An IPC lease ends with the call. Keep only public data and re-bind
        // the next invocation to the same unlock generation and original.
        reviews.set(key,{op,generation,revision:saved.digest,start,mono,floor});
        return view('review');
      }
      if(typeof confirmReview!=='function'||ticket?.op!==op||ticket.generation!==generation||ticket.revision!==saved.digest)
        fail('WALLET_V4_MANAGEMENT_REVIEW_REQUIRED');
      function fresh(){
        const at=live(),elapsed=performance.now()-ticket.mono;
        if(at<ticket.floor||elapsed<0||Math.max(at,ticket.start+elapsed)>=Math.min(ticket.start+30000,bound.deadline))
          fail('WALLET_V4_EXPIRED');
      }
      fresh();
      const confirmed=await confirmReview(summary);
      live();fresh();
      if(confirmed!==true)return view('declined');
      await eligible();fresh();
      const at=Date.now();
      const encrypted=safe.encryptString(note(at));
      check(Buffer.isBuffer(encrypted)&&encrypted.length>0&&encrypted.length<=12288);
      const encoded=encrypted.toString('base64url');
      check(retained(encoded)===at&&read()===null&&!ledger.isStopped(key));
      fresh();
      check(originalJournal(dir).claim('revoke-intent',key,encoded));
      // A failed read-back preserves the claim. History is the only next step.
      await readOriginal();
      check(read()===encoded);
      return view('retained',retained(encoded));
    }finally{busy.delete(key);}
  }
  return Object.freeze({manage,cancel});
}
