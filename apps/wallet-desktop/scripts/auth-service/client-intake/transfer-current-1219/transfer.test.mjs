// PUBLIC syntax + real temporary files. Never select a service account, make
// a credential, touch an installed journal or grant a reader a privileged UID.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {file,sha} from '../../commissioning/stage.mjs';
import {applicationRef,ack} from '../activation-1219/lookup.mjs';
import {holdPacketDATA,limits,maxBytes} from './data.mjs';
import {loadTransferCodecs,prepareCurrentTransferReader,protectedOriginal} from './reader.mjs';
import {inspectCandidateDATA,writeCandidateDATA,holdPersonal} from './candidate.mjs';
import {run} from './capture.mjs';

const [root,work,cold,prior]=process.argv.slice(2);
assert.ok(process.execArgv.includes('--no-addons')&&process.getuid()>0);
assert.ok(process.argv.length===4||process.argv.length===6&&cold==='cold');
assert.equal(fs.realpathSync.native(work),work);
const stat=fs.lstatSync(work);
assert.ok(stat.isDirectory()&&stat.uid===process.getuid()&&(stat.mode&0o7777)===0o700);
if(!cold)assert.deepEqual(fs.readdirSync(work),[]);
const runtime=await loadTransferCodecs(root);
const {c,codec,files}=runtime;
const load=name=>import(pathToFileURL(join(root,'apps/wallet-desktop/src/wallet-client-'+name+'.mjs')));
const {walletApplication,clientNetwork,parseWalletApplication}=await load('application');
const {reviewPacket}=await load('review');
const {originalJournal,readWalletJournalRecord}=await load('ledger');
const {PQ_PROTOCOL_VERSION,PQ_SUITE}=await c.load('src/pq-wallet-contract.js');
const sample=JSON.parse(file(fileURLToPath(new URL('../../../../test/fixtures/pq-account-initial-public.json',import.meta.url))));
assert.equal(sample.realAccount,false);
const {owner,pkA,pkB}=sample.expected;
const binding={chainId:clientNetwork,owner,protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,
  pkA:Buffer.from(pkA,'hex').toString('base64url'),pkB:Buffer.from(pkB,'hex').toString('base64url')};
const row=walletApplication(binding,'wm-'+'37'.repeat(32),'installed-application');
const {operationId,digest}=row;
const ref=applicationRef(operationId,row.original);
const packet=reviewPacket(row,ack(ref).toString());
const reference={operationId,digest,packetSHA256:sha(packet)};
// An opaque test marker, not an enrollment plan or a decision.
const expected={operationId,applicationReference:ref.reference,reviewReference:sha(c.canonical(reference)),
  planSHA256:sha('PUBLIC codec control only')};
const journal=join(work,'inbox'),out=join(work,'transfer.json'),originalPacket=join(work,'review.bytes');
const inbox=()=>parseWalletApplication(readWalletJournalRecord(journal,'application',operationId),
  'installed-application');
