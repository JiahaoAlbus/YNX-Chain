import test from 'node:test';import assert from 'node:assert/strict';
import {mountNativePayProductUI,nativePayUIDisplay,nativePayUIRequest,NATIVE_PAY_UI_ACTIONS,selectNativePayArchiveReceiptRead} from '../src/native-pay-product-ui.mjs';
import {createNativePayMainEntry} from '../src/native-pay-client/main-entry.mjs';
import {createWalletNativePayProduct,installWalletNativePayProductIPC} from '../src/wallet-native-pay-product.mjs';
const account='0x'+'1'.repeat(40),hash='0x'+'2'.repeat(64),ok=value=>({ok:true,value}),result=(extra={})=>ok({version:'ynx.pay.main-result/v1',ok:true,phase:'read',canRetry:false,...extra});
class Node{constructor(tag){this.tagName=tag;this.children=[];this.events={};this.textContent='';this.disabled=false;this.value='';}append(...n){this.children.push(...n);}replaceChildren(...n){this.children=n;}setAttribute(){}addEventListener(k,f){this.events[k]=f;}showModal(){this.open=true;}close(){this.open=false;}async fire(k){return this.events[k]?.({preventDefault(){}});}}
const all=(root,p)=>[...(p(root)?[root]:[]),...root.children.flatMap(c=>all(c,p))],text=n=>n.textContent+' '+n.children.map(text).join(' ');
const node=(f,tag)=>all(f.ui.element,n=>n.tagName===tag)[0];
function fixture(overrides={}){let ctx={account,keyRevision:1,locked:false,focused:true},calls=[];const api={nativePayStatus:async()=>ok({normalMainEntry:true,canRequest:true,available:false,sourceSupplied:false,paymentAuthorized:false}),nativePayInvoke:async input=>{calls.push(input);return result();},nativePayCancel:async()=>ok({cancelled:true,originalRetained:true}),...overrides};const doc={body:new Node('body'),createElement:t=>new Node(t),addEventListener(){},visibilityState:'visible'},win=new Node('window');let reviews=0;const ui=mountNativePayProductUI({document:doc,window:win,api,getContext:()=>ctx,reviewPending:()=>reviews++});return {ui,api,calls,win,set:c=>ctx={...ctx,...c},reviews:()=>reviews};}
async function send(f,action='invoice',values={merchant:account,invoiceId:'PUBLIC'}){node(f,'select').value=action;await node(f,'select').fire('change');for(const n of all(f.ui.element,n=>n.tagName==='input'))n.value=values[n.id.slice('native-pay-'.length)]??'';await node(f,'form').fire('submit');await new Promise(r=>setImmediate(r));}
test('exact Main action shapes require original inputs and never accept broadcast or inferred hashes',()=>{for(const [action,fields]of Object.entries(NATIVE_PAY_UI_ACTIONS)){const values=Object.fromEntries(fields.map(k=>[k,k==='merchant'?account:['nativeHash','originalHash'].includes(k)?hash:k==='kind'?'invoice_settle':k==='amountAtoms'?'1':k==='intentId'?'npi_'+'a'.repeat(48):k==='productId'?'shop.order':'PUBLIC']));assert.deepEqual(Object.keys(nativePayUIRequest(action,values)),['action',...fields]);}for(const action of ['broadcast-review','approve','sign','submit'])assert.throws(()=>nativePayUIRequest(action,{}));assert.throws(()=>nativePayUIRequest('refund-review',{merchant:account,invoiceId:'PUBLIC',refundId:'PUBLIC',amountAtoms:'1.5'}));assert.throws(()=>nativePayUIRequest('recover',{merchant:account,invoiceId:'PUBLIC',nativeHash:''}));});
test('canRequest permits per-request acquisition despite available/sourceSupplied false; invokes exact original input',async()=>{const f=fixture();await f.ui.open();await send(f);assert.deepEqual(f.calls,[{action:'invoice',merchant:account,invoiceId:'PUBLIC'}]);assert.match(text(f.ui.element),/not payment or consensus finality/);});
test('missing optional preload and false canRequest do not invoke or report permanent Source absence as success',async()=>{for(const overrides of [{nativePayInvoke:undefined},{nativePayStatus:async()=>ok({normalMainEntry:true,canRequest:false,paymentAuthorized:false})}]){const f=fixture(overrides);await f.ui.open();await send(f);assert.equal(f.calls.length,0);}});
test('flat inner ok false and outer failure are never Pay success; recovery only accepts same safe readonly actions',async()=>{const v=nativePayUIDisplay(result({ok:false,outcome:'UNKNOWN',code:'PUBLIC_FAILURE',reference:{merchant:account,invoiceId:'PUBLIC'},recoveryActions:[{action:'invoice',merchant:account,invoiceId:'PUBLIC'},{action:'pay-review',merchant:account,invoiceId:'PUBLIC'},{action:'invoice',merchant:account,invoiceId:'PUBLIC',extra:'bad'}]}));assert.equal(v.failed,true);assert.equal(v.recoveries.length,1);assert.throws(()=>nativePayUIDisplay({ok:false,error:{message:'fail'}}));const f=fixture({nativePayInvoke:async()=>result({ok:false,outcome:'UNKNOWN'})});await f.ui.open();await send(f);assert.match(text(f.ui.element),/outcome UNKNOWN/);assert(node(f,'select').disabled);});
test('returned review opens only existing Main queue on explicit button; no approve/sign/broadcast is called',async()=>{const f=fixture({nativePayInvoke:async()=>result({approvalRequired:true,walletRequest:{id:'PUBLIC',method:'ynx_signPQNativeAction'},privateKey:'never display'})});await f.ui.open();await send(f,'pay-review');assert.equal(f.reviews(),0);assert(!text(f.ui.element).includes('never display'));const button=all(f.ui.element,n=>n.tagName==='button'&&n.textContent.startsWith('Open original'))[0];await button.fire('click');assert.equal(f.reviews(),1);assert(node(f,'select').disabled);});
test('lock/revision invalidation retires late invocation before it can publish or prompt approval',async()=>{let finish;const f=fixture({nativePayInvoke:()=>new Promise(r=>finish=r)});await f.ui.open();await send(f);f.set({keyRevision:2,locked:true});const cancelled=f.ui.invalidate();finish(result({bill:{status:'PAID_MUST_NOT_DISPLAY'},approvalRequired:true,walletRequest:{id:'PUBLIC'}}));await cancelled;await new Promise(r=>setImmediate(r));assert(!text(f.ui.element).includes('PAID_MUST_NOT_DISPLAY'));assert.equal(f.reviews(),0);});
test('blur and close invoke cancel; failure remains visible and prevents closing or a new request',async()=>{let cancels=0;const f=fixture({nativePayCancel:async()=>{cancels++;return {ok:false};}});await f.ui.open();await send(f);await f.win.fire('blur');await new Promise(r=>setImmediate(r));assert.equal(cancels,1);assert.match(text(f.ui.element),/Cancellation failed or is unconfirmed/);assert.equal(await f.ui.close(),undefined);assert.equal(f.ui.element.open,true);await send(f);assert.equal(f.calls.length,1);});
test('Main request handler through actual entry fixed invokeResult returns flat query without public control becoming Source',async()=>{
 const handlers=new Map(),context={account,revision:1,locked:false,focused:true,changing:false};let reads=0;const unused=()=>{throw Error('CONTROLLED_READ_MUST_NOT_APPROVE');};const main={pendingRequests:()=>[],requestPQTypedAction:unused,reject:unused,transactionSender:{submissions:{intentStore:{readPQOriginals:unused,unresolvedPreparation:unused}}}},entry=createNativePayMainEntry({getMain:()=>main,getContext:()=>context});
 // PUBLIC controlled actor only: exercises orchestration, not Native/Root admission.
 entry.compose({current(){},pay:{merchantTermsReview:unused,readInvoiceIntent:unused,async readInvoice(merchant,invoiceId){reads++;return {merchant,invoiceId,status:'unpaid'};}}});const guard={account,assert(){}};const service=createWalletNativePayProduct({entry:{status:entry.status,cancel:entry.cancel,invoke:entry.invokeResult},getMain:()=>main,getGuard:()=>guard,publishReview(){assert.fail('read must not publish review');}});
 installWalletNativePayProductIPC({handleWalletIPC:(name,fn)=>handlers.set(name,fn),safeIPC:async fn=>ok(await fn()),sensitiveIPC:async fn=>ok(await fn()),service});const f=fixture({nativePayInvoke:input=>handlers.get('wallet:native-pay-invoke')({},input)});await f.ui.open();await send(f);assert.equal(reads,1);assert.match(text(f.ui.element),/unpaid/);assert.equal(f.reviews(),0);
});
test('UNKNOWN recovery performs only the returned exact query on a new explicit click, and cannot enable another mutation',async()=>{const requests=[],recovery={action:'invoice',merchant:account,invoiceId:'ORIGINAL'};let i=0;const f=fixture({nativePayInvoke:async input=>{requests.push(input);return ++i===1?result({ok:false,outcome:'UNKNOWN',recoveryActions:[recovery]}):result({queryOnly:true});}});await f.ui.open();await send(f);assert.equal(requests.length,1);const button=all(f.ui.element,n=>n.tagName==='button'&&n.textContent==='Read invoice / 读取账单').find(n=>n.type==='button');assert(button);await button.fire('click');await new Promise(r=>setImmediate(r));assert.deepEqual(requests[1],recovery);assert(node(f,'select').disabled);assert.equal(requests.length,2);});
test('closing and reopening preserves UNKNOWN and the original explicit recovery within this renderer',async()=>{
 const requests=[],recovery={action:'invoice',merchant:account,invoiceId:'ORIGINAL'};
 const f=fixture({nativePayInvoke:async input=>{requests.push(input);return requests.length===1?result({ok:false,outcome:'UNKNOWN',recoveryActions:[recovery]}):result({queryOnly:true});}});
 await f.ui.open();await send(f);await f.ui.close();await f.ui.open();
 assert(node(f,'select').disabled);await send(f,'pay-review');assert.equal(requests.length,1);
 const button=all(f.ui.element,n=>n.tagName==='button'&&n.textContent==='Read invoice / 读取账单').find(n=>n.type==='button');assert(button);
 await button.fire('click');await new Promise(r=>setImmediate(r));assert.deepEqual(requests[1],recovery);assert(node(f,'select').disabled);
});
test('reopened UNKNOWN remains bound to its account without blocking a different account',async()=>{
 const recovery={action:'invoice',merchant:account,invoiceId:'ORIGINAL'};
 const f=fixture({nativePayInvoke:async()=>result({ok:false,outcome:'UNKNOWN',recoveryActions:[recovery]})});
 await f.ui.open();await send(f);await f.ui.close();f.set({account:'0x'+'3'.repeat(40),keyRevision:2});await f.ui.open();
 assert(!node(f,'select').disabled);assert(!text(f.ui.element).includes('ORIGINAL'));
 assert(!all(f.ui.element,n=>n.tagName==='button'&&n.type==='button'&&n.textContent==='Read invoice / 读取账单').length);
 await f.ui.close();f.set({account,keyRevision:3});await f.ui.open();assert(node(f,'select').disabled);
 assert(all(f.ui.element,n=>n.tagName==='button'&&n.type==='button'&&n.textContent==='Read invoice / 读取账单').length===1);
});
test('closing while an invocation is pending retains UNKNOWN even after a late success',async()=>{
 let finish,calls=0;const f=fixture({nativePayInvoke:()=>{calls++;return new Promise(resolve=>finish=resolve);}});
 await f.ui.open();await send(f);await f.ui.close();finish(result({queryOnly:true}));await new Promise(resolve=>setImmediate(resolve));await f.ui.open();
 assert(node(f,'select').disabled);await send(f,'pay-review');assert.equal(calls,1);assert.match(text(f.ui.element),/remains UNKNOWN/);
});
test('late old-account completion cannot clear the new account flight or its UNKNOWN',async()=>{
 const pending=[];const f=fixture({nativePayInvoke:()=>new Promise(resolve=>pending.push(resolve))});
 await f.ui.open();await send(f);await f.ui.close();const other='0x'+'3'.repeat(40);f.set({account:other,keyRevision:2});await f.ui.open();await send(f);
 pending[0](result({queryOnly:true}));await new Promise(resolve=>setImmediate(resolve));await f.ui.close();pending[1](result({queryOnly:true}));await new Promise(resolve=>setImmediate(resolve));await f.ui.open();
 assert(node(f,'select').disabled);assert.match(text(f.ui.element),/remains UNKNOWN/);await f.ui.close();f.set({account,keyRevision:3});await f.ui.open();assert(node(f,'select').disabled);
});
test('archive and operations display uses allowlists, exact quantities and distinct native/ABCI hashes',()=>{const abc='0x'+'a'.repeat(64),v=nativePayUIDisplay(result({archiveReceipt:{nativeHash:hash,abciHash:abc,principalAtoms:'18446744073709551615',executionHeight:'9007199254740993',privateKey:'SECRET'},operations:[{nativeHash:hash,abciHash:abc,status:'unknown',Member:'SECRET'}],walletRequest:{id:'PUBLIC',method:'ynx_signPQNativeAction',review:{secret:'SECRET'}}}));assert(v.facts.some(([k,x])=>k==='archiveReceipt.principalAtoms'&&x==='18446744073709551615'));assert(v.facts.some(([k,x])=>k==='archiveReceipt.abciHash'&&x===abc));assert(v.facts.some(([k,x])=>k==='walletRequest.id'&&x==='PUBLIC'));assert(!JSON.stringify(v).includes('SECRET'));assert.throws(()=>nativePayUIDisplay(result({bill:{principalAtoms:1.2}})));});
test('returned active reconcile/events/broadcast actions cannot become UNKNOWN recovery buttons',()=>{const v=nativePayUIDisplay(result({ok:false,recoveryActions:[{action:'recover-intent',intentId:'npi_'+'a'.repeat(48)},{action:'events',merchant:account,invoiceId:'PUBLIC'},{action:'broadcast-review',kind:'pay',merchant:account,invoiceId:'PUBLIC',intentId:'',originalHash:hash}]}));assert.equal(v.recoveries.length,0);});
test('exact original quantity constraints reject uint64 overflow and malformed selectors before Main',()=>{assert.throws(()=>nativePayUIRequest('refund-review',{merchant:account,invoiceId:'PUBLIC',refundId:'PUBLIC',amountAtoms:'18446744073709551616'}));assert.throws(()=>nativePayUIRequest('intent',{intentId:'PUBLIC'}));assert.throws(()=>nativePayUIRequest('create-intent',{productId:'invented.product',sourceOrder:'PUBLIC'}));});
test('late readiness cannot re-enable a locked or superseded sheet; no resource is claimed before invoke',async()=>{let finish,cancels=0;const f=fixture({nativePayStatus:()=>new Promise(r=>finish=r),nativePayCancel:async()=>{cancels++;return ok({cancelled:true,originalRetained:true});}});const opening=f.ui.open();f.set({locked:true,keyRevision:2});await f.ui.invalidate();finish(ok({normalMainEntry:true,canRequest:true,paymentAuthorized:false}));await opening;await send(f);assert.equal(f.calls.length,0);assert.equal(cancels,0);});
test('actual issued request cancellation is single-flight and a native cancellation failure never becomes clean',async()=>{let finish,cancels=0;const f=fixture({nativePayCancel:()=>{cancels++;return new Promise(r=>finish=r);}});await f.ui.open();await send(f);const a=f.ui.invalidate(),b=f.ui.invalidate();assert.equal(cancels,1);finish({ok:false});assert.equal(await a,false);assert.equal(await b,false);assert.match(text(f.ui.element),/Cancellation failed/);});
test('outer IPC errors expose only a bounded original code, never cause or untrusted error message',async()=>{const f=fixture({nativePayInvoke:async()=>({ok:false,error:{code:'NATIVE_PAY_PRODUCT_ORIGINAL_UNAVAILABLE',message:'SECRET',cause:{privateKey:'SECRET'}}})});await f.ui.open();await send(f);assert.match(text(f.ui.element),/NATIVE_PAY_PRODUCT_ORIGINAL_UNAVAILABLE/);assert(!text(f.ui.element).includes('SECRET'));});
test('an unavailable old preload can close an untouched sheet without inventing cleanup or trapping the user',async()=>{const f=fixture({nativePayCancel:undefined,nativePayInvoke:undefined});await f.ui.open();assert.equal(f.ui.element.open,true);await f.ui.close();assert.equal(f.ui.element.open,false);assert.equal(f.calls.length,0);});
test('outer failure after an earlier query cannot borrow stale reference or recovery buttons',async()=>{let i=0;const f=fixture({nativePayInvoke:async()=>++i===1?result({reference:{merchant:account,invoiceId:'OLD'},recoveryActions:[{action:'invoice',merchant:account,invoiceId:'OLD'}]}):({ok:false})});await f.ui.open();await send(f);assert(text(f.ui.element).includes('OLD'));await send(f);assert(!text(f.ui.element).includes('OLD'));assert.equal(all(f.ui.element,n=>n.tagName==='button'&&n.type==='button'&&n.textContent==='Read invoice / 读取账单').length,0);});
test('initial empty or locked Pay sheet explains refusal without granting invocation',async()=>{
 for(const ctx of [{account:null,locked:true},{locked:true},{focused:false}]){
  const f=fixture();f.set(ctx);await f.ui.open();
  assert.match(text(f.ui.element),ctx.account===null?/Create or import an account/:/Unlock and focus Wallet/);
  assert.equal(all(f.ui.element,n=>n.tagName==='button'&&n.type==='submit')[0].disabled,true);
  await send(f);assert.equal(f.calls.length,0);
 }
});
test('readiness failure is visible in an initially locked sheet and cannot borrow earlier closing text',async()=>{
 const f=fixture({nativePayStatus:async()=>{throw Error('PRIVATE_FAILURE');}});f.set({locked:true});
 await f.ui.open();assert.match(text(f.ui.element),/Pay readiness unconfirmed/);assert(!text(f.ui.element).includes('PRIVATE_FAILURE'));
 await f.ui.close();await f.ui.open();assert.match(text(f.ui.element),/Pay readiness unconfirmed/);assert(!text(f.ui.element).includes('Closing original'));
});
test('late readonly readiness cannot enable a changed account, revision, lock or focus',async()=>{
 for(const change of [{account:'0x'+'2'.repeat(40)},{keyRevision:2},{locked:false},{focused:false}]){
  let finish;const f=fixture({nativePayStatus:()=>new Promise(r=>finish=r)});f.set({locked:true});const opening=f.ui.open();
  f.set(change);finish(ok({normalMainEntry:true,canRequest:true,paymentAuthorized:false}));await opening;
  assert.equal(all(f.ui.element,n=>n.tagName==='button'&&n.type==='submit')[0].disabled,true);
  assert(!text(f.ui.element).includes('Enter the original identifiers'));await send(f);assert.equal(f.calls.length,0);
 }
});

