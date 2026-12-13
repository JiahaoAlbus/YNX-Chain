// Materialized beside the exact issuer SDK. This is a service consumer only.
import {assertOriginalWalletV4Resources} from './product-pair-session-v4-source.js';
import {canonicalJSON,exactFields} from './canonical.js';
import {productPlatformBinding} from './product-session-registry.js';
import {parseProductSession,parseProductSessionRequest,productSessionRequestDigest} from './product-session-v2.js';
import {inspectProductSessionDeviceRegistrationOriginalV4Data} from './product-session-device-registration-v4.js';
import {productPairSessionV4ActorDATA} from './product-pair-session-v4-issuer.js';
import {pairV4Digest} from './product-pair-session-v4-store.js';
import {verifyOriginalProductSessionHTTPProofV4,readProductSessionV4BoundedHTTPHeaders} from './product-session-device-v4.js';
import {decodeProductSessionProofHeaderV4} from './product-session-proof-v4.js';
import {originalDeviceV4ServerCurrentHostOptions} from '../scripts/original-device-v4-server-current-launcher.mjs';

const fail = code => {throw Object.assign(Error(code),{code});};
const network = '16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const registryPin = '3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68';
const scope = ['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback'];
const currentPath='/v4/product-sessions/current', revokePath='/v4/product-sessions/revoke';
const deny = {authorized:false,transactionAuthorized:false,newSession:false,retryAuthorized:false};
function send(res,status,data){
  if (!res.destroyed && !res.headersSent) {
    res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});
    res.end(canonicalJSON({...data,...deny}));
  }
  return true;
}

export function checkRegistry(registry){
  if (pairV4Digest(canonicalJSON(registry))!==registryPin) fail('WALLET_V4_REGISTRY');
  return productPlatformBinding(registry,'wallet','macos');
}

// The header selects a lookup key only. Owner, account, network, actor,
// generation, application, and the complete original are server-held.
function selectOriginal(store,binding,sessionBinding,at){
  const row = store.walletSessionLocator(sessionBinding,+at);
  const session = parseProductSession(JSON.parse(row.session));
  const {record,registrationDigest} = inspectProductSessionDeviceRegistrationOriginalV4Data(Buffer.from(row.registration));
  const actor = productPairSessionV4ActorDATA(session,record,session.account);
  if (actor!==row.actor || session.version!=='4' || session.sessionBinding!==sessionBinding ||
      session.chainId!==binding.chainId || canonicalJSON(session)!==row.session ||
      record.revokedAt!==null || record.networkId!==network || session.accountAuthorization.networkId!==network ||
      session.accountAuthorization.canonicalOwner!==record.canonicalOwner ||
      scope.some(k=>record[k]!==binding[k] || session[k]!==binding[k]) ||
      canonicalJSON(session.scopes)!=='["account:read"]' || record.deviceId!==session.deviceId ||
      session.deviceRegistrationId!==record.registrationId || session.deviceRegistrationRevision!==record.revision ||
      session.deviceRegistrationDigest!==registrationDigest || session.expiresAt<=at.toISOString() ||
      session.issuedAt>at.toISOString()) fail('WALLET_V4_ORIGINAL');
  const expected=Object.freeze({networkId:network,canonicalOwner:record.canonicalOwner,account:session.account,
    sessionBinding,...Object.fromEntries(scope.map(k=>[k,binding[k]])),deviceId:record.deviceId,
    generation:record.generation,registrationId:record.registrationId,revision:record.revision,registrationDigest});
  return {actor,expected,session,row};
}

// Local logout targets ONE original session. An HTTP device signature alone
// is never management consent. The issuer's independent Original Source guard
// must additionally admit revocation, currently unavailable in this SDK.
export function inspectRevokeBody(raw,registry,original,at){
  const body=JSON.parse(raw);
  exactFields(body,['operationId','request','registrationOriginal','account','sessionBinding'],'Wallet session logout');
  const request=parseProductSessionRequest(registry,body.request,at);
  const {session,row}=original;
  if (canonicalJSON(body)!==raw || typeof body.operationId!=='string' || !/^[0-9a-f]{64}$/.test(body.operationId) ||
      body.registrationOriginal!==row.registration || body.account!==session.account ||
      typeof body.sessionBinding!=='string' || body.sessionBinding!==session.sessionBinding ||
      request.version!=='4' || request.issuedAt>at.toISOString() ||
      canonicalJSON(request)!==canonicalJSON(body.request) ||
      productSessionRequestDigest(registry,request,at)!==session.requestDigest ||
      request.nonce!==session.nonce || request.state!==session.state ||
      request.deviceRegistrationDigest!==session.deviceRegistrationDigest)
    fail('WALLET_V4_MANAGEMENT_TARGET');
}

