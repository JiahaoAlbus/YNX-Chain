// Private to installed Main and the independent PQ profile service. An E5
// signature authenticates only a current-session read. The independent,
// single-use transaction approval is retained and checked separately.
import {createHash} from 'node:crypto';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {decodeProductSessionProofHeaderV4} from '@ynx-chain/wallet-auth/product-session-proof-v4';
import {inspectProductSessionHTTPProofForDeviceRecordV4Data} from '@ynx-chain/wallet-auth/product-session-device-registration-v4';
import {parsePQTransferV2OriginalDATA} from './wallet-pq-v2-original.mjs';
const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const path='/v4/product-sessions/current';
const limit=8388608;
const sha=v=>createHash('sha256').update(v).digest('hex');
const check=v=>{if(!v)throw Object.assign(Error('WALLET_TRANSFER_DEVICE_PROOF'),{code:'WALLET_TRANSFER_DEVICE_PROOF'});};
export function deviceNonce(original,sessionBinding,salt){
  check(typeof sessionBinding==='string'&&/^[a-f0-9]{64}$/.test(sessionBinding)&&
    typeof salt==='string'&&salt.length===43&&Buffer.from(salt,'base64url').toString('base64url')===salt);
  const digest=sha(canonicalJSON(original));
  return createHash('sha256').update(canonicalJSON(['YNX-DEVICE-CURRENT-FOR-REVIEW/v1',network,sessionBinding,digest,salt])).digest('base64url');
}
export function decodePublishedTransferDATA(bytes){
  check(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=limit);
  const value=JSON.parse(bytes.toString('utf8'));
  check(value?.version===2&&Object.keys(value).sort().join()==='original,proofHeader,salt,version'&&
    typeof value.proofHeader==='string'&&value.proofHeader.length<=196608&&
    Buffer.from(canonicalJSON(value)).equals(bytes));
  const {original:o,salt,proofHeader}=value;
  const marker={account:o.intent.principal,kind:'pq-transfer',operationId:o.operationId,intent:o.intent,v2Original:o};
  const original=parsePQTransferV2OriginalDATA(marker,o);
  const review=JSON.parse(original.reviewOriginal);
  const {member,...unsigned}=decodeProductSessionProofHeaderV4(proofHeader);
  check(member&&review.networkId===network&&unsigned.canonicalOwner===review.account&&
    unsigned.version==='4'&&unsigned.nonce===deviceNonce(original,unsigned.sessionBinding,salt)&&
    unsigned.method==='GET'&&unsigned.path===path&&unsigned.bodyDigest===sha('')&&
    unsigned.productId==='wallet'&&unsigned.clientId==='ynx-wallet-macos-v1'&&
    unsigned.applicationId==='com.ynxweb4.wallet.macos'&&unsigned.bundleId===unsigned.applicationId&&
    unsigned.origin==='app://macos/com.ynxweb4.wallet.macos'&&unsigned.packageId===null&&
    unsigned.callback==='ynxwallet://wallet-auth/callback'&&
    unsigned.issuedAt>=review.issuedAt&&unsigned.issuedAt<review.expiresAt);
  return {marker,review,proofHeader,unsigned};
}
// The only selection accepted by the service comes from the verified profile.
// Historical verification is distinct from currentness and never replays HTTP.
export function inspectPublishedTransferDATA(bytes,registrationOriginal,sessionOriginal,atMs){
  const parsed=decodePublishedTransferDATA(bytes),{unsigned,proofHeader,review}=parsed;
  const session=JSON.parse(sessionOriginal);
  check(Number.isSafeInteger(atMs)&&canonicalJSON(session)===sessionOriginal&&session.version==='4'&&
    session.sessionBinding===unsigned.sessionBinding&&unsigned.account===session.account&&
    session.deviceId===unsigned.deviceId&&session.deviceRegistrationDigest===unsigned.deviceRegistrationDigest&&
    session.accountAuthorization.networkId===network&&session.accountAuthorization.canonicalOwner===review.account&&
    session.issuedAt<=unsigned.issuedAt&&session.expiresAt>=unsigned.expiresAt&&
    atMs>=Date.parse(review.issuedAt)&&atMs<Date.parse(review.expiresAt)&&
    canonicalJSON(session.scopes)==='["account:read"]');
  const math=inspectProductSessionHTTPProofForDeviceRecordV4Data(proofHeader,Buffer.from(registrationOriginal),{
    networkId:network,unsigned,at:new Date(atMs).toISOString()});
  check(math.signatureVerified===true&&math.authorized===false&&math.current===false);
  return Object.freeze({...parsed,expiresAtMs:Math.min(Date.parse(review.expiresAt),Date.parse(unsigned.expiresAt)),
    authorized:false,transactionAuthorized:false});
}