test('all seven original order actions use exact product/order selectors without constructing merchant or invoice ids',async()=>{const values={productId:'shop.order',sourceOrder:'PUBLIC-order',refundId:'PUBLIC-refund',amountAtoms:'9007199254740993',nativeHash:hash,originalHash:hash,kind:'invoice_refund'};for(const action of ['order-invoice','order-terms-review','order-pay-review','order-refund-review','order-receipt','order-reconcile','order-broadcast-review']){const f=fixture();await f.ui.open();await send(f,action,values);assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0],nativePayUIRequest(action,values));assert(!('merchant' in f.calls[0]));assert(!('invoiceId' in f.calls[0]));assert.equal(f.reviews(),0);}});
test('order UNKNOWN recovery includes only original readonly queries and never broadcast or review',()=>{const reference={productId:'shop.order',sourceOrder:'PUBLIC-order'},view=nativePayUIDisplay(result({ok:false,recoveryActions:[{action:'order-invoice',...reference},{action:'order-receipt',...reference,nativeHash:hash},{action:'order-reconcile',...reference},{action:'order-pay-review',...reference},{action:'order-broadcast-review',...reference,kind:'invoice_settle',originalHash:hash}]}));assert.deepEqual(view.recoveries.map(r=>r.action),['order-invoice','order-receipt','order-reconcile']);});
test('order broadcast review rejects invented kinds and missing original transport hash before Main',()=>{const r={productId:'shop.order',sourceOrder:'PUBLIC-order',kind:'invoice_settle',originalHash:hash};for(const patch of [{kind:'payment'},{originalHash:''},{originalHash:'0x12'}])assert.throws(()=>nativePayUIRequest('order-broadcast-review',{...r,...patch}));});
test('explicit original-operation reconciliation form emits exact retained hash only after user submit and displays safe original result',async()=>{
 const f=fixture({nativePayInvoke:async input=>{f.calls.push(input);return result({queryOnly:true,reconciledOriginal:{nativeHash:hash,abciHash:'0x'+'3'.repeat(64),kind:'invoice_refund',status:'confirmed_failed',owner:account,memberOriginal:'SECRET'}});}});await f.ui.open();assert.equal(f.calls.length,0);node(f,'select').value='order-reconcile-operation';await node(f,'select').fire('change');assert.match(text(f.ui.element),/does not create or resend/);assert.equal(f.calls.length,0);await send(f,'order-reconcile-operation',{productId:'shop.order',sourceOrder:'PUBLIC-order',nativeHash:hash});assert.deepEqual(f.calls,[{action:'order-reconcile-operation',productId:'shop.order',sourceOrder:'PUBLIC-order',nativeHash:hash}]);assert.match(text(f.ui.element),/reconciledOriginal.status/);assert.match(text(f.ui.element),/confirmed_failed/);assert(!text(f.ui.element).includes('SECRET'));assert.equal(f.reviews(),0);
});
test('original-operation reconciliation rejects missing/malformed hash and UNKNOWN never automatically reconciles again',async()=>{
 for(const nativeHash of ['', '0x123','new hash',123])assert.throws(()=>nativePayUIRequest('order-reconcile-operation',{productId:'shop.order',sourceOrder:'PUBLIC-order',nativeHash}));
 const f=fixture({nativePayInvoke:async input=>{f.calls.push(input);return result({ok:false,outcome:'UNKNOWN',recoveryActions:[{action:'order-reconcile-operation',productId:'shop.order',sourceOrder:'PUBLIC-order',nativeHash:hash},{action:'order-receipt',productId:'shop.order',sourceOrder:'PUBLIC-order',nativeHash:hash}]});}});await f.ui.open();await send(f,'order-reconcile-operation',{productId:'shop.order',sourceOrder:'PUBLIC-order',nativeHash:hash});assert.equal(f.calls.length,1);assert(node(f,'select').disabled);assert.match(text(f.ui.element),/outcome UNKNOWN/);const actions=all(f.ui.element,n=>n.tagName==='button'&&n.type==='button');assert(!actions.some(n=>n.textContent==='Reconcile retained original operation / 核对已保留的原操作'));assert(actions.some(n=>n.textContent==='Read original order receipt / 读取原订单回执'));await send(f,'order-reconcile-operation',{productId:'shop.order',sourceOrder:'PUBLIC-order',nativeHash:hash});assert.equal(f.calls.length,1);
});
test('new explicit UI action reaches actual normal Main action parser, but missing Source stays unconfirmed failure',async()=>{
 const {createNativePayMainEntry}=await import('../src/native-pay-client/main-entry.mjs'),entry=createNativePayMainEntry({getMain:()=>{assert.fail('missing Source');},getContext:()=>{assert.fail('missing Source');}});const f=fixture({nativePayInvoke:async input=>{f.calls.push(input);return ok(await entry.invokeResult(input));}});await f.ui.open();await send(f,'order-reconcile-operation',{productId:'shop.order',sourceOrder:'PUBLIC-order',nativeHash:hash});assert.equal(f.calls.length,1);assert.match(text(f.ui.element),/NATIVE_PAY_MAIN_SOURCE_UNAVAILABLE/);assert.match(text(f.ui.element),/UNKNOWN/);assert.equal(f.reviews(),0);
});
test('successful reconciliation envelope retaining UNKNOWN is labelled unknown and late result cannot overwrite retired UI',async()=>{
 const f=fixture({nativePayInvoke:async()=>result({outcomeUnknown:true,reconciledOriginal:{nativeHash:hash,status:'unknown'}})});await f.ui.open();await send(f,'order-reconcile-operation',{productId:'shop.order',sourceOrder:'PUBLIC-order',nativeHash:hash});assert.match(text(f.ui.element),/outcome UNKNOWN/);assert(node(f,'select').disabled);
 let finish;const late=fixture({nativePayInvoke:()=>new Promise(r=>finish=r)});await late.ui.open();const work=send(late,'order-reconcile-operation',{productId:'shop.order',sourceOrder:'PUBLIC-order',nativeHash:hash});await new Promise(r=>setImmediate(r));late.set({locked:true,keyRevision:2});await late.ui.invalidate();const before=text(late.ui.element);finish(result({reconciledOriginal:{status:'MUST_NOT_PUBLISH'}}));await work;assert.equal(text(late.ui.element),before);assert(!text(late.ui.element).includes('MUST_NOT_PUBLISH'));
});
test('pending terms recovery rejects foreign product/order lookup instead of retargeting the original',()=>{
 const reference={productId:'shop.order',sourceOrder:'PUBLIC-order'},same={action:'lookup-intent',...reference},foreign=[{...same,sourceOrder:'FOREIGN-order'},{...same,productId:'cloud.ide-usage'}];const view=nativePayUIDisplay(result({reference,outcomeUnknown:true,recoveryActions:[...foreign,same]}));assert.deepEqual(view.recoveries,[same]);assert.equal(nativePayUIDisplay(result({outcomeUnknown:true,recoveryActions:[same]})).recoveries.length,0);
});
// PUBLIC product/Pay rows only: real Main/P06 parsing and projection execute,
// but these ordinary JS resources are never a qualified Native Source.
function pendingTermsConsumer({phase='unknown',pauseRead=null}={}){
 const abciHash='0x'+'3'.repeat(64),intentId='npi_'+'4'.repeat(48),termsDigest='5'.repeat(64),ref={productId:'shop.order',sourceOrder:'PUBLIC-order'},calls=[],forbidden=()=>{assert.fail('pending terms UI must not review, sign, reconcile, archive or send');};
 const original={...ref,storeId:'PUBLIC-store',merchant:account,recipient:account,genesis:'6'.repeat(64),nativeChainId:'6423',assetId:'YNXT',unitVersion:'1',amountAtoms:'100',domainData:{PUBLIC:'controlled original product DATA'}};
 const terms={invoiceId:'public-invoice',sessionId:'public-session',recipient:account,payer:'',assetId:'YNXT',unitVersion:'1',feeRule:'native-transfer-fee-one/v1',keyEpoch:'1',revision:'1',amountAtoms:'100',maxFeeAtoms:'1',expiresAtHeight:'100'};
 const submitted=phase==='unknown',bill=()=>({genesis:original.genesis,nativeChainId:'6423',merchant:account,invoiceId:terms.invoiceId,sessionId:terms.sessionId,sourceOrder:ref.sourceOrder,assetId:'YNXT',unitVersion:'1',principalAtoms:'100',paidAtoms:'0',refundedAtoms:'0',netPaidAtoms:'0',feeRule:terms.feeRule,maxFeeAtoms:'1',expiresAtHeight:'100',termsNativeHash:hash,termsHash:termsDigest,status:'awaiting_terms_finality',refundStatus:'none',operations:{[hash]:{merchant:account,invoiceId:terms.invoiceId,nativeHash:hash,abciHash,kind:'invoice_terms',owner:account,status:'unknown',Member:'SECRET_NOT_PROJECTED'}}});
 const view=()=>({intentId,originalOperation:intentId,request:structuredClone(original),merchant:account,state:'PREPARED',phase,signingMessageHash:termsDigest,termsNativeHash:submitted?hash:'',termsAbciHash:submitted?abciHash:'',terms:{...terms},invoice:submitted?bill():undefined});
 const entry=createNativePayMainEntry({getMain:()=>null,getContext:()=>({account,revision:1,focused:true,locked:false})});
 entry.compose({current(){},readOriginalInvoiceIntent(selected,current){current();assert.deepEqual(selected,ref);calls.push('product');return structuredClone(original);},pay:{lookupInvoiceIntent(request,current){current();assert.equal(request.sourceOrder,ref.sourceOrder);calls.push('lookup');return view();},async readInvoice(merchant,id,current){current();assert.equal(merchant,account);assert.equal(id,terms.invoiceId);calls.push('bill');if(pauseRead)await pauseRead;return bill();},reconcileOperation:forbidden,reviewSettlement:forbidden,reviewRefund:forbidden},readOriginalArchiveReceipt:forbidden});
 const product=createWalletNativePayProduct({entry:{status:()=>({normalMainEntry:true,canRequest:true,paymentAuthorized:false}),invoke:r=>entry.invokeResult(r),cancel:()=>entry.cancel()},getMain:()=>({pendingRequests:()=>[]}),getGuard:()=>({account,assert(){}}),publishReview:forbidden});
 return{ref,hash,abciHash,calls,product,api:{nativePayStatus:async()=>ok(product.status()),nativePayInvoke:async r=>ok(await product.invoke(r)),nativePayCancel:async()=>{product.cancel();return ok({cancelled:true,originalRetained:true});}}};
}
test('pending terms normal Main caller exposes original pending hash and UNKNOWN; recovery lookup runs only after explicit same-order click',async()=>{
 const main=pendingTermsConsumer(),f=fixture(main.api);await f.ui.open();await send(f,'order-invoice',main.ref);assert.deepEqual(main.calls,['product','lookup','bill']);assert.match(text(f.ui.element),/pendingOriginals\[0\]/);assert(text(f.ui.element).includes(main.hash));assert(text(f.ui.element).includes(main.abciHash));assert.match(text(f.ui.element),/invoice_terms/);assert.match(text(f.ui.element),/outcome UNKNOWN/);assert.match(text(f.ui.element),/bill.merchant/);assert(!text(f.ui.element).includes('SECRET_NOT_PROJECTED'));assert(node(f,'select').disabled);assert.equal(f.reviews(),0);
 const recover=all(f.ui.element,n=>n.tagName==='button'&&n.type==='button'&&n.textContent==='Find original order intent / 查找原订单意向');assert.equal(recover.length,1);await new Promise(r=>setImmediate(r));assert.equal(main.calls.length,3);await recover[0].fire('click');await new Promise(r=>setImmediate(r));assert.deepEqual(main.calls,['product','lookup','bill','product','lookup']);assert.match(text(f.ui.element),/outcome UNKNOWN/);assert(text(f.ui.element).includes(main.hash));assert(node(f,'select').disabled);assert.equal(f.reviews(),0);
});
test('pending terms signed_not_submitted preserves original phase and invents no pending operation hash or bill read',async()=>{
 const main=pendingTermsConsumer({phase:'signed_not_submitted'}),f=fixture(main.api);await f.ui.open();await send(f,'order-invoice',main.ref);assert.deepEqual(main.calls,['product','lookup']);assert.match(text(f.ui.element),/signed_not_submitted/);assert(!text(f.ui.element).includes(main.hash));assert(!text(f.ui.element).includes(main.abciHash));assert(!text(f.ui.element).includes('pendingOriginals['));assert.equal(f.reviews(),0);
});
test('pending terms late lock suppresses actual normal Main response and never auto-runs recovery',async()=>{
 let release;const gate=new Promise(r=>release=r),main=pendingTermsConsumer({pauseRead:gate}),f=fixture(main.api);await f.ui.open();await send(f,'order-invoice',main.ref);assert.deepEqual(main.calls,['product','lookup','bill']);f.set({locked:true,keyRevision:2});await f.ui.invalidate();const before=text(f.ui.element);release();await new Promise(r=>setImmediate(r));assert.equal(text(f.ui.element),before);assert(!text(f.ui.element).includes(main.hash));assert.equal(main.calls.length,3);assert.equal(f.reviews(),0);
});

