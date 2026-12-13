// Private service integration. This module borrows already owned, branded
// resources from its own installed SDK. It never acquires a key or an issuer.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const pkg=import.meta.resolve('@ynx-chain/wallet-auth');
const {assertOriginalProductSessionDeviceV4ServerCurrentOwner:assertOwner,
  assertOriginalProductSessionDeviceV4ServerCurrentResult:assertResult,
  acquireOriginalProductSessionDeviceV4ServerCurrent:acquireOwner}=
  await import(new URL('../src/product-pair-session-v4-source.js',pkg));
const {openOriginalAuthSourceCurrentRequest}=await import(new URL('../src/original-auth-source-current-request.js',pkg));
const {canonicalJSON}=await import(new URL('../src/canonical.js',pkg));
const {productPlatformBinding}=await import(new URL('../src/product-session-registry.js',pkg));
const {inspectOriginalProductDeviceV4SourceScopeDATA:inspect}=
  await import(new URL('../native/original-product-device-v4-source-contract.mjs',pkg));
const fail=code=>{throw Object.assign(Error(code),{code});};
const pin=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)&&!/^0+$/.test(v);
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const net='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
function wallet(){
  const raw=readFileSync(new URL('../product-session-registry.json',pkg));
  if(hash(raw)!=='5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6')
    fail('DEVICE_WALLET_REGISTRY');
  return productPlatformBinding(JSON.parse(raw),'wallet','macos');
}

// An operator can check the exact proposed signed scope against the same
// paired server store immediately before signing or installing a profile.
// This is neither an HTTP endpoint nor transferable proof of currentness.
// The caller retains responsibility for retire/join/close even on refusal.
export async function checkHeldDeviceOriginalDATA(owner,profileBody,signal){
  const source=assertOwner(owner).deviceCurrent;
  const client=wallet();
  if(typeof profileBody!=='string'||Buffer.byteLength(profileBody)>65536)fail('DEVICE_PROFILE_SIZE');
  const body=JSON.parse(profileBody);
  if(body.version!==2||body.purpose!=='product-session-device-source-v4'||canonicalJSON(body)!==profileBody||
      Object.hasOwn(body.selection,'runtimeImageBindingV1'))fail('DEVICE_PROFILE_BINDING');
  const {productSessionDeviceV4:scope,association,expectedRequest:req}=body.selection;
  if(req.service!==body.purpose||req.instanceId!==body.instanceId||req.productId!==client.productId||
      req.applicationId!==client.applicationId||req.platform!==client.platform||
      req.gatewayOrigin!=='https://wallet-auth.ynxweb4.com'||canonicalJSON(req.operations)!=='["device.current","device.http-proof"]'||
      req.registryDigest!=='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68'||
      canonicalJSON(scope.context.scopes)!=='["account:read"]'||
      ['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback']
        .some(k=>scope.expected[k]!==client[k]))fail('DEVICE_WALLET_ONLY');
  const ctx=Object.freeze({signal}),start=Date.now(),mono=performance.now();
  let floor=start;
  function current(){
    const n=Date.now(),elapsed=performance.now()-mono;
    if(n<floor||elapsed<0||start+elapsed>=body.expiresAtMs||signal.aborted)fail('DEVICE_SNAPSHOT_EXPIRED');
    inspect(scope,association,net,body.subjectOwner,body.issuedAtMs,body.expiresAtMs,n);
    floor=n;
  }
  current();
  const held=await source.readCurrent(scope.expected,ctx);
  const match=()=>{
    current();
    if(source.readSessionOriginal(held)!==scope.sessionOriginal||
        !Buffer.from(source.readRegistrationOriginal(held)).equals(Buffer.from(scope.registrationOriginal)))
      fail('DEVICE_ORIGINAL_CHANGED');
  };
  match();
  if(await source.assertCurrent(held,ctx)!==undefined)fail('DEVICE_ORIGINAL_CHANGED');
  match();
  return Object.freeze({dataOnly:true,authorized:false,nativeAdmission:false,observedAtMs:floor,
    profileBodySHA256:hash(profileBody),selectionHead:hash(canonicalJSON(scope))});
}

// One-shot private paired-store check. A result is an observation only.
// The owner (including a partially acquired owner) is captured before the
// assertion and retained on cleanup failure. No other source can be injected.
export async function observePairedDeviceOriginalDATA(profileBody,reviewedBodySHA256,signal){
  wallet();
  if(typeof profileBody!=='string'||Buffer.byteLength(profileBody)>65536||
    !pin(reviewedBodySHA256)||hash(profileBody)!==reviewedBodySHA256)fail('DEVICE_PROFILE_PIN');
  AbortSignal.prototype.throwIfAborted.call(signal);
  const result=await acquireOwner();
  const held=result?.owner;
  let first,observed;
  try{
    const owner=assertResult(result);
    AbortSignal.prototype.throwIfAborted.call(signal);
    observed=await checkHeldDeviceOriginalDATA(owner,profileBody,signal);
  }catch(cause){first={cause};}
  if(held){
    // Even a failed join needs the same owner's close/drainPartial contract.
    let cleanup;
    for(const action of ['retire','join','close']){
      try{await held[action]();}catch(cause){cleanup??={cause};}
    }
    if(cleanup)throw Object.assign(new Error('DEVICE_PROBE_CLEANUP',{cause:first?first.cause:cleanup.cause}),
      {code:'DEVICE_PROBE_CLEANUP',cleanupCause:cleanup.cause,partial:held});
  }
  if(first)throw first.cause;
  AbortSignal.prototype.throwIfAborted.call(signal);
  return observed;
}

