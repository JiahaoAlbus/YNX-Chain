import {request as httpsRequest} from 'node:https';
import {checkServerIdentity} from 'node:tls';
import {X509Certificate,createHash} from 'node:crypto';
import {NORMAL_OPERATOR,CANONICAL_NETWORK_ID,operatorStatusMatches,readOperatorAnchors} from '../../original-policy-supplier/operator-query.mjs';
import {preparePQTransferTransport,preparePQOriginalLookup,preparePQActionOriginalLookup,preparePQActionFinalityLookup,preparePQAccountInitialTransport,preparePQTransferFinalityLookup,preparePQMigrationTransport,decodePQMigrationRequest} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {parsePQEthereumValueOriginal} from '../../wallet-pq-ethereum-value-original.mjs';
import {PQ_PROGRESS_RESPONSE_BYTES} from '../../wallet-pq-progress.mjs';
import {planPQTransferFinalityCollector,PQ_FINALITY_COLLECTOR_LIMITS} from './finality-collector.mjs';
import {inspectPQReviewedTypedTransportOriginal} from './typed-action-reviewed-transport.mjs';
import {PQ_TYPED_QUERY_MAX_BYTES} from './typed-action-query.mjs';
import {preparePQReviewedTypedActionBroadcast} from './typed-action-broadcast.mjs';

const fail=code=>{throw Object.assign(Error(code),{code});};
// Complete response bytes stay private to the Main transport and its caller.
// They are never attached to the error or exposed through IPC.
const unverifiedTransferResponses=new WeakMap();
export function originalUnverifiedTransferResponse(error){return error&&typeof error==='object'?unverifiedTransferResponses.get(error):undefined;}
function healthy(value) {
  if(!operatorStatusMatches(value)) fail('PQ_TRANSACTION_NODE_VERSION_OR_HEALTH');
}
function tlsIdentity(host,cert) {
  const error=checkServerIdentity(host,cert);if(error)return error;
  try {const spki=new X509Certificate(cert.raw).publicKey.export({format:'der',type:'spki'});if(createHash('sha256').update(spki).digest('hex')!==NORMAL_OPERATOR.spkiSha256)return Error('PQ_TRANSACTION_NODE_TLS_PIN');}
  catch {return Error('PQ_TRANSACTION_NODE_TLS_PIN');}
}

/** Bounded Node transport kernel. Injection exists only for deterministic I/O
 * tests; the normal factory below always uses node:https and the EXISTING
 * owner-controlled origin, SPKI, network and release pins. It grants no
 * permission and must only be called by the separately authorized controller.
 */
