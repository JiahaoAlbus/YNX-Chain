// Public, offline, first registration only. No signing API, account keys or
// instance selection. The independent root decides and signs both statements.
import {createPublicKey} from 'node:crypto';
import {check,sha} from '../commissioning/stage.mjs';

export const publisherDomain='YNX_WALLET_SERVICE_ADMISSION_PUBLISHER_V1\n';
const rawKey=key=>key.export({type:'spki',format:'der'}).subarray(-32).toString('base64url');
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const token=x=>typeof x==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(x);
const bytes32=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x)&&Buffer.from(x,'base64url').toString('base64url')===x;
const publicKey=x=>createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),
  Buffer.from(x,'base64url')]),format:'der',type:'spki'});

export function firstReview(ctx,readback,root,selection,mode,now){
  const {exact,canonical,inputs,enrollment}=ctx;
  check(['receipt-request','role-request','verify'].includes(mode),'PUBLISHER_MODE');
  exact(readback,['version','rootAnchor','holderPublicKey','operations','history']);
  check(readback.version===1&&Array.isArray(readback.operations)&&readback.operations.length===1&&
    Array.isArray(readback.history),'PUBLISHER_FIRST_ONLY');
  const op=readback.operations[0];
  exact(op,['review','state']);
  check(op.state!=='UNKNOWN','PUBLISHER_QUERY_ORIGINAL_ONLY');
  const pending=mode==='receipt-request';
  check((pending&&op.state==='pending'&&readback.history.length===0)||
    (!pending&&op.state==='approved'&&readback.history.length===1),'PUBLISHER_STATE');
  const review=enrollment.prepareOriginalWalletServiceRoleEnrollmentReview(op.review);
  check(bytes32(review.nonce),'PUBLISHER_NONCE');
  check(bytes32(readback.holderPublicKey)&&readback.holderPublicKey===review.holderPublicKey,
    'PUBLISHER_HOLDER');
  exact(selection,['version','sdkDigest','rootDigest','operationId','reviewDigest','holderPublicKey',
    'targetConsumerManifestDigest','gatewayManifestDigest','keyId','decision','roleExpiresAt']);
  check(selection.version===1&&selection.sdkDigest===inputs.stamp.digest&&digest(selection.rootDigest)&&
    sha(canonical(root))===selection.rootDigest&&selection.reviewDigest===sha(canonical(review))&&
    selection.operationId===review.operationId&&selection.holderPublicKey===review.holderPublicKey&&
    selection.gatewayManifestDigest===review.gatewayManifestDigest&&
    selection.targetConsumerManifestDigest===review.targetConsumerManifestDigest&&
    token(selection.keyId)&&review.registryDigest===inputs.registryDigest,'PUBLISHER_SELECTION');
  exact(root,['version','rootId','rootKeyId','publicKey','purpose']);
  check(root.version===1&&root.purpose===enrollment.ORIGINAL_WALLET_SERVICE_ROLE_PURPOSE&&
    root.rootId===review.rootId&&root.rootKeyId===review.rootKeyId&&typeof root.publicKey==='string'&&
    root.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')&&root.publicKey.length<=4096&&
    !root.publicKey.includes('PRIVATE KEY'),'PUBLISHER_ROOT');
  const rootKey=createPublicKey(root.publicKey);
  check(rootKey.asymmetricKeyType==='ed25519'&&root.publicKey===rootKey.export({type:'spki',format:'pem'}),
    'PUBLISHER_ROOT_TYPE');
  const anchor={rootId:root.rootId,rootKeyId:root.rootKeyId,purpose:root.purpose,publicKey:rawKey(rootKey)};
  check(anchor.publicKey!==review.holderPublicKey&&canonical(anchor)===canonical(readback.rootAnchor),
    'PUBLISHER_ROOT_ANCHOR');
  const {decision,reviewDigest,roleExpiresAt}=selection;
  check(pending?['approved','revoked'].includes(decision):decision==='approved','PUBLISHER_DECISION');
  check(Number.isSafeInteger(roleExpiresAt)&&Number.isSafeInteger(now)&&now>=review.issuedAt&&
    now<roleExpiresAt&&roleExpiresAt-review.issuedAt<=86400000&&(!pending||now<review.expiresAt),
    'PUBLISHER_WINDOW');
  return {review,anchor,receipt:{...review,version:'ynx-wallet-service-role-enrollment-receipt/v1',
    decision,reviewDigest,roleExpiresAt}};
}

// A pending public review does not authorize a role request. Require the
// independently signed enrollment receipt already recorded by the Vault.
export function preparePublisher(ctx,readback,root,selection,mode,now,roleSource){
  const {canonical,enrollment,admission}=ctx;
  const {review,anchor,receipt}=firstReview(ctx,readback,root,selection,mode,now);
  const {registryDigest,targetConsumerManifestDigest,gatewayManifestDigest,operationId,holderPublicKey}=review;
  if(mode==='receipt-request'){
    return {message:Buffer.from(enrollment.ORIGINAL_WALLET_SERVICE_ROLE_RECEIPT_DOMAIN+canonical(receipt))};
  }
  const verifier=enrollment.createOriginalWalletServiceRolePublicApprovalVerifier({rootAnchor:anchor,
    registryDigest,targetConsumerManifestDigest,gatewayManifestDigest,operationId,holderPublicKey});
  try{
    verifier.verify(readback,now);
    check(canonical(readback.history[0].receipt.body)===canonical(receipt),'PUBLISHER_ORIGINAL_RECEIPT');
  }finally{verifier.retire();}
  const body={version:1,purpose:root.purpose,rootId:root.rootId,rootKeyId:root.rootKeyId,keyId:selection.keyId,
    publicKey:publicKey(holderPublicKey).export({type:'spki',format:'pem'}),environment:'testnet',
    service:review.service,productId:review.productId,platform:review.platform,gatewayOrigin:review.gatewayOrigin,
    registryDigest,issuedAtMs:review.issuedAt,expiresAtMs:selection.roleExpiresAt,registrationNonce:review.nonce};
  if(mode==='role-request')return {message:Buffer.from(publisherDomain+canonical(body))};
  check(roleSource?.rootDigest===selection.rootDigest,'PUBLISHER_ROOT_DIGEST');
  const holder=admission.prepareOriginalWalletServiceAdmissionHolderBinding(roleSource,()=>new Date());
  const {binding:b}=holder;
  check(b.rootDigest===selection.rootDigest&&b.roleDigest===roleSource.roleDigest&&b.keyId===body.keyId&&
    b.rootId===body.rootId&&b.rootKeyId===body.rootKeyId&&b.rootPublicKey===anchor.publicKey&&
    b.holderPublicKey===holderPublicKey&&b.registrationNonce===body.registrationNonce&&
    b.registryDigest===body.registryDigest&&b.issuedAtMs===body.issuedAtMs&&b.expiresAtMs===body.expiresAtMs,
    'PUBLISHER_CERTIFICATE');
  holder.assertCurrent();
  return {roleSource};
}
