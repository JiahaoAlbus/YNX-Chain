// Offline, no key or Source. The administrative entry always supplies its
// verified joint SDK. The syntax functions are not accepted as held authority.
import {join,resolve} from 'node:path';
import {check,file,sha,walletReviewDigest} from '../../commissioning/stage.mjs';
import {checkWindow} from '../../commissioning/source.mjs';

export const DEVICE='product-session-device-source-v4';
export const FINAL='product-session-device-registered-finalization-source-v4';
const app='com.ynxweb4.wallet.macos';
const net='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const endpoint='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current';
const registryHash='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68';
const pin=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)&&!/^0+$/.test(x);
const roles=['root','profile','current','subject'];
const path=x=>typeof x==='string'&&x.startsWith('/')&&resolve(x)===x&&x!=='/'&&!/[\\\x00-\x1f]/.test(x);
const noGrant={dataOnly:true,authorized:false,identityIssued:false,current:false,
  transactionAuthorized:false,SourceAdmission:false,NativeAdmission:false};
const digest=raw=>sha(Buffer.from(raw));
function document(c,raw,max=262144){
  check(typeof raw==='string'&&raw.isWellFormed()&&Buffer.byteLength(raw)<=max,'DEVICE_ORIGINAL_SIZE');
  const x=JSON.parse(raw);
  check(raw===c.canonical(x),'DEVICE_ORIGINAL_BYTES');
  return x;
}
function authority(c,rootRaw,policy,purpose){
  const root=document(c,rootRaw,16384);
  check(root.version===2&&root.networkId===net&&root.purpose===purpose&&root.algorithmVersion==='YNX-BATCH/v0.1'&&
    policy.signatureContract.purpose===purpose&&policy.applicationId===app&&policy.productId==='wallet'&&
    policy.endpoint===endpoint&&pin(policy.spki)&&policy.rootDigest===sha(rootRaw),'DEVICE_PURPOSE');
  return root;
}

export async function registrations(c,v){
  c.exact(v,roles);
  const {parsePQAccountAuthorization,inspectPQAuthorizationView}=await c.load('src/pq-wallet-policy.js');
  const views={};
  for(const k of roles){
    const value=document(c,v[k],393216);
    views[k]=parsePQAccountAuthorization(value,{chainId:net,nativeChainId:'6423',owner:value.owner});
    const view=inspectPQAuthorizationView(views[k]);
    check(view.authorizationStatus==='active'&&view.pqSigningEnabled&&view.activeRecord,'DEVICE_REGISTRATION_INACTIVE');
  }
  check(new Set(roles.map(k=>views[k].executionHeight)).size===1,'DEVICE_HEIGHT');
  return views;
}
function enrollment(c,root,terms,policy,views,operations){
  c.exact(terms,['sourceId','currentStatePath','issuedAtMs','expiresAtMs']);
  check(path(terms.currentStatePath),'DEVICE_STATE_PATH');
  return {version:2,purpose:DEVICE,rootId:root.rootId,rootOwner:root.rootOwner,...terms,service:DEVICE,
    productId:'wallet',platform:'macos',applicationId:app,gatewayOrigin:'https://wallet-auth.ynxweb4.com',
    registryDigest:registryHash,profileOwner:views.profile.owner,currentOwner:views.current.owner,
    endpoint,spki:policy.spki,operations};
}

export async function deviceScopeDATA(c,selected,sessionOriginal,at,from,to){
  const {PQ_SUITE}=await c.load('src/pq-wallet-contract.js');
  const {inspectOriginalProductDeviceV4SourceScopeDATA:inspect}=await c.load('native/original-product-device-v4-source-contract.mjs');
  const {productPlatformBinding}=await c.load('src/product-session-registry.js');
  const registry=JSON.parse(file(join(c.sdk,'product-session-registry.json')));
  const binding=productPlatformBinding(registry,'wallet','macos');
  const {registrationOriginal,expected:e}=selected.selection.productSessionDeviceV4RegisteredFinalization;
  const s=document(c,sessionOriginal,16384),association=selected.selection.association;
  check(binding.applicationId===app&&binding.clientId==='ynx-wallet-macos-v1'&&binding.chainId===s.chainId&&
    c.canonical(binding.scopes)==='["account:read"]'&&c.canonical(s.scopes)===c.canonical(binding.scopes)&&
    s.accountAuthorization.canonicalOwner===selected.subjectOwner&&s.accountAuthorization.networkId===net&&
    ['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback'].every(k=>
      binding[k]===e[k]&&s[k]===binding[k]),'DEVICE_WALLET_ONLY');
  const expected={...e,sessionBinding:s.sessionBinding};
  const context={version:'4',algorithm:PQ_SUITE,securityLevel:'os-protected',networkId:net,
    account:s.account,deviceId:e.deviceId,generation:e.generation,registrationId:e.registrationId,
    revision:e.revision,registrationDigest:e.registrationDigest,scopes:s.scopes,purpose:'PRODUCT-SESSION-HTTP-PROOF'};
  const scope={version:'4',expected,context,registrationOriginal,sessionOriginal};
  const data=inspect(scope,association,net,selected.subjectOwner,from,to,at);
  check(data.dataOnly===true&&data.nativeAdmission===false&&data.authorized===false,'DEVICE_DATA_REQUIRED');
  return {...noGrant,scope,head:sha(c.canonical(scope))};
}

