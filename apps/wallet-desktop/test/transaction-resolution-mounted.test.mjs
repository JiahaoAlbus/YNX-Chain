import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";
import {projectTransactionResolution,projectPendingTransactions,projectPQOriginalObservation,projectPQEthereumNodeObservation} from "../src/transaction-resolution-display.mjs";
import {appendPQOriginalRecoveryActions} from "../src/wallet-pq-original-recovery-ui.mjs";
import {appendPQProgressActions} from "../src/wallet-pq-progress-ui.mjs";
import {appendPQBroadcastActions} from "../src/wallet-pq-broadcast-ui.mjs";
import {appendPQFinalityActions} from "../src/wallet-pq-finality-ui.mjs";
import {appendPQAccountInitialReviewAction} from '../src/wallet-pq-account-initial-ui.mjs';
const source=await readFile(new URL("../src/renderer.js",import.meta.url),"utf8");
const html=await readFile(new URL("../src/index.html",import.meta.url),"utf8");
const account="0x"+"1".repeat(40),hash="0x"+"2".repeat(64);
const record={account,hash,to:"0x"+"3".repeat(40),amount:"25.0",status:"uncertain",canRetryExact:true};
const unresolved=()=>({hash,account,status:"uncertain",durabilityStatus:"not_found",confirmed:false,consensusFinality:false,canRetryExact:true});
function harness(){
  const ids=new Set([...html.matchAll(/id="([^"]+)"/g)].map(m=>m[1])),nodes=new Map(),reads=[],actions=[],timers=new Set();
  function element(){return {textContent:"",children:[],hidden:false,disabled:false,dataset:{},style:{},append(...items){this.children.push(...items)},replaceChildren(){this.children=[]},addEventListener(type,fn){this[type]=fn},querySelectorAll(tag){return this.children.flatMap(child=>[...(tag==='button'&&typeof child.click==='function'?[child]:[]),...(child.querySelectorAll?.(tag)??[])]);}}}
  const get=selector=>{assert.ok(ids.has(selector.slice(1)),selector);if(!nodes.has(selector))nodes.set(selector,element());return nodes.get(selector)};
  const context={projectTransactionResolution,projectPendingTransactions,projectPQOriginalObservation,projectPQEthereumNodeObservation,document:{querySelector:get,createElement:element},activeAccount:account,keyState:{account,locked:false,revision:1},transactionRevision:0,transactionActionRevision:0,errorText:result=>result.error.message,assetRefreshes:0,historyRefreshes:0,setTimeout:fn=>{timers.add(fn);return fn;},clearTimeout:fn=>timers.delete(fn),
    refreshAssets(){context.assetRefreshes++},transactionHistoryUI:{refresh(){context.historyRefreshes++}},window:{ynxWallet:{pendingTransactions:()=>new Promise((resolve,reject)=>reads.push({resolve,reject})),pqTransactionStatus:h=>new Promise((resolve,reject)=>actions.push({hash:h,pq:true,retry:false,resolve,reject})),transactionStatus:h=>new Promise((resolve,reject)=>actions.push({hash:h,retry:false,resolve,reject})),retryTransaction:h=>new Promise((resolve,reject)=>actions.push({hash:h,retry:true,resolve,reject}))}}};
  const start=source.indexOf("function clearTransactionResolution()"),fallback=source.indexOf("async function refreshTransactions()"),end=source.indexOf("function clearAssetBalance()",fallback);
  // The fragment omits module imports; use the actual helpers and this fixture's
  // document rather than silently losing the whole PQ row to ReferenceError.
  for(const helper of [appendPQOriginalRecoveryActions,appendPQProgressActions,appendPQBroadcastActions,appendPQFinalityActions,appendPQAccountInitialReviewAction])context[helper.name]=options=>helper({...options,document:context.document,...([appendPQOriginalRecoveryActions,appendPQProgressActions,appendPQFinalityActions].includes(helper)?{schedule:context.setTimeout,cancel:context.clearTimeout}:{})});
  const copyHelper=source.match(/function copyUI\([^\n]+/)[0];
  assert.ok(fallback>=0&&end>fallback);runInNewContext(copyHelper+"\n"+source.slice(start>=0?start:fallback,end),context);
  context.clearTransactionResolution??=()=>{context.transactionRevision++;context.transactionActionRevision++;get("#pending-transactions").replaceChildren();get("#transaction-resolution").hidden=true;get("#transaction-resolution-result").textContent=""};
  return {context,get,reads,actions,timers,async load(response={ok:true,value:[record]}){const pending=context.refreshTransactions();reads.at(-1)?.resolve(response);await pending;return get("#pending-transactions").children[0]?.children.filter(item=>typeof item.click==="function")}};
}
test('hung pending reads time out, keep snapshots and physical limit, then recover without replay',async()=>{
 const h=harness();await h.load({ok:true,value:[{...record,canRetryExact:false}]});const oldRow=h.get('#pending-transactions').children[0];
 const first=h.context.refreshTransactions();assert.equal(h.reads.length,2);assert.equal(h.timers.size,1);[...h.timers][0]();await first;
 assert.equal(h.get('#pending-transactions').children[0],oldRow);assert.match(h.get('#transaction-resolution-result').textContent,/previous results/);assert.equal(h.get('#refresh-pending-transactions').disabled,false);assert(oldRow.children.filter(x=>typeof x.click==='function').every(x=>x.disabled));
 const second=h.context.refreshTransactions();assert.equal(h.reads.length,3);[...h.timers][0]();await second;
 await h.context.refreshTransactions();assert.equal(h.reads.length,3);assert.match(h.get('#transaction-resolution-result').textContent,/still running/i);
 h.context.clearTransactionResolution();h.context.activeAccount='0x'+'4'.repeat(40);h.context.keyState.revision++;h.reads[1].resolve({ok:true,value:[record]});await Promise.resolve();await Promise.resolve();
 const fresh=h.context.refreshTransactions();assert.equal(h.reads.length,4);const other={...record,account:h.context.activeAccount,canRetryExact:false};h.reads[3].resolve({ok:true,value:[other]});await fresh;assert.equal(h.get('#pending-transactions').children.length,1);assert.equal(h.actions.length,0);
 h.reads[2].resolve({ok:true,value:[record]});await Promise.resolve();await Promise.resolve();assert.equal(h.get('#pending-transactions').children.length,1);assert.equal(h.actions.length,0);
});
test('late timed-out pending read cannot repaint after Wallet locks',async()=>{
 const h=harness(),pending=h.context.refreshTransactions();assert.equal(h.reads.length,1);[...h.timers][0]();await pending;
 h.context.keyState.locked=true;h.context.keyState.revision++;h.context.clearTransactionResolution();h.reads[0].resolve({ok:true,value:[record]});await Promise.resolve();await Promise.resolve();
 assert.equal(h.get('#pending-transactions').children.length,0);assert.equal(h.get('#transaction-resolution').hidden,true);assert.equal(h.actions.length,0);
});
test('PUBLIC local PQ progress reads remain physically bounded across refreshed rows',async()=>{
 const h=harness(),pending=[],work=[];h.context.keyState.account=account;h.context.window.ynxWallet.readPQProgress=value=>new Promise(resolve=>pending.push({value,resolve}));
 try{for(let i=0;i<3;i++){const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false,resultStorageConfirmed:true,resultHeldInMemory:false}]});work.push(buttons.find(b=>/Check local submission record/.test(b.textContent)).click());await Promise.resolve();}
  assert.equal(pending.length,2);assert.ok(pending.every(x=>x.value===hash));assert.equal(h.actions.length,0);assert.equal(h.context.assetRefreshes,0);
 }finally{for(const item of pending)item.resolve({ok:false,error:{message:'PUBLIC unavailable'}});await Promise.all(work);}
});
test('PUBLIC timed-out progress and original queries retain shared slots without blocking local save',async()=>{
 const h=harness(),reads=[],queries=[];h.context.keyState.account=account;let saves=0;
 h.context.window.ynxWallet.readPQProgress=value=>new Promise(resolve=>reads.push({value,resolve}));h.context.window.ynxWallet.queryPQSubmission=value=>new Promise(resolve=>queries.push({value,resolve}));
 h.context.window.ynxWallet.flushPQProgressResult=async value=>{saves++;return{ok:true,value:{account,hash:value,stored:true,retryAuthorized:false,clearsOriginal:false,consensusFinality:false}};};
 const row={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true},answer={ok:true,value:[row]};
 const finishRefresh=async()=>{h.reads.at(-1).resolve(answer);for(let j=0;j<10;j++)await Promise.resolve();};
 let buttons=await h.load(answer),first=buttons.find(b=>/Check local submission record/.test(b.textContent)).click();assert.equal(reads.length,1);[...h.timers][0]();await first;await finishRefresh();
 buttons=await h.load(answer);const second=buttons.find(b=>/Query the same PQ submission/.test(b.textContent)).click();assert.equal(queries.length,1);[...h.timers][0]();await second;await finishRefresh();
 buttons=await h.load(answer);await buttons.find(b=>/Check local submission record/.test(b.textContent)).click();assert.equal(reads.length,1);assert.equal(queries.length,1);await finishRefresh();
 buttons=await h.load(answer);await buttons.find(b=>/Save the same held submission result/.test(b.textContent)).click();assert.equal(saves,1);await finishRefresh();
 reads[0].resolve({ok:false,error:{message:'PUBLIC late read'}});for(let j=0;j<10;j++)await Promise.resolve();assert.doesNotMatch(h.get('#transaction-resolution-result').textContent,/PUBLIC late read/);
 buttons=await h.load(answer);const fresh=buttons.find(b=>/Check local submission record/.test(b.textContent)).click();assert.equal(reads.length,2);reads[1].resolve({ok:false,error:{message:'PUBLIC unavailable'}});await fresh;queries[0].resolve({ok:false,error:{message:'PUBLIC unavailable'}});assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC original submission queries remain physically bounded across refreshed rows',async()=>{
 const h=harness(),pending=[],work=[];h.context.keyState.account=account;h.context.window.ynxWallet.queryPQSubmission=value=>new Promise(resolve=>pending.push({value,resolve}));
 try{for(let i=0;i<3;i++){const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false}]});work.push(buttons.find(b=>/Query the same PQ submission/.test(b.textContent)).click());await Promise.resolve();}
  assert.equal(pending.length,2);assert.ok(pending.every(x=>x.value===hash));assert.equal(h.actions.length,0);assert.equal(h.context.assetRefreshes,0);
 }finally{for(const item of pending)item.resolve({ok:false,error:{message:'PUBLIC unavailable'}});await Promise.all(work);}
});
test('PUBLIC timed-out original submission queries retain physical slots until actual completion',async()=>{
 const h=harness(),pending=[];h.context.keyState.account=account;h.context.window.ynxWallet.queryPQSubmission=value=>new Promise(resolve=>pending.push({value,resolve}));
 const row={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false},answer={ok:true,value:[row]};
 for(let i=0;i<2;i++){
  const buttons=await h.load(answer),work=buttons.find(b=>/Query the same PQ submission/.test(b.textContent)).click();assert.equal(pending.length,i+1);assert.equal(h.timers.size,1);[...h.timers][0]();await work;
  h.reads.at(-1).resolve(answer);for(let j=0;j<10;j++)await Promise.resolve();
 }
 let buttons=await h.load(answer);await buttons.find(b=>/Query the same PQ submission/.test(b.textContent)).click();assert.equal(pending.length,2);h.reads.at(-1).resolve(answer);for(let j=0;j<10;j++)await Promise.resolve();
 pending[0].resolve({ok:false,error:{message:'PUBLIC late'}});for(let j=0;j<10;j++)await Promise.resolve();assert.doesNotMatch(h.get('#transaction-resolution-result').textContent,/PUBLIC late/);
 buttons=await h.load(answer);const fresh=buttons.find(b=>/Query the same PQ submission/.test(b.textContent)).click();assert.equal(pending.length,3);pending[2].resolve({ok:false,error:{message:'PUBLIC unavailable'}});await fresh;pending[1].resolve({ok:false,error:{message:'PUBLIC unavailable'}});assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC original submission and Ethereum local checks share the same physical slots',async()=>{
 const h=harness(),pending=[],work=[];h.context.keyState.account=account;h.context.window.ynxWallet.queryPQSubmission=value=>new Promise(resolve=>pending.push({value,resolve}));
 const unknown={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false},ethereum={...unknown,kind:'pq-ethereum-value',status:'pq-signed-unsubmitted'};
 try{let buttons=await h.load({ok:true,value:[unknown]});work.push(buttons.find(b=>/Query the same PQ submission/.test(b.textContent)).click());
  buttons=await h.load({ok:true,value:[ethereum]});work.push(buttons.find(b=>/Check local original/.test(b.textContent)).click());
  buttons=await h.load({ok:true,value:[unknown]});work.push(buttons.find(b=>/Query the same PQ submission/.test(b.textContent)).click());await Promise.resolve();
  assert.equal(pending.length,1);assert.equal(h.actions.length,1);assert.equal(pending[0].value,hash);assert.equal(h.actions[0].hash,hash);
 }finally{for(const item of pending)item.resolve({ok:false,error:{message:'PUBLIC unavailable'}});for(const action of h.actions)action.resolve({ok:false,error:{message:'PUBLIC unavailable'}});await Promise.all(work);}
});
test('PUBLIC ordinary PQ original checks remain physically bounded across refreshed rows',async()=>{
 const h=harness(),work=[];
 try{for(let i=0;i<3;i++){const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-signed-unsubmitted',canRetryExact:false}]});work.push(buttons.find(b=>/Check original \(read only\)/.test(b.textContent)).click());await Promise.resolve();}
  assert.equal(h.actions.length,2);assert.ok(h.actions.every(a=>a.hash===hash&&a.pq));assert.equal(h.context.assetRefreshes,0);
 }finally{for(const action of h.actions)action.resolve({ok:false,error:{message:'PUBLIC unavailable'}});await Promise.all(work);}
});
test('PUBLIC timed-out typed and Ethereum original queries share physical slots until settlement',async()=>{
 const h=harness(),typed={account,hash,kind:'pq-typed-action',operationId:'PUBLIC-typed',status:'pq-signed-unsubmitted',canRetryExact:false},ethereum={...typed,kind:'pq-ethereum-value',operationId:'PUBLIC-ethereum'};
 let buttons=await h.load({ok:true,value:[typed]});assert.match(h.get('#pending-transactions').children[0].children.map(x=>x.textContent).join(' '),/observation may be saved locally/);const first=buttons.find(b=>/Check original \(read only\)/.test(b.textContent)).click();assert.equal(h.actions.length,1);assert.equal(h.timers.size,1);[...h.timers][0]();await first;
 buttons=await h.load({ok:true,value:[ethereum]});const second=buttons.find(b=>/Check local original/.test(b.textContent)).click();assert.equal(h.actions.length,2);assert.equal(h.timers.size,1);[...h.timers][0]();await second;
 h.context.activeAccount='0x'+'9'.repeat(40);h.context.keyState.revision++;const changed={...typed,account:h.context.activeAccount,hash:'0x'+'8'.repeat(64)};
 buttons=await h.load({ok:true,value:[changed]});await buttons.find(b=>/Check original \(read only\)/.test(b.textContent)).click();assert.equal(h.actions.length,2);
 h.actions[0].resolve({ok:false,error:{message:'PUBLIC late observation'}});await Promise.resolve();await Promise.resolve();assert.doesNotMatch(h.get('#transaction-resolution-result').textContent,/PUBLIC late observation/);
 buttons=await h.load({ok:true,value:[changed]});const fresh=buttons.find(b=>/Check original \(read only\)/.test(b.textContent)).click();assert.equal(h.actions.length,3);assert.equal(h.actions[2].hash,changed.hash);
 h.actions[2].resolve({ok:false,error:{message:'PUBLIC unavailable'}});await fresh;h.actions[1].resolve({ok:false,error:{message:'PUBLIC unavailable'}});assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC ordinary PQ original check refuses a pending authentication transition',async()=>{
 const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-signed-unsubmitted',canRetryExact:false}]}),check=buttons.find(b=>/Check original \(read only\)/.test(b.textContent));
 h.context.keyState.authenticating=true;await check.click();assert.equal(h.actions.length,0);
});
test('PUBLIC original recovery buttons visibly disable during authentication or account mismatch',async()=>{
 for(const status of ['pq-save-unconfirmed','pq-submission-unknown'])for(const state of [{account,authenticating:true},{account:'0x'+'9'.repeat(40),authenticating:false}]){
  const h=harness();Object.assign(h.context.keyState,state);
  const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status,canRetryExact:false,...(status==='pq-submission-unknown'?{resultStorageConfirmed:false,resultHeldInMemory:true}:{})}]});
  assert.ok(buttons.length>0);assert.ok(buttons.every(button=>button.disabled));assert.equal(h.actions.length,0);
 }
});
test('normal renderer shows PQ stored custody with bound read and separate broadcast review, no retry save or signing',async()=>{
 const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-transfer',operationId:'QA-original',status:'pq-signed-unsubmitted',canRetryExact:false}]});
 assert.equal(buttons.length,5);assert.ok(buttons.some(button=>/read only/.test(button.textContent)));assert.ok(buttons.some(button=>/Review broadcast/.test(button.textContent)));assert.ok(buttons.some(button=>/Collect proof evidence/.test(button.textContent)));assert.equal(buttons.filter(button=>button.hidden).length,1);assert.equal(h.actions.length,0);assert.equal(h.context.assetRefreshes,0);
 const text=h.get('#pending-transactions').children[0].children.map(x=>x.textContent).join(' ');assert.match(text,/not submitted/);assert.match(text,/Not chain confirmation/);
});
test('mounted native custody check says no network or signature verification and never refreshes balance',async()=>{
 const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-transfer',operationId:'QA-original',status:'pq-signed-unsubmitted',canRetryExact:false}]}),pending=buttons.find(button=>/read only/.test(button.textContent)).click();
 h.actions[0].resolve({ok:true,value:{account,hash,kind:'pq-transfer',outcome:'original-retained-locally',networkQueryPerformed:false,signatureVerified:false,clearsOriginal:false,retryAuthorized:false,consensusFinality:false}});await pending;
 assert.match(h.get('#transaction-resolution-result').textContent,/Custody check only; no signature verification, chain query/);assert.equal(h.context.assetRefreshes,0);assert.equal(h.context.historyRefreshes,0);assert.equal(h.actions.length,1);
});
test('mounted initial registration exposes custody and separate preview, not actual send or finality',async()=>{
 const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-account-initial',operationId:'PUBLIC-birth-once',status:'pq-signed-unsubmitted',canRetryExact:false}]});
 assert.equal(buttons.length,2);assert(buttons.some(b=>/separate approval/.test(b.textContent)));assert(buttons.some(b=>/read only/.test(b.textContent)));const text=h.get('#pending-transactions').children[0].children.map(n=>n.textContent).join(' ');assert.match(text,/initial registration original \(not admitted\)/);assert.doesNotMatch(text,/PQ account migration/);assert.equal(h.actions.length,0);
 const pending=buttons.find(b=>/read only/.test(b.textContent)).click();h.actions[0].resolve({ok:true,value:{account,hash,kind:'pq-account-initial',outcome:'original-retained-locally',networkQueryPerformed:false,signatureVerified:false,retryAuthorized:false,clearsOriginal:false,consensusFinality:false}});await pending;assert.match(h.get('#transaction-resolution-result').textContent,/Custody check only/);assert.equal(h.context.assetRefreshes,0);
});
test('PQ read uses original hash once and not-found never clears custody, refreshes assets, or calls legacy receipt transport',async()=>{
 const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-transfer',operationId:'QA-original',status:'pq-signed-unsubmitted',canRetryExact:false}]}),check=buttons.find(button=>/read only/.test(button.textContent)),pending=check.click();await check.click();assert.equal(h.actions.length,1);assert.equal(h.actions[0].hash,hash);assert.equal(h.actions[0].pq,true);assert.equal(h.actions[0].retry,false);
 h.actions[0].resolve({ok:true,value:{account,hash,kind:'pq-transfer',outcome:'not-found-observed',clearsOriginal:false,retryAuthorized:false,consensusFinality:false}});await pending;assert.match(h.get('#transaction-resolution-result').textContent,/UNKNOWN retained/);assert.equal(h.context.assetRefreshes,0);assert.equal(h.context.historyRefreshes,0);assert.equal(h.reads.length,1);
});
test('PQ locked, detached and late-result UI cannot dispatch or paint another account',async()=>{
 for(const boundary of ['locked','detached','late']){const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-migration',operationId:'QA-original',status:'pq-signed-unsubmitted',canRetryExact:false}]}),check=buttons.find(button=>/Check original \(read only\)/.test(button.textContent));assert.ok(check);
  if(boundary==='locked')h.context.keyState.locked=true;if(boundary==='detached')h.context.clearTransactionResolution();const pending=check.click();
  if(boundary==='late'){h.context.keyState.revision++;h.actions[0].resolve({ok:true,value:{account,hash,kind:'pq-migration',outcome:'local-inclusion-durable',clearsOriginal:false,retryAuthorized:false,consensusFinality:false}});}else assert.equal(h.actions.length,0);
  await pending;assert.equal(h.get('#transaction-resolution-result').textContent,'');assert.equal(h.context.assetRefreshes,0);
 }
});
test('r5 actual normal renderer saves original without check retry or signer and reports only local custody',async()=>{
 const h=harness(),saves=[],retention={scope:'operation-memory',durable:false,originalCause:null,storageCause:null};h.context.window.ynxWallet.saveTransactionOriginal=value=>new Promise(resolve=>saves.push({value,resolve}));
 const [save]=await h.load({ok:true,value:[{...record,status:'signed_unpersisted',canRetryExact:false,localRetention:retention}]});assert.match(save.textContent,/Save original locally/);const pending=save.click();await save.click();assert.equal(saves.length,1);assert.equal(saves[0].value,hash);assert.equal(h.actions.length,0);
 saves[0].resolve({ok:true,value:{account,hash,savedLocally:true,submitted:false,confirmed:false}});await pending;assert.match(h.get('#transaction-resolution-result').textContent,/Saved locally/);assert.equal(h.context.assetRefreshes,0);assert.equal(h.actions.length,0);h.reads.at(-1)?.resolve({ok:true,value:[{...record,canRetryExact:false}]});
});
test('r6 actual save finally refresh does not confuse retry denial with missing signature',async()=>{
 const h=harness(),saves=[],retention={scope:'operation-memory',durable:false,originalCause:null,storageCause:null};
 h.context.window.ynxWallet.saveTransactionOriginal=value=>new Promise(resolve=>saves.push({value,resolve}));
 const [save]=await h.load({ok:true,value:[{...record,status:'signed_unpersisted',canRetryExact:false,localRetention:retention}]});
 const pending=save.click();saves[0].resolve({ok:true,value:{account,hash,savedLocally:true,submitted:false,confirmed:false}});await pending;
 assert.equal(h.reads.length,2,'the actual save finally schedules the normal inventory refresh');
 h.reads[1].resolve({ok:true,value:[{...record,canRetryExact:false}]});await new Promise(resolve=>setImmediate(resolve));
 const row=h.get('#pending-transactions').children[0],text=row.children.map(x=>x.textContent).join(' ');
 assert.doesNotMatch(text,/no original signed bytes|signature.*missing|签名.*丢|没有原签名/i);
 assert.match(text,/retry.*unavailable|不允许.*重试/i);assert.match(h.get('#transaction-resolution-result').textContent,/Saved locally/);
 assert.equal(row.children.filter(x=>typeof x.click==='function').length,1);assert.equal(h.actions.length,0);assert.equal(h.context.assetRefreshes,0);
});
test('r6 legacy check-only row uses truthful neutral no-retry wording without dispatch',async()=>{
 const h=harness(),buttons=await h.load({ok:true,value:[{...record,canRetryExact:false}]});
 const text=h.get('#pending-transactions').children[0].children.map(x=>x.textContent).join(' ');
 assert.doesNotMatch(text,/no original signed bytes|signature.*missing/i);assert.match(text,/retry.*unavailable|不允许.*重试/i);
 assert.equal(buttons.length,1);assert.equal(h.actions.length,0);
});
for(const boundary of ['lock','account','failure'])test(`r5 actual save button ${boundary} never replaces original with false success`,async()=>{
 const h=harness(),saves=[],retention={scope:'operation-memory',durable:false,originalCause:null,storageCause:null};h.context.window.ynxWallet.saveTransactionOriginal=()=>new Promise(resolve=>saves.push(resolve));
 const [save]=await h.load({ok:true,value:[{...record,status:'signed_unpersisted',canRetryExact:false,localRetention:retention}]});const pending=save.click();
 if(boundary==='lock'){h.context.keyState.locked=true;h.context.keyState.revision++}if(boundary==='account')h.context.clearTransactionResolution();
 saves[0](boundary==='failure'?{ok:false,error:{message:'QA_SAVE_FAILED'}}:{ok:true,value:{account,hash,savedLocally:true,submitted:false,confirmed:false}});await pending;
 assert.doesNotMatch(h.get('#transaction-resolution-result').textContent,/Saved locally/);assert.equal(h.actions.length,0);if(boundary==='failure')h.reads.at(-1)?.resolve({ok:true,value:[{...record,status:'signed_unpersisted',canRetryExact:false,localRetention:retention}]});
});
test("r4 actual renderer shows local-only original and no actionable retry/check buttons",async()=>{
 const h=harness(),localRetention={scope:'operation-memory',durable:false,originalCause:{name:'Error',code:null,message:'QA_PRODUCER'},storageCause:{name:'Error',code:null,message:'QA_STORAGE'}};
 const buttons=await h.load({ok:true,value:[{...record,status:'signed_unpersisted',canRetryExact:false,localRetention}]});assert.equal(buttons.length,1);assert.match(buttons[0].textContent,/Save original locally/);
 const content=h.get('#pending-transactions').children[0].children.map(x=>x.textContent).join(' ');assert.match(content,/Keep Wallet running|keep Wallet running/);assert.match(content,/QA_PRODUCER/);assert.match(content,/QA_STORAGE/);assert.equal(h.actions.length,0);
});
test("account event clears stale resolution entry and original journal remains untouched",()=>{const body=source.slice(source.indexOf('function renderAccount(payload) {'),source.indexOf('\n}',source.indexOf('function renderAccount(payload) {')));assert.match(body,/clearAssetBalance\(\)/);assert.match(body,/clearTransactionResolution\(\)/);const h=harness();h.get("#transaction-resolution-result").textContent="old";h.context.clearTransactionResolution();assert.equal(h.get("#transaction-resolution-result").textContent,"");assert.equal(h.get("#transaction-resolution").hidden,true);assert.equal(h.actions.length,0);});
test("missing account never requests a transaction journal",async()=>{const h=harness();h.context.activeAccount=null;const pending=h.context.refreshTransactions();h.reads[0]?.resolve({ok:true,value:[]});await pending;assert.equal(h.reads.length,0);});
test("late journal exceptions cannot update another account",async()=>{const h=harness(),pending=h.context.refreshTransactions();h.context.activeAccount="other";h.reads[0].reject(Error("old"));await pending;assert.equal(h.get("#transaction-resolution-result").textContent,"");});
test("detached stale buttons cannot dispatch read or retry after same-account return",async()=>{const h=harness(),buttons=await h.load();h.context.clearTransactionResolution();const pending=buttons.map(button=>button.click());assert.equal(h.actions.length,0);await Promise.all(pending);});
test("locked direct retry handler never sends while public receipt check still works",async()=>{const h=harness(),[check,retry]=await h.load();h.context.keyState.locked=true;const denied=retry.click();assert.equal(h.actions.length,0);await denied;const pending=check.click();assert.equal(h.actions[0].retry,false);h.actions[0].resolve({ok:true,value:unresolved()});await pending;assert.equal(h.actions.length,1);});
test("duplicate click while receipt read is pending is single-use",async()=>{const h=harness(),[check]=await h.load(),pending=check.click(),duplicate=check.click();assert.equal(h.actions.length,1);await duplicate;h.actions[0].resolve({ok:true,value:unresolved()});await pending;assert.match(h.get("#transaction-resolution-result").textContent,/still unavailable/);});
for(const boundary of ["account-event","key-revision","newer-read"]){test(`late recovery success and exceptions stay silent after ${boundary}`,async()=>{for(const thrown of [false,true]){const h=harness(),[check]=await h.load(),pending=check.click();
  if(boundary==="account-event")h.context.clearTransactionResolution();else if(boundary==="key-revision")h.context.keyState.revision++;else{await (await h.load())[0].click();}
  const before=h.get("#transaction-resolution-result").textContent,beforeHistory=h.context.historyRefreshes;
  if(thrown)h.actions[0].reject(Error("old"));else h.actions[0].resolve({ok:true,value:completed()});
  await pending;assert.equal(h.get("#transaction-resolution-result").textContent,before);assert.equal(h.context.assetRefreshes,0);assert.equal(h.context.historyRefreshes,beforeHistory);
  if(boundary==="key-revision")assert.equal(check.disabled,false);
}});}
test("current confirmed recovery updates balance/history but does not claim consensus finality",async()=>{const h=harness(),[check]=await h.load(),pending=check.click();h.actions[0].resolve({ok:true,value:completed()});await pending;assert.match(h.get("#transaction-resolution-result").textContent,/Consensus finality is not established/);assert.equal(h.context.assetRefreshes,1);assert.equal(h.context.historyRefreshes,1);assert.equal(h.actions[0].hash,hash);});
const completed=()=>({hash,account,status:"confirmed",confirmed:true,successful:true,actualFee:"1.0",blockNumber:"0x1",confirmationScope:"local-snapshot",consensusFinality:false,canRetryExact:false});
for(const [name,change] of [
  ["another account",value=>({...value,account:"0x"+"4".repeat(40)})],
  ["another hash",value=>({...value,hash:"0x"+"5".repeat(64)})],
  ["truthy confirmed",value=>({...value,confirmed:"true"})],
  ["truthy success",value=>({...value,successful:"false"})],
  ["status mismatch",value=>({...value,status:"failed"})],
  ["consensus claim",value=>({...value,consensusFinality:true})],
  ["wrong scope",value=>({...value,confirmationScope:"consensus"})],
  ["missing block",value=>{delete value.blockNumber;return value}],
  ["zero block",value=>({...value,blockNumber:"0x0"})],
  ["invalid fee",value=>({...value,actualFee:"NaN"})],
  ["retryable completed transaction",value=>({...value,canRetryExact:true})],
  ["raw bytes in display DTO",value=>({...value,raw:"not-public"})],
])test(`mounted recovery rejects ${name} without completed facts or asset refresh`,async()=>{
  const h=harness(),[check]=await h.load(),pending=check.click();
  h.actions[0].resolve({ok:true,value:change(completed())});await pending;
  assert.equal(h.context.assetRefreshes,0);
  assert.match(h.get("#transaction-resolution-result").textContent,/could not be checked/);
});
test("mounted recovery rejects truthy IPC success",async()=>{const h=harness(),[check]=await h.load(),pending=check.click();h.actions[0].resolve({ok:"true",value:completed()});await pending;assert.equal(h.context.assetRefreshes,0);assert.match(h.get("#transaction-resolution-result").textContent,/could not be checked/);});
test("mounted original exact retry remains unresolved until receipt verification",async()=>{const h=harness(),[,retry]=await h.load(),pending=retry.click();h.actions[0].resolve({ok:true,value:{hash,account,status:"submitted",confirmed:false,retriedExactBytes:true}});await pending;assert.equal(h.context.assetRefreshes,0);assert.match(h.get("#transaction-resolution-result").textContent,/still unavailable/);assert.equal(h.actions.length,1);assert.equal(h.actions[0].retry,true);assert.equal(h.actions[0].hash,hash);});
test("mounted original durable pending result does not claim completion",async()=>{const h=harness(),[check]=await h.load(),pending=check.click();h.actions[0].resolve({ok:true,value:{...unresolved(),status:"pending_durable",durabilityStatus:"pending_durable"}});await pending;assert.equal(h.context.assetRefreshes,0);assert.match(h.get("#transaction-resolution-result").textContent,/has not been mined/);});
test("mounted completed original retry refreshes without rebroadcasting from UI",async()=>{const h=harness(),[,retry]=await h.load(),pending=retry.click();h.actions[0].resolve({ok:true,value:completed()});await pending;assert.equal(h.context.assetRefreshes,1);assert.equal(h.actions.length,1);assert.match(h.get("#transaction-resolution-result").textContent,/Consensus finality is not established/);});
for(const [name,change] of [
  ["foreign account",value=>({...value,account:"0x"+"4".repeat(40)})],
  ["invalid hash",value=>({...value,hash:"not-a-hash"})],
  ["truthy retry flag",value=>({...value,canRetryExact:"false"})],
  ["raw bytes",value=>({...value,raw:"not-public"})],
  ["zero amount",value=>({...value,amount:"0.0"})],
  ["self recipient",value=>({...value,to:account})],
  ["unknown status",value=>({...value,status:"invented"})],
])test(`pending inventory rejects ${name} before rendering action buttons`,async()=>{const h=harness();await h.load({ok:true,value:[change({...record})]});assert.equal(h.get("#pending-transactions").children.length,0);assert.match(h.get("#transaction-resolution-result").textContent,/journal is unavailable/);assert.equal(h.actions.length,0);});
test("pending inventory never runs a custom iterator",async()=>{const h=harness();let calls=0;const rows=[record];rows[Symbol.iterator]=function*(){calls++;yield record};await h.load({ok:true,value:rows});assert.equal(calls,0);assert.equal(h.get("#pending-transactions").children.length,0);});
test("pending inventory never runs indexed accessors",async()=>{const h=harness();let calls=0;const rows=[record];Object.defineProperty(rows,0,{get(){calls++;return record}});await h.load({ok:true,value:rows});assert.equal(calls,0);assert.equal(h.get("#pending-transactions").children.length,0);});
test("pending inventory cannot retain actions for rows rejected after a valid first row",async()=>{const h=harness();await h.load({ok:true,value:[record,{...record,account:"other"}]});assert.equal(h.get("#pending-transactions").children.length,0);});
test("pending inventory cannot execute record getters",async()=>{const h=harness();let calls=0;const value={...record};Object.defineProperty(value,"hash",{get(){calls++;return hash}});await h.load({ok:true,value:[value]});assert.equal(calls,0);assert.equal(h.get("#pending-transactions").children.length,0);});
test("mutating source inventory after mount cannot retarget check or exact retry",async()=>{for(const index of [0,1]){const h=harness(),value={...record},buttons=await h.load({ok:true,value:[value]});value.hash="other";value.account="other";const pending=buttons[index].click();assert.equal(h.actions.at(-1).hash,hash);assert.equal(h.actions.at(-1).retry,index===1);h.actions.at(-1).resolve({ok:true,value:unresolved()});await pending;assert.equal(h.actions.length,1);}});
test("legacy original inventory shows check-only note without recreating signature",async()=>{const h=harness(),buttons=await h.load({ok:true,value:[{...record,canRetryExact:false}]});assert.equal(buttons.length,1);const note=h.get("#pending-transactions").children[0].children.at(-1).textContent;assert.doesNotMatch(note,/no original signed bytes/);assert.match(note,/Retry is unavailable/);assert.equal(h.actions.length,0);});
test("malformed replacement inventory retires old visible actions",async()=>{const h=harness(),[oldCheck]=await h.load();await h.load({ok:true,value:[{...record,amount:"invalid"}]});assert.equal(h.get("#pending-transactions").children.length,0);await oldCheck.click();assert.equal(h.actions.length,0);});
test("real recovery panel provides an explicit pending-inventory refresh control",()=>{assert.match(html,/<button[^>]+id="refresh-pending-transactions"[^>]*>Refresh pending transactions<\/button>/);});
test("failed startup inventory can be refreshed without account change or a transaction retry",async()=>{const h=harness();await h.load({ok:false,error:{code:"TEMPORARY",message:"Read unavailable"}});const button=h.get("#refresh-pending-transactions");assert.equal(button.disabled,false);const pending=button.click();assert.equal(h.reads.length,2);assert.equal(button.disabled,true);h.reads.at(-1).resolve({ok:true,value:[record]});await pending;assert.equal(button.disabled,false);assert.equal(h.get("#pending-transactions").children.length,1);assert.equal(h.actions.length,0);});
test('successful empty recovery read clears the prior read failure without sending or claiming finality',async()=>{
 assert.match(html,/<p id="transaction-journal-preservation" hidden>Keep this Wallet profile and journal unchanged/);assert.match(html,/Do not delete records, install an older version over it, or resend an unknown operation/);
 const h=harness();await h.load({ok:false,error:{code:'TRANSACTION_JOURNAL_INVALID'}});assert.equal(h.get('#transaction-resolution').hidden,false);assert.equal(h.get('#transaction-journal-preservation').hidden,false);
 const retry=h.context.refreshTransactions();h.reads.at(-1).resolve({ok:true,value:[]});await retry;
 assert.equal(h.get('#transaction-resolution-result').textContent,'');assert.equal(h.get('#transaction-resolution').hidden,true);assert.equal(h.get('#transaction-journal-preservation').hidden,true);assert.equal(h.actions.length,0);
});
test('successful automatic recovery after malformed rows clears only the old read error',async()=>{
 const h=harness();await h.load({ok:true,value:[{...record,account:'wrong'}]});assert.match(h.get('#transaction-resolution-result').textContent,/journal is unavailable/);
 await h.load({ok:true,value:[record]});assert.equal(h.get('#transaction-resolution-result').textContent,'');assert.equal(h.get('#pending-transactions').children.length,1);assert.equal(h.actions.length,0);
 h.get('#transaction-resolution-result').textContent='Original check still pending';await h.load({ok:true,value:[record]});assert.equal(h.get('#transaction-resolution-result').textContent,'Original check still pending');
});
test("duplicate refresh clicks do not dispatch concurrent inventory reads",async()=>{const h=harness();await h.load();const button=h.get("#refresh-pending-transactions"),pending=button.click();await button.click();assert.equal(h.reads.length,2);h.reads.at(-1).resolve({ok:true,value:[record]});await pending;assert.equal(button.disabled,false);});
test("old refresh completion cannot enable the newer account's pending read",async()=>{const h=harness();await h.load();const button=h.get("#refresh-pending-transactions"),old=button.click();h.context.clearTransactionResolution();const fresh=h.context.refreshTransactions();h.reads[1].resolve({ok:true,value:[record]});await old;assert.equal(button.disabled,true);h.reads[2].resolve({ok:true,value:[record]});await fresh;assert.equal(button.disabled,false);});
test("refresh remains public while locked and performs no retry or signing",async()=>{const h=harness();await h.load();h.context.keyState.locked=true;const pending=h.get("#refresh-pending-transactions").click();h.reads.at(-1).resolve({ok:true,value:[record]});await pending;assert.equal(h.actions.length,0);assert.equal(h.get("#pending-transactions").children[0].children.filter(n=>n.click)[1].disabled,true);});
test("cleared account cannot dispatch a detached refresh control",async()=>{const h=harness();await h.load();h.context.activeAccount=null;h.context.clearTransactionResolution();await h.get("#refresh-pending-transactions").click();assert.equal(h.reads.length,1);assert.equal(h.get("#refresh-pending-transactions").disabled,true);});
test('PUBLIC Ethereum original offers a local-only check of the same saved original',async()=>{
 const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false}]});
 const check=buttons.find(button=>/Check local original/.test(button.textContent));assert.ok(check);
 const pending=check.click();await check.click();assert.equal(h.actions.length,1);assert.equal(h.actions[0].hash,hash);assert.equal(h.actions[0].pq,true);
 h.actions[0].resolve({ok:true,value:{account,hash,kind:'pq-ethereum-value',outcome:'original-retained-locally',networkQueryPerformed:false,signatureVerified:false,clearsOriginal:false,retryAuthorized:false,consensusFinality:false}});await pending;
 assert.match(h.get('#transaction-resolution-result').textContent,/Custody check only/);assert.equal(h.context.assetRefreshes,0);assert.equal(h.actions.length,1);
});
test('PUBLIC Ethereum local original check cannot start while locked or from a retired row',async()=>{
 for(const event of ['lock','switch','refresh']){const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false}]}),check=buttons.find(b=>/Check local original/.test(b.textContent));
  if(event==='lock'){h.context.keyState.locked=true;h.context.keyState.revision++;}else if(event==='switch')h.context.activeAccount='0x'+'9'.repeat(40);else{const next=h.context.refreshTransactions();h.reads.at(-1).resolve({ok:true,value:[]});await next;}
  await check.click();assert.equal(h.actions.length,0);
 }
});
test('PUBLIC Ethereum original is shown as local custody with no legacy or broadcast action',async()=>{
 for(const status of ['pq-signed-unsubmitted','pq-save-unconfirmed']){
  const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status,canRetryExact:false}]});
  const row=h.get('#pending-transactions').children[0];assert.ok(row);const text=row.children.map(n=>n.textContent).join(' ');
  assert.match(text,/Ethereum Value/);assert.match(text,status==='pq-save-unconfirmed'?/unconfirmed/i:/locally/i);assert.match(text,/no.*(send|broadcast)/i);assert.equal(buttons.length,2);assert.ok(buttons.every(b=>/same signed original|Reconcile original locally|Check node observation|Check local original/i.test(b.textContent)));assert.equal(h.actions.length,0);
 }
});
test('PUBLIC Ethereum local original check rejects foreign or authority-bearing results',async()=>{
 for(const update of [{account:'0x'+'9'.repeat(40)},{hash:'0x'+'9'.repeat(64)},{retryAuthorized:true},{networkQueryPerformed:true}]){
  const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false}]}),work=buttons.find(b=>/Check local original/.test(b.textContent)).click();
  h.actions[0].resolve({ok:true,value:{account,hash,kind:'pq-ethereum-value',outcome:'original-retained-locally',networkQueryPerformed:false,signatureVerified:false,clearsOriginal:false,retryAuthorized:false,consensusFinality:false,...update}});await work;
  assert.match(h.get('#transaction-resolution-result').textContent,/could not be checked/);assert.equal(h.context.assetRefreshes,0);
 }
});
test('PUBLIC Ethereum local original check discards delayed results after lock, account switch or refresh',async()=>{
 for(const event of ['lock','switch','refresh']){const h=harness(),buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false}]}),work=buttons.find(b=>/Check local original/.test(b.textContent)).click();
  if(event==='lock'){h.context.keyState.locked=true;h.context.keyState.revision++;}else if(event==='switch')h.context.activeAccount='0x'+'9'.repeat(40);else{const next=h.context.refreshTransactions();h.reads.at(-1).resolve({ok:true,value:[]});await next;}
  h.actions[0].resolve({ok:true,value:{account,hash,kind:'pq-ethereum-value',outcome:'original-retained-locally',networkQueryPerformed:false,signatureVerified:false,clearsOriginal:false,retryAuthorized:false,consensusFinality:false}});await work;assert.equal(h.get('#transaction-resolution-result').textContent,'');assert.equal(h.context.assetRefreshes,0);
 }
});
test('PUBLIC overlapping local and node checks retire stale messages but release both controls',async()=>{
 const h=harness(),node=[];h.context.window.ynxWallet.queryPQSubmission=value=>new Promise(resolve=>node.push({value,resolve}));
 const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false}]}),local=buttons.find(b=>/Check local original/.test(b.textContent)),query=buttons.find(b=>/Check node observation/.test(b.textContent));
 const localWork=local.click(),nodeWork=query.click();h.actions[0].resolve({ok:true,value:{account,hash,kind:'pq-ethereum-value',outcome:'original-retained-locally',networkQueryPerformed:false,signatureVerified:false,clearsOriginal:false,retryAuthorized:false,consensusFinality:false}});await localWork;
 assert.equal(h.get('#transaction-resolution-result').textContent,'');assert.equal(local.disabled,false);
 node[0].resolve({ok:true,value:{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',source:'configured-rpc',independentFinality:false,consensusFinality:false,canRetry:false,clearsOriginal:false,observation:'unknown'}});await nodeWork;
 assert.match(h.get('#transaction-resolution-result').textContent,/Node outcome unknown/);assert.equal(query.disabled,false);assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC Ethereum original save and reconcile use only original custody and preserve lock boundary',async()=>{
 const h=harness(),calls=[];h.context.keyState.account=account;h.context.window.ynxWallet.savePQOriginal=async value=>{calls.push(['save',value]);return {ok:true,value:{account,hash,savedLocally:true,submitted:false,confirmed:false}}};h.context.window.ynxWallet.reconcilePQOriginal=async value=>{calls.push(['reconcile',value]);return {ok:true,value:{account,hash,savedLocally:true,submitted:false,confirmed:false}}};
 const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-save-unconfirmed',canRetryExact:false}]});
 h.context.keyState.locked=true;await buttons[0].click();assert.deepEqual(calls,[]);h.context.keyState.locked=false;
 await buttons[1].click();assert.deepEqual(calls,[['reconcile',hash]]);assert.equal(h.actions.length,0);assert.match(h.get('#transaction-resolution-result').textContent,/Same original saved locally/);
});
test('PUBLIC UNKNOWN signing intent shows the original exact facts, no operation buttons',async()=>{
 const h=harness(),signingIntent={operationId:'PUBLIC-eth-original',networkId:'ab'.repeat(32),nativeChainId:'6423',recipient:'0x'+'3'.repeat(40),amountAtoms:'9007199254740993',feeAtoms:'63000',nonce:'3'};
 const buttons=await h.load({ok:true,value:[{hash:null,account,status:'signing_unknown',canRetryExact:false,to:null,amount:null,signingUnknown:true,signingIntent}]});
 const text=h.get('#pending-transactions').children[0].children.map(n=>n.textContent).join(' ');assert.match(text,/Signing outcome unknown/);assert.match(text,/9007199254740993/);assert.match(text,/Maximum fee \(atoms\): 63000/);assert.equal(buttons.length,0);assert.equal(h.actions.length,0);
});
test('PUBLIC mounted UNKNOWN view explains unverified output is held only in memory',async()=>{
 const h=harness(),row={hash:null,account,status:'signing_unknown',canRetryExact:false,to:null,amount:null,signingUnknown:true,unverifiedResultInMemory:true},buttons=await h.load({ok:true,value:[row]});
 const text=h.get('#pending-transactions').children[0].children.map(n=>n.textContent).join(' ');assert.match(text,/held only in this process/);assert.match(text,/does not establish a successful or saved signature/);assert.equal(buttons.length,0);assert.equal(h.actions.length,0);
});
test('PUBLIC mounted original revocation reference does not imply signing outcome',async()=>{
 const h=harness(),row={hash:null,account,status:'signing_unknown',canRetryExact:false,to:null,amount:null,signingUnknown:true,signingOperation:{kind:'pq-revocation',operationId:'PUBLIC-original'}},buttons=await h.load({ok:true,value:[row]});
 const text=h.get('#pending-transactions').children[0].children.map(n=>n.textContent).join(' ');assert.match(text,/PUBLIC-original/);assert.match(text,/does not prove the signing outcome/);assert.equal(buttons.length,0);assert.equal(h.actions.length,0);
});
test('PUBLIC typed original marker reaches the mounted UNKNOWN view with only bound identity and digest',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path'),{FileTransactionIntentStore}=await import('../src/transaction-intent-store.mjs'),{TransactionSubmissions}=await import('../src/transaction-submissions.mjs');
 const directory=await mkdtemp(join(tmpdir(),'ynx-typed-ui-'));t.after(()=>rm(directory,{recursive:true,force:true}));const filePath=join(directory,'journal.json'),intent={version:1,operationId:'PUBLIC-original-typed',account,networkId:'ab'.repeat(32),nativeChainId:'6423',nonce:'9007199254740993',intentDigest:'cd'.repeat(32)};
 await new FileTransactionIntentStore({filePath}).reserveOriginal(account,'pq-typed-action',{intent});const cold=new FileTransactionIntentStore({filePath}),rows=await new TransactionSubmissions({intentStore:cold}).list(account);
 assert.deepEqual(rows[0].typedSigningIntent,intent);assert.equal(rows[0].signingUnknown,true);assert.equal(rows[0].canRetryExact,false);const h=harness(),buttons=await h.load({ok:true,value:rows}),text=h.get('#pending-transactions').children[0].children.map(n=>n.textContent).join(' ');
 for(const value of [intent.operationId,account,intent.networkId,intent.nativeChainId,intent.nonce,intent.intentDigest])assert.ok(text.includes(value));assert.match(text,/Signing outcome unknown/);assert.doesNotMatch(text,/Amount \(atoms\)|Maximum fee|Recipient:/);assert.equal(buttons.length,0);assert.equal(h.actions.length,0);await assert.rejects(cold.assertNoPreparation(account));
});
test('PUBLIC old typed marker remains generic UNKNOWN with no invented details',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path'),{FileTransactionIntentStore}=await import('../src/transaction-intent-store.mjs'),{TransactionSubmissions}=await import('../src/transaction-submissions.mjs');
 const directory=await mkdtemp(join(tmpdir(),'ynx-typed-legacy-'));t.after(()=>rm(directory,{recursive:true,force:true}));const filePath=join(directory,'journal.json');await new FileTransactionIntentStore({filePath}).reserveOriginal(account,'pq-typed-action');const rows=await new TransactionSubmissions({intentStore:new FileTransactionIntentStore({filePath})}).list(account),h=harness(),buttons=await h.load({ok:true,value:rows});
 assert.equal(Object.hasOwn(rows[0],'typedSigningIntent'),false);const text=h.get('#pending-transactions').children[0].children.map(n=>n.textContent).join(' ');assert.match(text,/Signing outcome unknown/);assert.doesNotMatch(text,/Original operation|Intent digest|Amount \(atoms\)/);assert.equal(buttons.length,0);assert.equal(h.actions.length,0);
});
test('PUBLIC typed UNKNOWN projector refuses changed identities, malformed nonce or digest and mixed records',()=>{
 const intent={version:1,operationId:'PUBLIC-original-typed',account,networkId:'ab'.repeat(32),nativeChainId:'6423',nonce:'9007199254740993',intentDigest:'cd'.repeat(32)},row={hash:null,account,status:'signing_unknown',canRetryExact:false,to:null,amount:null,signingUnknown:true,typedSigningIntent:intent};
 assert.deepEqual(projectPendingTransactions({ok:true,value:[row]},account)[0].typedSigningIntent,intent);
 for(const patch of [{account:'0x'+'3'.repeat(40)},{version:2},{networkId:'gg'.repeat(32)},{nativeChainId:'1'},{nonce:'0'},{nonce:'18446744073709551616'},{nonce:'01'},{intentDigest:'no-digest'},{operationId:''},{extra:'not allowed'}])assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,typedSigningIntent:{...intent,...patch}}]},account));
 assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,signingIntent:{}}]},account));assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,canRetryExact:true}]},account));
 const getter={...intent};Object.defineProperty(getter,'intentDigest',{enumerable:true,get(){throw Error('must not invoke')}});assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,typedSigningIntent:getter}]},account),error=>!error.message.includes('must not invoke'));
});
for(const boundary of ['lock','account-switch'])test(`PUBLIC typed UNKNOWN late inventory cannot paint after ${boundary}`,async()=>{
 const intent={version:1,operationId:'PUBLIC-original-typed',account,networkId:'ab'.repeat(32),nativeChainId:'6423',nonce:'3',intentDigest:'cd'.repeat(32)},row={hash:null,account,status:'signing_unknown',canRetryExact:false,to:null,amount:null,signingUnknown:true,typedSigningIntent:intent},h=harness(),operation=h.context.refreshTransactions();
 if(boundary==='lock'){h.context.keyState.locked=true;h.context.clearTransactionResolution();}else h.context.activeAccount='0x'+'3'.repeat(40);
 h.reads[0].resolve({ok:true,value:[row]});await operation;assert.equal(h.get('#pending-transactions').children.length,0);assert.equal(h.actions.length,0);
});
test('PUBLIC typed UNKNOWN service rejects a malformed original marker without exposing or replacing it',async()=>{
 const {TransactionSubmissions}=await import('../src/transaction-submissions.mjs'),marker={kind:'pq-typed-action',intent:{version:1,operationId:'PUBLIC-original',account,networkId:'ab'.repeat(32),nativeChainId:'6423',nonce:'1',intentDigest:'invalid'}};
 const intentStore={localOriginal:()=>null,unresolvedPreparation:async()=>marker};await assert.rejects(new TransactionSubmissions({intentStore}).list(account),{code:'PQ_TYPED_PREPARATION_INVALID'});assert.equal(marker.intent.intentDigest,'invalid');
});
test('same-account native UNKNOWN and archived PQ remain visible as distinct original records without automatic effects',async()=>{
 const h=harness(),pqHash='0x'+'a'.repeat(64),native={...record,canRetryExact:false};
 const terminal={account,hash:pqHash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-finalized-succeeded',canRetryExact:false,resultStorageConfirmed:true,resultHeldInMemory:false,consensusFinality:true,nativeGrant:false};
 const buttons=await h.load({ok:true,value:[native,terminal]});
 const rows=h.get('#pending-transactions').children;assert.equal(rows.length,2);
 assert.match(rows[0].children.map(x=>x.textContent).join(' '),new RegExp(hash));
 assert.match(rows[1].children.map(x=>x.textContent).join(' '),new RegExp(pqHash));
 assert.equal(buttons.length,1);assert.equal(h.actions.length,0);assert.equal(h.context.assetRefreshes,0);
});
for(const failure of ['response','throw'])test(`offline ${failure} retains same-account original as disabled stale snapshot`,async()=>{
 const h=harness(),[oldCheck]=await h.load({ok:true,value:[{...record,canRetryExact:false}]});
 const pending=h.context.refreshTransactions();if(failure==='throw')h.reads.at(-1).reject(Error('PUBLIC offline'));else h.reads.at(-1).resolve({ok:false,error:{message:'PUBLIC offline'}});await pending;
 const rows=h.get('#pending-transactions').children;assert.equal(rows.length,1);assert.match(rows[0].children.map(x=>x.textContent).join(' '),new RegExp(hash));assert.match(h.get('#transaction-resolution-result').textContent,/Last read|上次读取/);
 assert.equal(oldCheck.disabled,true);await oldCheck.click();assert.equal(h.actions.length,0);
});

test('successful refresh replaces stale snapshot and reenables only fresh original actions',async()=>{
 const h=harness(),[old]=await h.load({ok:true,value:[{...record,canRetryExact:false}]});await h.load({ok:false,error:{message:'PUBLIC offline'}});
 const freshHash='0x'+'a'.repeat(64),buttons=await h.load({ok:true,value:[{...record,hash:freshHash,canRetryExact:false}]});
 assert.equal(h.get('#pending-transactions').children.length,1);assert(!h.get('#transaction-resolution-result').textContent.includes('Last read'));assert.equal(buttons[0].disabled,false);
 await old.click();assert.equal(h.actions.length,0);const pending=buttons[0].click();assert.equal(h.actions[0].hash,freshHash);h.actions[0].resolve({ok:false,error:{message:'PUBLIC offline'}});await pending;h.reads.at(-1)?.resolve({ok:true,value:[]});
});
for(const boundary of ['account','lock','revision'])test('offline stale snapshot is fenced by '+boundary,async()=>{
 const h=harness();await h.load({ok:true,value:[{...record,canRetryExact:false}]});const pending=h.context.refreshTransactions();
 if(boundary==='account')h.context.activeAccount='0x'+'4'.repeat(40);else if(boundary==='lock')h.context.keyState.locked=true;else h.context.keyState.revision++;
 h.context.clearTransactionResolution();h.reads.at(-1).reject(Error('PUBLIC late offline'));await pending;assert.equal(h.get('#pending-transactions').children.length,0);assert.equal(h.get('#transaction-resolution-result').textContent,'');
});
test('cold unavailable journal never invents a stale original or last-read time',async()=>{const h=harness();await h.load({ok:false,error:{message:'PUBLIC offline'}});assert.equal(h.get('#pending-transactions').children.length,0);assert(!h.get('#transaction-resolution-result').textContent.includes('Last read'));});
test('PUBLIC Ethereum original reads stay physically bounded across refreshed rows',async()=>{
 const h=harness(),pending=[],work=[];h.context.window.ynxWallet.queryPQSubmission=value=>new Promise(resolve=>pending.push({value,resolve}));
 try{for(let i=0;i<3;i++){const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false}]});work.push(buttons.find(b=>/Check node observation/.test(b.textContent)).click());await Promise.resolve();}
  assert.equal(pending.length,2);assert.ok(pending.every(x=>x.value===hash));assert.equal(h.context.assetRefreshes,0);
 }finally{for(const item of pending)item.resolve({ok:false,error:{message:'PUBLIC unavailable'}});await Promise.all(work);}
});
test('PUBLIC timed-out original reads keep shared slots until actual settlement across account changes',async()=>{
 const h=harness(),nodes=[];h.context.window.ynxWallet.queryPQSubmission=value=>new Promise(resolve=>nodes.push({value,resolve}));
 const row={account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false};
 let buttons=await h.load({ok:true,value:[row]}),first=buttons.find(b=>/Check local original/.test(b.textContent)).click();assert.equal(h.actions.length,1);assert.equal(h.timers.size,1);[...h.timers][0]();await first;assert.match(h.get('#transaction-resolution-result').textContent,/could not be checked/);
 buttons=await h.load({ok:true,value:[row]});const second=buttons.find(b=>/Check node observation/.test(b.textContent)).click();assert.equal(nodes.length,1);assert.equal(h.timers.size,1);[...h.timers][0]();await second;
 h.context.activeAccount='0x'+'9'.repeat(40);h.context.keyState.revision++;const nextRow={...row,account:h.context.activeAccount,hash:'0x'+'8'.repeat(64)};
 buttons=await h.load({ok:true,value:[nextRow]});await buttons.find(b=>/Check local original/.test(b.textContent)).click();assert.equal(h.actions.length,1);assert.equal(nodes.length,1);
 h.actions[0].resolve({ok:true,value:{account,hash,kind:'pq-ethereum-value',outcome:'original-retained-locally',networkQueryPerformed:false,signatureVerified:false,clearsOriginal:false,retryAuthorized:false,consensusFinality:false}});await Promise.resolve();await Promise.resolve();assert.doesNotMatch(h.get('#transaction-resolution-result').textContent,/Same original retained locally/);
 buttons=await h.load({ok:true,value:[nextRow]});const fresh=buttons.find(b=>/Check local original/.test(b.textContent)).click();assert.equal(h.actions.length,2);assert.equal(h.actions[1].hash,nextRow.hash);
 h.actions[1].resolve({ok:false,error:{message:'PUBLIC unavailable'}});await fresh;nodes[0].resolve({ok:false,error:{message:'PUBLIC unavailable'}});assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC Ethereum original query shows only configured node observation and preserves original',async()=>{
 const h=harness(),pending=[];h.context.window.ynxWallet.queryPQSubmission=value=>new Promise(resolve=>pending.push({value,resolve}));
 const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false}]});
 const query=buttons.find(b=>/Check node observation/.test(b.textContent));assert.ok(query);assert.equal(pending.length,0);const work=query.click();assert.equal(pending[0].value,hash);
 pending[0].resolve({ok:true,value:{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',source:'configured-rpc',independentFinality:false,consensusFinality:false,canRetry:false,clearsOriginal:false,observation:'unknown'}});await work;
 assert.match(h.get('#transaction-resolution-result').textContent,/unknown/i);assert.match(h.get('#transaction-resolution-result').textContent,/not proof/i);assert.equal(h.actions.length,0);
});
test('PUBLIC Ethereum node 200 remains observation; mismatched identity is refused',async()=>{
 for(const mismatch of [false,true]){const h=harness(),pending=[];h.context.window.ynxWallet.queryPQSubmission=value=>new Promise(resolve=>pending.push({value,resolve}));const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false}]});const query=buttons.find(b=>/Check node observation/.test(b.textContent)),work=query.click();await query.click();assert.equal(pending.length,1);
 pending[0].resolve({ok:true,value:{account,hash,kind:'pq-ethereum-value',operationId:mismatch?'other':'PUBLIC-eth-original',source:'configured-rpc',independentFinality:false,consensusFinality:false,canRetry:false,clearsOriginal:false,observation:'committed-on-configured-rpc',abciHash:'0x'+'4'.repeat(64),executionHeight:'9007199254740993'}});await work;
 const text=h.get('#transaction-resolution-result').textContent;if(mismatch)assert.match(text,/could not be checked/);else{assert.match(text,/Configured node reports/);assert.match(text,/independent finality is not verified/)}assert.equal(h.actions.length,0);assert.equal(h.context.assetRefreshes,0);
 }
});
test('PUBLIC Ethereum node result is discarded on lock, account switch and fresh snapshot',async()=>{
 for(const event of ['lock','switch','refresh']){const h=harness(),pending=[];h.context.window.ynxWallet.queryPQSubmission=value=>new Promise(resolve=>pending.push({value,resolve}));const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false}]});const query=buttons.find(b=>/Check node observation/.test(b.textContent)),work=query.click();if(event==='lock'){h.context.keyState.locked=true;h.context.keyState.revision++}else if(event==='switch')h.context.activeAccount='0x'+'9'.repeat(40);else {const next=h.context.refreshTransactions();h.reads.at(-1).resolve({ok:true,value:[]});await next;}
 pending[0].resolve({ok:true,value:{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',source:'configured-rpc',independentFinality:false,consensusFinality:false,canRetry:false,clearsOriginal:false,observation:'unknown'}});await work;assert.equal(h.get('#transaction-resolution-result').textContent,'');assert.equal(h.actions.length,0);
 }
});
test('PUBLIC Ethereum node query remains unavailable for locked or unsaved originals',async()=>{
 for(const status of ['pq-signed-unsubmitted','pq-save-unconfirmed']){const h=harness();let queries=0;h.context.keyState.locked=true;h.context.window.ynxWallet.queryPQSubmission=async()=>{queries++;};const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status,canRetryExact:false}]});const query=buttons.find(b=>/Check node observation/.test(b.textContent));if(status==='pq-signed-unsubmitted'){assert.equal(query.disabled,true);await query.click();}else assert.equal(query,undefined);assert.equal(queries,0);}
});
test('PUBLIC Ethereum original displays only exact stored ledger integers without scaling',async()=>{
 const h=harness(),ethereumIntent={networkId:'ab'.repeat(32),recipient:'0x'+'3'.repeat(40),value:'9007199254740993',maximumFee:'2592592569000',nonce:'18446744073709551615'};
 const buttons=await h.load({ok:true,value:[{account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth-original',status:'pq-signed-unsubmitted',canRetryExact:false,ethereumIntent}]});const text=h.get('#pending-transactions').children[0].children.map(n=>n.textContent).join(' ');
 for(const v of ['PUBLIC-eth-original',...Object.values(ethereumIntent)])assert.ok(text.includes(v),v);assert.match(text,/Value \(ledger integer\)/);assert.match(text,/Maximum fee \(ledger integer\)/);assert.doesNotMatch(text,/wei|YNXT/i);assert.equal(buttons.some(b=>/sign|broadcast|retry/i.test(b.textContent)),false);assert.equal(h.actions.length,0);
});
test('PUBLIC original local rejection readback refreshes pending without claiming finality or retry',async()=>{
 const h=harness(),[check]=await h.load(),pending=check.click();h.actions[0].resolve({ok:true,value:{hash,account,status:'local-rejection-saved',confirmed:false,consensusFinality:false,canRetryExact:false}});await pending;
 assert.match(h.get('#transaction-resolution-result').textContent,/rejection.*saved locally/i);assert.match(h.get('#transaction-resolution-result').textContent,/not consensus finality/i);assert.equal(h.context.assetRefreshes,0);assert.equal(h.actions.length,1);assert.equal(h.actions[0].retry,false);assert.equal(h.reads.length,2);h.reads[1].resolve({ok:true,value:[]});await Promise.resolve();await Promise.resolve();
});
test('PUBLIC local rejection readback from old account cannot update current account',async()=>{
 const h=harness(),[check]=await h.load(),pending=check.click();h.context.activeAccount='0x'+'4'.repeat(40);h.context.keyState.revision++;h.context.clearTransactionResolution();h.actions[0].resolve({ok:true,value:{hash,account,status:'local-rejection-saved',confirmed:false,consensusFinality:false,canRetryExact:false}});await pending;
 assert.doesNotMatch(h.get('#transaction-resolution-result').textContent,/rejection.*saved locally/i);assert.equal(h.context.assetRefreshes,0);assert.equal(h.reads.length,1);
});
test('PUBLIC timed-out native check keeps same physical request until settlement and never retries',async()=>{
 const h=harness(),answer={ok:true,value:[{...record,canRetryExact:false}]},buttons=await h.load(answer);assert.match(h.get('#pending-transactions').children[0].children.map(x=>x.textContent).join(' '),/Checking may save.*locally/i);const pending=buttons[0].click();assert.equal(h.actions.length,1);assert.equal(h.timers.size,1);[...h.timers][0]();await pending;
 assert.match(h.get('#transaction-resolution-result').textContent,/may still be running/i);assert.match(h.get('#transaction-resolution-result').textContent,/may save.*local/i);assert.equal(h.context.assetRefreshes,0);
 h.reads.at(-1).resolve(answer);for(let i=0;i<8;i++)await Promise.resolve();const again=await h.load(answer);await again[0].click();assert.equal(h.actions.length,1);assert.match(h.get('#transaction-resolution-result').textContent,/may still be running/i);h.reads.at(-1).resolve(answer);for(let i=0;i<8;i++)await Promise.resolve();
 h.context.activeAccount='0x'+'4'.repeat(40);h.context.keyState.revision++;h.context.clearTransactionResolution();h.actions[0].resolve({ok:true,value:{hash,account,status:'local-rejection-saved',confirmed:false,consensusFinality:false,canRetryExact:false}});for(let i=0;i<8;i++)await Promise.resolve();assert.doesNotMatch(h.get('#transaction-resolution-result').textContent,/rejection.*saved locally/i);assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC native and PQ checks share physical limit until original calls settle',async()=>{
 const h=harness(),native={...record,canRetryExact:false},pq={account,hash:'0x'+'6'.repeat(64),kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-signed-unsubmitted',canRetryExact:false},other={...native,hash:'0x'+'7'.repeat(64)};
 const finish=async answer=>{h.reads.at(-1).resolve(answer);for(let i=0;i<8;i++)await Promise.resolve();};
 let answer={ok:true,value:[native]},buttons=await h.load(answer),first=buttons[0].click();assert.equal(h.actions.length,1);[...h.timers][0]();await first;await finish(answer);
 answer={ok:true,value:[pq]};buttons=await h.load(answer);const second=buttons.find(b=>/Check original \(read only\)/.test(b.textContent)).click();assert.equal(h.actions.length,2);[...h.timers][0]();await second;await finish(answer);
 answer={ok:true,value:[other]};buttons=await h.load(answer);await buttons[0].click();assert.equal(h.actions.length,2);assert.match(h.get('#transaction-resolution-result').textContent,/may still be running/i);await finish(answer);
 h.actions[0].resolve({ok:false,error:{message:'PUBLIC late'}});for(let i=0;i<8;i++)await Promise.resolve();buttons=await h.load(answer);const fresh=buttons[0].click();assert.equal(h.actions.length,3);assert.equal(h.actions[2].hash,other.hash);h.actions[2].resolve({ok:false,error:{message:'PUBLIC unavailable'}});await fresh;h.actions[1].resolve({ok:false,error:{message:'PUBLIC unavailable'}});assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC migration capture debt stays visible without a misleading local flush button',async()=>{
 const h=harness(),row={account,hash,kind:'pq-migration',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true,resultCaptureUnconfirmed:true},buttons=await h.load({ok:true,value:[row]});const text=h.get('#pending-transactions').children[0].children.map(x=>x.textContent).join(' ');assert.match(text,/held in memory but cannot be verified or saved/i);assert.ok(buttons.some(b=>/Check local submission record/.test(b.textContent)));assert.equal(buttons.some(b=>/Save the same held submission result/.test(b.textContent)),false);assert.equal(h.actions.length,0);assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC initial account capture debt stays visible without a misleading local flush button',async()=>{
 const h=harness(),row={account,hash,kind:'pq-account-initial',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true,resultCaptureUnconfirmed:true},buttons=await h.load({ok:true,value:[row]});const text=h.get('#pending-transactions').children[0].children.map(x=>x.textContent).join(' ');assert.match(text,/held in memory but cannot be verified or saved/i);assert.ok(buttons.some(b=>/Check local submission record/.test(b.textContent)));assert.equal(buttons.some(b=>/Save the same held submission result/.test(b.textContent)),false);assert.equal(h.actions.length,0);assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC typed original capture debt stays visible before a local submission entry',async()=>{
 const h=harness(),row={account,hash,kind:'pq-typed-action',operationId:'PUBLIC-original',status:'pq-signed-unsubmitted',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true,resultCaptureUnconfirmed:true},buttons=await h.load({ok:true,value:[row]});const text=h.get('#pending-transactions').children[0].children.map(x=>x.textContent).join(' ');assert.match(text,/held in memory but cannot be verified or saved/i);assert.ok(buttons.some(b=>/Check local submission record/.test(b.textContent)));assert.equal(buttons.some(b=>/Save the same held submission result|Check original \(read only\)/.test(b.textContent)),false);assert.equal(h.actions.length,0);
});
test('PUBLIC transfer capture debt hides unavailable query and flush',async()=>{
 const h=harness(),row={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true,resultCaptureUnconfirmed:true},buttons=await h.load({ok:true,value:[row]});const text=h.get('#pending-transactions').children[0].children.map(x=>x.textContent).join(' ');assert.match(text,/held in memory but cannot be verified or saved/i);assert.ok(buttons.some(b=>/Check local submission record/.test(b.textContent)));assert.equal(buttons.some(b=>/Save the same held submission result|Query the same PQ submission/.test(b.textContent)),false);assert.equal(h.actions.length,0);
});
test('PUBLIC original save remains physically occupied across mounted list redraw',async()=>{
 const h=harness(),calls=[];let finish;h.context.window.ynxWallet.savePQOriginal=value=>{calls.push(['save',value]);return new Promise(resolve=>finish=resolve)};h.context.window.ynxWallet.reconcilePQOriginal=async value=>{calls.push(['read',value]);return {ok:false}};const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-save-unconfirmed',canRetryExact:false};
 let buttons=await h.load({ok:true,value:[original]});const first=buttons.find(b=>/Save the same signed original/.test(b.textContent)).click();buttons=await h.load({ok:true,value:[original]});await buttons.find(b=>/Reconcile original locally/.test(b.textContent)).click();assert.deepEqual(calls,[['save',hash]]);finish({ok:false});await first;
});
test('PUBLIC timed-out mounted original save holds until physical settlement and permits explicit read-only reconciliation',async()=>{
 const h=harness(),calls=[];let finish;h.context.window.ynxWallet.savePQOriginal=value=>{calls.push(['save',value]);return new Promise(resolve=>finish=resolve)};h.context.window.ynxWallet.reconcilePQOriginal=async value=>{calls.push(['read',value]);return {ok:true,value:{account,hash,savedLocally:true,submitted:false,confirmed:false}}};const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-save-unconfirmed',canRetryExact:false};
 let buttons=await h.load({ok:true,value:[original]});const first=buttons.find(b=>/Save the same signed original/.test(b.textContent)).click();assert.equal(h.timers.size,1);[...h.timers][0]();await first;assert.match(h.get('#transaction-resolution-result').textContent,/may still be running/);buttons=await h.load({ok:true,value:[original]});await buttons.find(b=>/Reconcile original locally/.test(b.textContent)).click();assert.deepEqual(calls,[['save',hash]]);finish({ok:false});await Promise.resolve();await Promise.resolve();assert.equal(h.reads.length,2,'timeout and late completion do not automatically refresh');buttons=await h.load({ok:true,value:[original]});await buttons.find(b=>/Reconcile original locally/.test(b.textContent)).click();assert.deepEqual(calls,[['save',hash],['read',hash]]);assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC late mounted original save cannot update a different account or trigger refresh',async()=>{
 const h=harness();let finish;h.context.window.ynxWallet.savePQOriginal=()=>new Promise(resolve=>finish=resolve);const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-save-unconfirmed',canRetryExact:false};const buttons=await h.load({ok:true,value:[original]}),first=buttons.find(b=>/Save the same signed original/.test(b.textContent)).click();h.context.activeAccount='0x'+'9'.repeat(40);h.context.keyState.account=h.context.activeAccount;h.context.keyState.revision++;h.get('#transaction-resolution-result').textContent='new account';finish({ok:true,value:{account,hash,savedLocally:true,submitted:false,confirmed:false}});await first;assert.equal(h.get('#transaction-resolution-result').textContent,'new account');assert.equal(h.reads.length,1);assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC held progress save stays physically occupied across mounted row redraw',async()=>{
 const h=harness(),calls=[],finish=[];h.context.window.ynxWallet.flushPQProgressResult=value=>{calls.push(['save',value]);return new Promise(resolve=>finish.push(resolve))};h.context.window.ynxWallet.readPQProgress=async value=>{calls.push(['read',value]);return {ok:false}};const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true};
 let buttons=await h.load({ok:true,value:[original]});const first=buttons.find(b=>/Save the same held submission result/.test(b.textContent)).click();buttons=await h.load({ok:true,value:[original]});const second=buttons.find(b=>/Save the same held submission result/.test(b.textContent)).click();await Promise.resolve();try{assert.deepEqual(calls,[['save',hash]]);}finally{for(const resolve of finish)resolve({ok:false});await Promise.all([first,second]);}
});
test('PUBLIC timed-out progress save holds physical slot until settlement and permits explicit local read',async()=>{
 const h=harness(),calls=[];let finish;h.context.window.ynxWallet.flushPQProgressResult=value=>{calls.push(['save',value]);return new Promise(resolve=>finish=resolve)};h.context.window.ynxWallet.readPQProgress=async value=>{calls.push(['read',value]);return {ok:true,value:{account,hash:value,retryAuthorized:false,clearsOriginal:false,consensusFinality:false,storageConfirmed:false}}};const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true};
 let buttons=await h.load({ok:true,value:[original]});const first=buttons.find(b=>/Save the same held submission result/.test(b.textContent)).click();assert.equal(h.timers.size,1);[...h.timers][0]();await first;assert.match(h.get('#transaction-resolution-result').textContent,/may still be running/);buttons=await h.load({ok:true,value:[original]});await buttons.find(b=>/Check local submission record/.test(b.textContent)).click();assert.deepEqual(calls,[['save',hash]]);finish({ok:false});await Promise.resolve();await Promise.resolve();assert.equal(h.reads.length,2);buttons=await h.load({ok:true,value:[original]});await buttons.find(b=>/Check local submission record/.test(b.textContent)).click();assert.deepEqual(calls,[['save',hash],['read',hash]]);assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC late progress save cannot overwrite another account or launch a refresh',async()=>{
 const h=harness();let finish;h.context.window.ynxWallet.flushPQProgressResult=()=>new Promise(resolve=>finish=resolve);const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true};const buttons=await h.load({ok:true,value:[original]}),first=buttons.find(b=>/Save the same held submission result/.test(b.textContent)).click();h.context.activeAccount='0x'+'9'.repeat(40);h.context.keyState.account=h.context.activeAccount;h.context.keyState.revision++;h.get('#transaction-resolution-result').textContent='new account';finish({ok:true,value:{account,hash,stored:true,retryAuthorized:false,clearsOriginal:false,consensusFinality:false}});await first;assert.equal(h.get('#transaction-resolution-result').textContent,'new account');assert.equal(h.reads.length,1);assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC local evidence read stays physically occupied across mounted redraw',async()=>{
 const h=harness(),calls=[],finish=[];h.context.window.ynxWallet.restorePQFinalityEvidence=value=>{calls.push(value);return new Promise(resolve=>finish.push(resolve))};const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false};let buttons=await h.load({ok:true,value:[original]});const first=buttons.find(b=>/Read saved proof evidence/.test(b.textContent)).click();buttons=await h.load({ok:true,value:[original]});const second=buttons.find(b=>/Read saved proof evidence/.test(b.textContent)).click();await Promise.resolve();try{assert.deepEqual(calls,[hash]);}finally{for(const resolve of finish)resolve({ok:false});await Promise.all([first,second]);}
});
test('PUBLIC timed-out evidence collection remains held across redraw until settled and explicitly restored',async()=>{
 const h=harness(),calls=[];let finish,restoreOperation='PUBLIC-other';h.context.window.ynxWallet.collectPQFinalityEvidence=value=>{calls.push(['collect',value]);return new Promise(resolve=>finish=resolve)};h.context.window.ynxWallet.restorePQFinalityEvidence=async value=>{calls.push(['restore',value]);return {ok:true,value:{account,hash:value,operationId:restoreOperation,records:[],unreadable:0,heldLocally:false,consensusFinality:false,independentFinality:false,canRetry:false,clearsOriginal:false}}};const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false};
 let buttons=await h.load({ok:true,value:[original]});const first=buttons.find(b=>/Collect proof evidence/.test(b.textContent)).click();assert.equal(h.timers.size,1);[...h.timers][0]();await first;assert.match(h.get('#transaction-resolution-result').textContent,/may still be running/);buttons=await h.load({ok:true,value:[original]});assert.equal(buttons.find(b=>/Collect proof evidence/.test(b.textContent)).disabled,true);await buttons.find(b=>/Read saved proof evidence/.test(b.textContent)).click();assert.deepEqual(calls,[['collect',hash]]);finish({ok:false});await Promise.resolve();await Promise.resolve();assert.equal(h.reads.length,2);await buttons.find(b=>/Read saved proof evidence/.test(b.textContent)).click();assert.deepEqual(calls,[['collect',hash],['restore',hash]]);assert.equal(buttons.find(b=>/Collect proof evidence/.test(b.textContent)).disabled,true);restoreOperation='PUBLIC-original';await buttons.find(b=>/Read saved proof evidence/.test(b.textContent)).click();assert.deepEqual(calls,[['collect',hash],['restore',hash],['restore',hash]]);assert.equal(buttons.find(b=>/Collect proof evidence/.test(b.textContent)).disabled,false);assert.equal(h.context.assetRefreshes,0);
});
test('PUBLIC late local evidence response cannot update the next account',async()=>{
 const h=harness();let finish;h.context.window.ynxWallet.restorePQFinalityEvidence=()=>new Promise(resolve=>finish=resolve);const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false};const buttons=await h.load({ok:true,value:[original]}),pending=buttons.find(b=>/Read saved proof evidence/.test(b.textContent)).click();h.context.activeAccount='0x'+'9'.repeat(40);h.context.keyState.account=h.context.activeAccount;h.context.keyState.revision++;h.get('#transaction-resolution-result').textContent='new account';finish({ok:true,value:{account,hash,records:[],unreadable:0,heldLocally:false,consensusFinality:false,independentFinality:false,canRetry:false,clearsOriginal:false}});await pending;assert.equal(h.get('#transaction-resolution-result').textContent,'new account');assert.equal(h.context.assetRefreshes,0);assert.equal(h.reads.length,1);
});
test('PUBLIC timed-out evidence save requires original local restore after physical settlement',async()=>{
 const h=harness(),calls=[];let finish;h.context.window.ynxWallet.savePQFinalityEvidence=value=>{calls.push(['save',value]);return new Promise(resolve=>finish=resolve)};h.context.window.ynxWallet.restorePQFinalityEvidence=async value=>{calls.push(['restore',value]);return {ok:true,value:{account,hash:value,operationId:'PUBLIC-original',records:[],unreadable:0,heldLocally:true,consensusFinality:false,independentFinality:false,canRetry:false,clearsOriginal:false}}};const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-finality-save-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true,consensusFinality:false,nativeGrant:false};let buttons=await h.load({ok:true,value:[original]});const first=buttons.find(b=>/Save held evidence locally/.test(b.textContent)).click();[...h.timers][0]();await first;buttons=await h.load({ok:true,value:[original]});assert.equal(buttons.find(b=>/Collect proof evidence/.test(b.textContent)).disabled,true);await buttons.find(b=>/Read saved proof evidence/.test(b.textContent)).click();assert.deepEqual(calls,[['save',hash]]);finish({ok:false});await Promise.resolve();await Promise.resolve();await buttons.find(b=>/Read saved proof evidence/.test(b.textContent)).click();assert.deepEqual(calls,[['save',hash],['restore',hash]]);assert.equal(buttons.find(b=>/Collect proof evidence/.test(b.textContent)).disabled,true);assert.equal(buttons.find(b=>/Save held evidence locally/.test(b.textContent)).hidden,false);assert.equal(h.context.assetRefreshes,0);
});

