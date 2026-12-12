import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {AsyncLocalStorage} from 'node:async_hooks';
import {createPQTypedActionReviewUI,PQ_TYPED_ACTION_FORM} from '../src/wallet-pq-typed-action-ui.mjs';
function fixture(prepare){
 const nodes=[],calls=[],state={account:'0x'+'11'.repeat(20),revision:1,locked:false,authenticating:false};let ready=false;
 const doc={querySelector:selector=>{assert.equal(selector,'#send-sheet');return sheet;},createElement(tag){const n={tag,value:'',children:[],handlers:new Map(),setAttribute(){},append(...items){this.children.push(...items)},replaceChildren(...items){this.children=[...items]},addEventListener(name,fn){this.handlers.set(name,fn)}};nodes.push(n);return n;}};
 const api={preparePQTypedAction:async input=>{calls.push(input);return prepare?prepare(input):{ok:true,value:{requestId:'synthetic-review',submitted:false}}}};
 const sheet=doc.createElement('dialog'),ui=createPQTypedActionReviewUI({document:doc,getKeyState(){assert.equal(ready,true);return state},api});ready=true;
 const byId=id=>nodes.find(n=>n.id===id),form=nodes.find(n=>n.tag==='form'),button=nodes.find(n=>n.tag==='button'),result=nodes.filter(n=>n.tag==='p').at(-1),selector=byId('pq-typed-action-kind');
 return {ui,nodes,calls,state,api,sheet,selector,button,result,field:name=>byId('pq-action-'+name),select(kind){selector.value=kind;selector.handlers.get('change')()},submit:()=>form.handlers.get('submit')({preventDefault(){}})};
}
test('review is unavailable without a selected account or review bridge',async()=>{
 const f=fixture();f.field('amount').value='1';f.state.account=null;f.ui.render();assert.equal(f.button.disabled,true);await f.submit();assert.equal(f.calls.length,0);
 f.state.account='0x'+'11'.repeat(20);delete f.api.preparePQTypedAction;f.ui.render();assert.equal(f.button.disabled,true);await f.submit();assert.equal(f.calls.length,0);
});
test('normal typed form initializes before renderer state, names all original actions and fences four missing-material actions',async()=>{
 const f=fixture();f.ui.render();assert.equal(PQ_TYPED_ACTION_FORM.length,16);assert.equal(f.selector.children.filter(n=>!n.disabled).length,12);assert.equal(f.button.disabled,false);
 for(const kind of ['contract_deploy','stake_delegate','stake_unbond','stake_withdraw']){f.select(kind);assert.equal(f.button.disabled,true);await f.submit()}
 assert.equal(f.calls.length,0);f.select('contract_execute');assert.deepEqual(f.field('name').children.map(n=>n.value),['SampleEVMWriteCounter','SampleYNXTCompatibleERC20']);
});
test('contract execution labels manually entered state as unverified',()=>{
 const f=fixture();f.ui.render();const notice=f.nodes.find(n=>n.id==='pq-contract-observation-notice');assert.ok(notice);assert.equal(notice.hidden,true);
 f.select('contract_execute');assert.equal(notice.hidden,false);assert.match(notice.textContent,/manually/i);assert.match(notice.textContent,/not independently verified/i);
 f.select('stake');assert.equal(notice.hidden,true);
});
test('typed form submits only kind fixed fee and complete public payload; wide integers stay strings',async()=>{
 const f=fixture();f.select('dex_asset_create');const values={assetID:'demo-asset',symbol:'DEMO',name:'QA asset',decimals:'18',maxSupply:'9007199254740995',initialSupply:'9007199254740994'};
 for(const [key,value] of Object.entries(values))f.field(key).value=value;await f.submit();
 assert.deepEqual(f.calls,[{kind:'dex_asset_create',fee:'1',payload:{...values,decimals:18}}]);assert.match(f.result.textContent,/尚未签名或发送/);
 assert.deepEqual(Object.keys(f.calls[0]).sort(),['fee','kind','payload']);assert.equal(Object.hasOwn(f.calls[0],'owner'),false);
});
test('typed form refuses empty fields or noncanonical small numbers before IPC',async()=>{
 const f=fixture();await f.submit();assert.equal(f.calls.length,0);f.select('dex_asset_create');
 for(const name of PQ_TYPED_ACTION_FORM.find(r=>r.kind==='dex_asset_create').fields)f.field(name).value='1';
 f.field('decimals').value='01';await f.submit();assert.equal(f.calls.length,0);
 f.state.locked=true;f.field('decimals').value='18';await f.submit();assert.equal(f.calls.length,0);
});
test('typed form suppresses duplicate calls and stale lock/account/modal callbacks without retry',async()=>{
 for(const change of [f=>{f.state.locked=true;f.state.revision++;f.ui.invalidate()},f=>{f.state.account='0x'+'22'.repeat(20);f.ui.invalidate()},f=>f.sheet.handlers.get('close')()]){
  let release;const f=fixture(()=>new Promise(resolve=>{release=resolve}));f.field('amount').value='9007199254740994';const pending=f.submit();await f.submit();assert.equal(f.calls.length,1);
  change(f);release({ok:true,value:{requestId:'stale',submitted:false}});await pending;assert.equal(f.result.textContent,'');assert.equal(f.calls.length,1);
 }
});
test('typed normal Main/preload provider-review route is wired without sign or send capability in form',async()=>{
 const main=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),start=main.indexOf("handleWalletIPC('wallet:pq-typed-action-review'"),end=main.indexOf('\nhandleWalletIPC(',start+1),handlers=new Map(),events=[],calls=[];
 assert.ok(start>=0&&end>start);const account='0x'+'11'.repeat(20),request={id:'typed-QA-review',method:'ynx_signPQNativeAction',review:{account}};
 runInNewContext(main.slice(start,end),{handleWalletIPC:(name,fn)=>handlers.set(name,fn),sensitiveIPC:fn=>fn(),walletAuthority:{async requestPQTypedAction(value){calls.push(value);return {status:'approval-required',request}}},keyAccess:{current:()=>({account,assert(){}})},mainWindow:{isDestroyed:()=>false,webContents:{send:(...args)=>events.push(args)}}});
 const input={kind:'stake',fee:'0',payload:{amount:'1'}},result=await handlers.get('wallet:pq-typed-action-review')({},input);assert.equal(result.requestId,request.id);assert.equal(result.submitted,false);assert.equal(calls[0],input);assert.equal(events[0][1],request);
 let api;const invoked=[];runInNewContext(readFileSync(new URL('../src/preload.cjs',import.meta.url),'utf8'),{require:()=>({contextBridge:{exposeInMainWorld:(_name,value)=>{api=value}},ipcRenderer:{invoke:(...args)=>invoked.push(args)}})});api.preparePQTypedAction(input);assert.equal(invoked[0][0],'wallet:pq-typed-action-review');
 const renderer=readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8');assert.match(renderer,/createPQTypedActionReviewUI\(\{api:window\.ynxWallet/);assert.match(renderer,/if\(securityChanged\)pqTypedActionReviewUI\.invalidate\(\)/);
});
test('typed Main review retains the original account guard and expires undelivered requests',async()=>{
 const main=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),start=main.indexOf("handleWalletIPC('wallet:pq-typed-action-review'"),end=main.indexOf('\nhandleWalletIPC(',start+1);
 for(const mode of ['account-change','missing-window','wrong-account','wrong-method','wrong-status','send-failure','change-during-send']){
  const handlers=new Map(),events=[],expired=[],account='0x'+'11'.repeat(20);let changed=false,release;
  const request={id:'PUBLIC-original',method:'ynx_signPQNativeAction',review:{account}},guard={account,assert(){if(changed)throw Error('ACCOUNT_CHANGED');}};
  const keyAccess={current:()=>changed?{account:'0x'+'22'.repeat(20),assert(){}}:guard},walletAuthority={requestPQTypedAction:()=>new Promise(resolve=>{release=resolve}),expire:id=>expired.push(id)};
  runInNewContext(main.slice(start,end),{handleWalletIPC:(name,fn)=>handlers.set(name,fn),sensitiveIPC:fn=>fn(),walletAuthority,keyAccess,mainWindow:mode==='missing-window'?null:{isDestroyed:()=>false,webContents:{send:(...args)=>{if(mode==='send-failure')throw Error('SEND_FAILED');events.push(args);if(mode==='change-during-send')changed=true;}}}});
  const pending=handlers.get('wallet:pq-typed-action-review')({},{});if(mode==='account-change')changed=true;if(mode==='wrong-account')request.review.account='0x'+'22'.repeat(20);if(mode==='wrong-method')request.method='other';release({status:mode==='wrong-status'?'other':'approval-required',request});
  await assert.rejects(pending);assert.equal(events.length,mode==='change-during-send'?1:0);assert.deepEqual(expired,['PUBLIC-original']);
 }
});
test('actual Main sole broadcast caller passes the same typed request and explicit null target, legacy two arguments unchanged',async()=>{
 const main=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),start=main.indexOf('async function executeOriginalPQBroadcast('),end=main.indexOf('\nlet nativeWallet;',start),context=new AsyncLocalStorage(),calls=[];
 assert.ok(start>=0&&end>start);
 const execute=runInNewContext(main.slice(start,end)+';executeOriginalPQBroadcast;',{
  pqBroadcastApprovalContext:context,
  pqTransactionSubmission:{async broadcast(...args){if(args.length===4){assert.equal(context.getStore().request,args[2]);assert.equal(args[3],null);}else{assert.equal(args.length,2);assert.equal(Object.hasOwn(context.getStore().request,'transfer'),true);}calls.push(args);return {controlledCallerOnly:true}}},
  retireUnusedOriginalWalletTransactionApproval(){},
 });
 const hash='0x'+'aa'.repeat(32),guard={assert(){}},borrow={retire(){},async join(){},async close(){}},request={action:'broadcast',typedAction:{kind:'stake'}};
 await execute({hash,request,capsule:{PUBLIC:true},borrow,guard});assert.equal(calls[0].length,4);assert.equal(calls[0][2],request);assert.equal(calls[0][3],null);
 // The existing transfer entry still uses exactly its original two arguments.
 const legacy={action:'broadcast',transfer:{}};await execute({hash,request:legacy,capsule:{PUBLIC:true},borrow,guard});assert.equal(calls[1].length,2);
});
