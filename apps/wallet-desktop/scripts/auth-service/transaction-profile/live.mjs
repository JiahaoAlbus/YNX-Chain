// Unconditionally use the reviewed original verifier and its own TLS clients.
// There is deliberately no injected principal, transport, clock, or getter.
import {request} from 'node:https';
import {X509Certificate} from 'node:crypto';
import {checkServerIdentity} from 'node:tls';
import {canonicalJSON} from '../../../src/wallet-canonical.mjs';
import {PRODUCT_SESSION_PROOF_HEADER_V4} from '@ynx-chain/wallet-auth/product-session-proof-v4';
import {check,sha} from './ledger.mjs';
import {A,N} from './wire.mjs';
import {finalPurpose} from './selection.mjs';
import {checkLiveAccount} from './review.mjs';
const pkg=import.meta.resolve('@ynx-chain/wallet-auth');
const {dispatchOriginalSourceV2}=await import(new URL('../native/original-auth-source-v2-dispatch.mjs',pkg));
const {fetchOriginalNativeAuthorization}=await import(new URL('../native/original-ide-auth-proof-dispatch.mjs',pkg));
const {OriginalAuthRuntimeImageFilesV1}=await import(new URL('../src/original-auth-runtime-image-files-v1.js',pkg));
const {inspectNativeCommittedProductPolicyV4Data}=await import(new URL('../src/product-pair-session-v4-account-source.js',pkg));
function verifyProjection(p,src,now){
 check(p.dataOnly===true&&p.nativeAdmission===false&&p.status==='active'&&p.historical!==true&&
    p.profileDigest===sha(src.profileRaw)&&Number.isSafeInteger(p.timeFloor)&&Number.isSafeInteger(p.expiresAtMs)&&
    now>=p.timeFloor&&now<p.expiresAtMs,'PQ_PROFILE_CURRENT');
}
export function sameDeviceDATA(selection,installed,device,at){
 verifyProjection(installed,selection.source,at);
 verifyProjection(device,selection.device,at);
 const finalized=installed.selection.productSessionDeviceV4RegisteredFinalization;
 const scope=device.selection.productSessionDeviceV4;
 check(finalized&&scope&&installed.runtimeImageBindingV1DATA&&
    canonicalJSON(installed.runtimeImageBindingV1DATA)===canonicalJSON(selection.binding)&&
    installed.subjectOwner===device.subjectOwner&&installed.subjectKeyVersion===device.subjectKeyVersion&&
    installed.executionHeight===device.executionHeight&&installed.principalId===device.principalId&&
    canonicalJSON(installed.selection.association)===canonicalJSON(device.selection.association)&&
    scope.expected.applicationId===A&&scope.expected.networkId===N&&scope.expected.canonicalOwner===device.subjectOwner&&
    scope.expected.productId==='wallet'&&scope.expected.platform==='macos'&&
    scope.expected.clientId==='ynx-wallet-macos-v1'&&scope.expected.account===device.principalId&&
    finalized.registrationOriginal===scope.registrationOriginal&&finalized.expected.registrationDigest===scope.expected.registrationDigest&&
    canonicalJSON(scope.context.scopes)==='["account:read"]','PQ_PROFILE_DIFFERENT_DEVICE');
 const session=JSON.parse(scope.sessionOriginal);
 check(session.accountAuthorization.revision===device.subjectKeyVersion&&session.accountAuthorization.canonicalOwner===device.subjectOwner&&
   session.sessionBinding===scope.expected.sessionBinding&&Date.parse(session.issuedAt)<=at&&Date.parse(session.expiresAt)>at,
   'PQ_PROFILE_SESSION');
 return scope;
}
export function installedImage(binding){
 const files=new OriginalAuthRuntimeImageFilesV1(binding,finalPurpose);
 try{files.open();return files;}
 catch(e){try{files.close();}catch{}throw e;}
}
async function observed(src,previous){
 return dispatchOriginalSourceV2({...src,previous,operation:'auth-source-v2-native-node/v1'});
}
export async function readCurrent(x,journal,guard){
 // Different role streams never advance each other's floor.
 guard();
 const a=journal.previous(),b=journal.previous('device');
 const settled=await Promise.allSettled([observed(x.source,a),observed(x.device,b)]);
 for(const s of settled)if(s.status!=='fulfilled')throw s.reason;
 const [{value:r1},{value:r2}]=settled;
 const now=guard();
 const scope=sameDeviceDATA(x,r1.projection,r2.projection,now);
 journal.observe(a,r1.projection,sha(r1.currentRaw));
 journal.observe(b,r2.projection,sha(r2.currentRaw),'device');
 const end=Math.min(r1.projection.expiresAtMs,r2.projection.expiresAtMs,Date.parse(JSON.parse(scope.sessionOriginal).expiresAt));
 const assert=()=>check(guard()<end,'PQ_PROFILE_SESSION_EXPIRED');
 assert();
 return {scope,end,assert,async account(parsed,mode){
    assert();
    const owner=scope.expected.canonicalOwner,start=Date.now();
    const raw=await fetchOriginalNativeAuthorization(x.source.node,owner);
    assert();
    const got=inspectNativeCommittedProductPolicyV4Data(canonicalJSON(raw),{chainId:N,nativeChainId:'6423',owner},start,start+5000);
    check(got.snapshot.executionHeight===r1.projection.executionHeight&&Date.now()>=start&&Date.now()<start+5000,'PQ_PROFILE_ACCOUNT_HEIGHT');
    checkLiveAccount(parsed,got.snapshot,mode);
    assert();
 }};
}
function spend(proof,pin){
 return new Promise((resolve,reject)=>{
  const chunks=[];
  let size=0;
  const refuse=()=>reject(Object.assign(Error('PQ_PROFILE_SESSION_READ_FAILED'),{code:'PQ_PROFILE_SESSION_READ_FAILED'}));
  const req=request('https://wallet-auth.ynxweb4.com/v4/product-sessions/current',{
   method:'GET',agent:false,rejectUnauthorized:true,signal:AbortSignal.timeout(1850),headers:{[PRODUCT_SESSION_PROOF_HEADER_V4]:proof},
   checkServerIdentity(host,cert){
    try{
     const error=checkServerIdentity(host,cert);if(error)return error;
     if(host==='wallet-auth.ynxweb4.com'&&sha(new X509Certificate(cert.raw).publicKey.export({type:'spki',format:'der'}))===pin)
       return undefined;
    }catch{}
    return Error('PQ_PROFILE_TLS');
   }
  },res=>{
    const stop=()=>{refuse();res.destroy();};
    if(!res.socket?.authorized||res.statusCode!==200||res.headers['content-type']!=='application/json'||
       res.headers['cache-control']!=='no-store'||res.headers['content-encoding']!==undefined)return stop();
    res.once('error',refuse);res.once('aborted',refuse);
    res.on('data',chunk=>{size+=chunk.length;if(size>2048)return stop();chunks.push(chunk);});
    res.once('end',()=>res.complete?resolve(Buffer.concat(chunks)):refuse());
  });
  req.once('error',refuse);req.end();
 });
}
// The service's issuer_v4_http_nonces table spends this original nonce once.
// A failed HTTP reply retires this claim; never submit a replacement proof.
export async function observeSessionOnce(x,held,parsed){
 held.assert();
 const session=JSON.parse(held.scope.sessionOriginal);
 const bytes=await spend(parsed.data.proofHeader,x.device.policy.spki);
 held.assert();
 const expected=canonicalJSON({dataOnly:true,currentObserved:true,authorized:false,transactionAuthorized:false,
   newSession:false,retryAuthorized:false,requestDigest:session.requestDigest,sessionBinding:session.sessionBinding,
   registrationDigest:session.deviceRegistrationDigest,expiresAt:session.expiresAt});
 check(bytes.equals(Buffer.from(expected)),'PQ_PROFILE_SESSION_MISMATCH');
}
