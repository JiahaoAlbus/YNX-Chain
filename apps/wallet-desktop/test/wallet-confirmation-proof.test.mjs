// Disposable non-authority P-256 keys exercise only the public proof codec,
// the actual client and its file journal. No image admission or Keychain.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {PQ_PROTOCOL_VERSION,PQ_SUITE} from '@ynx-chain/wallet-auth/pq-wallet-contract';
import {clientNetwork,sha256,walletApplication,walletRegistryPin,installedClientRegistry} from '../src/wallet-client-application.mjs';
import {walletClientIntake} from '../src/wallet-client-intake.mjs';
import {originalJournal} from '../src/wallet-client-ledger.mjs';
import {reviewPacket} from '../src/wallet-client-review.mjs';
import {verifyDeviceChallenge,verifyDeviceProof} from '../src/wallet-confirmation-proof.mjs';
const fixture=JSON.parse(readFileSync(new URL('./fixtures/pq-account-initial-public.json',import.meta.url))).expected;
const hex=x=>x.repeat(64);
const encode=x=>Buffer.from(JSON.stringify(x)+'\n');
const registry=sha256(readFileSync(new URL('../product-session-registry.json',import.meta.resolve('@ynx-chain/wallet-auth'))));
const ordinary='9e5ad95a3b9761c539c4c8e72c21850cd75fcc60d9faa2c5017b90efe1148ee5';
test('the original non-Wallet SDK can never act as the installed Wallet testnet registry',()=>{
  if(registry===ordinary){
    assert.notEqual(process.env.YNX_CURRENT_DEVICE_GRAPH,'1');
    assert.throws(installedClientRegistry,{code:'WALLET_CLIENT_REGISTRY_NOT_INSTALLED'});
  }else{
    assert.equal(registry,walletRegistryPin);
    assert.ok(installedClientRegistry());
  }
});
const unsupported=process.platform==='win32'||!process.getuid?.()||
  (registry===ordinary&&'Requires the pinned ordinary Wallet device registration graph');