// Public receipt DATA and a controlled private transport. No real Source,
// account or network. Exercise the normal Main, IPC and UI read path.
const receiptRef = {productId:'shop.order', sourceOrder:'order:public', merchant:account,
 invoiceId:'public-invoice', nativeHash:hash};
const archiveButton = f => all(f.ui.element,n=>n.tagName==='button'&&n.type==='button'&&n.textContent.startsWith('Recover original archive'))[0];
const tick = () => new Promise(resolve=>setImmediate(resolve));
test('lost archive IPC retains the exact refund GET and 100/30/70 requires an explicit original read',async()=>{
 const {createPrivateNativeProductPayClient}=await import('../src/native-pay-client/merchant-invoice-approval.mjs');
 const {productId,sourceOrder}=receiptRef, genesis='a'.repeat(64), nativeChainId='6423';
 const reads=[],expected='/v5/pay/products/shop.order/order%3Apublic/invoices/'+account+'/public-invoice/originals/'+hash+'/receipt';
 const receipt={...receiptRef,genesis,nativeChainId,version:'ynx.pay.native.archive-receipt/v1',sessionId:'public-session',
  kind:'invoice_refund',status:'confirmed',abciHash:'0x'+'3'.repeat(64),executionHeight:'9007199254740993',
  settlementNativeHash:'0x'+'4'.repeat(64),eventClaim:'5'.repeat(64),termsHash:'6'.repeat(64),archiveDigest:'7'.repeat(64),
  principalAtoms:'30',paidAtoms:'100',refundedAtoms:'30',netPaidAtoms:'70',proofVerification:'original-independent-core-verifier',
  dataOnly:true,queryOnly:true,canRetry:false,SourceAdmission:false,nativeGrant:false};
 const pay=createPrivateNativeProductPayClient({origin:'https://public.invalid',async requestPrivate(req){
  req.assertCurrent();reads.push([req.method,req.path,req.body]);
  return {method:req.method,requestPath:req.path,status:200,contentType:'application/json',body:Buffer.from(JSON.stringify(receipt))};
 }});
 const entry=createNativePayMainEntry({getContext:()=>({account,revision:1,locked:false,focused:true}),getMain:()=>null});
 entry.compose({pay,current(){},readOriginalInvoiceIntent(selected,current){
  current();assert.deepEqual(selected,{productId,sourceOrder});
  return {productId,sourceOrder,merchant:account,recipient:account,genesis,nativeChainId,assetId:'YNXT',unitVersion:'1',amountAtoms:'100',domainData:{}};
 },readOriginalArchiveReceipt:pay.readOriginalArchiveReceipt});
 const service=createWalletNativePayProduct({entry:{invoke:entry.invokeResult},getMain:()=>null,getGuard:()=>({account,assert(){}}),
  publishReview(){assert.fail('read cannot publish a review');}});
 const handlers=new Map();
 installWalletNativePayProductIPC({handleWalletIPC:(k,fn)=>handlers.set(k,fn),sensitiveIPC:async fn=>ok(await fn()),service});
 const f=fixture({nativePayInvoke:async request=>{
  const reply=await handlers.get('wallet:native-pay-invoke')({},request);
  if(reads.length===1)throw Error('PUBLIC_LOST_REPLY');
  return reply;
 }});
 await f.ui.open();await send(f,'recover-archive',receiptRef);
 assert.deepEqual(reads,[['GET',expected,undefined]]);
 assert.ok(archiveButton(f));assert.ok(node(f,'select').disabled);assert.ok(text(f.ui.element).includes(hash));
 await f.ui.close();await f.ui.open();assert.ok(text(f.ui.element).includes(sourceOrder));
 assert.equal(reads.length,1);await archiveButton(f).fire('click');await tick();
 assert.deepEqual(reads,[['GET',expected,undefined],['GET',expected,undefined]]);
 for(const [field,amount] of [['paidAtoms','100'],['refundedAtoms','30'],['netPaidAtoms','70']]){
  assert.ok(text(f.ui.element).includes('archiveReceipt.'+field+'  '+amount));
 }
 assert.match(text(f.ui.element),/本笔退款 30.*当时累计退款 30.*当时净支付 70/);
 assert.match(text(f.ui.element),/UNKNOWN/);assert.ok(node(f,'select').disabled);assert.equal(f.reviews(),0);
});
test('closing during archive read keeps its hash for the original account only; a late reply cannot take over',async()=>{
 let finish;const f=fixture({nativePayInvoke:request=>{f.calls.push(request);return new Promise(resolve=>finish=resolve);}});
 await f.ui.open();await send(f,'recover-archive',receiptRef);await f.ui.close();
 f.set({account:'0x'+'a'.repeat(40),keyRevision:2});await f.ui.open();
 finish(result({archiveReceipt:{status:'LATE_VALUE'}}));await tick();
 assert.equal(archiveButton(f),undefined);assert.ok(!text(f.ui.element).includes(hash));assert.ok(!text(f.ui.element).includes('LATE_VALUE'));
 await f.ui.close();f.set({account,keyRevision:3});await f.ui.open();
 const saved=archiveButton(f);assert.ok(saved);assert.ok(text(f.ui.element).includes(hash));assert.equal(f.calls.length,1);
 f.set({keyRevision:4});await saved.fire('click');assert.equal(f.calls.length,1);
});
test('UNKNOWN archive query cannot redirect the original order, invoice or native hash',async()=>{
 const request={action:'recover-archive',...receiptRef};
 for(const patch of [{sourceOrder:'other-order'},{productId:'cloud.ide-usage'},{merchant:'0x'+'a'.repeat(40)},{invoiceId:'other-invoice'},{nativeHash:'0x'+'3'.repeat(64)}]){
  const f=fixture({nativePayInvoke:async input=>{
   f.calls.push(input);return result({ok:false,reference:receiptRef,recoveryActions:[{...request,...patch}]});
  }});
  await f.ui.open();await send(f,'recover-archive',receiptRef);await archiveButton(f).fire('click');await tick();
  assert.deepEqual(f.calls,[request,request]);assert.equal(f.reviews(),0);
 }
});
test('a selected original operation outside the preview still shows its actual index, ABCI hash and pending status',()=>{
 const operations=Array.from({length:53},(_,i)=>({nativeHash:'0x'+i.toString(16).padStart(64,'0'),kind:'invoice_refund',status:'unknown'}));
 const abciHash='0x'+'b'.repeat(64);
 operations[52]={nativeHash:hash,abciHash,kind:'invoice_refund',status:'submitted'};
 const pendingOriginals=operations.map(op=>op.nativeHash);
 const {facts}=nativePayUIDisplay(result({reference:{merchant:account,invoiceId:'public-invoice',nativeHash:hash},operations,pendingOriginals,queryOnly:true,outcomeUnknown:true}));
 const rows=Object.fromEntries(facts);
 assert.equal(rows['operations[52].nativeHash'],hash);
 assert.equal(rows['operations[52].abciHash'],abciHash);
 assert.equal(rows['operations[52].status'],'submitted');
 assert.equal(rows['pendingOriginals[52]'],hash);
 assert.equal(facts.filter(([key])=>key.startsWith('operations[')&&key.endsWith('.nativeHash')).length,50);
 assert.equal(facts.filter(([key])=>key.startsWith('pendingOriginals[')).length,50);
});
test('a missing Source or failed readiness never grants a read or review from a retained selector',async()=>{
 const forbidden=()=>assert.fail('missing source must not open Main, review or read');
 const entry=createNativePayMainEntry({getMain:forbidden,getContext:forbidden});
 const f=fixture({nativePayInvoke:async request=>{f.calls.push(request);return ok(await entry.invokeResult(request));}});
 await f.ui.open();await send(f,'recover-archive',receiptRef);
 assert.match(text(f.ui.element),/NATIVE_PAY_MAIN_SOURCE_UNAVAILABLE/);
 assert.match(text(f.ui.element),/UNKNOWN/);assert.equal(f.calls.length,1);
 const stale=archiveButton(f);assert.ok(stale);
 await f.ui.close();f.api.nativePayStatus=async()=>ok({normalMainEntry:true,canRequest:false,paymentAuthorized:false});
 await f.ui.open();await stale.fire('click');await tick();
 assert.equal(archiveButton(f),undefined);assert.equal(f.calls.length,1);assert.equal(f.reviews(),0);
});
test('lost order reconciliation reply never constructs a GET from partial fields or replays its POST',async()=>{
 const f=fixture({nativePayInvoke:async request=>{f.calls.push(request);throw Error('PUBLIC_LOST_REPLY');}});
 await f.ui.open();await send(f,'order-reconcile-operation',receiptRef);
 await f.ui.close();await f.ui.open();
 assert.equal(archiveButton(f),undefined);
 assert.equal(all(f.ui.element,n=>n.tagName==='button'&&n.type==='button'&&n.textContent.startsWith('Read original order receipt')).length,0);
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].action,'order-reconcile-operation');
 assert.ok(node(f,'select').disabled);assert.equal(f.reviews(),0);
});

