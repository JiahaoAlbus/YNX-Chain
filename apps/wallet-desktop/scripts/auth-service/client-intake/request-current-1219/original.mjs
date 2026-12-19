// Private Auth-side comparison, never an HTTP route. The first two references
// come separately from activation "original" and issuer "check". They commit
// to different bytes. Neither the review packet nor those hashes are grants.
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {types} from 'node:util';
import {check,file,inventory,sha,verifiedWalletReview} from '../../commissioning/stage.mjs';
import {reader,absolute} from '../installer-1219/graph.mjs';
import {applicationRef} from '../activation-1219/lookup.mjs';
import {reviewed} from '../../client-scope/v4-service/prepare.mjs';
import {outputSDK,verifyOutput} from './build.mjs';
import {observeOnce} from './observation-window.mjs';

const identity=['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback','deviceId'];
const fields=['applicationReference','reviewReference','packet','requestOriginal','requestDigest','sessionBinding'];
const storedFields=fields.map(k=>k==='requestOriginal'?'completionOperationId':k);
// A live operation ID must come from the current issuer's own ledger.
// Only offline comparisons may be given an independently retained ID.
const liveFields=storedFields.filter(k=>k!=='completionOperationId');
const pin=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const boundary=Object.freeze({dataOnly:true,queryOnly:true,authorized:false,registered:false,
  identityVerified:false,sourceAdmission:false,nativeAdmission:false,transactionAuthorized:false,
  receiptAuthenticated:false,retryAuthorized:false,newSession:false,maySign:false});
const load=path=>import(pathToFileURL(path));
function data(input,names){
  check(input&&!types.isProxy(input)&&Object.getPrototypeOf(input)===Object.prototype,'INTAKE_V4_INPUT');
  const descriptors=Object.getOwnPropertyDescriptors(input);
  check(Reflect.ownKeys(descriptors).length===names.length&&names.every(k=>
    descriptors[k]?.enumerable&&Object.hasOwn(descriptors[k],'value')),'INTAKE_V4_INPUT');
  return Object.fromEntries(names.map(k=>[k,descriptors[k].value]));
}
function snapshot(input,names=fields){
  const value=data(input,names),p=value.packet;
  check(!types.isProxy(p)&&Buffer.isBuffer(p)&&!(p.buffer instanceof SharedArrayBuffer)&&
    p.length>0&&p.length<=32768&&[value.applicationReference,value.reviewReference,
      value.requestDigest,value.sessionBinding].every(pin),'INTAKE_V4_INPUT');
  if(names===storedFields)check(pin(value.completionOperationId),'INTAKE_V4_OPERATION');
  return Object.freeze({...value,packet:Buffer.from(p)});
}

