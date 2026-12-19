// Main process only. Never accept a renderer-chosen URL, device, credential,
// registration, session, proof, or replacement gateway. No callback is proof.
import {createHash, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {request} from 'node:https';
import {types} from 'node:util';
import {canonicalJSON, deriveProductSessionV4TargetData, productPlatformBinding} from '@ynx-chain/wallet-auth';
import {acquireOriginalProductSessionDeviceV4ReadLeaseStage} from '@ynx-chain/wallet-auth/original-product-device-v4-source-stage';
import {openExistingProductSessionV4Read} from '@ynx-chain/wallet-auth/product-session-device-v4';
import {decodeProductSessionProofHeaderV4, PRODUCT_SESSION_PROOF_HEADER_V4} from '@ynx-chain/wallet-auth/product-session-proof-v4';
import {inspectProductSessionDeviceRegistrationOriginalV4Data,
  inspectProductSessionHTTPProofForDeviceRecordV4Data} from '@ynx-chain/wallet-auth/product-session-device-registration-v4';
import {parseSessionOriginal, readSessionCompletionOriginalDATA} from './wallet-session-original.mjs';
import {PRODUCT_SESSION_REGISTRY as registry} from './wallet-auth-contract.mjs';

// This is the existing RecoverableProductSessionClient namespace even for V4.
export const walletV4StorageKey='ynx.product-session.v2:wallet:macos:com.ynxweb4.wallet.macos';
import {deviceNonce,inspectPublishedTransferDATA} from './wallet-pq-transfer-device-proof.mjs';

const revokeKey=walletV4StorageKey+':revoke';
const networkId='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const path='/v4/product-sessions/current';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const noGrant=Object.freeze({dataOnly:true,authorized:false,transactionAuthorized:false,newSession:false,retryAuthorized:false});
const error=code=>Object.assign(Error(code),{code});
const fail=code=>{throw error(code);};
function sync(value){
  if(types.isPromise(value))Promise.prototype.catch.call(value,()=>{});
  return value;
}
function checked(assertCurrent){
  if(typeof assertCurrent!=='function')fail('WALLET_V4_CONTEXT_REQUIRED');
  return ()=>{
    try{if(sync(assertCurrent())===undefined)return;}catch{}
    fail('WALLET_V4_CONTEXT_CHANGED');
  };
}
function installed(){
  const file=readFileSync(new URL('../product-session-registry.json',import.meta.resolve('@ynx-chain/wallet-auth')));
  if(sha(file)!=='5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6'||
     sha(canonicalJSON(registry))!=='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68')
    fail('WALLET_V4_REGISTRY_NOT_SUPPLIED');
  return productPlatformBinding(registry,'wallet','macos');
}
async function original(store,account,requestDigest,guard,expectedOriginal){
  guard();
  if(typeof account!=='string'||!/^0x[0-9a-f]{40}$/.test(account)||
     typeof requestDigest!=='string'||!(/^[a-f0-9]{64}$/).test(requestDigest)||
     typeof store?.readSessionOriginal!=='function')fail('WALLET_V4_ORIGINAL_REQUIRED');
  const binding=installed();
  const value=await store.readSessionOriginal(account,requestDigest,guard);
  guard();
  if(!value)fail('WALLET_V4_ORIGINAL_MISSING');
  // Keep a wallet selection on one immutable original through every read.
  // Historical callers can inspect a row without making a live selection.
  if(expectedOriginal!==undefined&&canonicalJSON(value)!==expectedOriginal)fail('WALLET_V4_ORIGINAL_CHANGED');
  const row=parseSessionOriginal(value),c=row.completionSubmission;
  // V3 denotes the desktop journal schema. The protocol MUST be V4.
  if(row.version!==3||row.request.version!=='4'||row.account!==account||row.requestDigest!==requestDigest||
     !c?.entered||!c.originalBody||!c.responseOriginal)fail('WALLET_V4_ORIGINAL_UNRESOLVED');
  const pair=readSessionCompletionOriginalDATA(row);
  const {record,registrationDigest}=inspectProductSessionDeviceRegistrationOriginalV4Data(Buffer.from(row.registrationOriginal));
  const {session}=deriveProductSessionV4TargetData(registry,row.request,
    JSON.parse(pair.approvalOriginal),JSON.parse(pair.challengeOriginal));
  const fields=['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback'];
  if(canonicalJSON(session)!==c.responseOriginal||session.version!=='4'||session.requestDigest!==requestDigest||
      fields.some(k=>session[k]!==binding[k]||record[k]!==binding[k])||session.chainId!==binding.chainId||
      canonicalJSON(session.scopes)!=='["account:read"]'||session.accountAuthorization.networkId!==networkId||
      session.accountAuthorization.canonicalOwner!==account||record.canonicalOwner!==account||
      pair.identityBinding.account!==session.account||record.networkId!==networkId||
      record.registeredAt>row.request.issuedAt||session.deviceRegistrationDigest!==registrationDigest)
    fail('WALLET_V4_ORIGINAL_MISMATCH');
  const unresolved=[row,c].some(r=>!r.cleanupComplete||r.firstCause!==null||r.cleanupCause!==null||r.storageCause!==null);
  const data=Object.freeze({...noGrant,registered:false,currentObserved:false,operationId:row.operationId,
    completionOperationId:c.operationId,requestDigest,sessionBinding:session.sessionBinding,
    registrationDigest,expiresAt:session.expiresAt,outcomeUnknown:unresolved});
  guard();
  return {binding,row,session,record,data};
}

// Historical selection only. It must never grant a session, even if complete.
export async function inspectWalletClientOriginalDATA(store,account,requestDigest,assertCurrent,expectedOriginal){
  const guard=checked(assertCurrent);
  const {data}=await original(store,account,requestDigest,guard,expectedOriginal);
  guard();
  return data;
}

function protectedReads(storage,raw,guard){
  const get=storage?.get, revoked=storage?.revocationRequested,level=storage?.securityLevel;
  if(!['os-protected','hardware-backed'].includes(level)||typeof get!=='function'||typeof revoked!=='function')
    fail('WALLET_V4_PROTECTED_STORAGE_REQUIRED');
  function current(){
    guard();
    if(get!==storage.get||revoked!==storage.revocationRequested||storage.securityLevel!==level)
      fail('WALLET_V4_PROTECTED_STORAGE_CHANGED');
    const pending=sync(revoked.call(storage));
    if(pending!==false)fail('WALLET_V4_REVOCATION_UNRESOLVED');
    guard();
    return pending;
  }
  return Object.freeze({
    revocationRequested:current,
    async get(key){
      current();
      if(key!==walletV4StorageKey&&key!==revokeKey)fail('WALLET_V4_STORAGE_KEY');
      const value=await get.call(storage,key);
      current();
      if(key===revokeKey&&value!==null)fail('WALLET_V4_REVOCATION_UNRESOLVED');
      if(key===walletV4StorageKey&&value!==raw)fail('WALLET_V4_STORAGE_CHANGED');
      return value;
    }
  });
}

// A new HTTPS connection per event. No redirects, bearer cookies, renderer
// fetch callbacks or automatic retries. The response is only an observation.
function send(header,signal,guard){
  return new Promise((resolve,reject)=>{
    guard();
    const req=request('https://wallet-auth.ynxweb4.com'+path,{agent:false,signal,method:'GET',
      rejectUnauthorized:true,headers:{[PRODUCT_SESSION_PROOF_HEADER_V4]:header}},res=>{
      const chunks=[];
      const refuse=()=>{reject(error('WALLET_V4_SERVICE_REFUSED'));res.destroy();};
      res.once('error',refuse);
      res.once('aborted',refuse);
      if(!res.socket?.authorized||res.statusCode!==200||res.headers['content-type']!=='application/json'||
         res.headers['cache-control']!=='no-store'||res.headers['content-encoding']!==undefined)return refuse();
      let bytes=0;
      res.on('data',chunk=>{bytes+=chunk.length;if(bytes>2048)return refuse();chunks.push(chunk);});
      res.once('end',()=>res.complete?resolve(Buffer.concat(chunks)):refuse());
    });
    req.once('error',()=>reject(error('WALLET_V4_CONNECTION_FAILED')));
    try{guard();req.end();}catch(e){req.destroy();reject(e);}
  });
}

let active=false, retained;
const observations=new WeakMap();
export function readWalletCurrent(options){return current(options,null);}
// Instead of spending a device nonce twice, pass the single original read
// to the authenticated profile service. The service alone makes the GET.
// Neither this module nor the caller receives a transaction permission here.
export async function prepareWalletTransferObservation(options,marker){
  const salt=randomBytes(32).toString('base64url');
  const state={marker,salt,check:checked(options.assertCurrent)};
  await current(options,state);
  state.check();
  if(!state.packet||state.expiresAt<=Date.now())fail('WALLET_V4_EXPIRED');
  const key=Object.freeze(Object.create(null));
  observations.set(key,state);return key;
}
export function takeWalletTransferObservation(key,marker){
  const state=observations.get(key);observations.delete(key);
  if(!state||state.marker!==marker||state.original!==canonicalJSON(marker.v2Original))
    fail('WALLET_V4_DEVICE_OBSERVATION_REQUIRED');
  let floor=state.observedAt;
  const check=()=>{
    state.check();
    const now=Date.now();
    if(now>=state.expiresAt||now<floor)fail('WALLET_V4_EXPIRED');
    floor=now;
  };
  check();
  return Object.freeze({packet:state.packet,check});
}
async function current({store,account,requestDigest,assertCurrent,storage,signal,expectedOriginal},stage){
  const check=checked(assertCurrent);
  check();
  if(!(signal instanceof AbortSignal)||signal.aborted)fail('WALLET_V4_EVENT_ABORTED');
  if(retained)fail('WALLET_V4_PROOF_CLEANUP_UNKNOWN');
  if(active)fail('WALLET_V4_READ_ACTIVE');
  const ctrl=new AbortController();
  const abortContext=Object.freeze({signal:ctrl.signal});
  const abort=()=>ctrl.abort();
  signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,12000);
  let floor=Date.now(),end=Infinity,start=0;
  const guard=()=>{
    check();
    const at=Date.now();
    if(signal.aborted||ctrl.signal.aborted)fail('WALLET_V4_EVENT_ABORTED');
    if(at<floor||at<start||at>=end)fail('WALLET_V4_EXPIRED');
    floor=at;
  };
  let lease,read,result,first,cleanup;
  active=true;
  try{
    const {binding,row,session,record,data}=await original(store,account,requestDigest,guard,expectedOriginal);
    if(data.outcomeUnknown||record.revokedAt!==null)fail('WALLET_V4_ORIGINAL_UNRESOLVED');
    start=Date.parse(session.issuedAt);
    end=Math.min(Date.parse(record.expiresAt),Date.parse(session.expiresAt));
    guard();
    const raw=row.completionSubmission.responseOriginal;
    const storageView=protectedReads(storage,raw,guard);
    const local=()=>{storageView.revocationRequested();};
    const confirm=async()=>{
      await storageView.get(revokeKey);
      await storageView.get(walletV4StorageKey);
      const latest=await store.readSessionOriginal(account,requestDigest,guard);
      if(!latest||canonicalJSON(latest)!==canonicalJSON(row))fail('WALLET_V4_ORIGINAL_CHANGED');
      await storageView.get(revokeKey);
      local();
    };
    await confirm();local();
    try{lease=acquireOriginalProductSessionDeviceV4ReadLeaseStage();}
    catch(e){lease=e?.partial;throw e;}
    const source=lease.deviceCurrent;
    let held;
    // Retain the original SDK-selected Native handle across HTTP. Forward all
    // checks to that same owner; never construct current from the journal.
    const deviceCurrent=Object.freeze({
      async readCurrent(expected,ctx){
        local();
        if(held||ctx!==abortContext)fail('WALLET_V4_CONTEXT_CHANGED');
        held=await source.readCurrent(expected,ctx);local();return held;
      },
      assertCurrent:source.assertCurrent,readRegistrationOriginal:source.readRegistrationOriginal,
      readSessionOriginal:source.readSessionOriginal
    });
    const stillHeld=async()=>{
      local();
      if(!held||await source.assertCurrent(held,abortContext)!==undefined||
          source.readSessionOriginal(held)!==raw||
          !Buffer.from(source.readRegistrationOriginal(held)).equals(Buffer.from(row.registrationOriginal)))
        fail('WALLET_V4_ORIGINAL_CHANGED');
      local();
    };
    if(stage){
      const m=stage.marker;
      if(m?.account!==account||m.kind!=='pq-transfer'||m.operationId!==m.v2Original?.operationId)
        fail('WALLET_V4_ORIGINAL_MISMATCH');
      stage.original=canonicalJSON(m.v2Original);
      stage.observedAt=Date.now();
      const review=JSON.parse(m.v2Original.reviewOriginal);
      start=Math.max(start,Date.parse(review.issuedAt));
      end=Math.min(end,Date.parse(review.expiresAt));local();
    }
    read=await openExistingProductSessionV4Read({binding,storageKey:walletV4StorageKey,storage:storageView,
      device:lease.device,deviceCurrent,abortContext,token:()=>stage?deviceNonce(stage.marker.v2Original,session.sessionBinding,stage.salt):
        randomBytes(32).toString('base64url'),
      now:()=>new Date(),assertLocalCurrent:local});
    local();
    const proof=await read.createBusinessProof({method:'GET',path,body:'',requiredScopes:['account:read']});
    local();
    if(proof.version!=='4'||proof.proofHeaderName!==PRODUCT_SESSION_PROOF_HEADER_V4||
       proof.signatureVerified!==true||proof.body!=='')fail('WALLET_V4_PROOF');
    const {member,...unsigned}=decodeProductSessionProofHeaderV4(proof.proofHeader);
    if(unsigned.sessionBinding!==session.sessionBinding||unsigned.path!==path||unsigned.method!=='GET'||
       unsigned.canonicalOwner!==account||unsigned.bodyDigest!==sha(''))fail('WALLET_V4_PROOF');
    end=Math.min(end,Date.parse(unsigned.expiresAt));
    inspectProductSessionHTTPProofForDeviceRecordV4Data(proof.proofHeader,Buffer.from(row.registrationOriginal),
      {networkId,unsigned,at:new Date().toISOString()});
    await confirm();await stillHeld();local();
    if(stage){
      const packet=Buffer.from(canonicalJSON({version:2,original:stage.marker.v2Original,salt:stage.salt,proofHeader:proof.proofHeader}));
      const parsed=inspectPublishedTransferDATA(packet,row.registrationOriginal,raw,Date.now());
      stage.expiresAt=parsed.expiresAtMs;stage.packet=packet;
    }else{
      const bytes=await send(proof.proofHeader,ctrl.signal,local);
      local();
      result=Object.freeze({...noGrant,currentObserved:true,requestDigest,sessionBinding:session.sessionBinding,
        registrationDigest:data.registrationDigest,expiresAt:session.expiresAt});
      if(!bytes.equals(Buffer.from(canonicalJSON(result))))fail('WALLET_V4_RESPONSE_MISMATCH');
    }
    await confirm();await stillHeld();local();
  }catch(e){first={error:e};}
  finally{
    const drain=async(object,method)=>{
      try{if(await object[method]()!==undefined)fail('WALLET_V4_PROOF_CLEANUP_UNKNOWN');}
      catch(e){cleanup??={error:e};}
    };
    if(read)await drain(read,'close');
    const aborted=ctrl.signal.aborted;
    abort();
    if(lease)for(const method of ['retire','join','close'])await drain(lease,method);
    if(cleanup)retained={lease,read,first,cleanup};
    if(!first&&(aborted||signal.aborted))first={error:error('WALLET_V4_EVENT_ABORTED')};
    clearTimeout(timer);
    signal.removeEventListener('abort',abort);
    active=false;
  }
  if(first)throw first.error;
  if(cleanup)fail('WALLET_V4_PROOF_CLEANUP_UNKNOWN');
  check();
  if(Date.now()>=end||Date.now()<floor)fail('WALLET_V4_EXPIRED');
  return result;
}

// Neither proof format nor the management consent owner is replaceable by
// device GET proof, a V2 token, a local delete, or a caller-provided flag.
export async function revokeWalletSession(){
  fail('WALLET_V4_MANAGEMENT_PROOF_NOT_SUPPLIED');
}
