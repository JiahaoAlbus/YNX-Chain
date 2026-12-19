// Only imported inside the pinned, privately assembled receiving graph.
// The application, a V4 creation operation and an issuer journal marker are separate identifiers.
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {parseWalletApplication,clientNetwork,walletRegistryPin} from '../../../../src/wallet-client-application.mjs';
import {reconcileReview} from '../../../../src/wallet-client-review.mjs';
import {sha,check,walletReviewDigest} from '../../commissioning/stage.mjs';
import {checkWindow,prepareSource} from '../../commissioning/source.mjs';
import {registrations,FINAL} from '../../delta/current-device/scope.mjs';
export const limits=Object.freeze({dataOnly:true,identityVerified:false,registered:false,authorized:false,
 transactionAuthorized:false,approved:false,maySign:false,current:false,SourceAdmission:false,NativeAdmission:false});
const product='com.ynxweb4.wallet.macos';
const gateway='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current';
const names=['root','current','profile','subject'];
const provision='product-session-device-provisioning-source-v4',query='product-session-device-query-source-v4';
const fields=['account','clientId','productId','platform','applicationId','deviceId'];
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)&&!/^0+$/.test(x);
export function originalDATA(c,received,packet,reference){
 const row=parseWalletApplication(received.original,'installed-application');
 const match=reconcileReview(packet,row);
 const {identity:id,chainId,registrySHA256,publicBinding}=row.body;
 check(c.inputs.stamp.digest===walletReviewDigest&&registrySHA256===walletRegistryPin&&
  c.inputs.registryFileDigest===registrySHA256&&chainId==='ynx_6423-1'&&id.networkId===clientNetwork&&
  id.productId==='wallet'&&id.applicationId===product&&id.platform==='macos'&&id.clientId==='ynx-wallet-macos-v1',
  'INTAKE_CLIENT_SCOPE');
 c.exact(reference,['operationId','digest','packetSHA256']);
 check(received.operationId===row.operationId&&received.digest===row.digest&&
  Object.keys(reference).every(k=>hash(reference[k])&&reference[k]===match[k]),'INTAKE_ORIGINAL_MISMATCH');
 const association=Object.fromEntries(fields.map(k=>[k,id[k]]));
 const {owner,pkA,pkB}=pqPublicBindingToRegistrationKeys(publicBinding);
 check(owner===id.canonicalOwner,'INTAKE_OWNER');
 const subject={owner,pkA,pkB};
 return {row,association,subject,reference:{...reference},device:match.device,binding:match.binding};
}
// Build the original SDK's DATA from the receiving journal, never from applicant-supplied terms.
// Only the independent operator can select generation, creation id, nonce and time.
export async function scopeDATA(c,intake,kind,terms,now){
 const {row,association}=intake,id=row.body.identity;
 const api=await c.load('src/original-device-create-intent.js');
 const stable=api.createOriginalDeviceIdentityDATA(id).stableDeviceIdentity;
 check(sha(stable)===intake.device,'INTAKE_DEVICE');
 const args=[association,id.networkId,id.canonicalOwner,terms.issuedAtMs,terms.expiresAtMs,now];
 const selected={association};
 if(kind==='query'){
  c.exact(terms,['issuedAtMs','expiresAtMs']);
  const scope={version:'4',stableDeviceIdentity:stable,identityBinding:id};
  const {inspectOriginalProductDeviceV4QueryScopeDATA:inspect}=await c.load('native/original-product-device-v4-query-source-contract.mjs');
  const result=inspect(scope,...args);
  check(result.queryOnly===true&&result.authorized===false,'INTAKE_QUERY_SCOPE');
  selected.productSessionDeviceV4Query=scope;
 }else{
  check(kind==='provision','INTAKE_KIND');
  c.exact(terms,['generation','operationId','nonce','issuedAtMs','expiresAtMs']);
  const {generation,operationId,nonce,issuedAtMs,expiresAtMs}=terms;
  check(operationId!==row.operationId&&operationId!==row.digest&&hash(nonce)&&nonce!==row.operationId&&
   nonce!==operationId,'INTAKE_CREATION_REUSE');
  const intent=api.createOriginalDeviceCreateIntentDATA({...id,generation,operationId,nonce,
   issuedAt:new Date(issuedAtMs).toISOString(),expiresAt:new Date(expiresAtMs).toISOString()});
  check(intent.stableDeviceIdentity===stable,'INTAKE_DEVICE');
  const {inspectOriginalProductDeviceV4ProvisioningScopeDATA:inspect}=await c.load('native/original-product-device-v4-provisioning-source-contract.mjs');
  const scope={version:'4',intentOriginal:intent.approvedTerms,nativeIntentDATA:intent.nativeIntentDATA};
  const result=inspect(scope,...args);
  check(result.userApproved===false&&result.authorized===false,'INTAKE_PROVISION_SCOPE');
  selected.productSessionDeviceV4Provisioning=scope;
 }
 return {purpose:kind==='query'?query:provision,selection:selected,...limits};
}
export async function matchProfile(c,intake,body,at){
 const {association,row}=intake,id=row.body.identity,s=body.selection;
 check(body.subjectOwner===id.canonicalOwner&&canonicalJSON(s.association)===canonicalJSON(association)&&
  s.expectedRequest.registryDigest===c.inputs.registryDigest&&s.expectedRequest.productId==='wallet'&&
  s.expectedRequest.applicationId===product&&s.expectedRequest.platform==='macos','INTAKE_PROFILE');
 if(body.purpose===FINAL){
  const v=s.productSessionDeviceV4RegisteredFinalization;
  check(s.runtimeImageBindingV1&&Object.keys(id).every(k=>id[k]===v.expected[k])&&
   ![v.originalCreationOperation,v.originalRegistrationOperation].includes(row.operationId),'INTAKE_FINAL_DEVICE');
  const {inspectOriginalProductDeviceV4RegisteredFinalizationScopeDATA:inspect}=
   await c.load('native/original-product-device-v4-registered-finalization-source-contract.mjs');
  inspect(v,association,id.networkId,id.canonicalOwner,body.issuedAtMs,body.expiresAtMs,at);
 }else{
  const isQuery=body.purpose===query;
  check(isQuery||body.purpose===provision,'INTAKE_PROFILE_PURPOSE');
  const field=isQuery?'productSessionDeviceV4Query':'productSessionDeviceV4Provisioning';
  const {inspectOriginalDeviceCreateIntentDATA}=await c.load('src/original-device-create-intent.js');
  const t=isQuery?null:inspectOriginalDeviceCreateIntentDATA(Buffer.from(s[field].intentOriginal)).terms;
  const terms=isQuery?{issuedAtMs:body.issuedAtMs,expiresAtMs:body.expiresAtMs}:
   {generation:t.generation,operationId:t.operationId,nonce:t.nonce,
    issuedAtMs:Date.parse(t.issuedAt),expiresAtMs:Date.parse(t.expiresAt)};
  const expected=await scopeDATA(c,intake,isQuery?'query':'provision',terms,at);
  check(canonicalJSON(expected.selection[field])===canonicalJSON(s[field]),'INTAKE_PROFILE_DEVICE');
 }
}