const aggregateRef={productId:'shop.order',sourceOrder:'order:public',merchant:account,invoiceId:'public-invoice'};
const archiveQuery=f=>all(f.ui.element,n=>n.type==='button'&&n.textContent.startsWith('Reconcile original archive'))[0];
const nextArchive=f=>all(f.ui.element,n=>n.type==='button'&&n.textContent.includes('下一页'))[0];
async function openAggregate({lost=false,refunds=2,pending=0,receiptFault=null,failedReceipt=false,waitForReceipt=null}={}){
 let lastReply;
 const {createPrivateNativeProductPayClient}=await import('../src/native-pay-client/merchant-invoice-approval.mjs');
 const reads=[],genesis='a'.repeat(64),nativeChainId='6423';
 const hashAt=i=>'0x'+i.toString(16).padStart(64,'0');
 const totals={...aggregateRef,genesis,nativeChainId,principalAtoms:'100',paidAtoms:'100',
  refundedAtoms:String(refunds),netPaidAtoms:String(100-refunds),proofVerification:'original-independent-core-verifier',
  dataOnly:true,queryOnly:true,canRetry:false,SourceAdmission:false,nativeGrant:false};
 const receipts=Array.from({length:refunds+1},(_,i)=>({...totals,version:'ynx.pay.native.archive-receipt/v1',
   sessionId:'public-session',kind:i?'invoice_refund':'invoice_settle',status:'confirmed',
   nativeHash:hashAt(1+i),abciHash:hashAt(1000+i),executionHeight:String(2n**54n+BigInt(i)),
   settlementNativeHash:hashAt(1),eventClaim:'5'.repeat(64),termsHash:'6'.repeat(64),archiveDigest:'7'.repeat(64),
   principalAtoms:i?'1':'100',refundedAtoms:String(i),netPaidAtoms:String(100-i)}));
 if(failedReceipt){const failed={...receipts.at(-1),nativeHash:hashAt(900),abciHash:hashAt(901),status:'confirmed_failed',principalAtoms:'0',paidAtoms:'0',refundedAtoms:'0',netPaidAtoms:'0'};delete failed.eventClaim;receipts.push(failed);}
 const projection={...totals,version:'ynx.pay.native.archive-reconciliation/v1',receipts,
  completeKnownOriginals:!pending,pendingOriginals:Array.from({length:pending},(_,i)=>hashAt(i+2000))};
 const pay=createPrivateNativeProductPayClient({origin:'https://public.invalid',async requestPrivate(req){
  req.assertCurrent();reads.push([req.method,req.path,req.body]);
  const match=/\/originals\/(0x[0-9a-f]{64})\/receipt$/.exec(req.path);
  let value=match?receipts.find(row=>row.nativeHash===match[1]):projection;
  if(match&&waitForReceipt)await waitForReceipt();
  if(match&&receiptFault==='lost')throw Error('PUBLIC_RECEIPT_LOST');
  if(match&&receiptFault==='amount')value={...value,principalAtoms:'2'};
  if(match&&receiptFault==='wrong-hash')value=receipts[0];
  return {method:req.method,requestPath:req.path,status:200,contentType:'application/json',body:Buffer.from(JSON.stringify(value))};
 }});
 const entry=createNativePayMainEntry({getContext:()=>({account,revision:1,locked:false,focused:true}),getMain:()=>null});
 entry.compose({pay,current(){},readOriginalInvoiceIntent(selected,current){
  current();assert.deepEqual(selected,{productId:aggregateRef.productId,sourceOrder:aggregateRef.sourceOrder});
  return {...selected,merchant:account,recipient:account,genesis,nativeChainId,assetId:'YNXT',unitVersion:'1',amountAtoms:'100',domainData:{}};
 },readOriginalArchiveReconciliation:pay.readOriginalArchiveReconciliation,readOriginalArchiveReceipt:pay.readOriginalArchiveReceipt});
 const service=createWalletNativePayProduct({entry:{invoke:entry.invokeResult},getMain:()=>null,getGuard:()=>({account,assert(){}}),
  publishReview(){assert.fail('archive read cannot publish a review');}});
 const handlers=new Map();
 installWalletNativePayProductIPC({handleWalletIPC:(k,fn)=>handlers.set(k,fn),sensitiveIPC:async fn=>ok(await fn()),service});
 const f=fixture({nativePayInvoke:async req=>{
  const reply=await handlers.get('wallet:native-pay-invoke')({},req);
  assert.equal(reply.value.ok,true,reply.value.code);lastReply=reply;
  if(lost&&reads.length===1)throw Error('PUBLIC_IPC_LOST');
  return reply;
 }});
 await f.ui.open();await send(f,'reconcile-archive',aggregateRef);
 return {f,reads,projection,get reply(){return lastReply}};
}
test('lost aggregate GET keeps the original archive selector through close and focus changes, never a POST',async()=>{
 const {f,reads}=await openAggregate({lost:true,refunds:30});
 const original=['GET','/v5/pay/products/shop.order/order%3Apublic/invoices/'+account+'/public-invoice/archive-reconciliation',undefined];
 assert.deepEqual(reads,[original]);
 assert.ok(archiveQuery(f),'no original read offered after lost IPC');
 assert.ok(text(f.ui.element).includes(aggregateRef.sourceOrder));
 await f.ui.close();
 f.set({account:'0x'+'b'.repeat(40),keyRevision:2});await f.ui.open();
 assert.equal(archiveQuery(f),undefined);
 await f.ui.close();f.set({account,keyRevision:3});await f.ui.open();
 assert.ok(node(f,'select').disabled);assert.deepEqual(reads,[original]);
 await archiveQuery(f).fire('click');await tick();
 assert.deepEqual(reads,[original,original]);assert.equal(f.reviews(),0);
 assert.match(text(f.ui.element),/累计已付 100.*累计退款 30.*净支付 70/);
 assert.match(text(f.ui.element),/本笔付款 100.*当时累计退款 0.*当时净支付 100/);
 assert.match(text(f.ui.element),/本笔退款 1.*当时累计退款 2.*当时净支付 98/);
 assert.match(text(f.ui.element),/UNKNOWN/);
});
test('a large same-order history displays all receipts and pending originals by page without a second read',async()=>{
 const {f,reads,projection}=await openAggregate({refunds:51,pending:53});
 assert.equal(reads.length,1);
 const root=f.ui.element;
 assert.match(text(root),/reconciliation\.receipts\[0\]\.nativeHash/);
 assert.ok(nextArchive(f),'no way to inspect rows beyond the first preview');
 let count=0;
 while(nextArchive(f)&&!nextArchive(f).disabled&&count++<20)await nextArchive(f).fire('click');
 assert.ok(count>0&&count<=20);
 assert.ok(text(root).includes(projection.receipts.at(-1).nativeHash));
 assert.ok(text(root).includes(projection.pendingOriginals.at(-1)));
 assert.match(text(root),/UNKNOWN/);
 assert.equal(reads.length,1);assert.equal(f.reviews(),0);
 const previous=all(root,n=>n.type==='button'&&n.textContent.includes('上一页'))[0];
 assert.ok(previous);await f.ui.close();await previous.fire('click');
 assert.ok(!text(root).includes(aggregateRef.sourceOrder));assert.equal(reads.length,1);
});