// A single server still owns exactly one independent role. Select by digest
// before dispatch. The URL carries one original nonce and no endpoint or credential.
export function routeCurrentDATA(finalDigest,deviceDigest,method,url){
  if(!pin(finalDigest)||!pin(deviceDigest)||finalDigest===deviceDigest)fail('DEVICE_ROUTE_OVERLAP');
  const m=typeof url==='string'&&/^\/v1\/auth-identity\/source-current\?profile=([a-f0-9]{64})&nonce=([A-Za-z0-9_-]{43})$/.exec(url);
  if(method!=='GET'||!m||Buffer.from(m[2],'base64url').toString('base64url')!==m[2])fail('DEVICE_ROUTE_INPUT');
  if(m[1]===finalDigest)return 'final';
  if(m[1]===deviceDigest)return 'device';
  fail('DEVICE_ROUTE_UNKNOWN');
}

// On each separately released endpoint delegate to the original SDK HTTP
// request so that disconnect, re-check before write, and drain are preserved.
export function openBoundCurrentRequest(owner,role,finalDigest,deviceDigest,method,url){
  wallet();
  if(role!==routeCurrentDATA(finalDigest,deviceDigest,method,url))fail('DEVICE_ROUTE_MISMATCH');
  return openOriginalAuthSourceCurrentRequest(owner,method,url);
}

// The caller supplies the exact independently pinned bytes from the release,
// never a profile choice, digest or credentials received in an HTTP header.
// This is a time-limited selector, not a release decision. At the front door
// the return value indexes two *fixed* backends; it is never an address.
export function bindCurrentRoutesDATA(raw,reviewedDigest,endpointSPKI){
  wallet();
  if(!pin(reviewedDigest)||!pin(endpointSPKI)||typeof raw!=='string'||Buffer.byteLength(raw)>2048||
     hash(raw)!==reviewedDigest)fail('DEVICE_ROUTE_PIN');
  const routes=JSON.parse(raw);
  const {version,endpoint,registryDigest,spki,finalDigest,deviceDigest,issuedAtMs,expiresAtMs}=routes;
  if(canonicalJSON({version,endpoint,registryDigest,spki,finalDigest,deviceDigest,issuedAtMs,expiresAtMs})!==raw||
     version!=='YNX-WALLET-DEVICE-ROUTES/v1'||spki!==endpointSPKI||
     endpoint!=='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current'||
     registryDigest!=='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68'||
     !pin(finalDigest)||!pin(deviceDigest)||finalDigest===deviceDigest||
     !Number.isSafeInteger(issuedAtMs)||!Number.isSafeInteger(expiresAtMs)||
     issuedAtMs<0||expiresAtMs<=issuedAtMs||expiresAtMs-issuedAtMs>86400000)
    fail('DEVICE_ROUTE_BINDING');
  let floor=Date.now(),retired=false;
  const start=floor,mono=performance.now();
  function fresh(){
    const now=Date.now(),elapsed=performance.now()-mono;
    if(retired||now<floor||elapsed<0||now<issuedAtMs||Math.max(now,start+elapsed)>=expiresAtMs){
      retired=true;fail('DEVICE_ROUTE_EXPIRED');
    }
    floor=now;
  }
  fresh();
  function select(method,url){
    fresh();
    return routeCurrentDATA(finalDigest,deviceDigest,method,url);
  }
  // Invoke inside each existing admitted server after generic HTTP controls.
  // Role comes from that server's sealed release, never from the request.
  async function serve(owner,role,request,response){
    const {method,url}=request;
    if(select(method,url)!==role)fail('DEVICE_ROUTE_MISMATCH');
    const original=openBoundCurrentRequest(owner,role,finalDigest,deviceDigest,method,url);
    let first;
    try{
      original.bindOriginalHTTP(request,response);
      fresh();
      await original.run();
      if(request.method!==method||request.url!==url||select(method,url)!==role)fail('DEVICE_ROUTE_CHANGED');
      original.writeOriginalResponse(request,response);
    }catch(cause){first={cause};}
    try{original.retire();original.join();original.close();}
    catch(cause){
      throw Object.assign(new Error('DEVICE_ROUTE_CLEANUP',{cause:first?first.cause:cause}),
        {code:'DEVICE_ROUTE_CLEANUP',cleanupCause:cause,partial:original});
    }
    if(first)throw first.cause;
  }
  return Object.freeze({select,serve,retire(){retired=true;}});
}