async function buildProfile(c,api,r,views,root,at){
  const {policy,rootRaw,terms,installed:i,enrollmentRaw,history}=r;
  c.exact(i,['node','policy','rootRaw','enrollmentRaw','profileRaw','registrations','binding']);
  const baseline=authority(c,i.rootRaw,i.policy,FINAL);
  check(root.rootOwner===baseline.rootOwner&&i.policy.spki===policy.spki&&c.canonical(r.node)===c.canonical(i.node),'DEVICE_FINAL_BINDING');
  const previous=await registrations(c,i.registrations);
  check(c.canonical(previous.subject)===c.canonical(views.subject)&&
    c.canonical(previous.root)===c.canonical(views.root),'DEVICE_FINAL_HEIGHT');
  for(const raw of [i.enrollmentRaw,i.profileRaw,enrollmentRaw])document(c,raw);
  const v=api.verifyOriginalAuthSourceProfileV2(i.rootRaw,i.enrollmentRaw,i.profileRaw,i.policy,previous,at);
  const final=v.profile,selection=final.selection;
  check(v.dataOnly&&v.nativeAdmission===false&&selection.runtimeImageBindingV1&&
    c.canonical(selection.runtimeImageBindingV1)===c.canonical(i.binding)&&v.enrollment.registryDigest===registryHash,
    'DEVICE_FINAL_IMAGE');
  const {enrollment:e}=api.verifyOriginalAuthSourceEnrollmentV2(rootRaw,enrollmentRaw,policy,views,at);
  check(e.registryDigest===registryHash&&e.sourceId!==final.sourceId&&path(e.currentStatePath)&&
    resolve(e.currentStatePath)!==resolve(v.enrollment.currentStatePath),
    'DEVICE_INDEPENDENT_ENROLLMENT');
  c.exact(terms,['instanceId','generation','minimumSequence','minimumFloor','originalHostStatePath','issuedAtMs','expiresAtMs']);
  const {instanceId,generation,minimumSequence,minimumFloor,originalHostStatePath,issuedAtMs,expiresAtMs}=terms;
  check(path(originalHostStatePath)&&expiresAtMs<=final.expiresAtMs&&issuedAtMs>=final.issuedAtMs,'DEVICE_PROFILE_WINDOW');
  const {inspectStoredProductSessionV4IssueOriginalDATA:inspect}=await c.load('src/product-session-pq-v4-codec.js');
  const signed=inspect(JSON.parse(file(join(c.sdk,'product-session-registry.json'))),history);
  check(signed.dataOnly===true&&signed.signatureVerified===true&&signed.accountApprovalsVerified===2&&
    signed.registrationPoPVerified&&signed.deviceCompletionVerified&&signed.authorized===false&&
    signed.registrationOriginal===selection.productSessionDeviceV4RegisteredFinalization.registrationOriginal&&
    signed.session.accountAuthorization.revision===v.subjectKeyVersion,'DEVICE_ORIGINAL_HISTORY');
  const {scope}=await deviceScopeDATA(c,final,history.sessionOriginal,at,issuedAtMs,expiresAtMs);
  const expectedRequest={service:DEVICE,productId:'wallet',platform:'macos',applicationId:app,
    gatewayOrigin:e.gatewayOrigin,registryDigest:registryHash,operations:e.operations,instanceId};
  return {version:2,purpose:DEVICE,sourceId:e.sourceId,enrollmentDigest:sha(enrollmentRaw),instanceId,
    generation,minimumSequence,minimumFloor,subjectOwner:final.subjectOwner,issuedAtMs,expiresAtMs,
    selection:{association:selection.association,expectedRequest,originalHostStatePath,
      originalHostTerminalDirectory:originalHostStatePath+'.private-terminal',productSessionDeviceV4:scope}};
}