test('an aggregate read cannot return another order or request Main review',async()=>{
 const request={action:'reconcile-archive',...aggregateRef};
 const review={id:'PUBLIC',method:'ynx_signPQNativeAction',review:{account}};
 const archive={...aggregateRef,version:'ynx.pay.native.archive-reconciliation/v1',queryOnly:true,
  dataOnly:true,canRetry:false,SourceAdmission:false,nativeGrant:false,
  receipts:[aggregateRef],pendingOriginals:[],completeKnownOriginals:true};
 for(const patch of [{reference:{...aggregateRef,sourceOrder:'other-order'}},
  {reconciliation:{...archive,merchant:'0x'+'9'.repeat(40)}},{reconciliation:{...archive,invoiceId:'other-bill'}},
  {reconciliation:{...archive,productId:'cloud.ide-usage'}},
  {reconciliation:{...archive,receipts:[{...aggregateRef,invoiceId:'other-bill'}]}},
  {reconciliation:{...archive,pendingOriginals:[hash],completeKnownOriginals:false}},
  {walletRequest:review,approvalRequired:true},
  {queryOnly:false},{canRetry:true}]){
  let published=0;
  const service=createWalletNativePayProduct({
   entry:{async invoke(){return {ok:true,queryOnly:true,approvalRequired:false,canRetry:false,
    reference:aggregateRef,reconciliation:archive,...patch};}},
   getGuard:()=>({account,assert(){}}),getMain:()=>({pendingRequests:()=>[review]}),publishReview(){published++;}});
  await assert.rejects(service.invoke(request),{code:'NATIVE_PAY_MAIN_ORIGINAL_READ_CHANGED'});
  assert.equal(published,0);
 }
});

