// The SDK only signs an enrollment of a service. An application, receipt
// or review document is never such an enrollment. No custody imports here.
import {resolve} from 'node:path';
import {check,sha,walletReviewDigest} from '../../commissioning/stage.mjs';
import {checkWindow} from '../../commissioning/source.mjs';
import {registrations} from '../../delta/current-device/scope.mjs';

const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const endpoint='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current';
const roles=['root','profile','current','subject'];
const flags={dataOnly:true,authorized:false,current:false,userApproved:false,
  deviceRegistered:false,nativeAdmission:false,transactionAuthorized:false,maySign:false};
export const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)&&!/^0+$/.test(x);
const safePath=x=>typeof x==='string'&&x!=='/'&&x.startsWith('/')&&x===resolve(x)&&!/[\\\x00-\x1f]/.test(x);

async function scope(c,kind){
 if(kind==='query'){
  const q=await c.load('native/original-product-device-v4-query-source-contract.mjs');
  check(q.PRODUCT_DEVICE_V4_QUERY_PURPOSE==='product-session-device-query-source-v4'&&
   c.canonical(q.PRODUCT_DEVICE_V4_QUERY_OPERATIONS)==='["device.original-query"]','ENROLL_QUERY_SCOPE');
  return {purpose:q.PRODUCT_DEVICE_V4_QUERY_PURPOSE,operations:q.PRODUCT_DEVICE_V4_QUERY_OPERATIONS};
 }
 check(kind==='provision','ENROLL_PURPOSE');
 const p=await c.load('native/original-product-device-v4-provisioning-source-contract.mjs');
 check(p.PRODUCT_DEVICE_V4_PROVISIONING_PURPOSE==='product-session-device-provisioning-source-v4'&&
  c.canonical(p.PRODUCT_DEVICE_V4_PROVISIONING_OPERATIONS)==='["device.creation-prepare","device.original-query"]',
  'ENROLL_PROVISION_SCOPE');
 return {purpose:p.PRODUCT_DEVICE_V4_PROVISIONING_PURPOSE,operations:p.PRODUCT_DEVICE_V4_PROVISIONING_OPERATIONS};
}
const document=(c,raw)=>{
 const parsed=JSON.parse(raw);
 check(typeof raw==='string'&&c.canonical(parsed)===raw,'ENROLL_ENCODING');
 return parsed;
};
export function liveWindow(plan,instant){
 checkWindow(plan.registrationWindow,instant,30000);
 checkWindow({notBeforeMs:plan.terms.issuedAtMs,expiresAtMs:plan.terms.expiresAtMs},instant,86400000);
}
// Production calls only after both the protected service and independent
// source selection have been held. Tests can exercise DATA, never a grant.
export async function requestDATA(c,bridge,received,packet,plan,raw,instant,recovery=null){
 const {canonical,exact}=c;
 exact(plan,['version','sdkDigest','intakeUid','kind','reference','node','root','registrations','policy',
  'registrationWindow','terms']);
 exact(plan.node,['origin','spki','nativeChainId']);
 exact(plan.policy,['productId','applicationId','rootDigest','endpoint','spki','signatureContract']);
 exact(plan.registrationWindow,['notBeforeMs','expiresAtMs']);
 exact(plan.registrations,roles);
 exact(plan.terms,['sourceId','currentStatePath','issuedAtMs','expiresAtMs']);
 exact(raw,['root','registrations']);
 check(c.inputs.stamp.digest===walletReviewDigest&&plan.version==='YNX-WALLET-INTAKE-ENROLLMENT/v1'&&
  plan.sdkDigest===walletReviewDigest&&plan.intakeUid===process.getuid()&&plan.intakeUid>0&&
  Number.isSafeInteger(instant),'ENROLL_RELEASE');
 const {purpose,operations}=await scope(c,plan.kind);
 const intake=bridge.originalDATA(c,received,packet,plan.reference);
 const {node,policy,registrationWindow,terms}=plan;
 const {signatureContract}=policy;
 const origin=new URL(node.origin);
 check(node.origin===origin.origin&&origin.protocol==='https:'&&digest(node.spki)&&node.nativeChainId==='6423'&&
  policy.productId==='wallet'&&policy.applicationId==='com.ynxweb4.wallet.macos'&&policy.endpoint===endpoint&&
  digest(policy.spki)&&signatureContract.purpose===purpose&&safePath(terms.currentStatePath),'ENROLL_POLICY');
 const root=document(c,raw.root);
 check(sha(raw.root)===plan.root.sha256&&plan.root.sha256===policy.rootDigest&&root.networkId===network&&
  root.purpose===purpose&&roles.every(name=>sha(raw.registrations[name])===plan.registrations[name].sha256),
  'ENROLL_REFERENCE');
 const when=recovery===null?instant:Math.max(registrationWindow.notBeforeMs,terms.issuedAtMs);
 check(when<=instant,'ENROLL_FUTURE');
 liveWindow(plan,when);
 const views=await registrations(c,raw.registrations);
 const {inspectPQAuthorizationView:inspect}=await c.load('src/pq-wallet-policy.js');
 const selected=roles.map(k=>{
  const v=views[k],active=inspect(v).activeRecord;
  check(v.networkId===network&&v.owner!=='0x'+'0'.repeat(40)&&active.revision===v.activeRevision,
    'ENROLL_SNAPSHOT');
  return {owner:v.owner,pkA:active.pkA,pkB:active.pkB};
 });
 for(const key of ['owner','pkA','pkB']){
  check(new Set(selected.map(value=>value[key])).size===4,'ENROLL_ROLE_REUSE');
  check(selected.at(-1)[key]===intake.subject[key],'ENROLL_WRONG_SUBJECT');
 }
 const e={version:2,purpose,rootId:root.rootId,rootOwner:root.rootOwner,...terms,service:purpose,
  productId:'wallet',platform:'macos',applicationId:policy.applicationId,
  gatewayOrigin:new URL(endpoint).origin,registryDigest:c.inputs.registryDigest,
  profileOwner:views.profile.owner,currentOwner:views.current.owner,endpoint,spki:policy.spki,operations};
 const bodyRaw=canonical(e);
 const api=await c.load('native/original-auth-identity-source-v2-verifier.mjs');
 const role='enrollment';
 // Match the existing Device issuer's unsigned DATA preflight. This value
 // never enters a selector. Signed lookup requires the actual envelope pin.
 const inspected=api.inspectOriginalProductDeviceV4IssuanceBodyDATA(role,raw.root,null,bodyRaw,
  {...policy,enrollmentDigest:sha(bodyRaw)},views,when);
 check(inspected.role===role&&inspected.dataOnly&&inspected.authorized===false&&inspected.nativeAdmission===false&&
  inspected.bodySHA256===sha(bodyRaw),'ENROLL_BODY');
 const binding={networkId:network,owner:views.root.owner,keyVersion:views.root.activeRevision,
  executionHeight:views.root.executionHeight};
 const bytes=Buffer.from(api.encodeOriginalAuthSourceStatementV2(role,signatureContract.enrollmentFrame,binding,bodyRaw));
 const review={version:'YNX-ORIGINAL-SOURCE-ISSUANCE-APPROVAL/v1',role,purpose:'AUTH-SOURCE-ENROLLMENT',
  owner:binding.owner,networkId:network,keyVersion:binding.keyVersion,bodySHA256:sha(bodyRaw),messageSHA256:sha(bytes)};
 // Do not add application fields to the SDK frame. Retain the exact separate
 // subject and decision context so a different receipt cannot reuse the handoff.
 const link={version:'YNX-WALLET-INTAKE-ENROLLMENT-LINK/v1',purpose,operations,planSHA256:sha(canonical(plan)),
  reference:intake.reference,device:intake.device,publicBindingSHA256:intake.binding,
  subjectOwner:views.subject.owner,binding,bodySHA256:review.bodySHA256,messageSHA256:review.messageSHA256};
 const summary={...flags,purpose,linkSHA256:sha(canonical(link)),bodySHA256:review.bodySHA256,
  messageSHA256:review.messageSHA256};
 if(recovery===null)return {...summary,state:'unsigned-enrollment-request',bytes,bodyRaw,review,link};
 exact(recovery,['linkSHA256','enrollmentRaw','enrollmentSHA256']);
 check(digest(recovery.linkSHA256)&&digest(recovery.enrollmentSHA256)&&recovery.linkSHA256===summary.linkSHA256&&
  recovery.enrollmentSHA256===sha(recovery.enrollmentRaw),'ENROLL_HISTORY_PIN');
 const env=document(c,recovery.enrollmentRaw);
 check(env.body===Buffer.from(bodyRaw).toString('base64url')&&Object.keys(binding).every(k=>env[k]===binding[k]),
  'ENROLL_OTHER_ORIGINAL');
 const verified=api.verifyOriginalAuthSourceEnrollmentV2(raw.root,recovery.enrollmentRaw,
  {...policy,enrollmentDigest:recovery.enrollmentSHA256},views,when);
 check(verified.dataOnly&&verified.nativeAdmission===false&&canonical(verified.enrollment)===bodyRaw,
  'ENROLL_SIGNATURE');
 return {...summary,state:'signed-enrollment-history-only',historical:true,queryOnly:true,
  originalSHA256:recovery.enrollmentSHA256};
}
