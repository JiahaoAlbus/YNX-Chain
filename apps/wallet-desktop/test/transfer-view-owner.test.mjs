import {initWalletLocale,setWalletCopy,WALLET_LOCALES,WALLET_COPY} from '../src/wallet-locale.mjs';
import {NATIVE_AMOUNT_DRAFT_KEY} from '../src/wallet-locale-transfer-errors.mjs';
import {nativeAmountDraftIssue} from '../src/native-amount-draft-ui.mjs';
import {ApprovalReviewQueue} from '../src/approval-review-queue.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
const source=readFileSync(process.env.YNX_TRANSFER_SOURCE??new URL("../src/renderer.js",import.meta.url),"utf8");
const mainSource=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};
function harness(){
  const nodes=new Map(),preparations=[],actions=[],parses=[],prepareInputs=[],rejections=[];let refreshes=0,approvalPresentations=0;
  const get=selector=>{if(!nodes.has(selector))nodes.set(selector,{value:"",textContent:"",disabled:false,hidden:false,open:false,children:[],listeners:{},addEventListener(type,fn){this.listeners[type]=fn},append(...values){this.children.push(...values)},replaceChildren(){this.children=[]},close(){this.open=false},showModal(){this.open=true},focus(){}});return nodes.get(selector)};
  const document={querySelector:selector=>selector==="dialog[open]"?[...nodes.values()].find(node=>node.open)??null:get(selector),createElement:()=>({}),querySelectorAll:()=>[]};
  get("#send-sheet").open=true;get("#transfer-to").value="ynx1-public-recipient";get("#transfer-amount").value="1";
  const context={nativeAmountDraftIssue,document,keyState:{locked:false,authenticating:false,revision:1},activeAccount:"account-a",accountViewRevision:0,accountState:{initialized:true},paymentDraftRevision:0,transferReview:null,transferInFlight:false,
    approvalQueue:new ApprovalReviewQueue(),window:{ynxWallet:{paymentRecipient:input=>{const pending=deferred();parses.push({...pending,input});return pending.promise},prepareTransfer:input=>{prepareInputs.push(input);const pending=deferred();preparations.push(pending);return pending.promise},providerAction:async(id,action)=>{rejections.push({id,action})},transferAction:()=>{const pending=deferred();actions.push(pending);return pending.promise},lock:async()=>{context.keyState.locked=true}}},
    paymentRecipientUI:{invalidate(){}},recipientScanUI:{invalidate(){}},presentApproval(){approvalPresentations++;},renderTransferPreparationError:()=>false,errorText:result=>result.error.message,formatApprovalReview:()=>"public transaction",refreshAssets(){refreshes++},refreshTransactions(){refreshes++}};
  const start=source.indexOf('document.querySelector("#transfer-form").addEventListener'),end=source.indexOf("\nfunction setView(name)",start);
  const entryStart=source.indexOf('document.querySelector("#open-send").addEventListener'),entryEnd=source.indexOf('\ndocument.querySelector("#send-sheet").addEventListener',entryStart);
  const ownerStart=source.indexOf("let accountSecurityIntent="),ownerEnd=source.indexOf('createAccount.addEventListener("click"',ownerStart);
  runInNewContext(source.match(/^function copyUI\([^\n]+/m)[0]+"\n"+source.match(/^function clearLocalTransferExpiry\([^\n]+/m)[0]+"\n"+source.match(/^function invalidatePaymentInput\([^\n]+/m)[0]+"\n"+source.slice(ownerStart,ownerEnd)+"\n"+source.slice(start,end)+"\n"+source.slice(entryStart,entryEnd),context);
  return{context,get,preparations,actions,parses,prepareInputs,rejections,refreshes:()=>refreshes,approvalPresentations:()=>approvalPresentations,submit:()=>get("#transfer-form").listeners.submit({preventDefault(){}})};
}
const prepared=()=>({ok:true,value:{protocol:'YNX-BATCH/v0.1',requestId:'review-a',account:'account-a',signed:false,submitted:false,request:{id:'review-a',origin:'ynx-wallet:local-pq',method:'ynx_signPQNativeTransfer',review:{account:'account-a',expiresAt:new Date(Date.now()+60_000).toISOString()}}}});
test('opening a new Send clears the previous expiry notice',()=>{const h=harness(),notice=h.get('#local-transfer-expiry');notice.hidden=false;notice.textContent='PUBLIC old expiry';h.get('#open-send').listeners.click();assert.equal(notice.hidden,true);assert.equal(notice.textContent,'');assert.equal(h.get('#send-sheet').open,true)});
for(const expiry of [undefined,'invalid',new Date(0).toISOString()])test(`Send rejects its original unavailable review deadline ${String(expiry)}`,async()=>{
 const h=harness(),p=h.submit(),reply=prepared();reply.value.request.review.expiresAt=expiry;h.preparations[0].resolve(reply);await p;assert.equal(h.context.approvalQueue.count,0);assert.deepEqual(h.rejections,[{id:'review-a',action:'reject'}]);assert.equal(h.actions.length,0);assert.equal(h.get('#send-sheet').open,true);assert.equal(h.approvalPresentations(),0);
});
test('retired Send draft must not enqueue its original late PQ review',async()=>{
 const h=harness(),pending=deferred(),request={id:'original-a',method:'ynx_signPQNativeTransfer',origin:'ynx-wallet:local-pq',review:{account:'account-a',amount:'1'}},queue=new ApprovalReviewQueue(),listeners={};
 h.context.approvalQueue=queue;h.context.pqTransferReviewUI={acceptEthereumPreview:()=>true};h.context.window.ynxWallet.onProviderRequest=fn=>listeners.request=fn;
 const receiveStart=source.indexOf('window.ynxWallet.onProviderRequest(request => {'),receiveEnd=source.indexOf('window.ynxWallet.onProviderRequestExpired',receiveStart);runInNewContext(source.slice(receiveStart,receiveEnd),h.context);
 const main={keyAccess:{current:()=>({account:'account-a',assert(){}})},normalizeWalletPQTransferInput:v=>v,walletAuthority:{previewTransfer:()=>pending.promise,expire(){}},mainWindow:{isDestroyed:()=>false,webContents:{send:(channel,value)=>{assert.equal(channel,'wallet:provider-request');listeners.request(value)}}}};
 const start=mainSource.indexOf('async function prepareLocalPQTransferReview('),end=mainSource.indexOf("handleWalletIPC('wallet:pq-transfer-review'",start);runInNewContext(mainSource.slice(start,end),main);
 const routes=new Map();main.handleWalletIPC=(name,handler)=>routes.set(name,handler);main.sensitiveIPC=async fn=>({ok:true,value:await fn()});const handler=mainSource.match(/^handleWalletIPC\("wallet:prepare-transfer".*$/m)[0];runInNewContext(handler,main);h.context.window.ynxWallet.prepareTransfer=input=>routes.get('wallet:prepare-transfer')(null,input);
 const job=h.submit();h.get('#transfer-amount').value='2';h.context.invalidatePaymentInput();pending.resolve({status:'approval-required',request,preview:{}});await job;
 assert.equal(queue.count,0,'the original review for a retired draft must not become approvable');assert.deepEqual(h.rejections,[{id:'original-a',action:'reject'}]);
});
test('late old review retires only its own id after a newer draft is queued',async()=>{
 const h=harness(),old=h.submit();h.get('#transfer-amount').value='2';h.context.invalidatePaymentInput();const newer=h.submit();const recent=prepared();recent.value.requestId='review-new';recent.value.request.id='review-new';h.preparations[1].resolve(recent);await newer;assert.equal(h.context.approvalQueue.current.review.id,'review-new');
 h.preparations[0].resolve(prepared());await old;assert.equal(h.context.approvalQueue.count,1);assert.equal(h.context.approvalQueue.current.review.id,'review-new');assert.deepEqual(h.rejections,[{id:'review-a',action:'reject'}]);
});
test('lock or close before original review retires just that review and preserves an unrelated request',async()=>{
 for(const reason of ['lock','close']){const h=harness(),unrelated={id:'other',origin:'app',method:'eth_requestAccounts',review:{account:'account-a'}};h.context.approvalQueue.enqueue('provider',unrelated);const pending=h.submit();if(reason==='lock')h.context.keyState={locked:true,revision:2};else h.get('#send-sheet').close();h.preparations[0].resolve(prepared());await pending;assert.equal(h.context.approvalQueue.count,1);assert.equal(h.context.approvalQueue.current.review.id,'other');assert.deepEqual(h.rejections,[{id:'review-a',action:'reject'}]);}
});
test('a missing preparation receipt neither queues nor rejects an unknown review',async()=>{const h=harness();void h.submit();h.get('#send-sheet').close();await new Promise(resolve=>setImmediate(resolve));assert.equal(h.context.approvalQueue.count,0);assert.deepEqual(h.rejections,[]);assert.equal(h.actions.length,0)});
test('other original PQ review entry retains its provider event delivery',async()=>{
 const events=[],request={id:'other-review',method:'ynx_signPQNativeTransfer',origin:'ynx-wallet:local-pq',review:{account:'account-a'}},main={keyAccess:{current:()=>({account:'account-a',assert(){}})},normalizeWalletPQTransferInput:v=>v,walletAuthority:{previewTransfer:async()=>({status:'approval-required',request,preview:{}}),expire(){}},mainWindow:{isDestroyed:()=>false,webContents:{send:(channel,value)=>events.push({channel,value})}}};
 const start=mainSource.indexOf('async function prepareLocalPQTransferReview('),end=mainSource.indexOf("handleWalletIPC('wallet:pq-transfer-review'",start);runInNewContext(mainSource.slice(start,end),main);const result=await main.prepareLocalPQTransferReview({});assert.equal(events.length,1);assert.equal(events[0].value,request);assert.equal(result.requestId,request.id);assert.equal(result.request,undefined);
});
for(const outcome of ["failure","throw"])test(`old prepare ${outcome} cannot publish after lock/unlock or release a newer prepare button`,async()=>{
  const h=harness(),old=h.submit();h.context.keyState={locked:false,authenticating:false,revision:3};h.context.invalidatePaymentInput();
  const fresh=h.submit(),notice=h.get("#transfer-result").textContent;
  if(outcome==="throw")h.preparations[0].reject(Error("old failure"));else h.preparations[0].resolve({ok:false,error:{message:"old failure"}});
  await old;assert.equal(h.get("#prepare-transfer").disabled,true);assert.equal(h.get("#transfer-result").textContent,notice);
  h.preparations[1].resolve({ok:false,error:{message:"current failure"}});await fresh;
  assert.equal(h.get("#prepare-transfer").disabled,false);assert.equal(h.get("#transfer-result").textContent,"current failure");
});
test("late thrown preparation while locked is silent even if the old draft still matches",async()=>{
  const h=harness(),job=h.submit();h.context.keyState={locked:true,authenticating:false,revision:2};h.get("#transfer-result").textContent="new locked view";
  h.preparations[0].reject(Error("old failure"));await job;assert.equal(h.get("#transfer-result").textContent,"new locked view");
});
for(const outcome of ["success","failure","throw"])test(`old submitted transfer ${outcome} cannot overwrite a newer draft or close its review`,async()=>{
  const h=harness();h.get("#send-sheet").open=false;h.get("#transfer-review").open=true;h.context.transferReview={id:"old-review"};
  const job=h.context.actOnTransfer("approve");h.context.invalidatePaymentInput();h.context.transferReview={id:"new-review"};h.get("#transfer-result").textContent="new draft notice";
  if(outcome==="throw")h.actions[0].reject(Error("old response"));else h.actions[0].resolve(outcome==="success"?{ok:true,value:{hash:"public-original-hash"}}:{ok:false,error:{message:"old response"}});
  await job;assert.equal(h.get("#transfer-result").textContent,"new draft notice");assert.equal(h.get("#transfer-review").open,true);assert.equal(h.get("#send-sheet").open,false);
  assert.equal(h.context.transferReview.id,"new-review");assert.equal(h.context.transferInFlight,false);assert.ok(h.refreshes()>0,"journal readback remains available");
});
test("a submitted transfer receipt after account switch stays in the journal, not the new account notice",async()=>{
  const h=harness();h.context.transferReview={id:"old-review"};const job=h.context.actOnTransfer("approve");
  h.context.activeAccount="account-b";h.context.keyState={locked:false,authenticating:false,revision:3};h.get("#transfer-result").textContent="account-b notice";
  h.actions[0].resolve({ok:true,value:{hash:"original-hash"}});await job;
  assert.equal(h.get("#transfer-result").textContent,"account-b notice");assert.equal(h.refreshes(),1);
});
test("normal default prepare presents existing PQ approval without classic confirmation or automatic signing",async()=>{
  const h=harness(),preparing=h.submit();h.preparations[0].resolve(prepared());await preparing;
  assert.equal(h.get("#transfer-review").open,false);assert.equal(h.actions.length,0);assert.equal(h.approvalPresentations(),1);
  assert.equal(h.context.transferReview,null);assert.equal(h.get("#send-sheet").open,false);assert.match(h.get("#transfer-result").textContent,/separate approval/);assert.equal(h.refreshes(),0);
});
test("submission completion cannot open Send over a newer password or backup dialog",async()=>{
  const h=harness();h.get("#send-sheet").open=false;h.get("#transfer-review").open=true;h.context.transferReview={id:"old-review"};
  const job=h.context.actOnTransfer("approve");h.get("#transfer-review").open=false;h.get("#password-sheet").open=true;
  h.actions[0].resolve({ok:true,value:{hash:"original-hash"}});await job;
  assert.equal(h.get("#send-sheet").open,false);assert.equal(h.get("#password-sheet").open,true);
});
test("editing a pending prepare immediately releases its button for a fresh draft, without releasing the newer request",async()=>{
  const h=harness(),old=h.submit();h.get("#transfer-amount").value="2";h.context.invalidatePaymentInput();
  assert.equal(h.get("#prepare-transfer").disabled,false);const fresh=h.submit();
  h.preparations[0].reject(Error("old error"));await old;assert.equal(h.get("#prepare-transfer").disabled,true);
  h.preparations[1].resolve({ok:false,error:{message:"new draft error"}});await fresh;assert.equal(h.get("#prepare-transfer").disabled,false);
});
test("closing and explicitly reopening the same Send draft cannot revive its previous prepare",async()=>{
  const h=harness(),old=h.submit();h.get("#send-sheet").close();h.get("#open-send").listeners.click();
  h.preparations[0].resolve(prepared());await old;
  assert.equal(h.get("#transfer-review").open,false);assert.equal(h.get("#send-sheet").open,true);assert.equal(h.get("#prepare-transfer").disabled,false);
});

// PUBLIC DOM/API stand-ins drive the actual renderer submit/cancel handlers.
// No account provider, key custody, signer, RPC or actual transfer is imported.
const r15Address="ynx1sj7g39cewyrc63g2clxrrkdywawkuvr9fmrvvt";
const r15URI=`ynx:${r15Address}?chainId=ynx_6423-1&asset=YNXT`;
const r15Parsed=()=>({ok:true,value:{ynxAccount:r15Address,chainId:"ynx_6423-1",asset:"YNXT"}});
test("R15 PUBLIC typed receiving link passes original draft unchanged to PQ preparation without automatic action",async()=>{
  const h=harness();h.get("#transfer-to").value=r15URI;h.get("#transfer-amount").value="125";
  const job=h.submit();assert.equal(h.parses.length,1);assert.equal(h.parses[0].input,r15URI);assert.equal(h.preparations.length,0);
  h.parses[0].resolve(r15Parsed());await new Promise(resolve=>setImmediate(resolve));assert.equal(h.preparations.length,1);
  assert.equal(h.prepareInputs[0].to,r15Address);assert.equal(h.prepareInputs[0].amount,"125");
  h.preparations[0].resolve(prepared());await job;assert.equal(h.get("#transfer-review").open,false);assert.equal(h.actions.length,0);assert.equal(h.approvalPresentations(),1);assert.equal(h.context.transferReview,null);
  assert.equal(h.get("#transfer-to").value,r15URI);assert.equal(h.get("#transfer-amount").value,"125");
});
for(const [name,reply] of [
  ["wrong chain",{ok:true,value:{...r15Parsed().value,chainId:"other-chain"}}],
  ["wrong asset",{ok:true,value:{...r15Parsed().value,asset:"OTHER"}}],
  ["parser refusal",{ok:false,error:{message:"wrong network receiving link"}}],
  ["invalid normalized address",{ok:true,value:{...r15Parsed().value,ynxAccount:"https://other.invalid"}}]
])test(`R15 PUBLIC ${name} never prepares or opens a transfer review`,async()=>{
  const h=harness();h.get("#transfer-to").value=r15URI;const job=h.submit();assert.equal(h.parses.length,1);
  h.parses[0].resolve(reply);await job;assert.equal(h.preparations.length,0);assert.equal(h.actions.length,0);assert.equal(h.get("#transfer-review").open,false);assert.equal(h.get("#transfer-to").value,r15URI);
});
for(const mutation of ["account","draft","lock","dialog","authenticating","key revision","view"])test(`R15 PUBLIC pending recipient parse discarded after ${mutation} changes`,async()=>{
  const h=harness();h.get("#transfer-to").value=r15URI;const job=h.submit();assert.equal(h.parses.length,1);
  if(mutation==="account")h.context.activeAccount="account-b";
  if(mutation==="draft"){h.get("#transfer-amount").value="2";h.context.invalidatePaymentInput();}
  if(mutation==="lock")h.context.keyState={locked:true,authenticating:false,revision:2};
  if(mutation==="dialog")h.get("#send-sheet").close();
  if(mutation==="authenticating")h.context.keyState.authenticating=true;
  if(mutation==="key revision")h.context.keyState.revision++;
  if(mutation==="view")h.context.accountViewRevision++;
  h.get("#transfer-result").textContent="successor notice";h.parses[0].resolve(r15Parsed());await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.preparations.length,0,"retired parser must not enter preparation");await job;
  assert.equal(h.preparations.length,0);assert.equal(h.actions.length,0);assert.equal(h.get("#transfer-review").open,false);assert.equal(h.get("#transfer-result").textContent,"successor notice");
});
test("R15 PUBLIC ordinary address keeps its existing preparation path without recipient parser",async()=>{
  const h=harness(),job=h.submit();assert.equal(h.parses.length,0);assert.equal(h.preparations.length,1);assert.equal(h.prepareInputs[0].to,"ynx1-public-recipient");
  h.preparations[0].resolve(prepared());await job;assert.equal(h.get("#transfer-review").open,false);assert.equal(h.actions.length,0);assert.equal(h.approvalPresentations(),1);
});
test('default Send refuses a legacy preparation response instead of opening classic confirmation',async()=>{
 const h=harness(),job=h.submit();h.preparations[0].resolve({ok:true,value:{id:'legacy',account:'account-a'}});await job;assert.equal(h.actions.length,0);assert.equal(h.approvalPresentations(),0);assert.equal(h.get('#transfer-review').open,false);assert.equal(h.get('#send-sheet').open,true);assert.match(h.get('#transfer-result').textContent,/PQ review unavailable/);
});
test('native amount draft rejects decimal/exponent/leading-zero inputs before parsing or original Main preparation',async()=>{for(const amount of ['1.2','1.25','1e3','01','0','-1']){const f=harness();f.get('#transfer-amount').value=amount;f.get('#transfer-to').value='ynx:PUBLIC';await f.get('#transfer-form').listeners.submit({preventDefault(){}});assert.equal(f.prepareInputs.length,0);assert.equal(f.parses.length,0);assert.equal(f.actions.length,0);assert.match(f.get('#transfer-result').textContent,/positive whole YNXT/);assert.equal(f.get('#transfer-amount').value,amount);}});
test('native amount helper preserves accepted whole string precision; original SDK remains the range authority',()=>{for(const value of ['1','9007199254740993','9223372036854775806'])assert.equal(nativeAmountDraftIssue(value),null);assert.match(nativeAmountDraftIssue('0.00',true),/不会转换或舍入/);const html=readFileSync(new URL('../src/index.html',import.meta.url),'utf8');assert.match(html,/<input id="transfer-amount" inputmode="numeric" placeholder="1"/);assert(html.includes('native-amount-hint'));assert(!/<input id="transfer-amount"[^>]*0\.00/.test(html));});

test('actual invalid Send amount stays unchanged while its warning follows all twelve languages',async()=>{
 const f=harness(),doc=f.context.document;doc.documentElement={};doc.querySelectorAll=()=>[];
 const output=f.get('#transfer-result');output.ownerDocument=doc;output.isConnected=true;
 const locale=initWalletLocale({document:doc}),draft=f.get('#transfer-amount');f.context.setWalletCopy=setWalletCopy;
 draft.value='1.25';f.get('#transfer-to').value='ynx:PUBLIC';await f.submit();
 assert.equal(output.textContent,WALLET_COPY.en[NATIVE_AMOUNT_DRAFT_KEY]);
 for(const language of WALLET_LOCALES){locale.select(language);assert.equal(output.textContent,WALLET_COPY[language][NATIVE_AMOUNT_DRAFT_KEY]);assert.equal(draft.value,'1.25');assert.equal(f.parses.length,0);assert.equal(f.prepareInputs.length,0);assert.equal(f.actions.length,0);if(language!=='en')assert.notEqual(output.textContent,NATIVE_AMOUNT_DRAFT_KEY);}
});
test('normal native Send reports exact signed-ledger amount plus fixed fee boundary',async()=>{
 const {normalizeWalletPQTransferInput}=await import('../src/wallet-pq-transfer-input.mjs');
 const max='9223372036854775806',over='9223372036854775807';
 assert.equal(nativeAmountDraftIssue(max),null);assert.equal(normalizeWalletPQTransferInput({to:'0x'+'22'.repeat(20),amount:max}).amount,max);
 for(const amount of [over,'10000000000000000000','99999999999999999999','123456789012345678901']){
  assert.match(nativeAmountDraftIssue(amount),/maximum.*9223372036854775806.*fee.*1/i);
  assert.throws(()=>normalizeWalletPQTransferInput({to:'0x'+'22'.repeat(20),amount}));
  const f=harness();f.get('#transfer-amount').value=amount;await f.submit();assert.equal(f.get('#transfer-amount').value,amount);assert.equal(f.prepareInputs.length,0);assert.equal(f.actions.length,0);assert.match(f.get('#transfer-result').textContent,/maximum.*9223372036854775806.*fee.*1/i);
 }
});
test('native amount range warning switches locale while retaining the exact entered integer',async()=>{
 const {NATIVE_AMOUNT_RANGE_KEY}=await import('../src/native-amount-draft-ui.mjs');const f=harness(),doc=f.context.document;doc.documentElement={};doc.querySelectorAll=()=>[];
 const output=f.get('#transfer-result');output.ownerDocument=doc;output.isConnected=true;const locale=initWalletLocale({document:doc}),draft=f.get('#transfer-amount');f.context.setWalletCopy=setWalletCopy;
 draft.value='18446744073709551615';await f.submit();
 for(const language of WALLET_LOCALES){locale.select(language);assert.equal(output.textContent,WALLET_COPY[language][NATIVE_AMOUNT_RANGE_KEY]);assert.equal(draft.value,'18446744073709551615');assert.equal(f.prepareInputs.length,0);assert.equal(f.actions.length,0);if(language!=='en')assert.notEqual(output.textContent,NATIVE_AMOUNT_RANGE_KEY);}
});
