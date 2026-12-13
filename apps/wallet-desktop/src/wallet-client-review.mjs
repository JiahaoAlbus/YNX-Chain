// Receipt reconciliation only. The reviewer must match the full original
// against its own inbox. Untrusted public files cannot change any authority.
import {ECDH} from 'node:crypto';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {parseWalletApplication,sha256} from './wallet-client-application.mjs';
const cap=32768;
const check=accept=>{if(!accept)throw Object.assign(Error('WALLET_APPLICATION_MISMATCH'),{code:'WALLET_APPLICATION_MISMATCH'});};
const kind='YNX_TESTNET_DEVICE_REVIEW/v1';
export function inspectPublicConfirmation(point){
  check(typeof point==='string'&&/^04[0-9a-f]{128}$/.test(point));
  const bytes=Buffer.from(point,'hex');
  check(ECDH.convertKey(bytes,'prime256v1',undefined,undefined,'uncompressed').equals(bytes));
  return sha256(bytes);
}
export function reviewPacket(row,receipt,point=null) {
  check(row?.original&&row.operationId&&row.digest);
  const {operationId,digest,original}=row;
  const expected=canonicalJSON({version:1,operationId,digest,received:true});
  check(receipt===expected);
  const profile=row.body.profile;
  const application=parseWalletApplication(original,profile);
  check(application.operationId===operationId&&application.digest===digest);
  if(point!==null) {
    check(profile==='installed-application');
    inspectPublicConfirmation(point);
  }
  const bytes=Buffer.from(canonicalJSON({kind,profile,original,receipt,confirmationPoint:point}));
  check(bytes.length>0&&bytes.length<=cap);
  return bytes;
}
export function reconcileReview(bytes,independentOriginal){
  check(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=cap&&!(bytes.buffer instanceof SharedArrayBuffer));
  const value=JSON.parse(bytes.toString('utf8'));
  const profile=independentOriginal?.body?.profile;
  check(value?.profile===profile&&value.kind===kind&&value.original===independentOriginal.original);
  const row=parseWalletApplication(value.original,profile);
  check(row.digest===independentOriginal.digest&&row.operationId===independentOriginal.operationId&&
    bytes.equals(reviewPacket(row,value.receipt,value.confirmationPoint)));
  return Object.freeze({
    state:'matched-original',profile,operationId:row.operationId,digest:row.digest,
    application:row.body.identity.applicationId,address:row.body.identity.account,
    network:row.body.chainId,networkId:row.body.identity.networkId,binding:row.body.publicBindingSHA256,
    device:row.body.deviceIdentitySHA256,packetSHA256:sha256(bytes),
    unverifiedConfirmationSHA256:value.confirmationPoint===null?null:inspectPublicConfirmation(value.confirmationPoint),
    identityVerified:false,registered:false,authorized:false,transactionApproved:false,
  });
}