function selectedBytes(){
  const input=holdPersonal(files,originalPacket,32768,reference.packetSHA256);
  try{return codec.encode(inbox(),input.bytes,reference,expected);}finally{input.close();}
}
const save=(path,bytes)=>fs.writeFileSync(path,bytes,{flag:'wx',mode:0o600,flush:true});
if(cold){
  assert.equal(sha(selectedBytes()),prior);
  const result=inspectCandidateDATA(runtime,out,prior,expected);
  assert.equal(result.queryOnly,true);
  for(const [k,v] of Object.entries(limits))assert.equal(result[k],v);
  console.log('PUBLIC_COLD_READ_OK');
}else{
  originalJournal(journal).claim('application',operationId,row.original);
  save(originalPacket,packet);
  const bytes=selectedBytes(),checksum=sha(bytes);
  const stable=()=>assert.equal(inbox().original,row.original);
  test('an isolated original journal, exact review and both references survive a fresh process',()=>{
    const result=writeCandidateDATA(runtime,out,bytes,expected,stable);
    assert.equal(result.transferSHA256,checksum);
    for(const [k,v] of Object.entries(limits))assert.equal(result[k],v);
    assert.equal(fs.lstatSync(out).mode&0o7777,0o600);
    const before=fs.lstatSync(out,{bigint:true});
    const child=spawnSync(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',
      fileURLToPath(import.meta.url),root,work,'cold',checksum],
      {env:{HOME:'/var/empty',PATH:'/usr/bin:/bin'},encoding:'utf8',timeout:60000});
    assert.equal(child.status,0);
    assert.equal(child.stdout.trim(),'PUBLIC_COLD_READ_OK');
    assert.equal(child.stderr,'');
    assert.equal(fs.lstatSync(out,{bigint:true}).mtimeNs,before.mtimeNs);
    assert.ok(file(out).equals(bytes));
    assert.throws(()=>writeCandidateDATA(runtime,out,bytes,expected,stable),{code:'EEXIST'});
  });
  test('two legitimate packet formats for the same application cannot trade review references',()=>{
    const point='046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'+
      '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5';
    const other=reviewPacket(row,ack(ref).toString(),point);
    const changed={...reference,packetSHA256:sha(other)};
    assert.notEqual(sha(c.canonical(changed)),expected.reviewReference);
    assert.throws(()=>codec.encode(row,other,reference,expected),{code:'INTAKE_ORIGINAL_MISMATCH'});
    assert.throws(()=>codec.encode(row,other,changed,expected),{code:'TRANSFER_REVIEW_MISMATCH'});
    assert.throws(()=>codec.decode(bytes,{...expected,applicationReference:expected.reviewReference,
      reviewReference:ref.reference}),{code:'TRANSFER_APPLICATION_MISMATCH'});
    assert.throws(()=>codec.decode(bytes,{...expected,planSHA256:sha('different')}),{code:'TRANSFER_ORIGINAL_CHANGED'});
    assert.throws(()=>codec.decode(bytes,{...expected,operationId:sha('different')}),{code:'TRANSFER_APPLICATION_MISMATCH'});
  });
  test('noncanonical bytes, another application or profile and embedded decisions are rejected',()=>{
    const base=JSON.parse(bytes),encode=delta=>Buffer.from(c.canonical({...base,...delta}));
    for(const kind of ['isolated-application','installed-application']){
      const other=walletApplication(binding,'wm-'+'48'.repeat(32),kind);
      assert.throws(()=>codec.decode(encode({original:Buffer.from(other.original).toString('base64url')}),expected));
    }
    for(const invalid of [encode({authorized:true}),encode({packet:base.packet+'='}),
      encode({reference:{...reference,digest:sha('other')}}),Buffer.concat([bytes,Buffer.from('\n')]),
      Buffer.alloc(maxBytes+1),bytes.subarray(0,-1)])assert.throws(()=>codec.decode(invalid,expected));
  });
  test('a held packet is copied, original replacement is terminal and close cannot re-open it',()=>{
    const path=join(work,'held.json');
    save(path,bytes);
    const handle=holdPacketDATA(holdPersonal(files,path,maxBytes,checksum),stable,codec,expected);
    assert.equal(handle.current(),undefined);
    handle.packetDATA().fill(0);
    assert.ok(handle.packetDATA().equals(packet));
    fs.renameSync(path,path+'.saved');
    save(path,bytes);
    assert.throws(()=>handle.current(),{code:'IMAGE_RELEASE_CHANGED'});
    assert.throws(()=>handle.packetDATA(),{code:'IMAGE_RELEASE_CHANGED'});
    assert.equal(handle.close(),undefined);
    assert.equal(handle.close(),undefined);
    assert.throws(()=>handle.packetDATA(),{code:'TRANSFER_CLOSED'});
  });
  test('a failed post-write check keeps its original file and cannot silently retry',()=>{
    const path=join(work,'interrupted.json');
    let calls=0;
    const reason=Error('original changed');
    assert.throws(()=>writeCandidateDATA(runtime,path,bytes,expected,()=>{
      if(++calls===2)throw reason;
    }),e=>e===reason);
    assert.ok(file(path).equals(bytes));
    assert.throws(()=>writeCandidateDATA(runtime,path,bytes,expected,stable),{code:'EEXIST'});
    assert.throws(()=>inspectCandidateDATA(runtime,path,sha('other'),expected),{code:'TRANSFER_PRIVATE_CHANGED'});
  });
  test('replacement with identical bytes during the final service recheck cannot publish a result',()=>{
    const path=join(work,'changed.json');
    const replace=()=>{
      fs.renameSync(path,path+'.saved');
      save(path,bytes);
    };
    assert.throws(()=>writeCandidateDATA(runtime,path,bytes,expected,stable,replace),
      {code:'TRANSFER_OUTPUT_CHANGED'});
    assert.ok(file(path+'.saved').equals(bytes));
    assert.ok(file(path).equals(bytes));
  });
  test('a private candidate, alias or hard link cannot stand in for a protected issuer file',async()=>{
    const api=await prepareCurrentTransferReader(root);
    const transfer=files.ref(out);
    assert.throws(()=>api.hold({...expected,transfer}),{code:'TRANSFER_SELECTION'});
    assert.throws(()=>protectedOriginal(out,maxBytes),{code:'TRANSFER_PROTECTED_ORIGINAL'});
    const alias=join(work,'alias.json'),other=join(work,'other.json');
    fs.symlinkSync(out,alias);
    assert.throws(()=>inspectCandidateDATA(runtime,alias,checksum,expected),{code:'TRANSFER_PRIVATE_FILE'});
    save(other,bytes);
    fs.linkSync(other,other+'.alias');
    assert.throws(()=>inspectCandidateDATA(runtime,other,checksum,expected),{code:'TRANSFER_PRIVATE_FILE'});
    await assert.rejects(run([]),{code:'TRANSFER_USAGE'});
  });
}