async function readBody(req,revoke){
  if (req.headers['content-encoding']!==undefined || req.headers['transfer-encoding']!==undefined ||
      req.headers.expect!==undefined) fail('WALLET_V4_BODY');
  const length=req.headers['content-length'];
  if (!revoke) {
    if (length!==undefined && length!=='0') fail('WALLET_V4_BODY');
    return '';
  }
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']??'') ||
      !/^[1-9][0-9]{0,4}$/.test(length??'') || Number(length)>32768) fail('WALLET_V4_BODY');
  let n=0;
  const chunks=[];
  for await(const chunk of req){
    n+=chunk.length;
    if(n>Number(length))fail('WALLET_V4_BODY');
    chunks.push(chunk);
  }
  if(!req.complete||n!==Number(length))fail('WALLET_V4_BODY');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks));
}

export function inspectWalletHeader(req,at) {
  const revoke=req.url===revokePath;
  if ((!revoke&&req.url!==currentPath) || req.method!==(revoke?'POST':'GET')) fail('WALLET_V4_ROUTE');
  const {headerName,proofHeader:header}=readProductSessionV4BoundedHTTPHeaders(req.rawHeaders);
  const proof=decodeProductSessionProofHeaderV4(header);
  if (proof.path!==req.url || proof.method!==req.method || proof.productId!=='wallet' ||
      proof.issuedAt>at.toISOString() || proof.expiresAt<=at.toISOString()) fail('WALLET_V4_BINDING');
  return {revoke,headerName,header,proof};
}

export async function walletRoute(owner,resources,reference,req,res){
  assertOriginalWalletV4Resources(owner,resources);
  const ctrl=new AbortController();
  const abortContext=Object.freeze({signal:ctrl.signal});
  const stop=()=>ctrl.abort();
  const timer=setTimeout(()=>{stop(); if(!req.complete)req.destroy();},5000);
  res.once('close',stop);
  let entered=false;
  try {
    if(!reference)return send(res,503,{code:'WALLET_V4_CURRENT_UNAVAILABLE'});
    const current=()=>originalDeviceV4ServerCurrentHostOptions(reference).deviceCurrent;
    const source=current();
    if(!source)return send(res,503,{code:'WALLET_V4_CURRENT_UNAVAILABLE'});
    const {registry,store}=resources;
    const binding=checkRegistry(registry);
    const {revoke,headerName,header,proof}=inspectWalletHeader(req,new Date());
    const body=await readBody(req,revoke);
    let floor=0;
    const now=()=>{
      const n=Date.now();
      if (current()!==source || res.destroyed || ctrl.signal.aborted || n<floor ||
          n<Date.parse(proof.issuedAt) || n>=Date.parse(proof.expiresAt))fail('WALLET_V4_CHANGED');
      floor=n;return n;
    };
    const at=new Date(now());
    const original=selectOriginal(store,binding,proof.sessionBinding,at);
    const {expected,session,actor,row}=original;
    if(revoke)inspectRevokeBody(body,registry,original,at);
    let nonceConsumed=false,held;
    const verified=await verifyOriginalProductSessionHTTPProofV4({headerName,header,source,abortContext,expected,at,
      request:{method:req.method,path:req.url,body,requiredScopes:['account:read']},
      consumeNonce(item,lease,ctx){
        if(nonceConsumed||ctx!==abortContext||!lease||item.sessionBinding!==session.sessionBinding||
           item.expiresAt!==proof.expiresAt)fail('WALLET_V4_PROOF');
        if(source.readSessionOriginal(lease)!==row.session ||
           !Buffer.from(source.readRegistrationOriginal(lease)).equals(Buffer.from(row.registration)))
          fail('WALLET_V4_CHANGED');
        store.consumeHTTPNonce({actor,sessionBinding:item.sessionBinding,replayKey:item.key,
          expiresMs:Date.parse(item.expiresAt),at:now()});
        nonceConsumed=true;held=lease;
      }});
    if (!nonceConsumed || verified.authorized!==false || verified.signatureVerified!==true ||
        canonicalJSON(verified.session)!==row.session ||
        await source.assertCurrent(held,abortContext)!==undefined ||
        source.readSessionOriginal(held)!==row.session) fail('WALLET_V4_PROOF');
    now();
    if(!revoke)return send(res,200,{dataOnly:true,currentObserved:true,
      requestDigest:session.requestDigest,sessionBinding:session.sessionBinding,
      registrationDigest:expected.registrationDigest,expiresAt:session.expiresAt});
    // Never synthesize an issuer decision. Existing revoke() acquires its own
    // Source, rechecks current and calls assertRevocationAllowed before reserve.
    entered=true;
    const status=await owner.revoke(body);
    now();
    if(status.recoveryOnly || status.durable!==true || status.globalRevocation!==false ||
        status.original!==canonicalJSON({registrationId:expected.registrationId,
          sessionBinding:session.sessionBinding,revoked:true})) fail('WALLET_V4_OUTCOME');
    return send(res,200,{dataOnly:true,original:status.original,globalRevocation:false});
  }catch(e){
    if(entered && e?.cause?.code==='PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED' && e.partial===null)
      return send(res,403,{code:'PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED'});
    return entered ? send(res,409,{code:'PAIR_V4_RECOVER_ORIGINAL_ONLY',outcomeUnknown:true}) :
      send(res,403,{code:'WALLET_V4_PROOF_REFUSED'});
  }finally{
    clearTimeout(timer);
    res.removeListener('close',stop);
  }
}
