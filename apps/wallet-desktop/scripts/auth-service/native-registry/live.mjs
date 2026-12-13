// Read four live committed authorizations against independently pinned public
// proposals. Do not infer a role or grant from possession of a key.
import {check,sha} from '../commissioning/stage.mjs';
export async function compareCurrent(c,node,network,participants) {
  c.exact(node,['nativeChainId','origin','spki']);
  const selected=JSON.parse(c.canonical(participants));
  const endpoint=new URL(node.origin);
  check(node.nativeChainId==='6423'&&network==='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f'&&
    endpoint.protocol==='https:'&&endpoint.origin===node.origin&&typeof node.spki==='string'&&
    /^[0-9a-f]{64}$/.test(node.spki)&&!/^0+$/.test(node.spki)&&
    Array.isArray(selected)&&selected.length===4,'REGISTRY_SCOPE');
  for(const p of selected){
    c.exact(p,['owner','pkA','pkB']);
    check(['owner','pkA','pkB'].every(k=>typeof p[k]==='string')&&/^0x[0-9a-f]{40}$/.test(p.owner)&&/^[a-f0-9]{5184}$/.test(p.pkA)&&
      /^[a-f0-9]{128}$/.test(p.pkB),'REGISTRY_PUBLIC');
  }
  for(const k of ['owner','pkA','pkB'])check(new Set(selected.map(p=>p[k])).size===4,'REGISTRY_DISTINCT');
  const {fetchCommittedSourceRoles,assertSameSourceRole}=await c.load('src/original-auth-source-role-set-v2.js');
  const {inspectPQAuthorizationView}=await c.load('src/pq-wallet-policy.js');
  const pinned=Object.freeze({...node});
  const owners=selected.map(p=>p.owner);
  const read=async()=>{
    const snapshots=await fetchCommittedSourceRoles(pinned,owners,network);
    for(const [i,v] of snapshots.entries()){
      const p=selected[i],active=inspectPQAuthorizationView(v);
      check(active.authorizationStatus==='active'&&active.pqSigningEnabled&&v.owner===p.owner&&
        v.networkId===network&&active.activeRecord?.pkA===p.pkA&&active.activeRecord.pkB===p.pkB,'REGISTRY_PAIR');
    }
    return snapshots;
  };
  const before=await read();
  const after=await read();
  after.forEach((v,i)=>assertSameSourceRole(before[i],v));
  return {snapshots:after,authorized:false,checkpointChecked:true,
    publicDigest:sha(c.canonical(selected)),executionHeight:after[0].executionHeight};
}

// Keep the complete checkpoint separate from the inner authorization records
// required by the original issuer. Never trust a previous process's projection.
export async function captureRegistration(c,node,network,participants,prior=null){
  const begin=Date.now(),elapsed=performance.now();
  const selected=JSON.parse(c.canonical(participants)), pinned=Object.freeze({...node});
  const {snapshots,publicDigest,executionHeight}=await compareCurrent(c,pinned,network,selected);
  const {fetchOriginalNativeAuthorization}=await c.load('native/original-ide-auth-proof-dispatch.mjs');
  const {inspectCommittedSourceRolesDATA}=await c.load('src/original-auth-source-role-set-v2.js');
  const {parsePQAccountAuthorization}=await c.load('src/pq-wallet-policy.js');
  const owners=selected.map(p=>p.owner);
  async function capture(){
    const reads=await Promise.allSettled(owners.map(owner=>fetchOriginalNativeAuthorization(pinned,owner)));
    const failure=reads.find(r=>r.status==='rejected');
    if(failure)throw failure.reason;
    const raw=reads.map(r=>r.value);
    const live=inspectCommittedSourceRolesDATA(raw,owners,network,pinned.nativeChainId,begin,Date.now());
    check(c.canonical(live.snapshots)===c.canonical(snapshots),'REGISTRY_SNAPSHOT_CHANGED');
    return raw;
  }
  const original=await capture();
  const roles=['root','profile','current','subject'];
  const policies=original.map((v,i)=>{
    const fields=['owner','executionHeight','ledgerNonce','algorithmVersion','enabled','records',
      'policyVersion','networkId','enableAt','activeRevision'];
    if(v.policyVersion==='YNX-ACCOUNT-POLICY/v2')fields.push('revocations');
    const body=Object.fromEntries(fields.map(k=>[k,v[k]]));
    const parsed=parsePQAccountAuthorization(body,{chainId:network,nativeChainId:pinned.nativeChainId,owner:owners[i]});
    check(c.canonical(parsed)===c.canonical(snapshots[i]),'REGISTRY_PROJECTION');
    return c.canonical(body);
  });
  const stable=c.canonical(original);
  check(c.canonical(await capture())===stable,'REGISTRY_RECHECK');
  const now=Date.now();
  check(now>=begin&&now-begin<5000&&performance.now()-elapsed<5000,'REGISTRY_EXPIRED');
  const checkpoint={network,publicDigest,executionHeight,origin:pinned.origin,spki:pinned.spki,
    committedHeight:original[0].committedHeight,blockHash:original[0].committedBlockHash,
    integrity:original[0].checkpointIntegrity,originalSHA256:sha(stable)};
  if(prior!==null)check(c.canonical(prior)===c.canonical(checkpoint),'REGISTRY_CHECKPOINT_CHANGED');
  return {checkpoint,observedAtMs:begin,policies:Object.fromEntries(roles.map((k,i)=>[k,policies[i]])),
    authorized:false,consensusFinality:false};
}
