// Main private PUBLIC DATA for Core 760a30fcb tx_original.h. This module does
// not own a Native profile, authenticate an approval, or open a signer. Only
// Main can acquire the live permission and reserve its original in the journal.
import {types} from 'node:util';
import {canonicalJSON} from './wallet-canonical.mjs';
import {decodePQTransferRequest,encodePQNativeTransfer,pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {parsePQAccountAuthorization,planPQNativeTransfer,pqRegisteredPublicBinding} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {verifyPQRegisteredMemberData} from '@ynx-chain/wallet-auth/pq-registered-member';
import {exactData} from './features/pq-transaction/transfer-review-data.mjs';
import {bindTransactionPermissionRequest} from './original-policy-supplier/transaction-permission-kernel.mjs';
import {encodeObservedPolicyOriginal,decodeObservedPolicyOriginal} from './original-policy-supplier/operator-policy-original.mjs';
import {parsePQTransferPreviewIntent} from './wallet-pq-transfer-preview.mjs';

const maxOriginal=8388608,capacity=98304;
const fail=(code='PQ_V2_ORIGINAL_BINDING')=>{throw Object.assign(Error(code),{code});};
const own=(value,key)=>{
  if(!value||types.isProxy(value))fail();
  const d=Object.getOwnPropertyDescriptor(value,key);
  if(!d?.enumerable||!Object.hasOwn(d,'value'))fail();
  return d.value;
};
function bytes(value,max){
  if(types.isProxy(value)||!types.isUint8Array(value)||types.isSharedArrayBuffer(value.buffer)||
     !value.byteLength||value.byteLength>max)fail('PQ_V2_ORIGINAL_BYTES');
  return Buffer.from(value);
}
function validate(intent,review,policyOriginal,signingSnapshot){
  const preview=parsePQTransferPreviewIntent(intent,own(intent,'principal'));
  if(types.isProxy(review))fail();
  exactData(review,['action','networkId','nativeChainId','account','operationId','origin','transfer',
    'requestDigest','policyRevision','issuedAt','expiresAt']);
  const {issuedAt,...request}=review;
  const approved=bindTransactionPermissionRequest(request);
  const start=Date.parse(issuedAt),end=Date.parse(approved.expiresAt);
  // This is the narrowed interval from TransactionPermissionKernel.readOriginal.
  // An expired historical record remains readable, never a renewed lease.
  if(approved.action!=='sign'||approved.operationId!==preview.id||approved.account!==preview.principal||
     approved.networkId!==preview.networkId||approved.nativeChainId!==preview.nativeChainId||
     approved.policyRevision!==preview.policyRevision||typeof issuedAt!=='string'||!Number.isSafeInteger(start)||
     new Date(start).toISOString()!==issuedAt||start<Date.parse(preview.createdAt)||
     end<=start||end-start>30000||end>Date.parse(preview.expiresAt))fail();
  const snapshot=parsePQAccountAuthorization(signingSnapshot,{
    chainId:preview.networkId,nativeChainId:preview.nativeChainId,owner:preview.principal
  });
  const {transfer,policy}=planPQNativeTransfer(snapshot,approved.transfer);
  if(transfer.to!==preview.recipient||transfer.amount!==preview.amount||transfer.fee!==preview.fee||
     transfer.nonce!==preview.nonce||policy.policyRevision!==preview.policyRevision)fail();
  const reviewOriginal=canonicalJSON({...approved,issuedAt});
  if(Buffer.byteLength(reviewOriginal)>maxOriginal||typeof policyOriginal!=='string'||
     Buffer.byteLength(policyOriginal)>maxOriginal||Buffer.from(policyOriginal).toString('utf8')!==policyOriginal)fail();
  // Use the existing policy validator and preserve the original byte order.
  decodeObservedPolicyOriginal(encodeObservedPolicyOriginal(policyOriginal,snapshot),snapshot);
  return Object.freeze({version:2,operationId:preview.id,intent:preview,reviewOriginal,policyOriginal,signingSnapshot:snapshot});
}

// Call only after the recognized original permission has been rechecked.
// The reviewed Source supplies the exact policy bytes, never a JSON reprint.
export function capturePQTransferV2OriginalDATA({intent,review,policyOriginal,signingSnapshot}){
  const policy=bytes(policyOriginal,maxOriginal),text=policy.toString('utf8');
  if(!Buffer.from(text).equals(policy))fail('PQ_V2_ORIGINAL_BYTES');
  return validate(intent,review,text,signingSnapshot);
}

// The durable owner must retain this record atomically with the original
// preparation. An older intent alone cannot supply a lost review or policy.
export function parsePQTransferV2OriginalDATA(marker,original){
  if(types.isProxy(marker)||types.isProxy(original))fail();
  exactData(marker,['account','kind','operationId','intent','v2Original']);
  exactData(original,['version','operationId','intent','reviewOriginal','policyOriginal','signingSnapshot']);
  if(original.version!==2||own(marker,'kind')!=='pq-transfer'||own(marker,'operationId')!==original.operationId||
     typeof original.reviewOriginal!=='string'||Buffer.byteLength(original.reviewOriginal)>maxOriginal)fail();
  const preview=parsePQTransferPreviewIntent(own(marker,'intent'),own(marker,'account'));
  const data=validate(original.intent,JSON.parse(original.reviewOriginal),original.policyOriginal,original.signingSnapshot);
  if(data.operationId!==original.operationId||canonicalJSON(data.intent)!==canonicalJSON(preview)||
     data.reviewOriginal!==original.reviewOriginal||
     canonicalJSON(data.signingSnapshot)!==canonicalJSON(original.signingSnapshot))fail();
  // Refuse an independently supplied replacement even if the request and
  // preview are identical. A different valid policy encoding or approval
  // interval changes Core's claim, as does a different execution height.
  if(marker.v2Original!==original&&canonicalJSON(marker.v2Original)!==canonicalJSON(data))fail();
  return data;
}

// Detached public operands only. In particular JS cannot specify profile_fd,
// device, inode, private material or permission. The same independently admitted
// Native actor has to supply and check that identity on both calls.
export function pqTransferV2PublicOperandsDATA(marker,original){
  const data=parsePQTransferV2OriginalDATA(marker,original);
  const {intent,signingSnapshot}=data;
  const pair=pqPublicBindingToRegistrationKeys(pqRegisteredPublicBinding(signingSnapshot));
  const message=Buffer.from(encodePQNativeTransfer(JSON.parse(data.reviewOriginal).transfer));
  if(message.length<1||message.length>8192||pair.chainId!==intent.networkId||pair.owner!==intent.principal)fail();
  return Object.freeze({
    operation_id:Buffer.from(data.operationId,'ascii'),review_original:Buffer.from(data.reviewOriginal),
    message_original:message,policy_original:Buffer.from(data.policyOriginal),
    expected:Object.freeze({
      network_id:Buffer.from(pair.chainId,'hex'),owner:Buffer.from(pair.owner,'ascii'),
      native_chain_id:BigInt(intent.nativeChainId),key_version:Buffer.from(intent.policyRevision,'ascii'),
      execution_height:Buffer.from(signingSnapshot.executionHeight,'ascii'),
      pk_a:Buffer.from(pair.pkA,'hex'),pk_b:Buffer.from(pair.pkB,'hex')
    })
  });
}

// Darwin LP64 little-endian YNXTransactionOutcomeV2 (size_t, int32, uint32).
// The independent return code and both original codes matter. A lost close
// ACK can leave status=0 and cleanup=2 even though the function returned 11.
// No wire escapes here and no input constitutes proof of a Native invocation.
function inspect(marker,original,rc,outcome,memberBuffer,read){
  const data=parsePQTransferV2OriginalDATA(marker,original);
  const header=bytes(outcome,16),output=bytes(memberBuffer,capacity);
  if(header.length!==16||output.length!==capacity||!Number.isInteger(rc)||rc<0||rc>12||
     (outcome.buffer===memberBuffer.buffer&&outcome.byteOffset<memberBuffer.byteOffset+capacity&&
       memberBuffer.byteOffset<outcome.byteOffset+16))fail('PQ_V2_OUTCOME_LAYOUT');
  const length=header.readBigUInt64LE(0),status=header.readInt32LE(8),cleanup=header.readUInt32LE(12);
  const base={operationId:data.operationId,callStatus:rc,originalStatus:status,originalCleanup:cleanup,
    memberVerified:false,transportHash:null,authorized:false,canRetry:false,submissionUnknown:true};
  if(rc!==12&&(read||rc!==0)){
    if(rc===0||length!==0n)fail('PQ_V2_OUTCOME_STATUS');
    return Object.freeze({...base,observation:'unknown'});
  }
  if(status!==0){
    if(rc!==12||length!==0n||!(((status===7||status===8)&&cleanup===2)||
       (status===9&&cleanup===3)||(status===10&&cleanup===0)))fail('PQ_V2_OUTCOME_STATUS');
    return Object.freeze({...base,observation:'recorded-failure'});
  }
  if(cleanup!==2||length===0n||length>BigInt(capacity))fail('PQ_V2_OUTCOME_STATUS');
  const member=output.subarray(0,Number(length)),decoded=decodePQTransferRequest(member);
  const {intent,signingSnapshot}=data,pair=pqPublicBindingToRegistrationKeys(pqRegisteredPublicBinding(signingSnapshot));
  const {transfer}=JSON.parse(data.reviewOriginal);
  if(canonicalJSON(decoded.transfer)!==canonicalJSON(transfer)||decoded.pkA!==pair.pkA||decoded.pkB!==pair.pkB)
    fail('PQ_V2_MEMBER_MISMATCH');
  const verified=verifyPQRegisteredMemberData(signingSnapshot,member,{
    chainId:intent.networkId,owner:intent.principal,keyVersion:intent.policyRevision,
    executionHeight:signingSnapshot.executionHeight,purpose:'TX-BATCH',message:encodePQNativeTransfer(transfer)
  });
  if(!verified.signatureVerified||verified.memberCount!==1||verified.memberIndex!==0)fail('PQ_V2_MEMBER_MISMATCH');
  return Object.freeze({...base,observation:rc===12?'recorded-member':'returned-member',
    memberVerified:true,transportHash:decoded.transportHash});
}
export function inspectPQTransferV2ReadDATA(marker,original,rc,outcome,memberBuffer){
  return inspect(marker,original,rc,outcome,memberBuffer,true);
}
export function inspectPQTransferV2SignDATA(marker,original,rc,outcome,memberBuffer){
  return inspect(marker,original,rc,outcome,memberBuffer,false);
}