const receiptButtons=(f,kind='refund')=>all(f.ui.element,n=>n.tagName==='button'&&n.textContent.startsWith('Read original '+kind+' receipt'));
test('selected refund row reaches actual Main and private archive client as exact GET while original UNKNOWN stays',async()=>{
 const {f,reads,projection}=await openAggregate({refunds:3,pending:1});
 assert(node(f,'select').disabled);assert.equal(receiptButtons(f).length,3);
 await receiptButtons(f)[1].fire('click');await tick();
 assert.equal(reads.length,2);assert.deepEqual(reads[1],['GET','/v5/pay/products/shop.order/order%3Apublic/invoices/'+account+'/public-invoice/originals/'+projection.receipts[2].nativeHash+'/receipt',undefined]);
 assert.match(text(f.ui.element),/Refund 1 · Refunded to date 2 · Net then 98/);
 assert.match(text(f.ui.element),/Original outcome remains UNKNOWN/);assert(node(f,'select').disabled);assert.equal(f.reviews(),0);
});
test('pagination selects the actual original row index and cannot retarget an old page button',async()=>{
 const {f,reads,projection}=await openAggregate({refunds:21,pending:1}),old=receiptButtons(f)[0];
 await nextArchive(f).fire('click');await old.fire('click');assert.equal(reads.length,1);
 await receiptButtons(f)[0].fire('click');await tick();
 assert.ok(reads[1][1].endsWith('/originals/'+projection.receipts[10].nativeHash+'/receipt'));assert(reads.every(row=>row[0]==='GET'&&row[2]===undefined));
});
test('original payment row reads the payment receipt without confusing aggregate refunds with its receipt-time amounts',async()=>{
 const {f,reads}=await openAggregate({refunds:3});await receiptButtons(f,'payment')[0].fire('click');await tick();
 assert.equal(reads.length,2);assert.match(text(f.ui.element),/Payment 100 · Refunded to date 0 · Net then 100/);assert.equal(f.reviews(),0);
});
test('receipt selector rejects foreign references, duplicate hashes, numeric/overflow amounts and inconsistent snapshots',async()=>{
 const {reply}=await openAggregate({refunds:2});
 for(const patch of [{sourceOrder:'other'},{invoiceId:'other'},{merchant:'0x'+'9'.repeat(40)},{principalAtoms:1},{principalAtoms:'18446744073709551616'},{paidAtoms:'99'},{netPaidAtoms:'100'},{nativeGrant:true},{SourceAdmission:true},{queryOnly:false},{kind:'invoice_terms'}]){
  const copy=structuredClone(reply);Object.assign(copy.value.reconciliation.receipts[1],patch);assert.throws(()=>selectNativePayArchiveReceiptRead(copy,1));
 }
 const duplicate=structuredClone(reply);duplicate.value.reconciliation.receipts.push(duplicate.value.reconciliation.receipts[1]);assert.throws(()=>selectNativePayArchiveReceiptRead(duplicate,1));
 for(const index of [-1,0.5,10000])assert.throws(()=>selectNativePayArchiveReceiptRead(reply,index));
});
test('mutated displayed amount or original hash is rejected before IPC, keeping the original recovery',async()=>{
 for(const field of ['principalAtoms','nativeHash']){
  const h=await openAggregate({refunds:2,pending:1}),button=receiptButtons(h.f)[0];
  h.reply.value.reconciliation.receipts[1][field]=field==='principalAtoms'?'2':hash;
  await button.fire('click');await tick();assert.equal(h.reads.length,1);assert.match(text(h.f.ui.element),/Original receipt changed/);assert.ok(archiveQuery(h.f));
 }
});
test('changed exact receipt response or lost GET retains both original aggregate and selected-receipt recovery, with zero POST',async()=>{
 for(const receiptFault of ['amount','lost']){
  const {f,reads}=await openAggregate({refunds:3,pending:1,receiptFault});await receiptButtons(f)[0].fire('click');await tick();
  assert.equal(reads.length,2);assert.match(text(f.ui.element),/unconfirmed/);assert.ok(archiveQuery(f));assert.ok(archiveButton(f));
  assert(reads.every(row=>row[0]==='GET'&&row[2]===undefined));assert.equal(f.reviews(),0);assert(node(f,'select').disabled);
 }
});
test('old account, revision, lock, blur and closed receipt buttons cannot issue a read',async()=>{
 for(const change of ['account','revision','lock','blur','close']){
  const {f,reads}=await openAggregate({refunds:2,pending:1}),button=receiptButtons(f)[0];
  if(change==='account')f.set({account:'0x'+'b'.repeat(40)});else if(change==='revision')f.set({keyRevision:2});else if(change==='lock')f.set({locked:true});else if(change==='blur'){f.set({focused:false});await f.win.fire('blur');await tick()}else await f.ui.close();
  await button.fire('click');await tick();assert.equal(reads.length,1);
 }
});
test('receipt selection expires without pagination renewal and a new explicit archive GET refreshes only the read selection',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);
 const {f,reads}=await openAggregate({refunds:12,pending:1});now+=120000;
 await receiptButtons(f)[0].fire('click');assert.equal(reads.length,1);assert.match(text(f.ui.element),/selection expired/);
 await nextArchive(f).fire('click');await receiptButtons(f)[0].fire('click');assert.equal(reads.length,1);
 await archiveQuery(f).fire('click');await tick();assert.equal(reads.length,2);await receiptButtons(f)[0].fire('click');await tick();assert.equal(reads.length,3);
 assert(reads.every(row=>row[0]==='GET'));assert(node(f,'select').disabled);assert.equal(f.reviews(),0);
});

test('failed original refund remains a failed receipt with zero execution amounts, never a successful refund estimate',async()=>{
 const {f,reads,projection}=await openAggregate({refunds:2,failedReceipt:true});await receiptButtons(f).at(-1).fire('click');await tick();
 assert.equal(reads.length,2);assert.ok(reads[1][1].endsWith('/originals/'+projection.receipts.at(-1).nativeHash+'/receipt'));
 assert.match(text(f.ui.element),/Refund failed/);assert.match(text(f.ui.element),/archiveReceipt\.status\s+confirmed_failed/);assert(!text(f.ui.element).includes('Refund 0 ·'));assert.equal(f.reviews(),0);
});
test('a late original receipt after close and same-account reopen cannot publish; only an explicit original read is offered',async()=>{
 let release;const {f,reads}=await openAggregate({refunds:2,pending:1,waitForReceipt:()=>new Promise(resolve=>{release=resolve})});
 await receiptButtons(f)[0].fire('click');await tick();assert.equal(reads.length,2);
 await f.ui.close();await f.ui.open();assert.ok(archiveQuery(f));assert.ok(archiveButton(f));assert(node(f,'select').disabled);
 release();await tick();assert(!text(f.ui.element).includes('archiveReceipt.principalAtoms'));assert.equal(reads.length,2);assert.equal(f.reviews(),0);
});