// Re-use the exact original issuer-request and signed V2 verifier. This is never a current check.
// The issuer's private approval, custody references and journal are not inputs to this service.
export async function issuerDATA(c,read,intake,request,profileRaw,now){
 c.exact(request,['node','root','policy','registrations','registrationWindow','action']);
 const {node,policy,registrationWindow:window,action}=request;
 c.exact(node,['origin','spki','nativeChainId']);
 c.exact(window,['notBeforeMs','expiresAtMs']);
 c.exact(action,['role','enrollment','body']);
 const origin=new URL(node.origin);
 check(action.role==='profile'&&node.origin===origin.origin&&origin.protocol==='https:'&&hash(node.spki)&&
  node.nativeChainId==='6423'&&policy.productId==='wallet'&&policy.applicationId===product&&hash(policy.spki)&&
  policy.endpoint===gateway,'INTAKE_ISSUER_SCOPE');
 const root=read(request.root,16384),bodyRaw=read(action.body,65536),body=JSON.parse(bodyRaw);
 const enrollment=read(action.enrollment,393216),role=JSON.parse(root);
 check(role.networkId===clientNetwork&&[provision,query,FINAL].includes(body.purpose)&&
  policy.signatureContract.purpose===body.purpose,'INTAKE_NETWORK');
 const historical=profileRaw!==null;
 // Original profile and envelope only. Never slide a live clock to fit an expired review.
 const at=historical?Math.max(window.notBeforeMs,body.issuedAtMs):now;
 check(Number.isSafeInteger(now)&&now>=at,'INTAKE_TIME');
 checkWindow(window,at,30000);
 await matchProfile(c,intake,body,at);
 c.exact(request.registrations,names);
 const raw=Object.fromEntries(names.map(k=>[k,read(request.registrations[k],393216)]));
 const views=await registrations(c,raw);
 const {inspectPQAuthorizationView}=await c.load('src/pq-wallet-policy.js');
 const active=Object.fromEntries(names.map(k=>[k,inspectPQAuthorizationView(views[k]).activeRecord]));
 for(const k of ['owner','pkA','pkB']){
  const fields=names.map(name=>k==='owner'?views[name].owner:active[name][k]);
  check(new Set(fields).size===4&&fields.at(-1)===intake.subject[k],'INTAKE_ROLE_BINDING');
 }
 const api=await c.load('native/original-auth-identity-source-v2-verifier.mjs');
 const approvedEnrollment=api.verifyOriginalAuthSourceEnrollmentV2(root,enrollment,policy,views,at).enrollment;
 check(approvedEnrollment.registryDigest===c.inputs.registryDigest&&approvedEnrollment.productId==='wallet'&&
  approvedEnrollment.platform==='macos'&&approvedEnrollment.applicationId===product,'INTAKE_ENROLLMENT');
 const binding={networkId:clientNetwork,owner:views.profile.owner,
  keyVersion:views.profile.activeRevision,executionHeight:views.profile.executionHeight};
 const data=api.inspectOriginalProductDeviceV4IssuanceBodyDATA('profile',root,enrollment,bodyRaw,policy,views,at);
 check(data.dataOnly===true&&data.authorized===false&&data.nativeAdmission===false,'INTAKE_ISSUE_SCOPE');
 const base={...limits,purpose:body.purpose,bodySHA256:sha(bodyRaw)};
 if(historical){
  const envelope=JSON.parse(profileRaw);
  check(c.canonical(envelope)===profileRaw&&envelope.body===Buffer.from(bodyRaw).toString('base64url')&&
   Object.keys(binding).every(k=>envelope[k]===binding[k]),'INTAKE_OTHER_PROFILE');
  const verified=api.verifyOriginalAuthSourceProfileV2(root,enrollment,profileRaw,policy,views,at);
  check(verified.dataOnly===true&&verified.nativeAdmission===false&&c.canonical(verified.profile)===bodyRaw,
   'INTAKE_PROFILE_VERIFY');
  return {...base,state:'signed-profile-history-only',queryOnly:true,historical:true,
   originalSHA256:sha(profileRaw)};
 }
 const message=api.encodeOriginalAuthSourceStatementV2('profile',policy.signatureContract.profileFrame,binding,bodyRaw);
 const review={version:'YNX-ORIGINAL-SOURCE-ISSUANCE-APPROVAL/v1',role:'profile',
  purpose:'AUTH-SOURCE-PROFILE',owner:binding.owner,networkId:binding.networkId,keyVersion:binding.keyVersion,
  bodySHA256:sha(bodyRaw),messageSHA256:sha(message)};
 if(body.purpose===FINAL){
  const finalChecks=[];
  const original=await prepareSource({...c,read,finalChecks},request,'issuer-request');
  for(const f of finalChecks)f();
  check(c.canonical(original.review)===c.canonical(review)&&Buffer.from(original.message).equals(Buffer.from(message)),
   'INTAKE_ISSUER_MISMATCH');
 }
 return {...base,state:'unsigned-profile-request',review,message};
}
