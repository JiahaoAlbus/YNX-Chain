// Main-only recovery. The caller can select only the original operation ID.
// No client may supply a signer, paths, wire, account policy or destination.
import {canonicalJSON} from '@ynx-chain/wallet-auth';

const fail=code=>{throw Object.assign(Error(code),{code});};
export async function readInterruptedTransfer({operationId,networkId,store,vault,guard}){
  if(typeof operationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(operationId))
    fail('PQ_NATIVE_ORIGINAL_READ_REQUIRED');
  const {account}=guard;
  function current(){
    guard.assert();
    if(guard.account!==account||store.localOriginal(account))fail('PQ_NATIVE_OWNER_STILL_HELD');
  }
  current();
  const prior=await store.readPQV2Original(account,operationId,current);
  current();
  if(!prior||prior.marker.intent.networkId!==networkId||
      prior.marker.account!==account||prior.marker.operationId!==operationId)
    fail('PQ_NATIVE_ORIGINAL_BINDING');
  const marker=await store.unresolvedPreparation(account);
  current();
  if(!marker?.v2Original)fail('PQ_NATIVE_ORIGINAL_BINDING');
  const {originalReadHash,...exact}=marker;
  if(canonicalJSON(exact)!==canonicalJSON(prior.marker)||(originalReadHash??null)!==prior.hash)
    fail('PQ_NATIVE_ORIGINAL_BINDING');
  const base={operationId,account,networkId,queryOnly:true,canRetry:false,submissionUnknown:true};
  if(originalReadHash)return Object.freeze({...base,observation:'recorded-member',hash:originalReadHash});
  const ticket=await vault.readPQTransactionOriginalV2(prior.marker,guard);
  current();
  if(ticket?.operationId!==operationId||ticket.authorized!==false||ticket.canRetry!==false||
     ticket.submissionUnknown!==true||!['recorded-member','unknown','recorded-failure'].includes(ticket.observation))
    fail('PQ_NATIVE_ORIGINAL_READ_REQUIRED');
  if(ticket.observation!=='recorded-member'){
    if(ticket.memberVerified!==false||ticket.transportHash!==null)fail('PQ_NATIVE_ORIGINAL_READ_REQUIRED');
    return Object.freeze({...base,observation:ticket.observation,hash:null});
  }
  if(ticket.memberVerified!==true)fail('PQ_NATIVE_ORIGINAL_READ_REQUIRED');
  const hash=await store.retainPQV2Read(prior.marker,ticket,current);
  current();
  if(hash!==ticket.transportHash)fail('PQ_NATIVE_ORIGINAL_BINDING');
  return Object.freeze({...base,observation:'recorded-member',hash});
}
