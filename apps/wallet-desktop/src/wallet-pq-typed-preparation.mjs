import {createHash} from 'node:crypto';
import {exactPQRecord} from '@ynx-chain/wallet-auth/pq-wallet-contract';
import {encodePQNativeAction} from '@ynx-chain/wallet-auth/pq-native-action';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {validatePQOriginalInitiator} from './wallet-pq-connection-contract.mjs';
const fail=()=>{throw Object.assign(Error('Keep the original typed operation; its pre-sign identity differs.'),{code:'PQ_TYPED_PREPARATION_INVALID'});};
// Public correlation DATA only. No signer, approval, verified Source, result,
// re-dispatch right or signature is created by constructing this marker.
export function parsePQTypedPreparation(value,account){
 try{
  exactPQRecord(value,['version','operationId','account','networkId','nativeChainId','nonce','intentDigest',...(Object.hasOwn(value??{},'initiator')?['initiator']:[])]);
  if(Object.hasOwn(value,'initiator'))validatePQOriginalInitiator(value.initiator);
  if(value.version!==1||typeof value.operationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(value.operationId)||typeof account!=='string'||!/^0x[0-9a-f]{40}$/.test(account)||value.account!==account||typeof value.networkId!=='string'||!/^[a-f0-9]{64}$/.test(value.networkId)||value.nativeChainId!=='6423'||typeof value.nonce!=='string'||!/^[1-9][0-9]{0,19}$/.test(value.nonce)||BigInt(value.nonce)>18446744073709551615n||typeof value.intentDigest!=='string'||!/^[a-f0-9]{64}$/.test(value.intentDigest))fail();
  return Object.freeze({...value,...(Object.hasOwn(value,'initiator')?{initiator:Object.freeze({...value.initiator})}:{})});
 }catch{fail();}
}
export function createPQTypedPreparation(review,account,initiator){
 try{
  exactPQRecord(review,['operationId','account','networkId','origin','action','requestDigest','policyRevision','executionHeight','pair','createdAt','expiresAt','dataOnly','permissionGranted']);
  const action=review.action,bytes=encodePQNativeAction(action),digest=createHash('sha256').update(bytes).digest('hex');
  if(review.account!==account||action.owner!==account||action.chainId!==review.networkId||action.nativeChainId!=='6423'||review.origin!=='ynx-wallet:local-pq'||review.requestDigest!==digest||review.dataOnly!==true||review.permissionGranted!==false)fail();
  return parsePQTypedPreparation({version:1,operationId:review.operationId,account,networkId:review.networkId,nativeChainId:action.nativeChainId,nonce:action.nonce,intentDigest:digest,...(initiator===undefined?{}:{initiator})},account);
 }catch{fail();}
}
export function assertPQTypedPreparationOriginal(preparation,original){
 try{
  const expected=parsePQTypedPreparation(preparation,original.account),actual=createPQTypedPreparation(original.typed.review,original.account,Object.hasOwn(expected,'initiator')?original.typed.initiator:undefined);
  if(Object.hasOwn(expected,'initiator')&&!original.typed.initiator)fail();
  if(original.kind!=='pq-typed-action'||original.operationId!==expected.operationId||canonicalJSON(actual)!==canonicalJSON(expected))fail();
 }catch{fail();}
}
