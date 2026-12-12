// Public wire-shape checks only. Never creates a service, grants authority, issues an
// approval, uses real credentials or signs. Matches internal/api/pq_authorization.go.
import assert from 'node:assert/strict';
import test from 'node:test';
import {parsePQAccountAuthorization} from '../src/pq-wallet-policy.js';
import {inspectNativeCommittedProductPolicyV4Data} from '../src/product-pair-session-v4-account-source.js';
const owners=['1','2','3','4'].map(n=>'0x'+n.repeat(40)),networkId='a'.repeat(64),nativeChainId='33';
const version='YNX-BATCH/v0.1';
function wire(owner){
  return {owner,executionHeight:'13',ledgerNonce:'1',algorithmVersion:version,enabled:true,
    records:[{algorithmVersion:version,owner,pkA:'1'.repeat(5184),pkB:'2'.repeat(128),revision:'1',registeredAt:'10',activeFrom:'11',ledgerNonce:'1'}],
    policyVersion:'YNX-ACCOUNT-POLICY/v1',networkId,enableAt:'2',activeRevision:'1',
    policyView:'next_execution',source:'authoritative_producer',recordsView:'includes_pending',
    committedHeight:'12',committedBlockHash:'4'.repeat(64),committedAlgorithmVersion:version,
    checkpointStatus:'durable',checkpointIntegrity:'5'.repeat(64),recordsComplete:true,
    authorizationStatus:'active',pqSigningEnabled:true,committedAuthorizationStatus:'active',committedPQSigningEnabled:true,
    globalPolicyVersion:'YNX-ACCOUNT-POLICY/v1',revocations:[],committedActiveRevision:'1'};
}
test('the full native response needs committed policy verification before the projection codec',()=>{
  const value=wire(owners[0]),expected={chainId:networkId,nativeChainId,owner:owners[0]};
  assert.throws(()=>parsePQAccountAuthorization(value,expected));
  assert.equal(inspectNativeCommittedProductPolicyV4Data(JSON.stringify(value),expected,100,200).authority,false);
});

import {inspectCommittedSourceRolesDATA} from '../src/original-auth-source-role-set-v2.js';
import {loadOriginalAuthSourceCurrentService,loadOriginalAuthSourceIssuanceService} from '../src/original-auth-identity-source-current.js';
const read=(rows,start=100,end=200)=>inspectCommittedSourceRolesDATA(rows,owners,networkId,nativeChainId,start,end);
test('four role observations must cover the same committed checkpoint and next execution',()=>{
  const v=read(owners.map(wire));
  assert.equal(v.authority,false);
  assert.deepEqual(v.snapshots.map(s=>s.owner),owners);
  assert.ok(v.snapshots.every(s=>s.executionHeight==='13'&&s.ledgerNonce==='1'));
});
test('a changed checkpoint, revision, network or revoked role cannot supply policy data',()=>{
  const rows=owners.map(wire);
  for(const change of [
    {checkpointIntegrity:'8'.repeat(64)}, {committedBlockHash:'b'.repeat(64)},
    {globalPolicyVersion:'YNX-ACCOUNT-POLICY/v2'}, {committedHeight:'11',executionHeight:'12'},
    {networkId:'b'.repeat(64)}, {owner:owners[0]}, {recordsComplete:false},
    {authorizationStatus:'revoked'}, {committedAuthorizationStatus:'revoked'},
    {committedPQSigningEnabled:false}, {checkpointStatus:'unavailable'},
    {source:'comet'}, {committedActiveRevision:'2'}, {revocations:[{throughRevision:'1'}]},
    {algorithmVersion:'legacy'}, {records:[]}
  ])assert.throws(()=>read([...rows.slice(0,3),{...rows[3],...change}]));
  assert.throws(()=>read(rows.slice(1)));
  assert.throws(()=>read(rows,5000,4999));
  assert.throws(()=>read(rows,5,5005));
  const stripped=rows.map(({owner,executionHeight,ledgerNonce,algorithmVersion,enabled,records,policyVersion,networkId,enableAt,activeRevision})=>({owner,executionHeight,ledgerNonce,algorithmVersion,enabled,records,policyVersion,networkId,enableAt,activeRevision}));
  assert.throws(()=>read(stripped));
});
test('no issuer, signer or service is acquired by validating public snapshots',async()=>{
  assert.equal(await loadOriginalAuthSourceCurrentService(),null);
  assert.equal(await loadOriginalAuthSourceIssuanceService(),null);
});
import {fetchCommittedSourceRoles} from '../src/original-auth-source-role-set-v2.js';
test('the actual fetch path refuses a loopback HTTP source before any request',async()=>{
  await assert.rejects(fetchCommittedSourceRoles({origin:'http://127.0.0.1',nativeChainId,spki:'b'.repeat(64)},owners,networkId),{code:'AUTH_IDENTITY_NATIVE_NODE_BINDING_REQUIRED'});
});