const knownHashForm=f=>all(f.ui.element,n=>n.tagName==='form'&&all(n,c=>c.tagName==='input'&&c.id?.startsWith('native-pay-known-hash-')).length)[0];
const knownHashInput=form=>all(form,n=>n.tagName==='input')[0];
async function enterKnownHash(form,value){knownHashInput(form).value=value;await knownHashInput(form).fire('input');}
test('lost original aggregate response can read an already held native hash through exact same-order Main GET',async()=>{
 const {f,reads,projection}=await openAggregate({lost:true,pending:1});assert(node(f,'select').disabled);assert.ok(archiveQuery(f));
 const form=knownHashForm(f);assert.ok(form);await enterKnownHash(form,projection.receipts[1].nativeHash);await form.fire('submit');await tick();
 assert.equal(reads.length,2);assert.deepEqual(reads[1],['GET','/v5/pay/products/shop.order/order%3Apublic/invoices/'+account+'/public-invoice/originals/'+projection.receipts[1].nativeHash+'/receipt',undefined]);
 assert.match(text(f.ui.element),/Refund 1/);assert.match(text(f.ui.element),/Original outcome remains UNKNOWN/);assert.ok(archiveQuery(f));assert(node(f,'select').disabled);assert.equal(f.reviews(),0);
});
test('invalid edited hashes stay in the bounded entry, never query and never unlock create/review or replace original selectors',async()=>{
 const {f,reads}=await openAggregate({lost:true}),form=knownHashForm(f),input=knownHashInput(form);assert.equal(input.maxLength,66);
 for(const value of ['',hash.toUpperCase(),' '+hash,hash+'0','https://public.invalid']){await enterKnownHash(form,value);await form.fire('submit');await tick();assert.equal(reads.length,1);assert.equal(input.value,value)}
 assert.match(text(f.ui.element),/64 lowercase/);assert.ok(archiveQuery(f));assert(node(f,'select').disabled);assert.equal(f.reviews(),0);
});
test('known-hash request is single-flight and changing the detached input A-B-A rejects its late original response',async()=>{
 let release;const {f,reads,projection}=await openAggregate({lost:true,waitForReceipt:()=>new Promise(resolve=>{release=resolve})});
 const form=knownHashForm(f),value=projection.receipts[1].nativeHash;await enterKnownHash(form,value);await form.fire('submit');await form.fire('submit');await tick();assert.equal(reads.length,2);
 await enterKnownHash(form,hash);await enterKnownHash(form,value);release();await tick();
 assert.match(text(f.ui.element),/Hash input changed/);assert(!text(f.ui.element).includes('archiveReceipt.principalAtoms'));assert.ok(archiveQuery(f));assert.ok(archiveButton(f));assert.equal(reads.length,2);assert.equal(f.reviews(),0);
});
test('account/revision/lock/focus and closed old hash entries cannot issue a request',async()=>{
 for(const change of ['account','ABA','revision','lock','focus','close']){
  const {f,reads,projection}=await openAggregate({lost:true}),form=knownHashForm(f);await enterKnownHash(form,projection.receipts[1].nativeHash);
  if(change==='account')f.set({account:'0x'+'b'.repeat(40)});else if(change==='ABA'){f.set({account:'0x'+'b'.repeat(40),keyRevision:2});f.set({account,keyRevision:3})}
  else if(change==='revision')f.set({keyRevision:2});else if(change==='lock')f.set({locked:true});else if(change==='focus')f.set({focused:false});else await f.ui.close();
  await form.fire('submit');await tick();assert.equal(reads.length,1,change);
 }
});
test('a superseded recovery form is retired even in the same account, while its new form retains the exact original tuple',async()=>{
 const {f,reads,projection}=await openAggregate({lost:true}),old=knownHashForm(f);await enterKnownHash(old,projection.receipts[1].nativeHash);
 await archiveQuery(f).fire('click');await tick();assert.equal(reads.length,2);await old.fire('submit');assert.equal(reads.length,2);
 const fresh=knownHashForm(f);assert.notEqual(fresh,old);await enterKnownHash(fresh,projection.receipts[1].nativeHash);await fresh.fire('submit');await tick();assert.equal(reads.length,3);assert(reads.every(row=>row[0]==='GET'&&row[2]===undefined));
});
test('an expired hash form cannot query until a fresh explicit original aggregate read renews the UI entry',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);const {f,reads,projection}=await openAggregate({lost:true}),form=knownHashForm(f);await enterKnownHash(form,projection.receipts[1].nativeHash);
 now+=120000;await form.fire('submit');await tick();assert.equal(reads.length,1);assert.match(text(f.ui.element),/Hash entry expired/);assert.ok(archiveQuery(f));
 await archiveQuery(f).fire('click');await tick();assert.equal(reads.length,2);const fresh=knownHashForm(f);await enterKnownHash(fresh,projection.receipts[1].nativeHash);await fresh.fire('submit');await tick();assert.equal(reads.length,3);assert(node(f,'select').disabled);
});
test('lost exact receipt GET preserves both original aggregate and hash recovery and never submits an operation',async()=>{
 const {f,reads,projection}=await openAggregate({lost:true,receiptFault:'lost'}),form=knownHashForm(f);await enterKnownHash(form,projection.receipts[1].nativeHash);await form.fire('submit');await tick();
 assert.equal(reads.length,2);assert.ok(archiveQuery(f));assert.ok(archiveButton(f));assert(node(f,'select').disabled);assert(reads.every(row=>row[0]==='GET'&&row[2]===undefined));assert.equal(f.reviews(),0);
});
test('close/reopen keeps a pending exact-hash reference under its original account and rejects a late success',async()=>{
 let release;const {f,reads,projection}=await openAggregate({lost:true,waitForReceipt:()=>new Promise(resolve=>{release=resolve})}),form=knownHashForm(f);
 await enterKnownHash(form,projection.receipts[1].nativeHash);await form.fire('submit');await tick();await f.ui.close();await f.ui.open();assert.ok(archiveQuery(f));assert.ok(archiveButton(f));assert(node(f,'select').disabled);
 release();await tick();assert(!text(f.ui.element).includes('archiveReceipt.principalAtoms'));assert.equal(reads.length,2);await form.fire('submit');assert.equal(reads.length,2);
});

test('an ABCI or foreign hash remains only the requested selector: Main rejects a different receipt instead of substituting a native hash',async()=>{
 const {f,reads,projection}=await openAggregate({lost:true,receiptFault:'wrong-hash'}),form=knownHashForm(f),abci=projection.receipts[1].abciHash;
 await enterKnownHash(form,abci);await form.fire('submit');await tick();
 assert.equal(reads.length,2);assert.ok(reads[1][1].endsWith('/originals/'+abci+'/receipt'));assert.match(text(f.ui.element),/unconfirmed/);
 assert(!text(f.ui.element).includes('archiveReceipt.nativeHash'));assert.ok(archiveQuery(f));assert.ok(archiveButton(f));assert(reads.every(row=>row[0]==='GET'&&row[2]===undefined));assert.equal(f.reviews(),0);
});

test('known-hash UI rejects inconsistent IPC reference/receipt or a substituted review before displaying facts',async()=>{
 for(const fault of ['order','invoice','hash','review']){
  const f=fixture({nativePayInvoke:async request=>{
   if(request.action==='reconcile-archive')throw Error('PUBLIC_LOST');
   const reference={...aggregateRef,nativeHash:hash},receipt={...reference,kind:'invoice_refund',status:'confirmed',principalAtoms:'1',paidAtoms:'100',refundedAtoms:'1',netPaidAtoms:'99'};
   const extra={queryOnly:true,approvalRequired:false,reference,archiveReceipt:receipt};
   if(fault==='order')receipt.sourceOrder='foreign-order';else if(fault==='invoice')reference.invoiceId='foreign-invoice';else if(fault==='hash')receipt.nativeHash='0x'+'9'.repeat(64);else{extra.approvalRequired=true;extra.walletRequest={id:'PUBLIC_UNEXPECTED',method:'ynx_signPQNativeAction'}}
   return result(extra);
  }});
  await f.ui.open();await send(f,'reconcile-archive',aggregateRef);const form=knownHashForm(f);await enterKnownHash(form,hash);await form.fire('submit');await tick();
  assert.match(text(f.ui.element),/unconfirmed/);assert(!text(f.ui.element).includes('archiveReceipt.principalAtoms'));assert.ok(archiveQuery(f));assert.equal(f.reviews(),0);assert(node(f,'select').disabled);
 }
});

test('archive recovery keeps both original GETs through repeated receipt loss, pending totals and same-account reopen',async()=>{
 const {f,reads,projection}=await openAggregate({lost:true,refunds:30,pending:1,receiptFault:'lost'});
 const form=knownHashForm(f),selected=projection.receipts[2].nativeHash;
 await enterKnownHash(form,selected);await form.fire('submit');await tick();
 const oldReceipt=archiveButton(f),oldAggregate=archiveQuery(f);assert.ok(oldReceipt&&oldAggregate);
 await oldReceipt.fire('click');await tick();
 assert.equal(reads.length,3);assert.deepEqual(reads[2],reads[1]);assert(reads[1][1].endsWith('/originals/'+selected+'/receipt'));
 assert.ok(archiveQuery(f),'a repeated lost receipt must not erase the order lookup');
 assert.ok(archiveButton(f));assert.ok(node(f,'select').disabled);
 await oldAggregate.fire('click');await oldReceipt.fire('click');await tick();assert.equal(reads.length,3);
 await f.ui.close();await f.ui.open();assert.ok(archiveQuery(f));assert.ok(archiveButton(f));
 await archiveQuery(f).fire('click');await tick();
 assert.equal(reads.length,4);assert.deepEqual(reads[3],reads[0]);
 assert.match(text(f.ui.element),/累计已付 100.*累计退款 30.*净支付 70/);
 assert.ok(archiveButton(f),'pending aggregate must not erase the lost original receipt');
 assert.match(text(f.ui.element),/UNKNOWN/);assert.ok(node(f,'select').disabled);
 assert(reads.every(([method,,body])=>method==='GET'&&body===undefined));assert.equal(f.reviews(),0);
});