// No new Root is generated. Only a reviewed, purpose-specific public Root and
// a separately chosen frame contract can be inputs to a review request.
export async function reviewDATA(c,r,at){
  const {mode,node,rootRaw,policy,registrationWindow:w}=r;
  check(['enrollment','profile','current','baseline'].includes(mode),'DEVICE_MODE');
  const first=mode==='enrollment',signed=mode==='current'||mode==='baseline';
  c.exact(r,['version','sdkDigest','mode','node','registrationWindow','registrations','rootRaw','policy','terms',
    ...(first?[]:['installed','enrollmentRaw','history']),...(signed?['profileRaw']:[]),...(mode==='baseline'?['headRaw']:[])]);
  check(r.version===1&&r.sdkDigest===walletReviewDigest&&c.inputs.stamp.digest===r.sdkDigest&&
    c.inputs.registryDigest===registryHash,'DEVICE_SDK');
  c.exact(node,['origin','nativeChainId','spki']);
  const url=new URL(node.origin);
  check(url.protocol==='https:'&&url.origin===node.origin&&node.nativeChainId==='6423'&&pin(node.spki),'DEVICE_NODE');
  c.exact(w,['notBeforeMs','expiresAtMs']);
  checkWindow(w,at,30000);
  const root=authority(c,rootRaw,policy,DEVICE);
  const views=await registrations(c,r.registrations);
  const api=await c.load('native/original-auth-identity-source-v2-verifier.mjs');
  const {PRODUCT_DEVICE_V4_SOURCE_OPERATIONS:ops}=await c.load('native/original-product-device-v4-source-contract.mjs');
  check(c.canonical(ops)==='["device.current","device.http-proof"]','DEVICE_OPERATIONS');
  const body=first?enrollment(c,root,r.terms,policy,views,ops):await buildProfile(c,api,r,views,root,at);
  const bodyRaw=c.canonical(body);
  const role=first?'enrollment':'profile';
  // No envelope exists for the first preflight. Its unsigned-body hash is
  // never released as the selected enrollment digest.
  if(first)check(!Object.hasOwn(policy,'enrollmentDigest'),'DEVICE_UNSIGNED_ENROLLMENT_DIGEST');
  const inspectedPolicy=first?{...policy,enrollmentDigest:sha(bodyRaw)}:policy;
  const checkBody=api.inspectOriginalProductDeviceV4IssuanceBodyDATA(role,rootRaw,first?null:r.enrollmentRaw,bodyRaw,inspectedPolicy,views,at);
  check(checkBody.dataOnly===true&&checkBody.authorized===false,'DEVICE_BODY');
  if(!signed){
    const snapshot=first?views.root:views.profile;
    const binding={owner:snapshot.owner,networkId:net,keyVersion:snapshot.activeRevision,executionHeight:snapshot.executionHeight};
    const bytes=api.encodeOriginalAuthSourceStatementV2(role,policy.signatureContract[role+'Frame'],binding,bodyRaw);
    const review={version:'YNX-ORIGINAL-SOURCE-ISSUANCE-APPROVAL/v1',role,
      purpose:first?'AUTH-SOURCE-ENROLLMENT':'AUTH-SOURCE-PROFILE',owner:binding.owner,
      networkId:net,keyVersion:binding.keyVersion,bodySHA256:sha(bodyRaw),messageSHA256:digest(bytes)};
    return {...noGrant,bodyRaw,bytes,review};
  }
  document(c,r.profileRaw);
  const result=api.verifyOriginalAuthSourceProfileV2(rootRaw,r.enrollmentRaw,r.profileRaw,policy,views,at);
  check(result.dataOnly===true&&result.nativeAdmission===false&&c.canonical(result.profile)===bodyRaw,'DEVICE_PROFILE_CHANGED');
  const review={sourceId:body.sourceId,profiles:[{profileDigest:sha(r.profileRaw),
    minimumSequence:body.minimumSequence,minimumFloor:body.minimumFloor,
    head:sha(c.canonical(body.selection.productSessionDeviceV4)),expiresAtMs:body.expiresAtMs}]};
  // DATA for the front door and both private backends. Never co-install the
  // two independent roles in the SDK single-owner table. Both profile hashes
  // are over original signed bytes, not a decoded profile body or head.
  const routes={version:'YNX-WALLET-DEVICE-ROUTES/v1',endpoint,registryDigest:registryHash,
    spki:policy.spki,finalDigest:sha(r.installed.profileRaw),deviceDigest:sha(r.profileRaw),
    issuedAtMs:body.issuedAtMs,expiresAtMs:body.expiresAtMs};
  check(routes.finalDigest!==routes.deviceDigest,'DEVICE_ROUTE_OVERLAP');
  if(mode==='current')return {...noGrant,review,routes};
  const {enrollmentRaw,profileRaw,headRaw}=r;
  const transition=document(c,headRaw);
  const hint=JSON.parse(Buffer.from(transition.body,'base64url').toString('utf8'));
  const p=api.verifyOriginalAuthSourceTransitionV2(rootRaw,enrollmentRaw,profileRaw,headRaw,policy,views,
    hint.nonce,{sequence:0,floor:0,head:'',timeFloor:0,executionHeight:'0'},at);
  check(p.historical===true&&p.dataOnly===true&&p.nativeAdmission===false&&p.status==='active'&&
    p.head===review.profiles[0].head,'DEVICE_TRANSITION');
  return {...noGrant,review,routes,historical:true,device:{node,policy,rootRaw,enrollmentRaw,profileRaw,headRaw}};
}
