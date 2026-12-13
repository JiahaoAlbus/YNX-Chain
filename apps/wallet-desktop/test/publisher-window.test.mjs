import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublicKey} from 'node:crypto';
import {canonicalJSON as canonical,exactFields as exact} from '../../../packages/wallet-auth/src/canonical.js';
import {digestOf,scheduledReview,inspectSignedOriginal} from '../src/publisher-window.mjs';
import {preflight} from '../scripts/auth-service/exchange/prepare.mjs';
import {openExchange,until} from '../src/publisher-exchange.mjs';
import {ORIGINAL_WALLET_SERVICE_ROLE_PURPOSE as purpose} from '../../../packages/wallet-auth/src/original-wallet-service-role-enrollment-state.js';
const vector=Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a','hex');
const publicKey=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),vector]),
  format:'der',type:'spki'}).export({type:'spki',format:'pem'});
const publicState={version:1,rootAnchor:null,operations:[],history:[],
  holderPublicKey:Buffer.from('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c','hex').toString('base64url')};
const stamp={readbackSHA256:digestOf(publicState),account:'0x'+'2'.repeat(40),vaultId:'f'.repeat(32),snapshotDigest:digestOf('test')};
const ctx={canonical,exact,inputs:{stamp:{digest:digestOf('public')},registryDigest:digestOf('public-registry')}};
const input={version:1,root:{version:1,purpose,rootId:'public',rootKeyId:'public-vector',publicKey},
  operationId:'never-issued',issuedAt:2000,expiresAt:32000,roleExpiresAt:50000,
  gatewayManifestDigest:digestOf('gateway'),targetConsumerManifestDigest:digestOf('consumer'),
  publisher:502,issuer:503,group:504,keyId:'never-issued'};
test('public preflight pins one future review without deciding or issuing',()=>{
  const {plan,review,exchange,unsigned}=preflight(ctx,input,stamp,publicState,1000);
  assert.deepEqual(scheduledReview(JSON.parse(canonical(plan))),review);
  assert.equal(exchange.operatorDigest,digestOf(plan));
  assert.equal(digestOf(review),unsigned.reviewDigest);
  assert.equal('decision' in unsigned,false);
  assert.equal('signature' in unsigned,false);
  assert.throws(()=>openExchange(plan,{...exchange,issuer:exchange.publisher},'issuer'));
  assert.throws(()=>scheduledReview({...plan,expiresAt:32001}));
  assert.throws(()=>scheduledReview({...plan,holderPublicKey:vector.toString('base64url')}));
  assert.throws(()=>scheduledReview({...plan,decision:'approved'}));
  const receipt={body:{...review,version:'ynx-wallet-service-role-enrollment-receipt/v1',
    decision:'revoked',reviewDigest:digestOf(review),roleExpiresAt:50000},signature:'a'.repeat(86)};
  assert.throws(()=>inspectSignedOriginal(plan,exchange,receipt));
});
test('late review, prior applications, mixed account material and self-approval fail closed',()=>{
  for(const patch of [{issuer:502},{expiresAt:32001},{issuedAt:950},{decision:'approved'}])
    assert.throws(()=>preflight(ctx,{...input,...patch},stamp,publicState,1000));
  const state={...publicState,operations:[{state:'UNKNOWN'}]};
  assert.throws(()=>preflight(ctx,input,{...stamp,readbackSHA256:digestOf(state)},state,1000));
  assert.throws(()=>preflight(ctx,input,stamp,{...publicState,holderPublicKey:vector.toString('base64url')},1000));
});
test('clock expiry or lost operator lease stops without releasing any material',async()=>{
  let reads=0;
  await assert.rejects(until(Date.now(),()=>{},()=>++reads));
  await assert.rejects(until(Date.now()+10000,()=>{throw Error('lost');},()=>++reads));
  assert.equal(reads,0);
});

import {verifyScheduledSnapshot} from '../src/publisher-enrollment.mjs';
test('scheduled write requires the original Vault generation and independently pinned exchange',()=>{
  const source=preflight(ctx,input,stamp,publicState,1000);
  const {plan,review,exchange:selection,unsigned}=source;
  const row={plan,review,selection},before={...stamp,readback:publicState};
  const files={'first-enrollment.json':digestOf(plan),'exchange.json':digestOf(selection),
    'review.json':digestOf(review),'root.json':digestOf(plan.root),'selection.unsigned':digestOf(unsigned)};
  const index={operationId:plan.operationId,reviewDigest:digestOf(review),snapshotDigest:stamp.snapshotDigest,
    selectionPin:digestOf(stamp),files,pin:digestOf(input),approved:false,admitted:false};
  assert.equal(verifyScheduledSnapshot(index,row,before),digestOf(index));
  for(const patch of [{account:'0x'+'1'.repeat(40)},{vaultId:'d'.repeat(32)},{snapshotDigest:digestOf('new')},
    {readback:{...publicState,operations:[{}]}}])assert.throws(()=>verifyScheduledSnapshot(index,row,{...before,...patch}));
  for(const patch of [{approved:true},{admitted:true},{files:{...files,'exchange.json':digestOf('new')}},
    {selectionPin:digestOf('other')}])assert.throws(()=>verifyScheduledSnapshot({...index,...patch},row,before));
});