export class PQTransactionNodeTransportKernel {
  constructor(requestImpl,clock=Date.now) {this.requestImpl=requestImpl;this.clock=clock;}
  async #exchange(path,{method='GET',body=null,deadline,metadata=false,assertCurrent=null,finalityBytes=false,typedQuery=false,typedProof=false,typedBroadcast=false,standaloneBroadcast=false}) {
    const remaining=Math.min(NORMAL_OPERATOR.readTimeoutMs,deadline-this.clock());
    if(remaining<=0)fail('PQ_TRANSACTION_NODE_TIMEOUT');
    return new Promise((resolve,reject)=>{
      let settled=false,size=0,timer,req,response,slab=null,used=0;const chunks=[];
      const destroy=stream=>{try {stream?.destroy();}catch {/* Preserve the original failure. */}};
      const finish=(...args)=>{
        const [error,value]=args,failed=args.length===1;
        if(settled)return;settled=true;clearTimeout(timer);chunks.length=0;slab=null;used=0;
        if(failed){destroy(response);destroy(req);reject(error);}else resolve(value);
      };
      const stop=code=>finish(Object.assign(Error(code),{code}));
      const maximum=typedQuery||typedBroadcast?PQ_TYPED_QUERY_MAX_BYTES:finalityBytes||typedProof?PQ_FINALITY_COLLECTOR_LIMITS.proofBytes+PQ_FINALITY_COLLECTOR_LIMITS.envelopeBytes:PQ_PROGRESS_RESPONSE_BYTES;
      try {
        assertCurrent?.();
        req=this.requestImpl(new URL(path,NORMAL_OPERATOR.origin),{method,agent:false,rejectUnauthorized:true,checkServerIdentity:tlsIdentity,headers:{accept:'application/json','cache-control':'no-cache',...(finalityBytes||typedQuery||typedProof||typedBroadcast||standaloneBroadcast?{'accept-encoding':'identity'}:{}),...(body?{'content-type':typedBroadcast?'application/json':'application/octet-stream','content-length':String(body.length)}:{})}},res=>{
          // Install error handling before any destroy, including header errors.
          res.on('error',error=>finish(error));
          if(settled){destroy(res);return;}
          response=res;let ended=false;
          res.on('aborted',()=>stop('PQ_TRANSACTION_NODE_RESPONSE_ABORTED'));
          res.on('close',()=>{if(!ended)stop('PQ_TRANSACTION_NODE_RESPONSE_ABORTED');});
          const status=res.statusCode,contentType=String(res.headers['content-type']??'').split(';')[0].trim().toLowerCase();
          if(!Number.isInteger(status)||status<200||status>=300&&status<400||contentType!=='application/json'||metadata&&status!==200||(finalityBytes||typedProof)&&![200,202,502].includes(status)||typedQuery&&![200,202].includes(status)||(typedBroadcast||standaloneBroadcast)&&![200,202,400,413,415,422].includes(status)){stop('PQ_TRANSACTION_NODE_RESPONSE');return;}
          if(!metadata&&!String(res.headers['cache-control']??'').toLowerCase().split(',').some(v=>v.trim()==='no-store')){stop('PQ_TRANSACTION_NODE_CACHE_POLICY');return;}
          if((typedQuery||typedProof||typedBroadcast||standaloneBroadcast)&&res.headers['content-encoding']!==undefined&&res.headers['content-encoding']!=='identity'){stop('PQ_TRANSACTION_NODE_RESPONSE');return;}
          res.on('data',chunk=>{
            if(settled)return;
            if(!Buffer.isBuffer(chunk)){stop('PQ_TRANSACTION_NODE_RESPONSE');return;}
            size+=chunk.length;if(size>maximum){stop('PQ_TRANSACTION_NODE_RESPONSE_SIZE');return;}
            // Bounded slabs also bound object overhead for tiny peer chunks.
            // Copy immediately; no peer-owned Buffer survives this callback.
            for(let offset=0;offset<chunk.length;){
              if(slab===null){slab=Buffer.allocUnsafe(Math.min(maximum,1024*1024));used=0;}
              const count=Math.min(slab.length-used,chunk.length-offset);
              chunk.copy(slab,used,offset,offset+count);used+=count;offset+=count;
              if(used===slab.length){chunks.push(slab);slab=null;used=0;}
            }
          });
          res.on('end',()=>{
            if(settled)return;ended=true;
            if(res.complete===false){stop('PQ_TRANSACTION_NODE_RESPONSE_ABORTED');return;}
            try {
              if(used)chunks.push(slab.subarray(0,used));
              const bytes=Buffer.concat(chunks,size);
              if(method==='POST'&&path==='/transactions/pq/broadcast'&&!typedBroadcast&&!standaloneBroadcast){
                let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{const error=Object.assign(Error('PQ_TRANSACTION_NODE_UTF8'),{code:'PQ_TRANSACTION_NODE_UTF8'});unverifiedTransferResponses.set(error,Object.freeze({status,body:bytes}));finish(error);return;}
                finish(null,Object.freeze({status,text}));return;
              }
              finish(null,Object.freeze(typedQuery||typedProof||typedBroadcast||standaloneBroadcast?{method,requestPath:path,status,contentType:String(res.headers['content-type']),cacheControl:String(res.headers['cache-control']),body:new Uint8Array(bytes)}:finalityBytes?{status,rawBytes:bytes}:{status,text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)}));
            }catch {stop(finalityBytes||typedProof||typedBroadcast||standaloneBroadcast?'PQ_TRANSACTION_NODE_RESPONSE':'PQ_TRANSACTION_NODE_UTF8');}
          });
        });
        req.on('error',error=>finish(error));
        if(settled){destroy(req);return;}
        // Node may close the socket after a complete HTTP message while its
        // buffered response still awaits end. Keep draining under the deadline.
        req.on('close',()=>{if(!settled&&response?.complete!==true)stop('PQ_TRANSACTION_NODE_RESPONSE_ABORTED');});
        timer=setTimeout(()=>stop('PQ_TRANSACTION_NODE_TIMEOUT'),remaining);
        assertCurrent?.();
        req.end(body??undefined);
      } catch(error) {finish(error);}
    });
  }
  async #preflight(deadline,assertCurrent=null) {
    const status=await this.#exchange('/status',{deadline,metadata:true,assertCurrent});
    let health;try {health=JSON.parse(status.text);}catch {fail('PQ_TRANSACTION_NODE_JSON');}healthy(health);
    const anchorsMatch=await readOperatorAnchors(async path=>{
      const response=await this.#exchange(path,{deadline,metadata:true,assertCurrent});
      try{return JSON.parse(response.text);}catch{fail('PQ_TRANSACTION_NODE_JSON');}
    });
    if(!anchorsMatch)fail('PQ_TRANSACTION_NODE_NETWORK');
  }
  async submitTransfer(input,assertCurrent) {
    if(typeof assertCurrent!=='function')fail('PQ_TRANSACTION_NODE_CURRENT_REQUIRED');
    assertCurrent();
    // Never accept an arbitrary URL, alternate wire, or caller body hash.
    const expected=preparePQTransferTransport(input?.body);
    if(input.method!==expected.method||input.path!==expected.path||input.contentType!==expected.contentType||input.transportHash!==expected.transportHash||input.admissionIsFinality!==false)fail('PQ_TRANSACTION_NODE_REQUEST');
    const deadline=this.clock()+NORMAL_OPERATOR.lifetimeMs;await this.#preflight(deadline);
    // Return the authenticated raw response immediately so original custody
    // captures it before any post-effect current/finality check.
    assertCurrent();
    return this.#exchange(expected.path,{method:expected.method,body:expected.body,deadline,assertCurrent});
  }
  /** Public Member transport only. Main/Auth still own authenticated Genesis,
   * original approval, custody, once entry and durable UNKNOWN before calling. */
  async submitAccountInitial(wire,expected,assertCurrent) {
    if(typeof assertCurrent!=='function')fail('PQ_TRANSACTION_NODE_CURRENT_REQUIRED');
    assertCurrent();
    const plan=preparePQAccountInitialTransport(wire,expected);
    if(expected.chainId!==CANONICAL_NETWORK_ID)fail('PQ_TRANSACTION_NODE_NETWORK');
    const body=plan.body,deadline=this.clock()+NORMAL_OPERATOR.lifetimeMs;
    await this.#preflight(deadline,assertCurrent);assertCurrent();
    // Complete raw DATA reaches original custody before late lock or parsing.
    // Exactly one POST; errors/UNKNOWN cannot select another route or signature.
    return this.#exchange(plan.path,{method:plan.method,body,deadline,assertCurrent,standaloneBroadcast:true});
  }
  async readAccountInitialFinalityProof(wire,expected,assertCurrent) {
    if(typeof assertCurrent!=='function')fail('PQ_TRANSACTION_NODE_CURRENT_REQUIRED');
    assertCurrent();
    const original=preparePQAccountInitialTransport(wire,expected);
    if(expected.chainId!==CANONICAL_NETWORK_ID)fail('PQ_TRANSACTION_NODE_NETWORK');
    const plan=preparePQTransferFinalityLookup(original.abciTransactionHash),deadline=this.clock()+NORMAL_OPERATOR.lifetimeMs;
    await this.#preflight(deadline,assertCurrent);assertCurrent();
    return this.#exchange(plan.path,{deadline,assertCurrent,finalityBytes:true});
  }
  async submitMigration(input,assertCurrent) {
    if(typeof assertCurrent!=='function')fail('PQ_TRANSACTION_NODE_CURRENT_REQUIRED');
    assertCurrent();const expected=preparePQMigrationTransport(input?.body),body=expected.body;
    if(input.method!==expected.method||input.path!==expected.path||input.contentType!==expected.contentType||input.transportHash!==expected.transportHash||input.admissionIsFinality!==false)fail('PQ_TRANSACTION_NODE_REQUEST');
    if(decodePQMigrationRequest(body).intent.chainId!==CANONICAL_NETWORK_ID)fail('PQ_TRANSACTION_NODE_NETWORK');
    const deadline=this.clock()+NORMAL_OPERATOR.lifetimeMs;
    await this.#preflight(deadline,assertCurrent);assertCurrent();
    // The original E6 is sent once, never re-signed, reconstructed or replaced.
    // Return complete bytes before post-effect checks so Main retains UNKNOWN.
    return this.#exchange(expected.path,{method:expected.method,body,deadline,assertCurrent,standaloneBroadcast:true});
  }
  async readEthereumOriginal(original,assertCurrent) {
    if(typeof assertCurrent!=='function')fail('PQ_TRANSACTION_NODE_CURRENT_REQUIRED');assertCurrent();
    const saved=parsePQEthereumValueOriginal(original);if(saved.ethereum.networkId!==CANONICAL_NETWORK_ID)fail('PQ_TRANSACTION_NODE_NETWORK');
    const start=this.clock(),deadline=start+NORMAL_OPERATOR.lifetimeMs;await this.#preflight(deadline,assertCurrent);assertCurrent();
    const response=await this.#exchange('/transactions/pq/ethereum/originals/'+saved.hash,{deadline,assertCurrent});
    assertCurrent();if(![200,202].includes(response.status))fail('PQ_ETHEREUM_ORIGINAL_QUERY_UNAVAILABLE');
    // Re-observe the same fixed operator after the read using the original
    // deadline. This detects a changed network/release but is not an atomic
    // chain proof or independent finality.
    await this.#preflight(deadline,assertCurrent);assertCurrent();
    const now=this.clock();if(now<start||now>=deadline)fail('PQ_TRANSACTION_NODE_TIMEOUT');
    return response;
  }
  async readOriginal(hash) {
    if(typeof hash!=='string'||!/^0x[0-9a-f]{64}$/.test(hash))fail('PQ_TRANSACTION_NODE_HASH');
    const deadline=this.clock()+NORMAL_OPERATOR.lifetimeMs;await this.#preflight(deadline);
    return this.#exchange(preparePQOriginalLookup(hash).path,{deadline});
  }
  async submitTypedAction(review,raw,original,assertCurrent){
    if(typeof assertCurrent!=='function')fail('PQ_TRANSACTION_NODE_CURRENT_REQUIRED');
    assertCurrent();
    const expected=preparePQReviewedTypedActionBroadcast(review,raw,original);
    if(original.selectedBinding.networkId!==CANONICAL_NETWORK_ID)fail('PQ_TRANSACTION_NODE_NETWORK');
    // Capture a detached original body before the first await. Caller changes
    // cannot substitute different bytes after original binding or permission.
    const body=expected.body,deadline=this.clock()+NORMAL_OPERATOR.lifetimeMs;
    await this.#preflight(deadline,assertCurrent);assertCurrent();
    // Original Main persists the complete response before late lock, parsing,
    // completion and cleanup. No post-effect health request or retry.
    return this.#exchange(expected.path,{method:'POST',body,deadline,assertCurrent,typedBroadcast:true});
  }
  async readTypedActionOriginal(review,raw,original,assertCurrent,captureResponse) {
    if(captureResponse!==undefined&&typeof captureResponse!=='function')fail('PQ_TRANSACTION_NODE_CAPTURE_REQUIRED');
    return this.#readTypedAction(review,raw,original,assertCurrent,false,captureResponse);
  }
  async readTypedActionFinalityProof(review,raw,original,assertCurrent) {
    return this.#readTypedAction(review,raw,original,assertCurrent,true);
  }
  async #readTypedAction(review,raw,original,assertCurrent,proof,captureResponse) {
    if(typeof assertCurrent!=='function')fail('PQ_TRANSACTION_NODE_CURRENT_REQUIRED');
    assertCurrent();
    const local=inspectPQReviewedTypedTransportOriginal(review,raw,original);
    if(local.networkId!==CANONICAL_NETWORK_ID)fail('PQ_TRANSACTION_NODE_NETWORK');
    const start=this.clock(),deadline=start+NORMAL_OPERATOR.lifetimeMs;
    await this.#preflight(deadline,assertCurrent);assertCurrent();
    // Reopen the retained Member by native hash; the proof collector requires
    // the distinct canonical-envelope ABCI hash. Never probe both domains.
    const requestPath=proof?preparePQActionFinalityLookup(local.transportHash).path:preparePQActionOriginalLookup(local.memberHash).path;
    const response=await this.#exchange(requestPath,{deadline,typedQuery:!proof,typedProof:proof,assertCurrent});
    // Original Main captures complete proof HTTP bytes/status before any
    // post-await current/health check or parsing, just like readFinalityProof.
    // This returns DATA only; Main must persist it before exposing observation.
    if(proof)return response;
    // Original custody receives its own byte copy before any late lifecycle
    // or post-health refusal. Capture failure keeps its exact first cause.
    if(captureResponse)await captureResponse(Object.freeze({...response,body:new Uint8Array(response.body)}));
    assertCurrent();
    const post=await this.#exchange('/status',{deadline,metadata:true,assertCurrent});
    let health;try{health=JSON.parse(post.text);}catch{fail('PQ_TRANSACTION_NODE_JSON');}healthy(health);
    const now=this.clock();if(now<start||now>=deadline)fail('PQ_TRANSACTION_NODE_TIMEOUT');
    assertCurrent();return response;
  }
  async readFinalityProof(original,binding) {
    // Derive only from the exact retained original before any await. Caller
    // URLs, RPC claims and native receipt hashes cannot select this endpoint.
    const plan=planPQTransferFinalityCollector(original,binding);
    if(binding.networkId!==CANONICAL_NETWORK_ID)fail('PQ_TRANSACTION_NODE_NETWORK');
    const deadline=this.clock()+NORMAL_OPERATOR.lifetimeMs;await this.#preflight(deadline);
    // Main-only unverified bytes: protected evidence capture precedes parsing,
    // independent host-context verification and any finality decision.
    return this.#exchange(plan.path,{deadline,finalityBytes:true});
  }
}
export function createPQTransactionNodeTransport() {
  const kernel=new PQTransactionNodeTransportKernel(httpsRequest);
  return Object.freeze({submitTransfer:(request,assertCurrent)=>kernel.submitTransfer(request,assertCurrent),submitMigration:(request,assertCurrent)=>kernel.submitMigration(request,assertCurrent),submitAccountInitial:(wire,expected,assertCurrent)=>kernel.submitAccountInitial(wire,expected,assertCurrent),readAccountInitialFinalityProof:(wire,expected,assertCurrent)=>kernel.readAccountInitialFinalityProof(wire,expected,assertCurrent),readOriginal:hash=>kernel.readOriginal(hash),readEthereumOriginal:(original,assertCurrent)=>kernel.readEthereumOriginal(original,assertCurrent),readFinalityProof:(original,binding)=>kernel.readFinalityProof(original,binding),submitTypedAction:(review,raw,original,assertCurrent)=>kernel.submitTypedAction(review,raw,original,assertCurrent)});
}