// Warm the two already reviewed graphs outside the short read window. The
// receiver graph only parses public data. The V4 provider and its owner checks
// must resolve in the actual issuer's graph, never the receiver's SDK instance.
export async function prepareIntakeRequestReview(receivingRoot,gatewayRoot){
  reader(receivingRoot);
  const c=await verifiedWalletReview(receivingRoot);
  const desktop='apps/wallet-desktop',issuer=absolute(gatewayRoot);
  const sdk=join(issuer,'packages/wallet-auth'),stamp=inventory(sdk);
  const adapter=join(issuer,desktop,'scripts/auth-service/client-scope/wallet-current.mjs');
  const linked=stamp.count===10433&&stamp.digest===outputSDK;
  if(linked)verifyOutput(issuer);
  check((linked||(stamp.count===10428&&stamp.digest===reviewed))&&
    sha(file(adapter))===c.inputs.walletCurrentReaderSHA256,'INTAKE_V4_GATEWAY');
  for(const [kind,digest] of Object.entries(c.inputs.journals))
    check(sha(file(join(issuer,desktop,'native/original-source-'+kind+'-dirfd.node')))===digest,'INTAKE_V4_GRAPH');
  const fromGateway=name=>load(join(sdk,'src',name));
  const {walletApplication,installedClientRegistry}=await load(join(receivingRoot,desktop,'src/wallet-client-application.mjs'));
  const {reconcileReview}=await load(join(receivingRoot,desktop,'src/wallet-client-review.mjs'));
  const {PQ_PROTOCOL_VERSION,PQ_SUITE}=await c.load('src/pq-wallet-contract.js');
  const {parseProductSession,parseProductSessionRequest,productSessionRequestDigest,
    deriveProductSessionV4TargetData}=await fromGateway('product-session-v2.js');
  const {inspectProductSessionDeviceRegistrationOriginalV4Data:registration}=await fromGateway('product-session-device-registration-v4.js');
  const {productPairSessionV4ActorDATA:actor}=await fromGateway('product-pair-session-v4-issuer.js');
  const {assertOriginalWalletV4Resources:owned}=await fromGateway('product-pair-session-v4-source.js');
  const {originalDeviceV4ServerCurrentHostOptions:host}=await load(join(sdk,'scripts/original-device-v4-server-current-launcher.mjs'));
  const {readWalletRequestCurrentDATA}=await load(adapter);
  const registry=installedClientRegistry();
  check(sha(c.canonical(registry))===c.inputs.registryDigest&&
    sha(file(join(sdk,'product-session-registry.json')))===c.inputs.registryFileDigest,'INTAKE_V4_REGISTRY');

  function original(text,max=16384){
    check(typeof text==='string'&&text.length>0&&text.length<=max&&text.isWellFormed()&&
      Buffer.byteLength(text)<=max,'INTAKE_V4_ORIGINAL');
    const value=JSON.parse(text);
    check(c.canonical(value)===text,'INTAKE_V4_ENCODING');
    return value;
  }
  function compare(input,row,now){
    const {requestOriginal,requestDigest,sessionBinding}=input;
    const session=parseProductSession(original(row.session));
    check(session.version==='4'&&session.sessionBinding===sessionBinding&&c.canonical(session)===row.session,
      'INTAKE_V4_SESSION');
    // Historical comparison evaluates grammar at the original session time.
    // Live evaluation always uses the server clock and the original provider.
    const when=now??new Date(session.issuedAt);
    const req=parseProductSessionRequest(registry,original(requestOriginal),when);
    check(req.version==='4'&&req.issuedAt<=when.toISOString()&&c.canonical(req)===requestOriginal&&
      productSessionRequestDigest(registry,req,when)===requestDigest&&session.requestDigest===requestDigest&&
      session.nonce===req.nonce&&session.state===req.state&&session.issuedAt>=req.issuedAt&&
      session.expiresAt<=req.expiresAt&&session.issuedAt<=when.toISOString()&&session.expiresAt>when.toISOString()&&
      c.canonical(req.scopes)==='["account:read"]'&&c.canonical(session.scopes)===c.canonical(req.scopes),
      'INTAKE_V4_REQUEST');
    original(row.registration);
    const {record:r,registrationDigest}=registration(Buffer.from(row.registration));
    const account=session.accountAuthorization;
    check(r.revokedAt===null&&r.registeredAt<=req.issuedAt&&r.expiresAt>=req.expiresAt&&
      identity.every(k=>session[k]===req[k]&&r[k]===req[k])&&session.chainId===req.chainId&&
      r.canonicalOwner===account.canonicalOwner&&r.networkId===account.networkId&&
      [req,session].every(v=>v.deviceRegistrationDigest===registrationDigest&&
        v.deviceRegistrationId===r.registrationId&&v.deviceRegistrationRevision===r.revision)&&
      actor(session,r,session.account)===row.actor,'INTAKE_V4_REGISTRATION');

    // The registration keys belong to the device. The application commits
    // instead to BOTH account keys, even if the address survived a rotation.
    const application=walletApplication({protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,
      chainId:account.networkId,owner:account.canonicalOwner,pkA:Buffer.from(account.pkA,'hex').toString('base64url'),
      pkB:Buffer.from(account.pkB,'hex').toString('base64url')},r.deviceId,'installed-application');
    check(identity.every(k=>application.body.identity[k]===r[k])&&application.body.identity.account===session.account&&
      application.body.chainId===session.chainId,'INTAKE_V4_CLIENT');
    const {operationId,digest}=application;
    check(input.completionOperationId!==operationId,'INTAKE_V4_OPERATION');
    check(applicationRef(operationId,application.original).reference===input.applicationReference,'INTAKE_V4_APPLICATION');
    const {packetSHA256}=reconcileReview(input.packet,application);
    check(sha(c.canonical({operationId,digest,packetSHA256}))===input.reviewReference,'INTAKE_V4_REVIEW');
    const expected={networkId:r.networkId,canonicalOwner:r.canonicalOwner,account:session.account,
      sessionBinding,...Object.fromEntries(identity.map(k=>[k,r[k]])),
      generation:r.generation,registrationId:r.registrationId,revision:r.revision,registrationDigest};
    return {expectedRaw:c.canonical(expected),expires:Date.parse(session.expiresAt)};
  }
  // raw is the issuer's stored {session, registration, actor} locator row.
  // The two digest inputs are checksums, not evidence of the intake process.
  // The caller retains their independent provenance and the original files.
  function inspectOriginalDATA(link,raw){
    const query=snapshot(link);
    compare(query,data(raw,['session','registration','actor']),null);
    return Object.freeze({...boundary,state:'original-bytes-correlated',currentObserved:false});
  }
  // Only the issuer's committed input and result identify the request.
  // Offline comparisons receive both originals as DATA and cannot go live.
  function completionRequest(query,row,recovered){
    check(recovered,'INTAKE_V4_COMPLETION_UNKNOWN');
    const saved=data(recovered,['phase','input','original']);
    check(saved.phase==='COMMITTED'&&typeof saved.original==='string','INTAKE_V4_COMPLETION_UNKNOWN');
    check(saved.original===row.session,'INTAKE_V4_COMPLETION_CHANGED');
    const body=original(saved.input,393216);
    c.exact(body,['operationId','request','registrationOriginal','approval','completion']);
    check(body.operationId===query.completionOperationId&&body.registrationOriginal===row.registration,
      'INTAKE_V4_COMPLETION_CHANGED');
    c.exact(body.completion,['challenge','deviceMember']);
    check(body.approval?.requestDigest===query.requestDigest&&body.completion.challenge?.requestDigest===query.requestDigest&&
      typeof body.completion.deviceMember==='string'&&body.completion.deviceMember.length>0,'INTAKE_V4_COMPLETION_CHANGED');
    const target=deriveProductSessionV4TargetData(registry,body.request,body.approval,body.completion.challenge);
    check(target.dataOnly===true&&target.authorized===false&&c.canonical(target.session)===row.session,
      'INTAKE_V4_COMPLETION_CHANGED');
    return c.canonical(body.request);
  }
  function inspectCompletionDATA(link,raw,recovered){
    const query=snapshot(link,storedFields),row=data(raw,['session','registration','actor']);
    compare({...query,requestOriginal:completionRequest(query,row,recovered)},row,null);
    return Object.freeze({...boundary,state:'completion-bytes-correlated',currentObserved:false});
  }
  async function readCurrentDATA(owner,resources,reference,link,abortContext){
    owned(owner,resources);
    const source=host(reference).deviceCurrent;
    check(source,'WALLET_CURRENT_NOT_SUPPLIED');
    check(linked,'INTAKE_V4_ORIGINAL_LOCATOR_REQUIRED');
    const query=snapshot(link,liveFields),{signal}=data(abortContext,['signal']);
    check(Object.isFrozen(abortContext)&&!types.isProxy(signal)&&signal instanceof AbortSignal,
      'INTAKE_V4_CONTEXT');
    const assertCurrent=()=>{
      owned(owner,resources);
      AbortSignal.prototype.throwIfAborted.call(signal);
      check(host(reference).deviceCurrent===source,'INTAKE_V4_OBSERVATION');
    };
    return observeOnce(owner,query.sessionBinding,signal,assertCurrent,async ({live,limit,abortContext:currentContext})=>{
      const start=live(),row=resources.store.walletSessionLocator(query.sessionBinding,start);
      const locate=(row,at)=>{
        const {record}=registration(Buffer.from(row.registration));
        const result=resources.store.walletCompletionLocator({actor:row.actor,at,
          sessionBinding:query.sessionBinding,requestDigest:query.requestDigest,registrationId:record.registrationId,
          sessionOriginal:row.session,registrationOriginal:row.registration});
        check(result.dataOnly===true&&result.authorized===false&&result.retryAuthorized===false&&
          pin(result.completionOperationId)&&result.sessionSHA256===sha(row.session)&&
          result.registrationDigest===sha(row.registration),'INTAKE_V4_COMPLETION_CHANGED');
        return result;
      };
      const chosen=locate(row,start);
      const resolved={...query,completionOperationId:chosen.completionOperationId};
      const recover=()=>resources.store.recover({actor:row.actor,operation:chosen.completionOperationId});
      const saved=recover(),requestOriginal=completionRequest(resolved,row,saved);
      check(sha(saved.input)===chosen.inputSHA256,'INTAKE_V4_COMPLETION_CHANGED');
      const {expectedRaw,expires}=compare({...resolved,requestOriginal},row,new Date(start));
      limit(expires);
      const observed=await readWalletRequestCurrentDATA(reference,expectedRaw,requestOriginal,
        query.requestDigest,currentContext);
      const end=live();
      check(end>=start&&end<expires&&observed.currentObserved===true&&observed.originalRequestMatched===true&&
        observed.dataOnly===true&&observed.authorized===false,'INTAKE_V4_OBSERVATION');
      const after=resources.store.walletSessionLocator(query.sessionBinding,end);
      check(row.actor===after.actor&&row.session===after.session&&row.registration===after.registration,
        'INTAKE_V4_ORIGINAL_CHANGED');
      check(c.canonical(locate(after,end))===c.canonical(chosen),'INTAKE_V4_COMPLETION_CHANGED');
      const again=recover();
      check(again?.phase===saved.phase&&again.input===saved.input&&again.original===saved.original,
        'INTAKE_V4_COMPLETION_CHANGED');
      const latest=snapshot(link,liveFields);
      check(liveFields.every(k=>k==='packet'?query.packet.equals(latest.packet):query[k]===latest[k]),
        'INTAKE_V4_SELECTION_CHANGED');
      const final=live();
      check(final>=end&&final<expires,'INTAKE_V4_OBSERVATION');
      return Object.freeze({...boundary,state:'same-request-observed',currentObserved:true});
    });
  }
  return Object.freeze({inspectOriginalDATA,inspectCompletionDATA,readCurrentDATA});
}
