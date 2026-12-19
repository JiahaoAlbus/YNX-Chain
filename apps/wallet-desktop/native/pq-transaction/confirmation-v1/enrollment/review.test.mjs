// Public-only syntax, original matching and rejection controls. No key generation,
// Keychain, LAContext, live operator, real profile or authority enters this test.
import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {PQ_PROTOCOL_VERSION,PQ_SUITE} from '@ynx-chain/wallet-auth/pq-wallet-contract';
import {walletApplication} from '../../../../src/wallet-client-application.mjs';
import {verifyDeviceChallenge,verifyDeviceProof} from '../../../../src/wallet-confirmation-proof.mjs';
import {reviewPacket} from '../../../../src/wallet-client-review.mjs';
import {A,V,N,S,REG} from '../../../../scripts/auth-service/transaction-profile/wire.mjs';
import {sha} from '../../../../scripts/auth-service/transaction-profile/ledger.mjs';
import {publicConsentKey,confirmationMessage} from '../../../../scripts/auth-service/transaction-profile/review.mjs';
import {approvalRecord,finalPurpose} from '../../../../scripts/auth-service/transaction-profile/selection.mjs';
import {firstDATA,challengeDATA,compareDATA,inspectInstalled,verifyProofDATA} from './review.mjs';
const program=process.env.YNX_CONFIRMATION_ENROLLMENT_PUBLIC;
assert.ok(program,'Provide public protocol checker');
const fixture=JSON.parse(readFileSync(new URL('../../../../test/fixtures/pq-account-initial-public.json',import.meta.url))).expected;
const plain=x=>Buffer.from(canonicalJSON(x));
const wire=x=>Buffer.from(JSON.stringify(x)+'\n');
const uid=String(process.getuid()),otherUID=uid==='502'?'501':'502',cdHash='a'.repeat(40),purpose='YNX-DESKTOP-CONFIRMATION-REVIEW/v1';
const point='0460fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6'+
  '7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299';
const publicVector=Buffer.from('3046022100efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716'+
  '022100f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8','hex');
const binding={protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,chainId:N,owner:fixture.owner,
  pkA:Buffer.from(fixture.pkA,'hex').toString('base64url'),pkB:Buffer.from(fixture.pkB,'hex').toString('base64url')};
const row=walletApplication(binding,'wm-'+'15'.repeat(32),'installed-application');
const {operationId,digest}=row,owner=fixture.owner;
const receipt=canonicalJSON({version:1,operationId,digest,received:true});
const packet=reviewPacket(row,receipt,point);
const first={purpose,uid,client:A,cdHash,network:N,operationId,applicationDigest:digest,notBeforeMs:1000,expiresAtMs:2000};
const enrollment=sha('PUBLIC enrollment');
const selection={runtimeImageBindingV1:{example:true},association:{...row.body.identity},
  productSessionDeviceV4RegisteredFinalization:{expected:row.body.identity}};
const profile=plain({version:2,networkId:N,algorithmVersion:'YNX-BATCH/v0.1',role:'profile',
  body:plain({version:2,purpose:finalPurpose,subjectOwner:owner,enrollmentDigest:enrollment,selection}).toString('base64url')});
const admission=wire([V,'registration',uid,A,cdHash,S,'b'.repeat(40),uid==='504'?'505':'504',sha('PUBLIC root'),enrollment,
  sha(profile),sha(plain(selection.runtimeImageBindingV1)),REG,N,'6423','1','2']);
const algorithmVersion='YNX-BATCH/v0.1';
const snapshot={owner,enabled:true,executionHeight:'21',ledgerNonce:'1',algorithmVersion,policyVersion:'YNX-ACCOUNT-POLICY/v1',
  networkId:N,enableAt:'1',activeRevision:'1',records:[{owner,algorithmVersion,pkA:fixture.pkA,pkB:fixture.pkB,
  revision:'1',registeredAt:'2',activeFrom:'3',ledgerNonce:'1'}]};
const subject=plain(snapshot);
const decision={purpose,firstDigest:sha(plain(first)),registrationDigest:sha(admission),subjectDigest:sha(subject),
  packetDigest:sha(packet),pointDigest:sha(Buffer.from(point,'hex')),nonce:sha('PUBLIC non-authorizing'),
  notBeforeMs:2500,expiresAtMs:3500};
const inputs={first,decision,row,packet,admission,profile,subject,signature:null};
const {challenge,message,reg,permit}=challengeDATA(decision,first,row,packet,admission,profile,subject);
const initial={permit,challenge:null,admission:null,selection:null};
const pending={...initial,challenge};
const parse=(line=challenge,data=packet,u=uid,cd=cdHash,now='2600',pin=sha(line))=>spawnSync(program,[u,cd,now,pin],{
  input:Buffer.concat([line,data]),timeout:2500});
