// Private paired service only. This consumes DATA under an existing
// admitted issuer lease, not a new HTTP route, device grant or write.
import {createHash} from 'node:crypto';
import {types} from 'node:util';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {assertOriginalProductPairIssuerOwnerV4} from '@ynx-chain/wallet-auth/product-pair-session-v4-source';
import {walletManagementTargetDATA} from '../../../../src/wallet-v4-management.mjs';

const sha=x=>createHash('sha256').update(x).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code});};

// The caller must already have checked the immutable ledger and decrypted
// the original note locally. Matching that note never proves remote consent.
export function originalWalletLookupDATA(selection,applicationOperationId,noteOriginal,at){
  if(!selection||types.isProxy(selection)||!Object.isFrozen(selection)||
      typeof applicationOperationId!=='string'||!/^[0-9a-f]{64}$/.test(applicationOperationId)||
      typeof noteOriginal!=='string'||Buffer.byteLength(noteOriginal)>1024)
    fail('WALLET_V4_AUDIT_INPUT');
  const target=walletManagementTargetDATA(selection,at);
  const {networkId,canonicalOwner,deviceId}=JSON.parse(selection.registrationOriginal);
  const {operationId,requestDigest}=target;
  const {savedAt}=JSON.parse(noteOriginal);
  if(!/^wm-[a-f0-9]{64}$/.test(deviceId)||
      operationId!==sha(canonicalJSON(['YNX-WALLET-SESSION-REVOCATION-INTENT/v1',networkId,
        canonicalOwner,requestDigest,applicationOperationId,sha(selection.registrationOriginal),sha(selection.sessionOriginal)]))||
      !Number.isSafeInteger(savedAt)||savedAt<Date.parse(JSON.parse(selection.sessionOriginal).issuedAt)||
      savedAt>at||savedAt>=target.deadlineMs||
      noteOriginal!==canonicalJSON({version:'YNX-WALLET-LOCAL-REVOCATION-NOTE/v1',
        operationId,requestDigest,bodyDigest:sha(target.revokeOriginal),savedAt}))
    fail('WALLET_V4_AUDIT_NOTE');
  return Object.freeze({operationId,deadlineMs:target.deadlineMs,sessionBinding:target.sessionBinding,
    packet:canonicalJSON({inputOriginal:target.revokeOriginal,sessionOriginal:selection.sessionOriginal}),
    dataOnly:true,managementApproved:false,authorized:false,retryAuthorized:false});
}

export async function auditOriginalWalletRevocation({owner,selection,applicationOperationId,noteOriginal,signal,assertCurrent}){
  assertOriginalProductPairIssuerOwnerV4(owner);
  if(typeof owner.readWalletRevocationDATA!=='function')fail('WALLET_V4_AUDIT_UNAVAILABLE');
  const start=Date.now(),mono=performance.now();
  let floor=start;
  const current=()=>{
    if(!(signal instanceof AbortSignal)||signal.aborted||typeof assertCurrent!=='function')
      fail('WALLET_V4_AUDIT_CONTEXT');
    const value=assertCurrent();
    if(types.isPromise(value))Promise.prototype.catch.call(value,()=>{});
    const now=Date.now(),elapsed=performance.now()-mono;
    if(value!==undefined||signal.aborted||now<floor||elapsed<0||Math.max(elapsed,now-start)>=5000)
      fail('WALLET_V4_AUDIT_CONTEXT');
    floor=now;
    return Math.max(now,Math.ceil(start+elapsed));
  };
  const query=originalWalletLookupDATA(selection,applicationOperationId,noteOriginal,current());
  if(current()>=query.deadlineMs)fail('WALLET_V4_AUDIT_EXPIRED');
  const result=await owner.readWalletRevocationDATA(query.packet);
  if(current()>=query.deadlineMs)fail('WALLET_V4_AUDIT_EXPIRED');
  if(!result||!Object.isFrozen(result)||result.operationId!==query.operationId||
      result.sessionBinding!==query.sessionBinding||!['missing','entered','matching-committed-record'].includes(result.observation)||
      result.outcomeUnknown!==(result.observation!=='matching-committed-record')||
      !['recoverOnly','historical','dataOnly'].every(k=>result[k]===true)||
      !['authorized','managementApproved','transactionAuthorized','retryAuthorized','globalRevocation',
        'newSession','sourceAdmission','nativeAdmission'].every(k=>result[k]===false))
    fail('WALLET_V4_AUDIT_RESULT');
  return Object.freeze({operationId:query.operationId,observation:result.observation,
    outcomeUnknown:result.outcomeUnknown,recoverOnly:true,dataOnly:true,historical:true,
    authorized:false,managementApproved:false,transactionAuthorized:false,retryAuthorized:false,
    globalRevocation:false,newSession:false,sourceAdmission:false,nativeAdmission:false});
}
