import test from 'node:test';
import assert from 'node:assert/strict';
import {createPQTransferReviewUI} from '../src/wallet-pq-transfer-ui.mjs';
import {initWalletLocale,WALLET_COPY,WALLET_LOCALES} from '../src/wallet-locale.mjs';
import {NATIVE_AMOUNT_RANGE_KEY} from '../src/native-amount-draft-ui.mjs';
import {parsePaymentRecipient} from '../src/native-payment-recipient.mjs';
const valid= parsePaymentRecipient('0x'+'34'.repeat(20)).ynxAccount;
function fixture(){
 const nodes=new Map(),calls=[],previewCalls=[],state={account:'PUBLIC-account',revision:1,locked:false,authenticating:false};
 const doc={documentElement:{},querySelector:name=>nodes.get(name)??null,querySelectorAll:()=>[],createElement:()=>node()};
 function node(){return{ownerDocument:doc,value:'',textContent:'',disabled:false,isConnected:true,listeners:{},addEventListener(name,fn){this.listeners[name]=fn},append(child){this.child??=child;(this.children??=[]).push(child)}}}
 for(const name of ['#transfer-form','#transfer-result','#transfer-to','#transfer-amount','#send-sheet'])nodes.set(name,node());
 const api={paymentRecipient:async input=>({ok:true,value:parsePaymentRecipient(input)}),preparePQTransfer:async input=>{calls.push(input);return{ok:true,value:{requestId:'PUBLIC-review',submitted:false}}},previewPQEthereumValue:async input=>{previewCalls.push(input);return{ok:true,value:{requestId:'PUBLIC-preview',readOnly:true,signed:false,submitted:false}}}};
 const locale=initWalletLocale({document:doc}),ui=createPQTransferReviewUI({document:doc,getKeyState:()=>state,api});ui.render();
 nodes.get('#transfer-to').value=valid;return{nodes,locale,calls,previewCalls,state,api,ui};
}
test('PUBLIC transfer and preview require a selected account and their own bridge',async()=>{
 const f=fixture(),form=f.nodes.get('#transfer-form'),review=form.children.find(x=>x.id==='review-pq-local'),preview=form.children.find(x=>x.id==='preview-pq-ethereum-value'),fee=form.children.find(x=>x.child?.id==='ethereum-value-gas-price').child;
 f.nodes.get('#transfer-amount').value='1';fee.value='1';f.state.account=null;f.ui.render();assert.equal(review.disabled,true);assert.equal(preview.disabled,true);await review.listeners.click();await preview.listeners.click();assert.equal(f.calls.length+f.previewCalls.length,0);
 f.state.account='PUBLIC-account';const prepare=f.api.preparePQTransfer;delete f.api.preparePQTransfer;f.ui.render();assert.equal(review.disabled,true);assert.equal(preview.disabled,false);await review.listeners.click();assert.equal(f.calls.length,0);
 f.api.preparePQTransfer=prepare;delete f.api.previewPQEthereumValue;f.ui.render();assert.equal(review.disabled,false);assert.equal(preview.disabled,true);await preview.listeners.click();assert.equal(f.previewCalls.length,0);
});
test('PUBLIC secondary native review rejects over-limit amount locally and shows same multilingual fixed-fee bound',async()=>{
 const f=fixture(),input=f.nodes.get('#transfer-amount'),result=f.nodes.get('#transfer-result');input.value='9223372036854775807';await f.nodes.get('#transfer-form').child.listeners.click();
 assert.equal(f.calls.length,0);assert.equal(result.textContent,WALLET_COPY.en[NATIVE_AMOUNT_RANGE_KEY]);
 for(const locale of WALLET_LOCALES){f.locale.select(locale);assert.equal(result.textContent,WALLET_COPY[locale][NATIVE_AMOUNT_RANGE_KEY]);assert.equal(input.value,'9223372036854775807');}
});
test('PUBLIC secondary native review passes exact maximum through unchanged',async()=>{
 const f=fixture();f.nodes.get('#transfer-amount').value='9223372036854775806';await f.nodes.get('#transfer-form').child.listeners.click();
 assert.deepEqual(f.calls,[{to:valid,amount:'9223372036854775806'}]);assert.match(f.nodes.get('#transfer-result').textContent,/approval window/);
});
test('PUBLIC secondary native review rejects noncanonical and oversized values without invoking Main',async()=>{
 for(const amount of ['0','01','1.5','1e3','-1','999999999999999999999999']){const f=fixture();f.nodes.get('#transfer-amount').value=amount;await f.nodes.get('#transfer-form').child.listeners.click();assert.equal(f.calls.length,0);assert.equal(f.nodes.get('#transfer-amount').value,amount);}
});
test('PUBLIC secondary native review stops before Main while locked',async()=>{
 const f=fixture();f.nodes.get('#transfer-amount').value='1';f.state.locked=true;await f.nodes.get('#transfer-form').child.listeners.click();assert.equal(f.calls.length,0);assert.match(f.nodes.get('#transfer-result').textContent,/Unlock Wallet/);
});
test('PUBLIC Ethereum read-only entry passes only displayed fields and does not ask to sign',async()=>{
 const f=fixture(),form=f.nodes.get('#transfer-form'),fee=form.children.find(x=>x.child?.id==='ethereum-value-gas-price').child,button=form.children.find(x=>x.id==='preview-pq-ethereum-value');
 f.nodes.get('#transfer-to').value='0x'+'34'.repeat(20);f.nodes.get('#transfer-amount').value='3';fee.value='2';await button.listeners.click();
 assert.deepEqual(f.previewCalls,[{to:'0x'+'34'.repeat(20),value:'3',gasPrice:'2'}]);assert.equal(f.calls.length,0);assert.match(f.nodes.get('#transfer-result').textContent,/Read-only/);
});
test('PUBLIC Ethereum preview validates its own integer gas fee and exact total limit',async()=>{
 for(const [amount,price,accepted] of [['9223372036854754807','1',true],['9223372036854754808','1',false],['1','439208192231179',true],['1','439208192231180',false],['9999999999999999999','1',false]]){
  const f=fixture(),form=f.nodes.get('#transfer-form'),fee=form.children.find(x=>x.child?.id==='ethereum-value-gas-price').child,button=form.children.find(x=>x.id==='preview-pq-ethereum-value');
  f.nodes.get('#transfer-to').value='0x'+'34'.repeat(20);f.nodes.get('#transfer-amount').value=amount;fee.value=price;await button.listeners.click();
  assert.equal(f.previewCalls.length,Number(accepted),`amount=${amount} gasPrice=${price}`);
  if(accepted)assert.deepEqual(f.previewCalls[0],{to:'0x'+'34'.repeat(20),value:amount,gasPrice:price});
  else assert.match(f.nodes.get('#transfer-result').textContent,/integer limit/);
 }
});

test('isolated account build creates no non-operational review or preview controls',()=>{
 const ui=createPQTransferReviewUI({api:{localAccountQA:true},document:{createElement:()=>assert.fail()}});
 assert.equal(ui.acceptEthereumPreview(),false);
 assert.equal(ui.offerPQTransfer({},()=>assert.fail()),false);
});