test('exact receipt, P-256 point and proposed profile from JS match the Darwin message, distinct from transfer',()=>{
  const r=parse();
  assert.equal(r.status,0,r.stderr.toString());
  assert.deepEqual(r.stdout,message);
  const accepted=verifyDeviceChallenge(challenge,row,packet,point);
  assert.deepEqual(accepted.message,r.stdout);
  assert.equal(accepted.hash,sha(challenge));
  assert.throws(()=>verifyDeviceProof(accepted,point,publicVector));
  assert.notDeepEqual(message,confirmationMessage(reg,row.operationId,packet));
  assert.equal(publicConsentKey(point).asymmetricKeyType,'ec');
  assert.deepEqual(permit,wire(['YNX-DESKTOP-CONFIRMATION/v1',uid,A,cdHash,'enroll','first']));
  assert.notDeepEqual(permit,approvalRecord(reg,point));
  const result=compareDATA(inputs,initial,'challenge',2500);
  assert.equal(result.challengeCandidate,challenge.toString());
  assert.equal(result.transactionApproved,false);
  assert.equal(result.authorized,false);
  assert.equal(result.installed,false);
});
test('proof verification accepts an unrelated public verification vector ONLY for its own message',()=>{
  verifyProofDATA(Buffer.from('sample'),point,publicVector);
  for(const sig of [Buffer.alloc(0),publicVector,Buffer.alloc(73),Buffer.alloc(64)]){
    assert.throws(()=>compareDATA({...inputs,signature:sig},pending,'review',2600),{code:'ENROLL_SIGNATURE'});
  }
  assert.throws(()=>verifyProofDATA(Buffer.from('sample'),'04'+'00'.repeat(64),publicVector));
});
test('prior files, substituted receipt, account, release, role, malformed time or reused decision stopped',()=>{
  for(const patch of [{uid:'0'},{client:'developer'},{network:sha('other')},{cdHash:'0'.repeat(40)},
    {operationId:sha('other')},{applicationDigest:sha('other')},{expiresAtMs:601001},{authorized:true}]){
    assert.throws(()=>firstDATA({...first,...patch},row));
  }
  const switched={...first,uid:otherUID};
  assert.throws(()=>challengeDATA({...decision,firstDigest:sha(plain(switched))},switched,row,packet,admission,profile,subject),
    {code:'ENROLL_SELECTION'});
  for(const change of [{firstDigest:sha('x')},{registrationDigest:sha('x')},{packetDigest:sha('x')},
      {pointDigest:sha('x')},{nonce:'0'.repeat(64)},{subjectDigest:sha('x')},{expiresAtMs:602501}]){
    assert.throws(()=>compareDATA({...inputs,decision:{...decision,...change}},initial,'challenge',2600));
  }
  for(const change of [{challenge},{admission},{selection:plain({})},{permit:approvalRecord(reg,point)}]){
    assert.throws(()=>compareDATA(inputs,{...initial,...change},'challenge',2600));
  }
  for(const changed of [walletApplication(binding,'wm-'+'16'.repeat(32),'installed-application'),
    walletApplication({...binding,owner:'0x'+'33'.repeat(20)},row.body.identity.deviceId,'installed-application')]){
    const patch={...first,operationId:changed.operationId,applicationDigest:changed.digest};
    const file=reviewPacket(changed,canonicalJSON({version:1,operationId:changed.operationId,digest:changed.digest,received:true}),point);
    assert.throws(()=>challengeDATA({...decision,firstDigest:sha(plain(patch)),packetDigest:sha(file)},patch,changed,
      file,admission,profile,subject),{code:'ENROLL_DEVICE'});
  }
  for(const key of ['pkA','pkB']){
    const bad=plain({...snapshot,records:[{...snapshot.records[0],[key]:'aa'.repeat(fixture[key].length/2)}]});
    assert.throws(()=>challengeDATA({...decision,subjectDigest:sha(bad)},first,row,packet,admission,profile,bad),
      {code:'ENROLL_ACCOUNT_PAIR'});
  }
  assert.throws(()=>compareDATA({...inputs,packet:reviewPacket(row,receipt,null)},initial,'challenge',2600));
  assert.throws(()=>inspectInstalled(['first',String(process.getuid()),sha('irrelevant')]),{code:'ENROLL_USAGE'});
});
test('Darwin parser rejects changed pin, applicant, hash, UID, window, QA role and trailing bytes',()=>{
  for(const [i,value] of [[1,'published'],[2,otherUID],[3,'developer'],[4,'b'.repeat(40)],[5,sha('other')],
      [6,sha('other')],[7,sha('other')],[8,sha('other')],[9,sha('other')],[10,'04'+'00'.repeat(64)],
      [11,'0'.repeat(64)],[12,'0'.repeat(64)],[13,'02500'],[14,'602501']]){
    const f=JSON.parse(challenge);f[i]=value;
    assert.equal(parse(wire(f)).status,1,String(i));
  }
  for(const result of [parse(challenge,packet,otherUID),parse(challenge,packet,uid,'c'.repeat(40)),
    parse(challenge,packet,uid,cdHash,'3500'),parse(challenge,packet,uid,cdHash,'2499'),
    parse(challenge,Buffer.concat([packet,Buffer.from(' ')]))])assert.equal(result.status,1);
});
test('prior probe refuses replacement of an otherwise valid challenge before one-shot claim',()=>{
  const next=JSON.parse(challenge);
  next[12]=sha('independent replacement');
  const changed=wire(next);
  const fresh=parse(changed);
  assert.equal(fresh.status,0);
  assert.notDeepEqual(fresh.stdout,message);
  const refused=parse(changed,packet,uid,cdHash,'2600',sha(challenge));
  assert.equal(refused.status,1);assert.equal(refused.stderr.toString().trim(),'2204');
});
test('lost result and expired original stay query-only, no active permit or retry',()=>{
  for(const time of [2600,3500]){
    const status=compareDATA(inputs,pending,'recover',time);
    assert.equal(status.state,'UNKNOWN');
    assert.equal(status.queryOnly,true);
    assert.equal(status.proofVerified,false);
    assert.equal('approvalCandidate' in status,false);
    assert.throws(()=>compareDATA(inputs,pending,'review',time),{code:'ENROLL_SIGNATURE'});
  }
  assert.throws(()=>compareDATA(inputs,initial,'challenge',3500));
  const other=JSON.parse(challenge);other[12]=sha('another');
  assert.throws(()=>compareDATA(inputs,{...pending,challenge:wire(other)},'recover',2600),{code:'ENROLL_CHALLENGE'});
});