function environment(t){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'wallet-public-key-test-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const deviceId='wm-'+hex('1'),b={owner:fixture.owner,protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,
    chainId:clientNetwork,pkA:Buffer.from(fixture.pkA,'hex').toString('base64url'),
    pkB:Buffer.from(fixture.pkB,'hex').toString('base64url')};
  const row=walletApplication(b,deviceId,'installed-application'),op=row.operationId;
  const journal=originalJournal(join(dir,'wallet-client-applications-v1'));
  const ack=canonicalJSON({version:1,operationId:op,digest:row.digest,received:true});
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'P-256'});
  const {x,y}=publicKey.export({format:'jwk'});
  const point='04'+Buffer.from(x,'base64url').toString('hex')+Buffer.from(y,'base64url').toString('hex');
  for(const [kind,data] of [['request',row.original],['sent',row.digest],['receipt',ack],['confirmation-point',point]])
    journal.claim(kind,op,data);
  const packet=reviewPacket(row,ack,point);
  const uid=String(process.getuid()),app=row.body.identity.applicationId,code='a'.repeat(40),now=Date.now();
  const permit=encode(['YNX-DESKTOP-CONFIRMATION/v1',uid,app,code,'enroll','first']);
  const fields=['YNX-DESKTOP-PQ-PROFILE/v2','key-possession',uid,app,code,clientNetwork,sha256(permit),op,
    sha256(b.owner),sha256(packet),point,hex('2'),hex('3'),String(now-5000),String(now+180000)];
  const challenge=encode(fields);
  const message=encode(['YNX-DESKTOP-CONFIRMATION-POSSESSION/v1',app,uid,code,op,sha256(challenge),sha256(packet),point]);
  const der=sign('sha256',message,privateKey);
  let locked=false;
  const vault={authorization:{current:()=>({account:b.owner,assert(){if(locked)throw Error('LOCKED');}})},
    readWalletApplicationBinding:async()=>({publicBinding:b,deviceId})};
  const file=join(dir,'device.der');
  const newRun=(confirmationProof,isolated=false)=>walletClientIntake({isolated,vault,profilePath:dir,
    confirmation:()=>assert.fail('no new key'),confirmationProof,chooseProofFile:async id=>{assert.equal(id,op);return file;}});
  return {journal,op,newRun,der,file,fields,point,row,message,challenge,packet,lock:()=>{locked=true;}};
}
test('device challenge matches the service message and binds the exact original application, UID, device and key',{skip:unsupported},t=>{
  const {challenge,row,point,message,packet,fields,der}=environment(t);
  const input=verifyDeviceChallenge(challenge,row,packet,point);
  assert.deepEqual(input.message,message);
  assert.equal(verifyDeviceProof(input,point,der),sha256(der));
  for(let i=0;i<fields.length;i++){
    const other=[...fields];other[i]=i===11||i===12?hex('4'):'';
    if(i===11||i===12){
      const changed=verifyDeviceChallenge(encode(other),row,packet,point);
      assert.throws(()=>verifyDeviceProof(changed,point,der));continue;
    }
    assert.throws(()=>verifyDeviceChallenge(encode(other),row,packet,point));
  }
  assert.throws(()=>verifyDeviceChallenge(challenge.subarray(0,-1),row,packet,point));
  assert.throws(()=>verifyDeviceChallenge(challenge,row,Buffer.concat([packet,Buffer.of(0)]),point));
});
test('cancel before the claim, preserve interruption, cold read and save DER exactly once',{skip:unsupported},async t=>{
  const {op,newRun,der,challenge,packet,lock,file}=environment(t);
  let claims=0,reads=0;
  const declined=await newRun(async()=>null)('proof-create',op);
  assert.ok(declined.canProve&&!declined.proofPending);
  await assert.rejects(newRun(async c=>{
    assert.equal(c.create,true);assert.deepEqual(c.packet,packet);
    c.claim(challenge);claims++;
    throw Error('INTERRUPTED');
  })('proof-create',op),/INTERRUPTED/);
  const run=newRun(async c=>{
    assert.equal(c.create,false);assert.deepEqual(c.packet,packet);
    reads++;return der;
  });
  assert.equal((await run('inspect')).proofPending,true);
  await assert.rejects(run('proof-create',op),{code:'WALLET_CLIENT_QUERY_ONLY'});
  const wrong=Buffer.from(der);wrong[wrong.length-1]^=1;
  await assert.rejects(newRun(async()=>wrong)('proof-read',op),{code:'WALLET_CONFIRMATION_CHANGED'});
  assert.equal((await run('inspect')).proofPending,true);
  const verified=await run('proof-read',op);
  assert.equal(verified.proofSHA256,sha256(der));
  assert.equal(verified.proofPending,false);assert.equal(verified.canProve,false);
  assert.equal(verified.authorized,false);assert.equal(verified.registered,false);
  const saved=await newRun(()=>assert.fail('export must not sign or read Native'))('proof-export',op);
  assert.ok(saved.proofExported);assert.equal(saved.publicFile,sha256(der));
  assert.deepEqual(readFileSync(file),der);
  await assert.rejects(run('proof-export',op)); // no overwrite
  assert.deepEqual(readFileSync(file),der);
  assert.equal(claims,1);assert.equal(reads,1);
  await assert.rejects(run('proof-create',op),{code:'WALLET_CLIENT_QUERY_ONLY'});
  await assert.rejects(newRun(async()=>{lock();return der;})('proof-read',op),/LOCKED/);
});
test('a lock, late or changed challenge cannot be treated as fresh consent',{skip:unsupported},async t=>{
  const {op,newRun,der,challenge,fields,lock}=environment(t);
  const expired=[...fields];expired[13]='1';expired[14]='2';
  await assert.rejects(newRun(async c=>{c.claim(encode(expired));return der;})('proof-create',op),
    {code:'WALLET_CONFIRMATION_EXPIRED'});
  await assert.rejects(newRun(async()=>der)('proof-create',op),{code:'WALLET_CONFIRMATION_CHANGED'});
  await assert.rejects(newRun(async c=>{c.claim(challenge);lock();return der;})('proof-create',op),/LOCKED/);
});
test('proof belongs to this operation and public test inbox can never request it',{skip:unsupported},async t=>{
  const {op,newRun,der,challenge}=environment(t);
  const forbidden=()=>assert.fail('a different operation reached proof');
  await assert.rejects(newRun(forbidden)('proof-create',hex('a')));
  await assert.rejects(newRun(forbidden,true)('proof-create',op));
  await assert.rejects(newRun(forbidden)('proof-read',op));
  const result=await newRun(async c=>{c.claim(challenge);return der;})('proof-create',op);
  assert.equal(result.proofSHA256,sha256(der));assert.equal(result.authorized,false);
});
