// One normal authenticated node adapter for the two DIFFERENT consumers.
// Genesis and old deployed release are actual provider/readback bindings, not
// fixture values. A future deployment needs an explicit source-config update.
import {request} from 'node:https';
import {checkServerIdentity} from 'node:tls';
import {X509Certificate,createHash} from 'node:crypto';
import {CANONICAL_NETWORK_ID, inspectOperatorProjection, assertSessionProjectionSupported} from './operator-projection.mjs';
import {operatorProjectionCheckpoint,operatorCheckpointIdentity,encodeOperatorPolicyPacket} from './operator-packet.mjs';
import {captureAuthorizationHTTPOriginal} from './operator-policy-original.mjs';
export {CANONICAL_NETWORK_ID, inspectOperatorProjection};
// Release-owned source configuration. Source DATA validation does not establish
// that a deployment or checkpoint is trustworthy. Selection belongs solely to
// the reviewed release source, never a caller, environment, RPC, or response.
const legacyOperator=Object.freeze({origin:'https://rpc.ynxweb4.com',spkiSha256:'916248ff98c234e4389f872d26638d35783acd4d9cc27f9eb6ffb6eded56558f',reportedCommit:'65efa82e0615',reportedRelease:'ynx-network-surgical-65efa82e0615',chainId:6423,genesisHash:CANONICAL_NETWORK_ID,checkpoint:null});
const digest=/^[0-9a-f]{64}$/;
const dataFields=(value,keys)=>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)throw Error('AUTH_POLICY_OPERATOR_CONFIG_INVALID');const d=Object.getOwnPropertyDescriptors(value);if(Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!d[k]||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw Error('AUTH_POLICY_OPERATOR_CONFIG_INVALID');return Object.fromEntries(keys.map(k=>[k,d[k].value]));};
// PUBLIC DATA inspection only. A successful return is not a Source admission,
// checkpoint proof, authenticated readback, or a runtime selection capability.
export function validateOperatorSuccessorDATA(value){
 const v=dataFields(value,['sourceCommit','reportedCommit','reportedRelease','chainId','genesisHash','origin','spkiSha256','checkpoint']);
 const checkpoint=dataFields(v.checkpoint,['height','hash']);
 if(typeof v.sourceCommit!=='string'||!/^[0-9a-f]{40}$/.test(v.sourceCommit)||v.reportedCommit!==v.sourceCommit.slice(0,12)||v.reportedRelease!=='ynx-bft-gateway-'+v.reportedCommit||v.chainId!==6423||v.genesisHash!==CANONICAL_NETWORK_ID||v.origin!==legacyOperator.origin||v.spkiSha256!==legacyOperator.spkiSha256||!Number.isSafeInteger(checkpoint.height)||checkpoint.height<=0||typeof checkpoint.hash!=='string'||!digest.test(checkpoint.hash))throw Error('AUTH_POLICY_OPERATOR_CONFIG_INVALID');
 return Object.freeze({...v,checkpoint:Object.freeze({...checkpoint}),SourceAdmission:false});
}
// No trusted successor source/checkpoint has been supplied. Replace only during
// an independently verified Wallet release; null preserves the old deployment.
const reviewedSuccessor=null;
const releaseOperator=reviewedSuccessor===null?legacyOperator:(()=>{const {SourceAdmission,...selected}=validateOperatorSuccessorDATA(reviewedSuccessor);return Object.freeze(selected);})();
export const NORMAL_OPERATOR=Object.freeze({...releaseOperator,lifetimeMs:30000,readTimeoutMs:5000,maxBytes:8*1024*1024});

