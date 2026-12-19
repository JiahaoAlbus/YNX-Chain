import test from 'node:test';
import assert from 'node:assert/strict';
import {evmAddressFromYNX,ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {WalletOperationLifecycle} from '../security/operationLifecycle';
import {reviewLocalDraft} from './localDraft';
import {IsolatedTransferPreview,type IsolatedPreviewState} from './isolatedTransferPreview';

const a=ynxAddressFromEVM('0x'+'11'.repeat(20)),b=ynxAddressFromEVM('0x'+'22'.repeat(20));
function wire(balance='9',nonce='0',owner=evmAddressFromYNX(a)){
  return {pins:'a'.repeat(64)+'b'.repeat(64)+'c'.repeat(64),value:{owner,balance,nonce,identity:{
    version:'ynx-pq-wallet-identity-v1',source:'configured-abci-bootstrap',recordsView:'committed',hashAlgorithm:'sha256',
    nativeChainId:'6423',nativeGenesisHash:'a'.repeat(64),cometChainId:'ynx_6423-1',cometGenesisSHA256:'b'.repeat(64),
    migrationStateHash:'c'.repeat(64),migrationHeight:'1',initialHeight:'2',currentStateHeight:'7',currentStateAppHash:'d'.repeat(64)}}};
}
function setup(){
  let now=1000,current=true;
  const life=new WalletOperationLifecycle(()=>now);life.setAccount(a);
  const open=life.scope().begin({requireUnlocked:false});life.unlock(open);open.finish();
  const scope=life.scope(),controller=new IsolatedTransferPreview(undefined,()=>now),states:IsolatedPreviewState[]=[];
  const draft=reviewLocalDraft(a,b,'5');
  const refresh=(observe:()=>Promise<unknown>)=>controller.refresh({bridge:{observe},scope,account:a,draft,isCurrent:()=>current,publish:s=>states.push(s)});
  return{life,scope,states,refresh,expire(){now+=30000},retire(){current=false},ready(){const state=states.at(-1);assert.equal(state?.kind,'ready');if(state?.kind!=='ready')throw Error();return state.value}};
}

test('real DATA read checks whole-unit total, observed zero, exact I64 and next nonce without allocating it',async()=>{
  const f=setup();await f.refresh(async()=>wire());
  assert.deepEqual(f.ready(),{balance:'9',nonce:'0',nextNonce:'1',sufficient:true,shortfall:null,height:'7',absent:false,observedAt:1000,expiresAt:31000});
  await f.refresh(async()=>wire('0','18446744073709551615'));
  assert.equal(f.ready().sufficient,false);assert.equal(f.ready().shortfall,'6');assert.equal(f.ready().nextNonce,null);
  await f.refresh(async()=>wire('9223372036854775807','9007199254740992'));
  assert.equal(f.ready().nextNonce,'9007199254740993');assert.equal(f.ready().sufficient,true);
});
test('absent is unknown; errors replace a prior observation rather than fabricating zero or fresh success',async()=>{
  const f=setup();await f.refresh(async()=>({...wire(),value:{...wire().value,balance:null,nonce:null,absent:true}}));
  assert.equal(f.ready().balance,null);assert.equal(f.ready().sufficient,null);assert.equal(f.ready().nextNonce,null);
  await f.refresh(async()=>{throw Error('LAB_TLS')});assert.deepEqual(f.states.at(-1),{kind:'failed'});
  await f.refresh(async()=>wire());assert.equal(f.ready().sufficient,true);
});
test('wrong owner/network and invalid nonce never yield a usable estimate',async()=>{
  for(const raw of [wire('9','0',evmAddressFromYNX(b)),wire('9','18446744073709551616'),{...wire(),pins:'f'.repeat(192)}]){
    const f=setup();await f.refresh(async()=>raw);assert.deepEqual(f.states,[{kind:'loading'},{kind:'failed'}]);
  }
});
test('draft retirement holds physical single-flight until original read settles; no stale result publishes',async()=>{
  const f=setup();let finish!:(v:unknown)=>void,calls=0;
  const active=f.refresh(()=>{calls++;return new Promise(resolve=>{finish=resolve})});
  f.retire();f.scope.cancel();await f.refresh(async()=>{calls++;return wire()});
  assert.equal(calls,1);finish(wire());await active;assert.deepEqual(f.states,[{kind:'loading'}]);
});
test('lock, A-B-A, scope cancellation and expiry reject late real bridge responses',async()=>{
  for(const action of ['lock','switch','cancel','expire']){
    const f=setup();let finish!:(v:unknown)=>void;
    const active=f.refresh(()=>new Promise(resolve=>{finish=resolve}));
    if(action==='lock')f.life.lock();else if(action==='switch'){f.life.setAccount(b);f.life.setAccount(a)}else if(action==='cancel')f.scope.cancel();else f.expire();
    finish(wire());await active;assert.deepEqual(f.states,[{kind:'loading'}],action);
  }
});
test('synchronous native construction failure releases the gate and permits an explicit fresh read',async()=>{
  const f=setup();await f.refresh(()=>{throw Error('missing native service')});
  assert.equal(f.states.at(-1)?.kind,'failed');await f.refresh(async()=>wire());assert.equal(f.ready().sufficient,true);
});
