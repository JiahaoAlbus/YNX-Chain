import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {inspectCommittedAccountDATA} from '../src/wallet-committed-account-data.mjs';

const pins = {owner:'0x'+'11'.repeat(20),nativeGenesisHash:'01'.repeat(32),cometGenesisSHA256:'02'.repeat(32),migrationStateHash:'03'.repeat(32)};
// Same fields and Go json.Encoder order as the 3221 Gateway test; values are
// synthetic, including integers beyond JavaScript's exact Number range.
const value = () => ({identity:{version:'ynx-pq-wallet-identity-v1',source:'configured-abci-bootstrap',recordsView:'committed',hashAlgorithm:'sha256',nativeChainId:'6423',nativeGenesisHash:pins.nativeGenesisHash,cometChainId:'ynx_6423-1',cometGenesisSHA256:pins.cometGenesisSHA256,migrationStateHash:pins.migrationStateHash,migrationHeight:'1',initialHeight:'2',currentStateHeight:'5',currentStateAppHash:'04'.repeat(32)},owner:pins.owner,balance:'9007199254740993',nonce:'9007199254740995'});
const read = v => inspectCommittedAccountDATA({status:200,text:JSON.stringify(v)+'\n'},pins);

test('a44d controlled Gateway HTTP originals match the DATA consumer', () => {
  // Captured from the actual Gateway with a synthetic loopback Comet fixture;
  // the four reported validators and all account/network values are PUBLIC.
  const rows=[['present',200,'0111e81ce8b9e166aeb7fa8b09e91f444c5473086a047de7c3b5cc6e915d99ba'],['bound-absence',200,'649b64022e727e4847bf74d969012230a04029ba0c7dd9e327b7907b0341c014'],['unbound-error',502,'cb4119de4d8035ec522bc06c70aac30dea12187e62611cc35215344c9fc99f30'],['one-validator-refusal',502,'a9585e3761f5ad97b869b51491ce27a3ad9204d940c3896516b33a17c3664485']];
  for(const [name,status,sha] of rows) {
    const raw=readFileSync(new URL(`./fixtures/chain-a44d-committed-account/${name}.http`,import.meta.url));
    assert.equal(createHash('sha256').update(raw).digest('hex'),sha);
    const split=raw.indexOf('\r\n\r\n');assert.ok(split>0);
    assert.equal(Number(raw.subarray(0,split).toString('ascii').split(' ')[1]),status);
    const text=new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(split+4));
    if(status!==200){assert.throws(()=>inspectCommittedAccountDATA({status,text},pins),{code:'COMMITTED_ACCOUNT_OBSERVATION_INVALID'});continue;}
    const out=inspectCommittedAccountDATA({status,text},pins), absent=name==='bound-absence';
    assert.equal(out.accountAbsent,absent);assert.equal(out.balance,absent?null:'9007199254740993');assert.equal(out.nonce,absent?null:'9007199254740995');
    assert.equal(out.sourceAdmission,false);assert.equal(out.independentFinality,false);assert.equal(out.accountAuthorized,false);
  }
});

test('committed account DATA preserves exact integers and does not grant trust', () => {
  const result=read(value());
  assert.equal(result.balance,'9007199254740993'); assert.equal(result.nonce,'9007199254740995');
  assert.equal(result.independentFinality,false); assert.equal(result.accountAuthorized,false); assert.equal(result.sourceAdmission,false);
  const max=value();max.balance='9223372036854775807';max.nonce='18446744073709551615';assert.equal(read(max).nonce,max.nonce);
  const zero=value();zero.balance='0';zero.nonce='0';assert.equal(read(zero).balance,'0');
});

test('committed account DATA accepts equivalent legal JSON encodings', () => {
  const v=value();
  const reordered={nonce:v.nonce,balance:v.balance,owner:v.owner,identity:v.identity};
  const text=' \n'+JSON.stringify(reordered,null,2).replace('"balance"','"bal\\u0061nce"')+' \r\n';
  const result=inspectCommittedAccountDATA({status:200,text},pins);
  assert.equal(result.balance,'9007199254740993');assert.equal(result.nonce,'9007199254740995');
});

test('same-snapshot absence remains absence rather than a zero balance', () => {
  const absent={...value(),balance:null,nonce:null,absent:true};
  const result=read(absent);
  assert.equal(result.accountAbsent,true);assert.equal(result.balance,null);assert.equal(result.nonce,null);
  assert.equal(result.sourceAdmission,false);assert.equal(result.independentFinality,false);
  for(const changed of [{...absent,balance:'0'}, {...absent,nonce:'0'}, {...absent,absent:false}, {...absent,owner:'0x'+'22'.repeat(20)}])
    assert.throws(()=>read(changed),{code:'COMMITTED_ACCOUNT_OBSERVATION_INVALID'});
});

test('committed account DATA rejects errors, changed bindings, ambiguous JSON and invalid integers', () => {
  const bad=[];
  for(const edit of [v=>v.owner='0x'+'22'.repeat(20),v=>v.identity.nativeGenesisHash='05'.repeat(32),v=>v.identity.cometGenesisSHA256='06'.repeat(32),v=>v.identity.migrationStateHash='07'.repeat(32),v=>v.identity.currentStateHeight='0',v=>v.identity.initialHeight='3',v=>v.identity.currentStateAppHash='00'.repeat(32),v=>v.balance='-1',v=>v.balance='9223372036854775808',v=>v.nonce='18446744073709551616',v=>v.nonce=5,v=>delete v.balance]) {const v=value();edit(v);bad.push(JSON.stringify(v)+'\n');}
  const raw=JSON.stringify(value());bad.push(raw.replace('"balance":','"balance":"0","balance":')+'\n');
  bad.push(raw.replace('"balance":','"bal\\u0061nce":"0","balance":')+'\n');
  for(const text of bad)assert.throws(()=>inspectCommittedAccountDATA({status:200,text},pins),{code:'COMMITTED_ACCOUNT_OBSERVATION_INVALID'});
  assert.throws(()=>inspectCommittedAccountDATA({status:502,text:'{"error":"unavailable"}\n'},pins),{code:'COMMITTED_ACCOUNT_OBSERVATION_INVALID'});
});
