import test from 'node:test';
import assert from 'node:assert/strict';
import {evmAddressFromYNX,ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {WalletOperationLifecycle} from '../security/operationLifecycle';
import {LabObservations} from './isolatedAccount';

const a=ynxAddressFromEVM("0x"+"11".repeat(20)),b=ynxAddressFromEVM("0x"+"22".repeat(20));
function wire(owner=evmAddressFromYNX(a)) {
  const nativeGenesisHash='a'.repeat(64),cometGenesisSHA256='b'.repeat(64),migrationStateHash='c'.repeat(64);
  return {pins:nativeGenesisHash+cometGenesisSHA256+migrationStateHash,
    value:{owner,balance:"9223372036854775807",nonce:"18446744073709551615",identity:{
      version:"ynx-pq-wallet-identity-v1",source:"configured-abci-bootstrap",recordsView:"committed",hashAlgorithm:"sha256",
      nativeChainId:"6423",nativeGenesisHash,cometChainId:"ynx_6423-1",cometGenesisSHA256,migrationStateHash,
      migrationHeight:"1",initialHeight:"2",currentStateHeight:"7",currentStateAppHash:"d".repeat(64),
    }}};
}
function setup(){
  const life=new WalletOperationLifecycle();
  life.setAccount(a);
  const open=life.scope().begin({requireUnlocked:false});life.unlock(open);open.finish();
  const scope=life.scope();
  const observations=new LabObservations();
  return {life,scope,observations,read:(raw:unknown)=>observations.read({observe:async()=>raw},life.scope().begin())};
}

test('preserve exact ledger integer strings and distinguish an absent account from numeric zero',async()=>{
  const {read}=setup();
  const w=wire(),full=await read(w);
  assert.equal(full.balance,w.value.balance);assert.equal(full.nonce,w.value.nonce);assert.equal(full.absent,false);
  const absent={...w,value:{...w.value,balance:null,nonce:null,absent:true}};
  const missing=await read(absent);
  assert.equal(missing.absent,true);assert.equal(missing.balance,null);assert.equal(missing.nonce,null);
  const zero=await read({...w,value:{...w.value,balance:"0",nonce:"0"}});
  assert.equal(zero.balance,"0");assert.equal(zero.nonce,"0");assert.equal(zero.absent,false);
  for(const bad of [{absent:false},{absent:true,balance:"0"},{absent:true,nonce:"0"},{balance:0},{nonce:0},{balance:"9223372036854775808"},{nonce:"18446744073709551616"},{balance:"1e6"},{nonce:"01"}])
    await assert.rejects(read({...w,value:{...w.value,...bad}}));
});

test('reject owner, pins, wrong network, rollback, split heights and changed lab identity',async()=>{
  const {read}=setup();
  const w=wire();
  await read(w);
  await assert.rejects(read(wire(evmAddressFromYNX(b))));
  await assert.rejects(read({...w,pins:"a".repeat(192)}));
  for(const bad of [{nativeChainId:"1"},{cometChainId:"foreign"},{currentStateHeight:"6"},{initialHeight:"3"},{currentStateAppHash:"2".repeat(64)},{source:"indexer"},{recordsView:"pending"},{migrationStateHash:"d".repeat(64)}])
    await assert.rejects(read({...w,value:{...w.value,identity:{...w.value.identity,...bad}}}));
  const moved=wire();
  moved.value.identity.nativeGenesisHash="e".repeat(64);
  moved.pins="e".repeat(64)+w.pins.slice(64);
  await assert.rejects(read(moved));
});

test('late read after A-B-A, unmount or lock never advances high water or publishes old data',async()=>{
  for(const action of ['switch','cancel','lock']){
    const {life,scope,observations,read}=setup();
    let finish!:()=>void;
    const w=wire();w.value.identity.currentStateHeight="100";
    const active=observations.read({observe:owner=>new Promise(resolve=>{assert.equal(owner,w.value.owner);finish=()=>resolve(w)})},scope.begin());
    if(action==="switch"){life.setAccount(b);life.setAccount(a)}
    else if(action==="cancel")scope.cancel();
    else {life.lock();const open=life.scope().begin({requireUnlocked:false});life.unlock(open);open.finish()}
    finish();await assert.rejects(active);assert.equal((await read(wire())).height,"7");
  }
});
