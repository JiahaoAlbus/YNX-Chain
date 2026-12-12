import {createHash} from 'node:crypto';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {exactPQRecord} from '@ynx-chain/wallet-auth/pq-wallet-contract';
import {parsePQAccountAuthorization,inspectPQAuthorizationView} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {verifyPQRegisteredMemberData} from '@ynx-chain/wallet-auth/pq-registered-member';
import {encodePQEthereumValueIntent} from './wallet-pq-ethereum-value-intent.mjs';

const fail=()=>{throw Object.assign(Error('Keep the original Ethereum Value Member; its binding cannot be verified.'),{code:'PQ_ETHEREUM_VALUE_ORIGINAL_INVALID'});};
const freeze=value=>{if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
const hash=bytes=>'0x'+createHash('sha256').update(bytes).digest('hex');
// Immutable review identity for a pre-sign journal marker. This validates
// public DATA only: it is not a Source, user approval or signer capability.
export function parsePQEthereumValuePreparation(value,account){
 try{
  exactPQRecord(value,['operationId','networkId','review','signingSnapshot']);
  exactPQRecord(value.review,['to','txType','value','gasLimit','gasPrice','maxPriorityFeePerGas','maxFeePerGas','data','accessList']);
  if(typeof account!=='string'||!/^0x[0-9a-f]{40}$/.test(account)||typeof value.operationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(value.operationId)||typeof value.networkId!=='string'||!/^[0-9a-f]{64}$/.test(value.networkId))fail();
  const snapshot=parsePQAccountAuthorization(value.signingSnapshot,{chainId:value.networkId,nativeChainId:'6423',owner:account});
  const policy=inspectPQAuthorizationView(snapshot);
  if(!snapshot.enabled||!policy.pqSigningEnabled||!policy.activeRecord||policy.authorizationStatus==='revoked')fail();
  encodePQEthereumValueIntent({...snapshot,nativeChainId:'6423'},value.review);
  if(Buffer.byteLength(JSON.stringify(value))>180000)fail();
  return freeze(JSON.parse(JSON.stringify(value)));
 }catch{fail();}
}
export function assertPQEthereumValuePreparationOriginal(preparation,original){
 const parsed=parsePQEthereumValuePreparation(preparation,original.account);
 const restored=parsePQEthereumValueOriginal(original);
 if(canonicalJSON(parsed)!==canonicalJSON({operationId:restored.operationId,...restored.ethereum}))fail();
}
// Public retained DATA only: neither an authenticated Source nor permission to
// sign, submit, retry, or infer finality. The hash identifies the original Member.
export function parsePQEthereumValueOriginal(value){
 try{
  exactPQRecord(value,['version','account','kind','operationId','hash','wire','status','ethereum']);
  exactPQRecord(value.ethereum,['networkId','review','signingSnapshot']);
  if(value.version!==1||value.kind!=='pq-ethereum-value'||value.status!=='signed-unsubmitted'||!/^0x[0-9a-f]{40}$/.test(value.account)||!/^0x[0-9a-f]{64}$/.test(value.hash)||typeof value.operationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(value.operationId)||typeof value.wire!=='string'||value.wire.length>131072||!/^[A-Za-z0-9_-]+$/.test(value.wire))fail();
  const wire=Buffer.from(value.wire,'base64url');if(!wire.length||wire.length>98304||wire.toString('base64url')!==value.wire||hash(wire)!==value.hash)fail();
  const {networkId,review,signingSnapshot}=value.ethereum;
  exactPQRecord(review,['to','txType','value','gasLimit','gasPrice','maxPriorityFeePerGas','maxFeePerGas','data','accessList']);
  if(typeof networkId!=='string'||!/^[0-9a-f]{64}$/.test(networkId))fail();
  const snapshot=parsePQAccountAuthorization(signingSnapshot,{chainId:networkId,nativeChainId:'6423',owner:value.account});
  const message=encodePQEthereumValueIntent({...snapshot,nativeChainId:'6423'},review);
  const verified=verifyPQRegisteredMemberData(snapshot,wire,{chainId:networkId,owner:value.account,keyVersion:snapshot.activeRevision,executionHeight:snapshot.executionHeight,purpose:'TX-BATCH',message});
  if(verified.memberCount!==1||verified.memberIndex!==0)fail();
  return freeze(JSON.parse(JSON.stringify(value)));
 }catch{fail();}
}
export function createPQEthereumValueOriginalFromMember(member,{account,operationId,networkId,review,signingSnapshot}){
 const wire=Buffer.from(member);
 return parsePQEthereumValueOriginal({version:1,account,kind:'pq-ethereum-value',operationId,hash:hash(wire),wire:wire.toString('base64url'),status:'signed-unsubmitted',ethereum:{networkId,review,signingSnapshot}});
}
/** Public facts from this exact retained Member. Raw ledger integers are never
 * scaled, and this projection grants no signing, submission or finality. */
export function pqEthereumOriginalFacts(value){
 const original=parsePQEthereumValueOriginal(value),{networkId,review,signingSnapshot}=original.ethereum;
 const price=review.txType===2?review.maxFeePerGas:review.gasPrice;
 return Object.freeze({networkId,recipient:review.to,value:review.value,maximumFee:(BigInt(review.gasLimit)*BigInt(price)).toString(),nonce:signingSnapshot.ledgerNonce});
}
