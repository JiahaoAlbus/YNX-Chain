// Private SDK leaf, installed by assemble.mjs only. A public account signature
// is checked in addition to, never in place of, the original device HTTP proof.
import {createHash} from 'node:crypto';
import {encodeFields,u32} from '@ynx/batch-v01-candidate';
import {canonicalJSON} from './canonical.js';
import {readProductSessionAccountPolicy} from './product-session-account-policy.js';
import {assertSessionAccountPolicy} from './product-session-account-private.js';
import {decodeProductSessionProofHeaderV4,encodeProductSessionHTTPProofV4Message} from './product-session-proof-v4.js';
import {verifyWalletRevocationMemberDATA} from './product-session-pq-v4-codec.js';
import {walletManagementTargetDATA,inspectWalletManagementHTTPProofDATA} from './wallet-management-target.mjs';

export const purpose='WALLET-V4-SESSION-REVOKE';
export const approvalHeader='x-ynx-wallet-session-revoke-v1';
const version='YNX-WALLET-SESSION-REVOKE/v1';
const digest=x=>createHash('sha256').update(x).digest('hex');
const refuse=()=>{throw Object.assign(Error('PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED'),{code:'PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED'});};
const noGrant={authorized:false,managementApproved:false,globalRevocation:false,transactionAuthorized:false,retryAuthorized:false};
const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const registry='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68';

// Independent release must approve this exact additional account signing
// domain for one existing pair manifest before any server accepts a member.
const reviewedWalletRevokePolicy=Object.freeze([]);
function admitted(manifest,now){
  if(reviewedWalletRevokePolicy.length!==1)refuse();
  const p=reviewedWalletRevokePolicy[0];
  if(!Number.isSafeInteger(now)||!Number.isSafeInteger(p.notBeforeMs)||!Number.isSafeInteger(p.expiresAtMs)||
    now<p.notBeforeMs||now>=p.expiresAtMs||p.expiresAtMs-p.notBeforeMs>86400000||
    !/^[0-9a-f]{64}$/.test(manifest)||canonicalJSON(p)!==canonicalJSON({
      version,purpose,manifest,network,registry,applicationId:'com.ynxweb4.wallet.macos',
      scope:'own-session-only',notBeforeMs:p.notBeforeMs,expiresAtMs:p.expiresAtMs}))refuse();
}

export function readWalletApprovalHeader(raw,revoke){
  if(!Array.isArray(raw)||raw.length>256||raw.length%2)refuse();
  let wire;
  for(let i=0;i<raw.length;i+=2){
    if(typeof raw[i]!=='string')refuse();
    if(raw[i].toLowerCase()!==approvalHeader)continue;
    if(!revoke||wire!==undefined)refuse();
    const text=raw[i+1];
    if(typeof text!=='string'||text.length>131072||!/^[A-Za-z0-9_-]+$/.test(text))refuse();
    wire=Buffer.from(text,'base64url');
    if(wire.length<1||wire.length>98304||wire.toString('base64url')!==text)refuse();
  }
  return wire;
}

// Controller obtains the original session and POST proof internally. Only
// these exact bytes can be submitted to the independently approved signer.
export function prepareRevocationDATA(selection,proofHeader,at){
  const target=walletManagementTargetDATA(selection,at);
  const {member,...proof}=decodeProductSessionProofHeaderV4(proofHeader);
  const session=JSON.parse(selection.sessionOriginal),a=session.accountAuthorization;
  const record=JSON.parse(selection.registrationOriginal);
  if(!member||Date.parse(proof.expiresAt)>target.deadlineMs||Date.parse(proof.expiresAt)-Date.parse(proof.issuedAt)>30000||a.networkId!==network||record.pkA===a.pkA||record.pkB===a.pkB||
    proof.method!=='POST'||proof.path!=='/v4/product-sessions/revoke'||
    proof.bodyDigest!==digest(target.revokeOriginal)||proof.sessionBinding!==session.sessionBinding||
    ['productId','clientId','applicationId','bundleId','packageId','origin','callback','account',
      'deviceId','deviceRegistrationId','deviceRegistrationRevision','deviceRegistrationDigest']
        .some(k=>proof[k]!==session[k]))refuse();
  const packet={operationId:target.operationId,body:target.revokeOriginal,unsignedOriginal:canonicalJSON(proof),
    messageSHA256:digest(encodeProductSessionHTTPProofV4Message(proof,network))};
  const verified=inspectWalletManagementHTTPProofDATA(selection,packet,proofHeader,at);
  if(verified.httpSignatureVerified!==true||verified.authorized!==false)refuse();
  const body=Object.freeze({version,purpose,scope:'own-session-only',registry,network,
    operationId:target.operationId,account:session.account,owner:a.canonicalOwner,
    accountKeyDigest:digest(canonicalJSON(a)),sessionBinding:target.sessionBinding,
    sessionDigest:digest(selection.sessionOriginal),requestDigest:target.requestDigest,
    registrationDigest:target.registrationDigest,bodyDigest:proof.bodyDigest,
    deviceProofDigest:digest(proofHeader),issuedAt:proof.issuedAt,expiresAt:proof.expiresAt});
  const bytes=encodeFields([version,u32(4),Buffer.from(network,'hex'),a.canonicalOwner,canonicalJSON(body)]);
  if(bytes.length>16384)refuse();
  return Object.freeze({...noGrant,purpose,body,owner:a.canonicalOwner,networkId:network,
    pkA:a.pkA,pkB:a.pkB,messageSHA256:digest(bytes),get message(){return Buffer.from(bytes);}});
}

export function inspectRevocationDATA(selection,header,member,at){
  if(!(member instanceof Uint8Array)||member.buffer instanceof SharedArrayBuffer||member.length>98304)refuse();
  const original=Buffer.from(member);
  const plan=prepareRevocationDATA(selection,header,at);
  const session=JSON.parse(selection.sessionOriginal),a=session.accountAuthorization;
  verifyWalletRevocationMemberDATA(original,a,plan.message);
  return Object.freeze({...noGrant,operationId:plan.body.operationId,accountSignatureVerified:true,
    managementHeader:approvalHeader,value:original.toString('base64url')});
}

// No caller-selected signer. Called only from the original issuer's bound
// source, after device proof verification + durable nonce consumption.
export function checkWalletConsent(manifest,policyRef,sessionBinding,raw,context,at){
  if(!context||!sessionBinding)refuse();
  admitted(manifest,at);
  const body=JSON.parse(raw);
  const {sessionOriginal,proofHeader,member}=context;
  const selection=Object.freeze({operationId:body.operationId,requestOriginal:canonicalJSON(body.request),
    registrationOriginal:body.registrationOriginal,sessionOriginal});
  const session=JSON.parse(sessionOriginal);
  if(session.sessionBinding!==sessionBinding||walletManagementTargetDATA(selection,at).revokeOriginal!==raw)refuse();
  const view=now=>{
    admitted(manifest,now);
    assertSessionAccountPolicy(session,readProductSessionAccountPolicy(policyRef,body.account,new Date(now)));
    context.assertOriginal();
  };
  view(at);
  const plan=prepareRevocationDATA(selection,proofHeader,at);
  verifyWalletRevocationMemberDATA(member,session.accountAuthorization,plan.message);
  let floor=at;
  return now=>{
    if(now<floor||now>=Date.parse(plan.body.expiresAt))refuse();
    view(now);
    floor=now;
  };
}