export function operatorStatusMatches(status,operator=NORMAL_OPERATOR){
 return status?.chainId===operator.chainId&&status.catchingUp===false&&status.persistence===true&&status.persistenceError===''&&status.build?.commit===operator.reportedCommit&&status.build?.release===operator.reportedRelease;
}
export async function readOperatorAnchors(get,operator=NORMAL_OPERATOR){
 const genesis=await get('/blocks/0');
 if(genesis?.height!==0||genesis.hash!==operator.genesisHash)return false;
 const checkpoint=operator.checkpoint;
 if(checkpoint===null)return true;
 const block=await get('/blocks/'+checkpoint.height);
 return block?.height===checkpoint.height&&block.hash===checkpoint.hash;
}
const fail=code=>{throw Object.assign(new Error(code),{code});};
// Local diagnostic DATA only, not Source admission or transaction authority.
// Keep the original refusal message and strict gate. Never retain a URL owner,
// transaction hash, response body, credential or caller-provided endpoint.
export function operatorReadResponseProblem(path,status,headers,allowAbsence=false){
 const type=String(headers['content-type']??'').split(';')[0].trim().toLowerCase(),noStore=String(headers['cache-control']??'').toLowerCase().split(',').some(v=>v.trim()==='no-store');
 const privateRead=path.startsWith('/accounts/')||path.startsWith('/txs/');
 const reason=status!==200&&!(allowAbsence&&status===404)?'http-status':type!=='application/json'?'content-type':privateRead&&!noStore?'missing-no-store':null;
 if(!reason)return null;
 const error=Error('AUTH_POLICY_SOURCE_NOT_SUPPLIED');
 const routeKind=path==='/status'?'status':path==='/blocks/0'?'genesis-block':path.startsWith('/accounts/')?'account-authorization':path.startsWith('/txs/')?'transaction-lookup':'public-metadata';
 Object.defineProperty(error,'operatorReadObservation',{value:Object.freeze({kind:'YNX_OPERATOR_READ_REFUSAL/v1',method:'GET',routeKind,reason,httpStatus:Number.isInteger(status)&&status>=100&&status<=599?status:null,contentType:/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type)?type:'unknown',noStore}),enumerable:false});
 return error;
}
function readResponse(path,signal,remaining,allowAbsence=false){
 return new Promise((resolve,reject)=>{
  let settled=false,size=0;const chunks=[];let timer;
  const done=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);};
  const req=request(new URL(path,NORMAL_OPERATOR.origin),{method:'GET',agent:false,signal,rejectUnauthorized:true,headers:{accept:'application/json','cache-control':'no-cache'},checkServerIdentity:(host,cert)=>{
   const error=checkServerIdentity(host,cert);if(error)return error;
   try{const spki=new X509Certificate(cert.raw).publicKey.export({format:'der',type:'spki'});if(createHash('sha256').update(spki).digest('hex')!==NORMAL_OPERATOR.spkiSha256)return Error('AUTH_POLICY_TLS_PIN');}catch{return Error('AUTH_POLICY_TLS_PIN');}
  }},res=>{
   const problem=operatorReadResponseProblem(path,res.statusCode,res.headers,allowAbsence);if(problem){res.destroy();done(problem);return;}
   res.on('data',b=>{size+=b.length;if(size>NORMAL_OPERATOR.maxBytes){res.destroy();done(Error('AUTH_POLICY_QUERY_SIZE'));}else chunks.push(b);});res.on('error',e=>done(e));
   res.on('end',()=>{try{done(null,Object.freeze({status:res.statusCode,text:new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))}));}catch{done(Error('AUTH_POLICY_QUERY_UTF8'));}});
  });
  timer=setTimeout(()=>{done(Error('AUTH_POLICY_QUERY_TIMEOUT'));req.destroy();},Math.max(1,remaining));req.on('error',e=>done(e));req.end();
 });
}
async function readJSON(path,signal,remaining){
 const raw=await readResponse(path,signal,remaining);try{return JSON.parse(raw.text);}catch{fail('AUTH_POLICY_QUERY_JSON');}
}
const healthy=status=>{if(!operatorStatusMatches(status))fail('AUTH_POLICY_OPERATOR_VERSION_OR_HEALTH_CHANGED');};
// Private normal source port, no caller-specified endpoint, key, DTO or mode.
export function openNormalOperatorSource(mode,clock=Date.now){
 if(!['transaction','session','registered-binding'].includes(mode))fail('AUTH_POLICY_SOURCE_KIND');
 const controller=new AbortController(),pending=new Set();let retired=false,closed=false,deadline,anchor,lastCheckpoint,joining,closing;
 const read=async request=>{
  if(retired||closed)fail('AUTH_POLICY_SOURCE_RETIRED');if(request?.networkId!==CANONICAL_NETWORK_ID||typeof request.owner!=='string'||!/^0x[0-9a-f]{40}$/.test(request.owner)||(mode!=='session'&&request.nativeChainId!=='6423'))fail('AUTH_POLICY_SOURCE_NETWORK');const start=clock();if(deadline===undefined)deadline=start+NORMAL_OPERATOR.lifetimeMs;
  const get=path=>{const now=clock();if(now<start||now>=deadline)fail('AUTH_POLICY_SOURCE_EXPIRED');return readJSON(path,controller.signal,Math.min(NORMAL_OPERATOR.readTimeoutMs,deadline-now));};
  const before=await get('/status');healthy(before);if(!await readOperatorAnchors(get))fail('AUTH_POLICY_SOURCE_NETWORK');
  const accountNow=clock();if(accountNow<start||accountNow>=deadline)fail('AUTH_POLICY_SOURCE_EXPIRED');
  const accountHTTP=await readResponse('/accounts/'+request.owner+'/authorization',controller.signal,Math.min(NORMAL_OPERATOR.readTimeoutMs,deadline-accountNow));
  const accountOriginal=captureAuthorizationHTTPOriginal(accountHTTP.text),raw=accountOriginal.body,view=inspectOperatorProjection(raw,request.owner);
  healthy(await get('/status'));const now=clock();if(retired||now<start||now>=deadline)fail('AUTH_POLICY_SOURCE_EXPIRED');
  const checkpoint=operatorProjectionCheckpoint(view,mode);
  if(lastCheckpoint&&(checkpoint.kind!==lastCheckpoint.kind||BigInt(checkpoint.height)<BigInt(lastCheckpoint.height)||(checkpoint.height===lastCheckpoint.height&&operatorCheckpointIdentity(checkpoint)!==operatorCheckpointIdentity(lastCheckpoint))))fail('AUTH_POLICY_QUERY_REORG');
  if(anchor){if(mode==='session'&&(checkpoint.height!==anchor.height||operatorCheckpointIdentity(checkpoint)!==operatorCheckpointIdentity(anchor)))fail('AUTH_POLICY_ORIGINAL_ANCHOR_RECHECK_UNAVAILABLE');}else anchor=checkpoint;lastCheckpoint=checkpoint;
  return encodeOperatorPolicyPacket(mode,request,view,now,deadline,view.observation?accountOriginal.policyText:null);
 };
 const enter=request=>{const p=Promise.resolve().then(()=>read(request));pending.add(p);void p.then(()=>pending.delete(p),()=>pending.delete(p));return p;};
 return Object.freeze({readOriginal:enter,recheck:enter,retire(){if(!retired){retired=true;controller.abort();}},join(){if(!joining)joining=Promise.resolve().then(async()=>{await Promise.allSettled([...pending]);});return joining;},close(){if(!closing)closing=Promise.resolve().then(async()=>{if(pending.size)fail('AUTH_POLICY_SOURCE_JOIN_PENDING');retired=true;closed=true;controller.abort();});return closing;}});
}

// Fixed normal Node-side GET reader for the original Wallet checkPQ caller.
// Raw text preserves decimal lexemes; only the existing Wallet DTO parser may
// interpret lookup/durability. No wire, nonce or signing/POST/retry surface.
export async function readOriginalTransaction(hash){
 if(typeof hash!=='string'||!/^0x[0-9a-f]{64}$/.test(hash))fail('AUTH_POLICY_TRANSACTION_HASH');
 const controller=new AbortController(),start=Date.now(),deadline=start+NORMAL_OPERATOR.lifetimeMs;
 const remaining=()=>{const now=Date.now();if(now<start||now>=deadline)fail('AUTH_POLICY_SOURCE_EXPIRED');return Math.min(NORMAL_OPERATOR.readTimeoutMs,deadline-now);};
 try{
  healthy(await readJSON('/status',controller.signal,remaining()));
  if(!await readOperatorAnchors(path=>readJSON(path,controller.signal,remaining())))fail('AUTH_POLICY_SOURCE_NETWORK');
  const original=await readResponse('/txs/'+hash,controller.signal,remaining(),true);
  healthy(await readJSON('/status',controller.signal,remaining()));remaining();
  return original;
 }finally{controller.abort();}
}
