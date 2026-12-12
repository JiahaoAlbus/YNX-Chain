import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createPQTransferReviewUI} from '../src/wallet-pq-transfer-ui.mjs';
import {ApprovalReviewQueue} from '../src/approval-review-queue.mjs';
import {parsePaymentRecipient} from '../src/payment-recipient.mjs';
import {ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {createReceiveCode} from '../src/receive-code.mjs';
import {createPaymentRecipientUI} from '../src/payment-recipient-ui.mjs';

// PUBLIC controlled IPC ordering: Main emits provider-request before invoke resolves.
// No chain Source, signer or user account is involved.
function setup({onReject}={}){
 const nodes=new Map(),state={account:'PUBLIC',revision:1,locked:false,authenticating:false},rejected=[];let complete,event,draft=0;
 const node=()=>({value:'',textContent:'',disabled:false,listeners:{},children:[],addEventListener(k,f){this.listeners[k]=f},append(c){this.children.push(c);this.child=c}});
 const doc={querySelector:k=>nodes.get(k),createElement:node};
 for(const k of ['#transfer-form','#transfer-result','#transfer-to','#transfer-amount','#send-sheet'])nodes.set(k,node());
 const promise=new Promise(resolve=>{complete=resolve});
 const api={previewPQEthereumValue:()=>promise,preparePQTransfer:()=>promise,providerAction:async(id,action)=>{onReject?.();rejected.push([id,action]);return{ok:true}}};
 const ui=createPQTransferReviewUI({api,getKeyState:()=>state,getDraftRevision:()=>draft,document:doc}),queue=new ApprovalReviewQueue();
 const source=readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8');
 const marker='window.ynxWallet.onProviderRequest(request => {';const start=source.indexOf(marker),end=source.indexOf('\n});',start);
 assert.ok(start>=0&&end>start);vm.runInNewContext(source.slice(start,end+4),{window:{ynxWallet:{onProviderRequest:fn=>event=fn,providerAction:api.providerAction}},approvalQueue:queue,pqTransferReviewUI:ui});
 nodes.get('#transfer-to').value='0x'+'34'.repeat(20);nodes.get('#transfer-amount').value='3';
 const children=nodes.get('#transfer-form').children;children.find(c=>c.child?.id==='ethereum-value-gas-price').child.value='2';
 return{nodes,state,rejected,queue,complete,event,api,advanceDraft:()=>draft++,start:()=>children.find(c=>c.id==='preview-pq-ethereum-value').listeners.click(),startTransfer:()=>children.find(c=>c.id==='review-pq-local').listeners.click()};
}
const request={id:'PUBLIC-id',method:'ynx_viewPQEthereumValue',review:{account:'PUBLIC'}};
for(const change of ['close','edit','account','lock'])test(`PUBLIC late preview after ${change} is rejected before queue`,async()=>{
 const f=setup(),pending=f.start();
 if(change==='close')f.nodes.get('#send-sheet').listeners.close();
 if(change==='edit')f.nodes.get('#transfer-amount').listeners.input();
 if(change==='account')f.state.account='OTHER';
 if(change==='lock')f.state.locked=true;
 f.event(request);f.complete({ok:true,value:{readOnly:true}});await pending;
 assert.equal(f.queue.count,0);assert.deepEqual(f.rejected,[['PUBLIC-id','reject']]);
});
const transferRequest={id:'PUBLIC-transfer',origin:'ynx-wallet:local-pq',method:'ynx_signPQNativeTransfer',review:{account:'PUBLIC',to:'0x'+'34'.repeat(20),amount:'3',expiresAt:new Date(Date.now()+60000).toISOString()}};
test('PUBLIC transfer review for a different recipient is rejected before queue',async()=>{
 const f=setup(),pending=f.startTransfer(),wrong={...transferRequest,review:{...transferRequest.review,to:'0x'+'56'.repeat(20)}};
 f.event(wrong);f.complete({ok:true,value:{requestId:wrong.id,submitted:false}});await pending;
 assert.equal(f.queue.count,0);assert.deepEqual(f.rejected,[[wrong.id,'reject']]);
 assert.match(f.nodes.get('#transfer-result').textContent,/Review unavailable/);
});
test('PUBLIC earlier same-draft review cannot enter the queue before the current response identifies its operation',async()=>{
 const f=setup(),pending=f.startTransfer(),old={...transferRequest,id:'PUBLIC-old'};
 f.event(old);assert.equal(f.queue.count,0);f.event(transferRequest);assert.equal(f.queue.count,0);
 f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.queue.count,1);assert.equal(f.queue.current.review.id,transferRequest.id);assert.deepEqual(f.rejected,[[old.id,'reject']]);
});
test('PUBLIC duplicate early review ID is rejected instead of displaying either payload',async()=>{
 const f=setup(),pending=f.startTransfer(),changed={...transferRequest,review:{...transferRequest.review,to:'0x'+'56'.repeat(20)}};
 f.event(transferRequest);f.event(changed);f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.queue.count,0);assert.deepEqual(f.rejected,[[transferRequest.id,'reject']]);assert.match(f.nodes.get('#transfer-result').textContent,/Review unavailable/);
});
test('PUBLIC early review is rejected if its preparation response fails',async()=>{
 const f=setup(),pending=f.startTransfer();f.event(transferRequest);f.complete({ok:false});await pending;await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.queue.count,0);assert.deepEqual(f.rejected,[[transferRequest.id,'reject']]);
});
test('PUBLIC full approval queue rejects the original local transfer instead of claiming a review is available',async()=>{
 const f=setup();for(let i=0;i<64;i++)assert.equal(f.queue.enqueue('provider',{id:'PUBLIC-fill-'+i,expiresAt:new Date(Date.now()+60000).toISOString()}),true);
 const pending=f.startTransfer();f.event(transferRequest);f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;
 assert.equal(f.queue.count,64);assert.deepEqual(f.rejected,[[transferRequest.id,'reject']]);assert.match(f.nodes.get('#transfer-result').textContent,/Review unavailable/);
});
test('PUBLIC queue refusal waits until the original preparation lease has settled before rejection',async()=>{
 let active=false;const f=setup({onReject:()=>assert.equal(active,false,'rejection must not race the preparation lease')});
 const prepare=f.api.preparePQTransfer;f.api.preparePQTransfer=async input=>{active=true;try{return await prepare(input);}finally{active=false;}};
 for(let i=0;i<64;i++)f.queue.enqueue('provider',{id:'PUBLIC-fill-'+i,expiresAt:new Date(Date.now()+60000).toISOString()});
 const pending=f.startTransfer();f.event(transferRequest);assert.deepEqual(f.rejected,[]);
 f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(f.rejected,[[transferRequest.id,'reject']]);
});
test('PUBLIC duplicate queue refusals schedule only one rejection for the original ID',async()=>{
 const f=setup();for(let i=0;i<64;i++)f.queue.enqueue('provider',{id:'PUBLIC-fill-'+i,expiresAt:new Date(Date.now()+60000).toISOString()});
 const pending=f.startTransfer();f.event(transferRequest);f.event(transferRequest);f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(f.rejected,[[transferRequest.id,'reject']]);
});
test('PUBLIC mismatched recipient waits for the preparation lease before rejection',async()=>{
 let active=false;const f=setup({onReject:()=>assert.equal(active,false)}),prepare=f.api.preparePQTransfer;
 f.api.preparePQTransfer=async input=>{active=true;try{return await prepare(input);}finally{active=false;}};
 const pending=f.startTransfer(),wrong={...transferRequest,review:{...transferRequest.review,to:'0x'+'56'.repeat(20)}};f.event(wrong);assert.deepEqual(f.rejected,[]);
 f.complete({ok:true,value:{requestId:wrong.id,submitted:false}});await pending;await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(f.rejected,[[wrong.id,'reject']]);
});
test('PUBLIC full queue after the IPC response retires the same local review',async()=>{
 const f=setup();for(let i=0;i<64;i++)assert.equal(f.queue.enqueue('provider',{id:'PUBLIC-fill-'+i,expiresAt:new Date(Date.now()+60000).toISOString()}),true);
 const pending=f.startTransfer();f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;f.event(transferRequest);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.queue.count,64);assert.deepEqual(f.rejected,[[transferRequest.id,'reject']]);assert.match(f.nodes.get('#transfer-result').textContent,/Review unavailable/);
});
test('PUBLIC wrong recipient arriving after the IPC response retires the matching review',async()=>{
 const f=setup(),pending=f.startTransfer();f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;
 const wrong={...transferRequest,review:{...transferRequest.review,to:'0x'+'56'.repeat(20)}};f.event(wrong);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.queue.count,0);assert.deepEqual(f.rejected,[[wrong.id,'reject']]);assert.match(f.nodes.get('#transfer-result').textContent,/Review unavailable/);
});
test('PUBLIC YNX recipient uses the original local codec and accepts only its canonical target',async()=>{
 const f=setup(),address=ynxAddressFromEVM(transferRequest.review.to);f.nodes.get('#transfer-to').value=address;
 f.api.paymentRecipient=async input=>({ok:true,value:parsePaymentRecipient(input)});
 const pending=f.startTransfer();await new Promise(resolve=>setImmediate(resolve));f.event(transferRequest);f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;
 assert.equal(f.queue.count,1);assert.deepEqual(f.rejected,[]);
});
test('PUBLIC receiving link fills only the recipient before an explicit amount and PQ review',async()=>{
 const f=setup(),target=transferRequest.review.to,address=ynxAddressFromEVM(target),calls=[];
 const code=await createReceiveCode(address,async()=>({initialized:true,account:target,ynxAccount:address}));
 f.nodes.get('#transfer-amount').value='99';
 const recipient=createPaymentRecipientUI({getContext:()=>({open:true,account:'PUBLIC',locked:false,keyRevision:1}),parse:async input=>({ok:true,value:parsePaymentRecipient(input)}),decode:async()=>assert.fail('link must not invoke QR'),onStart:()=>f.advanceDraft(),apply:value=>{f.advanceDraft();f.nodes.get('#transfer-to').value=value;f.nodes.get('#transfer-amount').value='';},report:()=>{}});
 const prepare=f.api.preparePQTransfer;f.api.preparePQTransfer=input=>{calls.push(input);return prepare(input);};f.api.paymentRecipient=async input=>({ok:true,value:parsePaymentRecipient(input)});
 await recipient.text(code.uri);assert.equal(f.nodes.get('#transfer-to').value,address);assert.equal(f.nodes.get('#transfer-amount').value,'');assert.equal(calls.length,0);
 f.nodes.get('#transfer-amount').value='3';f.nodes.get('#transfer-amount').listeners.input();const pending=f.startTransfer();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,[{to:address,amount:'3'}]);f.event(transferRequest);f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;assert.equal(f.queue.count,1);
});
test('PUBLIC uppercase EVM recipient binds to its normalized target',async()=>{
 const f=setup(),target='0x'+'ab'.repeat(20);f.nodes.get('#transfer-to').value='0x'+'AB'.repeat(20);
 const pending=f.startTransfer(),review={...transferRequest,review:{...transferRequest.review,to:target}};f.event(review);f.complete({ok:true,value:{requestId:review.id,submitted:false}});await pending;
 assert.equal(f.queue.count,1);assert.deepEqual(f.rejected,[]);
});
test('PUBLIC unavailable YNX codec refuses preparation rather than guessing a recipient',async()=>{
 const f=setup();f.nodes.get('#transfer-to').value=ynxAddressFromEVM(transferRequest.review.to);let calls=0;f.api.preparePQTransfer=()=>{calls++;};
 await f.startTransfer();assert.equal(calls,0);assert.match(f.nodes.get('#transfer-result').textContent,/Review channel unavailable/);
});
test('PUBLIC changed draft during local YNX conversion never reaches transfer preparation',async()=>{
 const f=setup(),address=ynxAddressFromEVM(transferRequest.review.to);f.nodes.get('#transfer-to').value=address;
 let finish,calls=0;f.api.paymentRecipient=()=>new Promise(resolve=>finish=resolve);f.api.preparePQTransfer=()=>{calls++;return Promise.resolve({ok:true});};
 const pending=f.startTransfer();f.nodes.get('#transfer-to').value='0x'+'56'.repeat(20);f.nodes.get('#transfer-to').listeners.input();
 finish({ok:true,value:parsePaymentRecipient(address)});await pending;assert.equal(calls,0);
});
for(const change of ['close','edit','programmatic-recipient','programmatic-amount','account','lock'])test(`PUBLIC late transfer review after ${change} is rejected before queue`,async()=>{
 const f=setup(),pending=f.startTransfer();if(change==='close')f.nodes.get('#send-sheet').listeners.close();if(change==='edit')f.nodes.get('#transfer-amount').listeners.input();if(change==='programmatic-recipient')f.nodes.get('#transfer-to').value='new-recipient';if(change==='programmatic-amount')f.nodes.get('#transfer-amount').value='4';if(change==='account')f.state.account='OTHER';if(change==='lock')f.state.locked=true;
 f.event(transferRequest);f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;
 assert.equal(f.queue.count,0);assert.deepEqual(f.rejected,[['PUBLIC-transfer','reject']]);
});
test('PUBLIC transfer review cannot return after a programmatic draft changes away and back',async()=>{
 const f=setup(),pending=f.startTransfer();f.nodes.get('#transfer-to').value='temporary';f.advanceDraft();f.nodes.get('#transfer-to').value='0x'+'34'.repeat(20);f.advanceDraft();
 f.event(transferRequest);f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;
 assert.equal(f.queue.count,0);assert.deepEqual(f.rejected,[['PUBLIC-transfer','reject']]);
});
test('PUBLIC live transfer review still enters its normal approval queue',async()=>{
 const f=setup(),pending=f.startTransfer();f.event(transferRequest);f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;
 assert.equal(f.queue.count,1);assert.equal(f.queue.current.review.id,transferRequest.id);assert.deepEqual(f.rejected,[]);
});
test('PUBLIC transfer review delivered after its own IPC result remains available',async()=>{
 const f=setup(),pending=f.startTransfer();f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;
 assert.equal(f.queue.count,0);assert.match(f.nodes.get('#transfer-result').textContent,/Waiting for the original approval window/);f.event(transferRequest);
 assert.equal(f.queue.count,1);assert.equal(f.queue.current.review.id,transferRequest.id);assert.deepEqual(f.rejected,[]);
 assert.match(f.nodes.get('#transfer-result').textContent,/Approval request queued/);
});
test('PUBLIC a different or closed post-response transfer review is rejected',async()=>{
 for(const changed of ['id','close']){const f=setup(),pending=f.startTransfer();f.complete({ok:true,value:{requestId:transferRequest.id,submitted:false}});await pending;
  if(changed==='close')f.nodes.get('#send-sheet').listeners.close();const request=changed==='id'?{...transferRequest,id:'PUBLIC-other'}:transferRequest;f.event(request);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.queue.count,0);assert.deepEqual(f.rejected,[[request.id,'reject']]);}
});
test('PUBLIC live preview and unrelated approval retain normal queue routing',async()=>{
 const f=setup(),pending=f.start();f.event(request);f.event({id:'other',method:'other'});f.complete({ok:true,value:{readOnly:true}});await pending;
 assert.equal(f.queue.count,2);assert.equal(f.queue.current.review.id,'PUBLIC-id');assert.deepEqual(f.rejected,[]);
});
