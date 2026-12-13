// Public data only. No selection, credential generation, access to custody or
// authority. SDK time limits are rechecked independently inside the Vault.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {canonicalJSON as encode,exactFields as exact} from '../../../packages/wallet-auth/src/canonical.js';
import {prepareOriginalWalletServiceRoleEnrollmentReview,ORIGINAL_WALLET_SERVICE_ROLE_PURPOSE,
  ORIGINAL_WALLET_SERVICE_ROLE_RECEIPT_DOMAIN} from '../../../packages/wallet-auth/src/original-wallet-service-role-enrollment-state.js';
export const digestOf=x=>createHash('sha256').update(encode(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)&&!/^0+$/.test(x);
function requireMatch(value){if(!value)throw Error('PUBLISHER_WINDOW_MISMATCH');}

export function scheduledReview(plan){
  exact(plan,['version','account','vaultId','holderPublicKey','root','operationId','registryDigest',
    'gatewayManifestDigest','targetConsumerManifestDigest','issuedAt','expiresAt','nonce']);
  const {root,operationId,registryDigest,gatewayManifestDigest,targetConsumerManifestDigest,
    issuedAt,expiresAt,nonce,holderPublicKey}=plan;
  exact(root,['version','purpose','rootId','rootKeyId','publicKey']);
  requireMatch(plan.version===2&&typeof plan.account==='string'&&/^0x[0-9a-fA-F]{40}$/.test(plan.account)&&
    typeof plan.vaultId==='string'&&plan.vaultId.length>0&&plan.vaultId.length<=128&&
    [registryDigest,gatewayManifestDigest,targetConsumerManifestDigest].every(hex)&&
    root.purpose===ORIGINAL_WALLET_SERVICE_ROLE_PURPOSE&&root.version===1&&
    typeof root.publicKey==='string'&&root.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')&&
    !root.publicKey.includes('PRIVATE'));
  const key=createPublicKey(root.publicKey);
  requireMatch(key.asymmetricKeyType==='ed25519'&&key.export({format:'pem',type:'spki'})===root.publicKey&&
    key.export({format:'der',type:'spki'}).subarray(-32).toString('base64url')!==holderPublicKey);
  return prepareOriginalWalletServiceRoleEnrollmentReview({version:'ynx-wallet-service-role-enrollment-review/v1',
    purpose:root.purpose,rootId:root.rootId,rootKeyId:root.rootKeyId,
    service:'wallet-product-session-v2',productId:'developer',platform:'macos',gatewayOrigin:'https://wallet-auth.ynxweb4.com',
    registryDigest,targetConsumerManifestDigest,gatewayManifestDigest,operationId,holderPublicKey,issuedAt,expiresAt,nonce});
}

// Expiry never prevents inspection of original bytes. This is deliberately
// incapable of granting a current role or updating the Vault.
export function inspectSignedOriginal(plan,expected,receipt,role=null){
  const review=scheduledReview(plan), reviewDigest=digestOf(review);
  exact(receipt,['body','signature']);
  const {body,signature}=receipt;
  const {roleExpiresAt,decision}=body;
  requireMatch(expected.reviewDigest===reviewDigest&&expected.roleExpiresAt===roleExpiresAt&&
    Number.isSafeInteger(roleExpiresAt)&&roleExpiresAt>review.issuedAt&&roleExpiresAt-review.issuedAt<=86400000&&
    ['approved','revoked'].includes(decision)&&encode(body)===encode({...review,
      version:'ynx-wallet-service-role-enrollment-receipt/v1',reviewDigest,decision,roleExpiresAt}));
  function authenticate(domain,statement,sig){
    requireMatch(typeof sig==='string'&&sig.length===86&&Buffer.from(sig,'base64url').toString('base64url')===sig&&
      verify(null,Buffer.from(domain+encode(statement)),createPublicKey(plan.root.publicKey),Buffer.from(sig,'base64url')));
  }
  authenticate(ORIGINAL_WALLET_SERVICE_ROLE_RECEIPT_DOMAIN,body,signature);
  if(role!==null){
    const {signature:sig,...statement}=role;
    const publicKey=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),
      Buffer.from(review.holderPublicKey,'base64url')]),format:'der',type:'spki'}).export({type:'spki',format:'pem'});
    requireMatch(decision==='approved'&&encode(statement)===encode({version:1,purpose:review.purpose,
      rootId:review.rootId,rootKeyId:review.rootKeyId,keyId:expected.keyId,publicKey,environment:'testnet',
      service:review.service,productId:review.productId,platform:review.platform,gatewayOrigin:review.gatewayOrigin,
      registryDigest:review.registryDigest,issuedAtMs:review.issuedAt,expiresAtMs:roleExpiresAt,registrationNonce:review.nonce}));
    authenticate('YNX_WALLET_SERVICE_ADMISSION_PUBLISHER_V1\n',statement,sig);
  }
  return {operationId:review.operationId,reviewDigest,decision,receiptDigest:digestOf(receipt),
    roleDigest:role?digestOf(role):null,originalOnly:true,admitted:false};
}
