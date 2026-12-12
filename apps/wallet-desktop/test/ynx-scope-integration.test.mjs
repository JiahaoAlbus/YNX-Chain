import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {checkLocalTransferDraft} from '../src/local-transfer-draft.mjs';
import {OriginalReadAdapter} from '../src/evm-original-read.mjs';
import {createLegacyRecordsUI} from '../src/legacy-records-ui.mjs';
import {createPaymentRecipientUI} from '../src/native-payment-recipient-ui.mjs';
import {createRecipientCameraUI} from '../src/native-recipient-camera-ui.mjs';

const account='0x'+'11'.repeat(20), to=ynxAddressFromEVM('0x'+'22'.repeat(20));
test('Main rejects unselected networks at the receive and QR IPC boundary before reading any account', async()=>{
  const main=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'), handlers=new Map();
  const begin=main.indexOf('handleWalletIPC("wallet:receive-code"'),end=main.indexOf('handleWalletIPC("wallet:select-account"',begin);
  assert.ok(begin>0&&end>begin);
  runInNewContext(main.slice(begin,end),{Buffer,ArrayBuffer,handleWalletIPC:(key,f)=>handlers.set(key,f),safeIPC:async f=>f()});
  for(const target of ['bitcoin','evm','tron','cctp','bridge','']){
    await assert.rejects(handlers.get('wallet:receive-code')(null,{family:target}),/YNX_NATIVE_ADDRESS_REQUIRED/);
    await assert.rejects(handlers.get('wallet:payment-qr')(null,{bytes:new ArrayBuffer(2),target}),/YNX_NATIVE_ADDRESS_REQUIRED/);
    for(const make of [createPaymentRecipientUI,createRecipientCameraUI])assert.throws(()=>make({target}),/YNX_NATIVE_ADDRESS_REQUIRED/);
  }
  assert.doesNotMatch(main,/installLegacyMaintenance|MultichainService|multichain-family|wallet:family-|wallet:multichain-|ynx-crosschain-development/);
});
test('local draft preserves full precision, refuses a changed account generation and cannot sign',async()=>{
  let revision=1;
  const security={assertUnlocked(){},status:()=>({account,revision})};
  const read=async()=>({initialized:true,account});
  const input={to:'ynx:'+to+'?chainId=ynx_6423-1&asset=YNXT',amount:'9007199254740993'};
  assert.deepEqual(await checkLocalTransferDraft(input,security,read),{from:account,to,network:'ynx_6423-1',asset:'YNXT',amount:input.amount,fee:'1',total:'9007199254740994',signed:false,submitted:false});
  await assert.rejects(checkLocalTransferDraft(input,security,()=>{revision++;return read()}),/DRAFT_ACCOUNT_MISMATCH/);
  for(const patch of [{to:account},{to:input.to+'&amount=3'},{amount:'1.5'},{amount:'0'},{amount:'18446744073709551615'},{fee:'0'}])
    await assert.rejects(checkLocalTransferDraft({...input,...patch},security,read));
});
test('retained RPC only allows original reads and has no broadcast or signing primitive',()=>{
  const reader=new OriginalReadAdapter({rpc:()=>assert.fail('unexpected network')});
  for(const method of ['eth_sendRawTransaction','eth_sendTransaction','eth_sign','personal_sign','wallet_switchEthereumChain'])
    assert.throws(()=>reader.call({},method),{code:'ORIGINAL_READ_ONLY'});
  for(const key of ['sign','prepare','broadcast','send'])assert.equal(reader[key],undefined);
});
test('old history is read only on demand for the selected account and a late observation dies with it',async()=>{
  let revision=1,visible=false,requests=[],reads=0;
  const doc={createElement(tag){return {tag,ownerDocument:doc,children:[],append(...nodes){this.children.push(...nodes)},replaceChildren(...nodes){this.children=nodes},addEventListener(name,fn){this[name]=fn}}}};
  const root=doc.createElement('main'), deferred=Promise.withResolvers(),hash='0x'+'aa'.repeat(32);
  const api={async crossChainHistory(){
    reads++;
    return {ok:true,value:{scope:'stored-history',account,canRetry:false,writes:false,absenceIsProof:false,
      records:[{account,id:'A',recipient:to,operations:[{id:'prior',step:'burn',hash}]}]}};
  },crossChainObserve(input){requests.push(input);return deferred.promise}};
  const control=createLegacyRecordsUI({root,api,context:()=>({account,revision,visible,locked:false}),language:()=> 'en'});
  await control.show();assert.equal(reads,0);
  visible=true;await control.show();assert.equal(root.hidden,false);assert.equal(requests.length,0);
  const row=root.children.at(-1).children.at(-1),button=row.children[2],output=row.children[3];
  const reading=button.click();await button.click();assert.deepEqual(requests,[{id:'A',operationId:'prior'}]);
  revision++;control.invalidate();
  deferred.resolve({ok:true,value:{id:'A',step:'burn',operationId:'prior',transactionHash:hash,scope:'rpc-observation',writes:false,independentFinality:false,canRetry:false,observation:{state:'proof-observed'}}});
  await reading;assert.equal(root.hidden,true);assert.equal(root.children.length,0);assert.ok(!output.textContent.includes(hash));
  await button.click();assert.equal(requests.length,1);
  api.localAccountQA=true;await control.show();assert.equal(root.children.at(-1).children.at(-1).children.length,2);
});

test('read-only review compares the fresh original account in integer units and fails closed on switch', async()=>{
  let revision=0;
  const security={assertUnlocked(){},status:()=>({account,revision})};
  const read=async()=>({initialized:true,account});
  const input={to,amount:'9007199254740993'};
  const run=obs=>checkLocalTransferDraft(input,security,read,obs);
  const result={kind:'isolated-ledger',account,transferEnabled:false,observation:{
    owner:account,accountAbsent:false,balance:'9007199254740994',nonce:'18446744073709551615',
    stateHeight:'43',independentFinality:false,accountAuthorized:false,sourceAdmission:false}};
  const review=await run(async()=>result);
  assert.deepEqual(review.comparison,{state:'covered',registration:'unknown',balance:'9007199254740994',after:'0',nonce:'18446744073709551615',height:'43'});
  assert.equal(review.signed,false);assert.equal(review.submitted,false);
  const changed=patch=>run(()=>({...result,observation:{...result.observation,...patch}}));
  assert.equal((await changed({balance:input.amount})).comparison.state,'insufficient');
  assert.deepEqual((await changed({accountAbsent:true,balance:null,nonce:null})).comparison,{state:'absent',height:'43'});
  for(const other of [{owner:'0x'+'22'.repeat(20)},{balance:null},{accountAuthorized:true},{nonce:0}]){
    assert.deepEqual((await changed(other)).comparison,{state:'unavailable'});
  }
  assert.deepEqual((await run(async()=>{throw Error('offline')})).comparison,{state:'unavailable'});
  await assert.rejects(run(async()=>{revision++;return result}),/DRAFT_ACCOUNT_MISMATCH/);
  await assert.rejects(run(async()=>{revision++;throw Error('timeout')}),/DRAFT_ACCOUNT_MISMATCH/);
});