test('PUBLIC same-hash different-operation restore cannot release the original row debt across redraw',async()=>{
 const h=harness(),calls=[];let restoreOperation='PUBLIC-B';
 h.context.window.ynxWallet.collectPQFinalityEvidence=async value=>{calls.push(['collect',value]);return {ok:false}};
 h.context.window.ynxWallet.restorePQFinalityEvidence=async value=>{calls.push(['restore',value]);return {ok:true,value:{account,hash:value,operationId:restoreOperation,records:[],unreadable:0,heldLocally:false,consensusFinality:false,independentFinality:false,canRetry:false,clearsOriginal:false}}};
 const a={account,hash,kind:'pq-transfer',operationId:'PUBLIC-A',status:'pq-submission-unknown',canRetryExact:false},b={...a,operationId:'PUBLIC-B'};
 let buttons=await h.load({ok:true,value:[a]});await buttons.find(x=>/Collect proof evidence/.test(x.textContent)).click();assert.equal(buttons.find(x=>/Collect proof evidence/.test(x.textContent)).disabled,true);
 buttons=await h.load({ok:true,value:[b]});assert.equal(buttons.find(x=>/Collect proof evidence/.test(x.textContent)).disabled,true);await buttons.find(x=>/Read saved proof evidence/.test(x.textContent)).click();
 buttons=await h.load({ok:true,value:[a]});assert.equal(buttons.find(x=>/Collect proof evidence/.test(x.textContent)).disabled,true);restoreOperation='PUBLIC-A';await buttons.find(x=>/Read saved proof evidence/.test(x.textContent)).click();assert.equal(buttons.find(x=>/Collect proof evidence/.test(x.textContent)).disabled,false);
 assert.deepEqual(calls,[['collect',hash],['restore',hash],['restore',hash]]);
});
test('PUBLIC timed-out original save cannot be repeated after physical completion or row redraw',async()=>{
 const h=harness(),calls=[];let finish;h.context.window.ynxWallet.savePQOriginal=value=>{calls.push(['save',value]);return new Promise(resolve=>finish=resolve)};h.context.window.ynxWallet.reconcilePQOriginal=async value=>{calls.push(['read',value]);return {ok:false}};
 const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-save-unconfirmed',canRetryExact:false};
 let buttons=await h.load({ok:true,value:[original]});const first=buttons.find(b=>/Save the same signed original/.test(b.textContent)).click();[...h.timers][0]();await first;
 finish({ok:false});await Promise.resolve();await Promise.resolve();buttons=await h.load({ok:true,value:[original]});
 const save=buttons.find(b=>/Save the same signed original/.test(b.textContent)),read=buttons.find(b=>/Reconcile original locally/.test(b.textContent));
 assert.equal(save.disabled,true);await save.click();assert.deepEqual(calls,[['save',hash]]);await read.click();assert.deepEqual(calls,[['save',hash],['read',hash]]);
});
test('PUBLIC a timed-out read-only reconciliation does not mark a save as attempted',async()=>{
 const h=harness(),calls=[];let finish;h.context.window.ynxWallet.reconcilePQOriginal=value=>{calls.push(['read',value]);return new Promise(resolve=>finish=resolve)};h.context.window.ynxWallet.savePQOriginal=async value=>{calls.push(['save',value]);return {ok:true,value:{account,hash,savedLocally:true,submitted:false,confirmed:false}}};
 const original={account,hash,kind:'pq-transfer',operationId:'PUBLIC-original',status:'pq-save-unconfirmed',canRetryExact:false};
 let buttons=await h.load({ok:true,value:[original]});const pending=buttons.find(b=>/Reconcile original locally/.test(b.textContent)).click();[...h.timers][0]();await pending;finish({ok:false});await Promise.resolve();await Promise.resolve();
 buttons=await h.load({ok:true,value:[original]});const save=buttons.find(b=>/Save the same signed original/.test(b.textContent));assert.equal(save.disabled,false);await save.click();assert.deepEqual(calls,[['read',hash],['save',hash]]);
});
