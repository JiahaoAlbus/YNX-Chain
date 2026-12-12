import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {captureAuthorizationHTTPOriginal,encodeObservedPolicyOriginal,decodeObservedPolicyOriginal} from '../src/original-policy-supplier/operator-policy-original.mjs';
import {inspectOperatorProjection} from '../src/original-policy-supplier/operator-projection.mjs';
import {classifyPQRegistration,inspectPQWalletActionPolicy} from '@ynx-chain/wallet-auth/pq-wallet-policy';

// e26db51a5: actual Gateway responses from four isolated local validators,
// disposable genesis/test keys, legacy policy only. No holder is supplied.
test('four-validator legacy HTTP observations stay account-bound and unapproved', async () => {
  const fixtures=[['present','0x7eaed785b969828b395e1605aff036ebb8f07ca6','0c7515462be87934b256ff674b9193c10b8be1e6e3f78c6f4652d3377f4e56e2'],['absent','0xffffffffffffffffffffffffffffffffffffffff','3df567a8961c242949674915d87ec49ed91a0403186f2f2321f73c8c3723b7df']];
  for(const [name,owner,sha] of fixtures) {
    const read=async suffix=>readFile(new URL(`./fixtures/chain-e26-four-validator/${name}${suffix}.json`,import.meta.url));
    const raw=await read(''),cold=await read('-cold');
    assert.equal(createHash('sha256').update(raw).digest('hex'),sha);assert.deepEqual(cold,raw);
    const {body,policyText}=captureAuthorizationHTTPOriginal(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    const view=inspectOperatorProjection(body,owner);
    assert.equal(policyText,null);assert.equal(view.committedHeight,'2');
    assert.equal(view.committedView.authorizationStatus,'legacy');assert.equal(view.nextView.authorizationStatus,'legacy');
    assert.equal(view.signingAuthorized,false);assert.equal(view.observation.independentFinality,false);
    assert.throws(()=>inspectOperatorProjection(body,owner==='0xffffffffffffffffffffffffffffffffffffffff'?'0x7eaed785b969828b395e1605aff036ebb8f07ca6':'0xffffffffffffffffffffffffffffffffffffffff'));
    assert.throws(()=>inspectOperatorProjection({...body,networkId:'00'.repeat(32)},owner));
  }
});

test('four-validator imported PQ account HTTP remains DATA through cold recovery',async()=>{
  // Chain 3d072fccfa7017306d25393f020970972e90079e uses a disposable
  // source ledger and test keys. Account PQ is not validator PQ activation.
  const path=name=>new URL(`./fixtures/chain-3d-four-pq/${name}.json`,import.meta.url);
  const registration=await readFile(path('registration'));
  assert.equal(createHash('sha256').update(registration).digest('hex'),'696e0ad4da373a148f59143bbb47c93fbe5559b4c040451cd6d5dd693463131a');
  const expectedRecord=JSON.parse(registration),fixtures=[['present','0x5d0b8ab9da6da10582efcbcc240df40d935b03a9','51dda00ed055afec29babbda5d0c6da8e8d7311f037856be7abedd372de0e970','active','1'],['absent','0xffffffffffffffffffffffffffffffffffffffff','cbe29ec7afc06d71d146e7df739d9d322f92670c142280cd6f0821253ca6a939','legacy','0']];
  for(const [name,owner,sha,status,nonce] of fixtures){
    const raw=await readFile(path(name)),cold=await readFile(path(name+'-cold'));
    assert.equal(createHash('sha256').update(raw).digest('hex'),sha);assert.deepEqual(cold,raw);
    const {body,policyText}=captureAuthorizationHTTPOriginal(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    const view=inspectOperatorProjection(body,owner);assert.equal(view.committedHeight,'3');assert.equal(view.committedView.authorizationStatus,status);assert.equal(view.nextView.authorizationStatus,status);assert.equal(view.authorization.ledgerNonce,nonce);
    if(name==='present')assert.deepEqual({...view.authorization.records[0]},expectedRecord);
    const packet=decodeObservedPolicyOriginal(encodeObservedPolicyOriginal(policyText,view.authorization),view.authorization);
    assert.equal(Buffer.from(packet.utf8,'base64url').toString('utf8'),policyText);
    assert.equal(view.signingAuthorized,false);assert.equal(view.observation.independentFinality,false);
    assert.throws(()=>inspectOperatorProjection(body,name==='present'?fixtures[1][1]:fixtures[0][1]));
  }
});

test('four-validator revoked PQ account remains revoked after cold recovery',async()=>{
  // b8c994ae40b7d4b1e1f7e92f14915b2706103ffc: disposable source
  // account and local validators. This is not validator PQ activation.
  const path=name=>new URL(`./fixtures/chain-b8-four-revoked/${name}.json`,import.meta.url),registration=await readFile(path('registration'));
  assert.equal(createHash('sha256').update(registration).digest('hex'),'83aaa72e890f3e8415279815bb62e596ad49aaeb7f29502fafb12be7abf2b2e4');
  const original=JSON.parse(registration),fixtures=[['present','0x0877604f62586a31d7f0622e43097e0d928318c2','14b2b570ae5b5fa2ee38525bb405cc63eb818abac6e046721d8a9f286346257b','revoked','2'],['absent','0xffffffffffffffffffffffffffffffffffffffff','bc36fc116e7460d2560746254834450d6ef4ae4624f7ad91a929d6ac3ffeeb43','legacy','0']];
  for(const [name,owner,sha,status,nonce] of fixtures){
    const raw=await readFile(path(name)),cold=await readFile(path(name+'-cold'));
    assert.equal(createHash('sha256').update(raw).digest('hex'),sha);assert.deepEqual(cold,raw);
    const {body,policyText}=captureAuthorizationHTTPOriginal(new TextDecoder('utf-8',{fatal:true}).decode(raw)),view=inspectOperatorProjection(body,owner);
    assert.equal(view.committedHeight,'4');assert.equal(view.committedView.authorizationStatus,status);assert.equal(view.nextView.authorizationStatus,status);assert.equal(view.authorization.ledgerNonce,nonce);
    if(name==='present'){
      assert.deepEqual({...view.authorization.records[0]},original.record);assert.deepEqual(view.authorization.revocations.map(v=>({...v})),[original.revocation]);
      for(const action of ['pq-native-transfer','legacy-native-transfer','recovery-authorization'])assert.throws(()=>inspectPQWalletActionPolicy(view.authorization,action),{code:'PQ_ACCOUNT_REVOKED'});
    }
    const packet=decodeObservedPolicyOriginal(encodeObservedPolicyOriginal(policyText,view.authorization),view.authorization);
    assert.equal(Buffer.from(packet.utf8,'base64url').toString('utf8'),policyText);assert.equal(view.signingAuthorized,false);assert.equal(view.observation.independentFinality,false);
    assert.throws(()=>inspectOperatorProjection(body,name==='present'?fixtures[1][1]:fixtures[0][1]));
  }
});

test('four-validator rotation and subsequent revocation remain bound observations',async()=>{
  // Chain 85a9e9eaf975358358ff5feb962daee13b4b7b2b. Local disposable
  // ledger and test keys; no holder, independent finality or validator PQ.
  const cases=[['rotate','0x115a03c2b34cdcbed36df4040a77c775697f0bf5','4','460edc66ad62056aabc816565194e63d9e6a630f0fbae308c5e1da7a62bdd872','5cbaf843f2a30f1da2f96bc076a27cc54153c41d1d8633960546bb4005ad84dc','d89f4afc6bedcea59a24b331dcf24c833c8e84406f9898d6ca6d0ee6fd89dca8'],['rotate-revoke','0xcf9e12019b8eb8afc29a031fc287ccf9c2cbfdc2','5','652ee6ebbbe025faede5e909e6648843e807d8a572900c65431af7aed10b5600','1245930f3b62f82bb7dc7c2fe5bd2936a1685d6812c8074d61fbb3177ed3a92d','11e1234e9d125f6f538da4b6bb71f86724b253294155af9e3b1794c40d0fd733']];
  for(const [scenario,owner,height,presentSHA,absentSHA,registrationSHA] of cases){
    const path=name=>new URL(`./fixtures/chain-85-four-${scenario}/${name}.json`,import.meta.url),registration=await readFile(path('registration'));
    assert.equal(createHash('sha256').update(registration).digest('hex'),registrationSHA);const original=JSON.parse(registration),revoked=scenario==='rotate-revoke';
    for(const [name,selected,sha] of [['present',owner,presentSHA],['bound-absence','0xffffffffffffffffffffffffffffffffffffffff',absentSHA]]){
      const raw=await readFile(path(name)),cold=await readFile(path(name+'-cold'));assert.equal(createHash('sha256').update(raw).digest('hex'),sha);assert.deepEqual(cold,raw);
      const {body,policyText}=captureAuthorizationHTTPOriginal(new TextDecoder('utf-8',{fatal:true}).decode(raw)),view=inspectOperatorProjection(body,selected);
      assert.equal(view.committedHeight,height);assert.equal(view.signingAuthorized,false);assert.equal(view.observation.independentFinality,false);
      if(name==='present'){
        assert.deepEqual(view.authorization.records.map(v=>({...v})),original.records);assert.equal(view.nextView.authorizationStatus,revoked?'revoked':'active');
        for(const r of original.records){const observed=classifyPQRegistration(view.authorization,{chainId:body.networkId,owner:selected,algorithmVersion:r.algorithmVersion,pkA:r.pkA,pkB:r.pkB,priorRevision:String(BigInt(r.revision)-1n),newRevision:r.revision,ledgerNonce:r.ledgerNonce,activateAt:r.activeFrom});assert.equal(observed.status,revoked?'revoked':r.revision==='1'?'superseded':'active');assert.equal(observed.retryAuthorized,false);}
        if(revoked){assert.deepEqual(view.authorization.revocations.map(v=>({...v})),[original.revocation]);for(const action of ['pq-native-transfer','legacy-native-transfer','recovery-authorization'])assert.throws(()=>inspectPQWalletActionPolicy(view.authorization,action),{code:'PQ_ACCOUNT_REVOKED'});}
        else assert.equal(inspectPQWalletActionPolicy(view.authorization,'pq-native-transfer').policyRevision,'2');
      } else assert.equal(view.nextView.authorizationStatus,'legacy');
      const packet=decodeObservedPolicyOriginal(encodeObservedPolicyOriginal(policyText,view.authorization),view.authorization);assert.equal(Buffer.from(packet.utf8,'base64url').toString('utf8'),policyText);
    }
  }
});
