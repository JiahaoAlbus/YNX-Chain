// Private service-owned acquisition. The native /accounts/{owner}/authorization
// route returns a committed envelope, not just the inner policy. Never accept a
// Comet observation, a historic projection or a replacement endpoint here.
import {fetchOriginalNativeAuthorization} from '../native/original-ide-auth-proof-dispatch.mjs';
import {canonicalJSON} from './canonical.js';
import {inspectNativeCommittedProductPolicyV4Data} from './product-pair-session-v4-account-source.js';
import {assertPQAuthorizationCurrent} from './pq-wallet-policy.js';

const received=new WeakMap();
const fail=code=>{throw Object.assign(Error(code),{code});};
const sameFields=['committedHeight','committedBlockHash','checkpointIntegrity','globalPolicyVersion'];
export function inspectCommittedSourceRolesDATA(raw,owners,networkId,nativeChainId,started,completed){
  if(!Number.isSafeInteger(started)||!Number.isSafeInteger(completed)||completed<started||completed-started>=5000)
    fail('AUTH_SOURCE_ROLE_WINDOW');
  if(!Array.isArray(raw)||raw.length!==4||!Array.isArray(owners)||owners.length!==4)
    fail('AUTH_SOURCE_ROLE_SET');
  const snapshots=[];
  for(let i=0;i<4;i++){
    const item=raw[i],expected={owner:owners[i],chainId:networkId,nativeChainId};
    const verified=inspectNativeCommittedProductPolicyV4Data(canonicalJSON(item),expected,started,started+5000);
    if(sameFields.some(k=>item[k]!==raw[0][k]))fail('AUTH_SOURCE_ROLE_CHECKPOINT_MISMATCH');
    snapshots.push(verified.snapshot);
  }
  return Object.freeze({authority:false,snapshots:Object.freeze(snapshots)});
}
// No injected reader, policy or alternate trust input. Only snapshots obtained
// from the original pinned TLS transport carry the extra checkpoint fence.
export async function fetchCommittedSourceRoles(node,owners,networkId){
  const started=Date.now();
  if(!Array.isArray(owners)||owners.length!==4||owners.some(v=>typeof v!=='string'||!/^0x[0-9a-f]{40}$/.test(v)))
    fail('AUTH_SOURCE_ROLE_SET');
  const selected=owners.slice();
  const reads=selected.map(async owner=>fetchOriginalNativeAuthorization(node,owner));
  let raw;
  try{raw=await Promise.all(reads);}
  catch(first){await Promise.allSettled(reads);throw first;}
  const {snapshots}=inspectCommittedSourceRolesDATA(raw,selected,networkId,node.nativeChainId,started,Date.now());
  const end=Date.now();
  if(end<started||end-started>=5000)fail('AUTH_SOURCE_ROLE_WINDOW');
  for(let i=0;i<snapshots.length;i++)received.set(snapshots[i],canonicalJSON(raw[i]));
  return snapshots;
}
export function assertSameSourceRole(original,refreshed){
  assertPQAuthorizationCurrent(original,refreshed);
  // The original public unit-test kernel accepts two plain policy projections.
  // Mixing one with an acquired snapshot is never allowed. Every same-height
  // recheck also retains both the original committed hash and checkpoint.
  const a=received.get(original),b=received.get(refreshed);
  if((a===undefined)!==(b===undefined)||(original.executionHeight===refreshed.executionHeight&&a!==b))
    fail('AUTH_SOURCE_ROLE_CHECKPOINT_CHANGED');
}