test('a completed archive keeps its own aggregate GET from refund detail without retaining a different order',async()=>{
 const {f,reads,projection}=await openAggregate({refunds:30});
 await receiptButtons(f)[0].fire('click');await tick();
 assert.match(text(f.ui.element),/Refund 1 · Refunded to date 1 · Net then 99/);
 assert.ok(archiveQuery(f));assert.ok(archiveButton(f));assert.equal(node(f,'select').disabled,false);
 await archiveButton(f).fire('click');await tick();
 assert.ok(archiveQuery(f));assert.deepEqual(reads[2],reads[1]);
 await archiveQuery(f).fire('click');await tick();assert.deepEqual(reads[3],reads[0]);
 assert.match(text(f.ui.element),/累计已付 100.*累计退款 30.*净支付 70/);
 const stale=archiveQuery(f),other={...aggregateRef,sourceOrder:'order:second',nativeHash:projection.receipts[1].nativeHash};
 f.api.nativePayInvoke=async req=>{f.calls.push(req);throw Error('PUBLIC_LOST');};
 await send(f,'recover-archive',other);await stale.fire('click');await tick();
 assert.deepEqual(f.calls,[{action:'recover-archive',...other}]);
 assert.equal(archiveQuery(f),undefined);assert(!text(f.ui.element).includes(aggregateRef.sourceOrder));
 assert.ok(archiveButton(f));assert.equal(reads.length,4);assert.equal(f.reviews(),0);
});

test('locking a repeated receipt GET retains both original reads for its account only and discards a late response',async()=>{
 let release,count=0;
 const {f,reads,projection}=await openAggregate({lost:true,waitForReceipt:()=>++count===2?new Promise(resolve=>{release=resolve}):undefined});
 const form=knownHashForm(f),selected=projection.receipts[1].nativeHash;
 await enterKnownHash(form,selected);await form.fire('submit');await tick();
 const oldReceipt=archiveButton(f),oldAggregate=archiveQuery(f);
 await oldReceipt.fire('click');await tick();assert.equal(reads.length,3);assert.equal(typeof release,'function');
 f.set({locked:true,keyRevision:2});await f.ui.invalidate();
 assert(!text(f.ui.element).includes(selected));assert.equal(archiveQuery(f),undefined);
 await f.ui.close();f.set({locked:false,account:'0x'+'b'.repeat(40),keyRevision:3});await f.ui.open();
 release();await tick();await oldReceipt.fire('click');await oldAggregate.fire('click');await tick();
 assert(!text(f.ui.element).includes(selected));assert(!text(f.ui.element).includes('archiveReceipt.principalAtoms'));
 assert.equal(archiveButton(f),undefined);assert.equal(archiveQuery(f),undefined);assert.equal(reads.length,3);
 await f.ui.close();f.set({account,keyRevision:4});await f.ui.open();
 assert.ok(archiveQuery(f));assert.ok(archiveButton(f));assert.ok(text(f.ui.element).includes(selected));
 assert.ok(node(f,'select').disabled);assert.match(text(f.ui.element),/UNKNOWN/);assert.equal(reads.length,3);assert.equal(f.reviews(),0);
});

test('bounded lost receipt selectors remain distinct and an explicit read cannot replace a sibling',async()=>{
 const {f,reads,projection}=await openAggregate({lost:true,refunds:10,receiptFault:'lost'});
 const buttons=()=>all(f.ui.element,n=>n.type==='button'&&n.textContent.startsWith('Recover original archive'));
 for(const receipt of projection.receipts.slice(1,9)){
  const form=knownHashForm(f);await enterKnownHash(form,receipt.nativeHash);await form.fire('submit');await tick();
 }
 assert.equal(reads.length,8);assert.equal(buttons().length,7);assert.ok(archiveQuery(f));
 assert.match(text(f.ui.element),/Keep the existing recovery references/);
 await buttons()[3].fire('click');await tick();
 assert.deepEqual(reads[8],reads[4]);assert.equal(buttons().length,7);assert.ok(archiveQuery(f));
 await f.ui.close();await f.ui.open();assert.equal(reads.length,9);assert.equal(buttons().length,7);
 for(const receipt of projection.receipts.slice(1,8))assert.ok(text(f.ui.element).includes(receipt.nativeHash));
 assert(!text(f.ui.element).includes(projection.receipts[8].nativeHash));
 assert(reads.every(([method,,body])=>method==='GET'&&body===undefined));assert.equal(f.reviews(),0);
});

test('selected receipt keeps its original amount through a lost reply, reread, hash entry and account return',async()=>{
 const {f,reads,projection}=await openAggregate({refunds:3,pending:1});
 const selected=projection.receipts[2],invoke=f.api.nativePayInvoke;
 f.api.nativePayInvoke=async request=>{await invoke(request);throw Error('PUBLIC_DETAIL_REPLY_LOST');};
 await receiptButtons(f)[1].fire('click');await tick();f.api.nativePayInvoke=invoke;
 assert.equal(reads.length,2);assert.match(text(f.ui.element),/unconfirmed/);
 // Both principal amounts are possible given the receipt's cumulative total.
 // Only the original selected row tells us which one was actually shown.
 selected.principalAtoms='2';
 for(const route of ['retained','known hash','account return']){
  if(route==='account return'){
   await f.ui.close();f.set({account:'0x'+'b'.repeat(40),keyRevision:2});await f.ui.open();
   assert.equal(archiveButton(f),undefined);assert(!text(f.ui.element).includes(selected.nativeHash));
   await f.ui.close();f.set({account,keyRevision:3});await f.ui.open();
  }
  if(route==='known hash'){
   const form=knownHashForm(f);await enterKnownHash(form,selected.nativeHash);await form.fire('submit');
  }else await archiveButton(f).fire('click');
  await tick();assert.deepEqual(reads.at(-1),reads[1]);assert.match(text(f.ui.element),/unconfirmed/,route);
  assert(!text(f.ui.element).includes('archiveReceipt.principalAtoms'));assert.ok(archiveQuery(f));assert(node(f,'select').disabled);
 }
 selected.principalAtoms='1';await archiveButton(f).fire('click');await tick();
 assert.match(text(f.ui.element),/Refund 1 · Refunded to date 2 · Net then 98/);
 assert.match(text(f.ui.element),/Original outcome remains UNKNOWN/);assert(node(f,'select').disabled);
 assert.equal(reads.length,6);assert(reads.every(([method,,body])=>method==='GET'&&body===undefined));assert.equal(f.reviews(),0);
});

test('selected payment receipt cannot be replaced in a later aggregate or by re-entering its hash',async()=>{
 const {f,reads,projection}=await openAggregate({pending:1}),payment=projection.receipts[0],original=payment.abciHash;
 await receiptButtons(f,'payment')[0].fire('click');await tick();
 assert.match(text(f.ui.element),/Payment 100 · Refunded to date 0 · Net then 100/);
 payment.abciHash='0x'+'9'.repeat(64);
 await archiveQuery(f).fire('click');await tick();
 assert.deepEqual(reads[2],reads[0]);assert.match(text(f.ui.element),/unconfirmed/);assert(!text(f.ui.element).includes(payment.abciHash));
 const form=knownHashForm(f);await enterKnownHash(form,payment.nativeHash);await form.fire('submit');await tick();
 assert.deepEqual(reads[3],reads[1]);assert.match(text(f.ui.element),/unconfirmed/);assert(!text(f.ui.element).includes(payment.abciHash));
 payment.abciHash=original;await archiveButton(f).fire('click');await tick();
 assert(text(f.ui.element).includes(original));assert.match(text(f.ui.element),/Original outcome remains UNKNOWN/);
 assert.equal(reads.length,5);assert(reads.every(([method,,body])=>method==='GET'&&body===undefined));assert.equal(f.reviews(),0);
});

test('replacing a displayed receipt object under the same hash cannot retarget its selection',async()=>{
 const h=await openAggregate({pending:1}),rows=h.reply.value.reconciliation.receipts,button=receiptButtons(h.f)[1];
 rows[2]={...rows[2],principalAtoms:'2'};await button.fire('click');await tick();
 assert.equal(h.reads.length,1);assert.match(text(h.f.ui.element),/Original receipt changed/);assert.ok(archiveQuery(h.f));
});

test('locking during the return from a receipt keeps its check for that account despite a late aggregate',async()=>{
 const {f,reads,projection}=await openAggregate({refunds:3}),selected=projection.receipts[2];
 const form=knownHashForm(f);await enterKnownHash(form,selected.nativeHash);await form.fire('submit');await tick();
 assert.match(text(f.ui.element),/Refund 1 · Refunded to date 2 · Net then 98/);
 const invoke=f.api.nativePayInvoke;let release;
 f.api.nativePayInvoke=async request=>{const response=await invoke(request);await new Promise(resolve=>{release=resolve;});return response;};
 await archiveQuery(f).fire('click');await tick();assert.deepEqual(reads[2],reads[0]);
 f.set({locked:true,keyRevision:2});await f.ui.invalidate();await f.ui.close();
 f.set({locked:false,account:'0x'+'b'.repeat(40),keyRevision:3});await f.ui.open();release();await tick();
 assert(!text(f.ui.element).includes(selected.nativeHash));assert.equal(archiveButton(f),undefined);assert.equal(reads.length,3);
 await f.ui.close();f.set({account,keyRevision:4});await f.ui.open();f.api.nativePayInvoke=invoke;
 assert.ok(archiveButton(f));assert.ok(archiveQuery(f));selected.principalAtoms='2';
 await archiveButton(f).fire('click');await tick();
 assert.deepEqual(reads[3],reads[1]);assert.match(text(f.ui.element),/unconfirmed/);assert(!text(f.ui.element).includes('archiveReceipt.principalAtoms'));
 const other=knownHashForm(f);await enterKnownHash(other,projection.receipts[3].nativeHash);await other.fire('submit');await tick();
 assert.match(text(f.ui.element),/Refund 1 · Refunded to date 3 · Net then 97/);
 assert.match(text(f.ui.element),/Original outcome remains UNKNOWN/);assert(node(f,'select').disabled);
 assert.equal(reads.length,5);assert(reads.every(([method,,body])=>method==='GET'&&body===undefined));assert.equal(f.reviews(),0);
});
