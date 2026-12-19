import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installLocalRecordReaders} from '../src/wallet-local-records.mjs';
import {mountLocalWalletRecordsUI,mountRuntimeReadinessUI} from '../src/local-wallet-records-ui.mjs';

// PUBLIC renderer controls. Use the real local IPC handlers with isolated rows;
// no transport, signing, credentials, grant methods or customer profiles.
const account='0x'+'1'.repeat(40),second='0x'+'2'.repeat(40),networkId='3'.repeat(64);
const payment={operationId:'example_1',hash:'0x'+'4'.repeat(64),kind:'invoice_settle',
  status:'unknown',invoiceId:'invoice-1',merchant:second,amount:'18446744073709551615'};
const grant={origin:'https://example.invalid',approvedAt:'2026-12-12T00:00:00Z'};
const sampleReadiness={firstError:'AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED',imagePresent:false,manifestPresent:false,identityLoaded:false,mode:'offline'};
const html=readFileSync(new URL('../src/index.html',import.meta.url),'utf8');
const source=readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8');
function element(){
  const listeners={};
  return {open:false,hidden:false,textContent:'',value:'',children:[],
    setAttribute(name,value){this[name]=value;},
    addEventListener(name,fn){listeners[name]=fn;},emit(name){return listeners[name]?.();},
    append(...rows){this.children.push(...rows);},replaceChildren(...rows){this.children=rows;},
    showModal(){this.open=true;},close(){this.open=false;this.emit('close');}};
}
const text=node=>[node.textContent,...node.children.map(text)].join(' ');
function fixture({payments=()=>[payment],permissions=()=>[grant],readiness=()=>sampleReadiness,selections}={}){
  const calls=[],channels=new Map(),elements=new Map();
  const get=id=>{
    if(!elements.has(id)){
      assert.ok(html.includes('id="'+id+'"'),id);
      elements.set(id,element());
    }
    return elements.get(id);
  };
  const state={account,revision:1,locked:false},connections=element(),settings=element();
  settings.hidden=true;connections.hidden=true;
  const win=element(),doc={...element(),visibilityState:'visible',hasFocus:()=>true,documentElement:{lang:'en'},
    getElementById:get,createElement:element,querySelector:name=>name==='[data-panel="settings"]'?settings:connections};
  const wallet={
    accountStatus:()=>({initialized:true,account:state.account}),
    transactionSender:{submissions:{intentStore:{localPaymentRecords(user,network,guard){
      guard();assert.equal(user,state.account);assert.equal(network,networkId);return payments();
    }}}},
    localPermissionSelections:selections,
    permissions:{localAccountGrants(user,guard){guard();assert.equal(user,state.account);return permissions();}}
  };
  installLocalRecordReaders({allowLocalRemoval:!!selections,handle:(key,fn)=>channels.set(key,fn),networkId,changing:()=>false,authority:()=>wallet,
    security:{status:()=>({...state}),assertUnlocked(){if(state.locked)throw Error();}},
    reply:async fn=>{try{return {ok:true,value:await fn()};}catch{return {ok:false,error:'DO_NOT_DISPLAY'};}}});
  const read=(key,...args)=>{calls.push([key,...args]);return channels.get('wallet:'+key)({event:true},...args);};
  const api={localAccountQA:true,localPaymentRecords:(...args)=>read('local-payment-records',...args),
    localAppPermissions:(...args)=>read('local-app-permissions',...args),runtimeReadiness:async()=>({ok:true,value:await readiness()})};
  if(selections)api.removeLocalGrant=(...args)=>read('remove-local-grant',...args);
  const ui=mountLocalWalletRecordsUI({document:doc,window:win,api,getContext:()=>({...state})});
  const runtime=mountRuntimeReadinessUI({document:doc,api});
  return {get,connections,settings,win,doc,api,calls,state,ui,runtime};
}

test('QA Assets and Transactions reach the read-only sheet, while protected actions stay on their normal path',()=>{
  assert.match(source,/if\(localAccountQA\)\{\s+const open=document\.getElementById\('open-native-pay'\)[^}]*localRecordsUI\.openPayments\(\)[^}]*\}else\{\s+nativePayProductUI=mountNativePayProductUI/);
  assert.match(html,/id="open-payment-records"[^>]*aria-haspopup="dialog"/);
  assert.match(html,/id="open-invoice"[^>]*class="live-tools"/);
  assert.match(html,/class="live-tools">\s*<div class="connection-links">/);
  assert.match(source,/async function refreshWalletConnectConnectionView\(\) \{\s+if\(window\.ynxWallet\?\.localAccountQA===true\)return;/);
  const sheet=html.match(/<dialog id="local-payments-sheet"[\s\S]*?<\/dialog>/)[0];
  assert.doesNotMatch(sheet,/submit|approve|broadcast|sign[- ]?in/i);
  assert.ok(!html.includes('data-panel="pay"'));
});

test('selected original displays exact IDs and integer amount, explicitly preserves uncertainty and never dispatches payment',async()=>{
  const terms={...payment,kind:'invoice_terms',intentId:'npi_'+'c'.repeat(48),hash:'0x'+'a'.repeat(64),operationId:'terms',status:'signed-unsubmitted'};
  delete terms.amount;
  const f=fixture({payments:()=>[payment,terms]});
  await f.get('open-payment-records').emit('click');
  const list=f.get('local-payments-list'),input=f.get('local-payments-search');
  for(const field of [payment.amount,payment.merchant,payment.hash,payment.invoiceId,payment.operationId,terms.intentId,'Result unknown','submission not confirmed'])assert.ok(text(list).includes(field),field);
  input.value=terms.hash;input.emit('input');
  assert.equal(list.children.length,1);assert.ok(text(list).includes(terms.operationId));
  assert.ok(!text(list).includes(payment.hash));
  input.value='not-the-original';input.emit('input');
  assert.match(f.get('local-payments-status').textContent,/No matching/);
  f.get('local-payments-sheet').close();
  assert.equal(list.children.length,0);assert.equal(input.value,'');
  assert.deepEqual(f.calls,[['local-payment-records']]);
});

test('the full local list remains searchable beyond the first twenty rows',async()=>{
  const rows=Array.from({length:22},(_,n)=>({...payment,hash:'0x'+String(n).padStart(64,'0'),operationId:'item_'+n}));
  const f=fixture({payments:()=>rows});
  await f.ui.openPayments();
  const list=f.get('local-payments-list'),more=f.get('local-payments-more'),input=f.get('local-payments-search');
  assert.equal(list.children.length,20);assert.equal(more.hidden,false);
  input.value='item_21';input.emit('input');assert.equal(list.children.length,1);assert.ok(text(list).includes(rows[21].hash));
  input.value='';input.emit('input');more.emit('click');assert.equal(list.children.length,22);assert.equal(more.hidden,true);
  assert.equal(f.calls.length,1);
});

test('read failure, malformed rows and account mismatch never become an empty result or a receipt',async()=>{
  const f=fixture({payments:()=>[]});
  await f.ui.openPayments();
  const refresh=f.get('local-payments-refresh'),status=f.get('local-payments-status');
  assert.match(status.textContent,/No original payment/);
  for(const value of [{account:second,rows:[payment]},{account,rows:[payment,payment]},
    {account,rows:[{...payment,status:'success'}]}, {account,rows:[{...payment,amount:'18446744073709551616'}]},
    {account,rows:[{...payment,invoiceId:'<script>'}]}, {account,rows:[{...payment,kind:'other'}]}, null]){
    f.api.localPaymentRecords=async()=>({ok:true,value});
    await refresh.emit('click');assert.match(status.textContent,/remains unknown/);
    assert.equal(f.get('local-payments-list').children.length,0);
  }
  f.api.localPaymentRecords=async()=>{throw Error('DO_NOT_DISPLAY');};
  await refresh.emit('click');assert.doesNotMatch(status.textContent,/DO_NOT_DISPLAY/);assert.match(status.textContent,/remains unknown/);
});

test('late reads cannot populate another account, a reopened sheet, or a locked or blurred screen',async()=>{
  for(const action of ['switch','lock','blur','reopen']){
    const wait=Promise.withResolvers();
    const f=fixture({payments:()=>wait.promise});
    const opening=f.ui.openPayments();
    await Promise.resolve();
    if(action==='switch'){f.state.account=second;f.state.revision++;f.ui.sync();}
    if(action==='lock'){f.state.locked=true;f.ui.sync();}
    if(action==='blur')f.win.emit('blur');
    if(action==='reopen'){
      f.get('local-payments-sheet').close();
      f.api.localPaymentRecords=async()=>({ok:true,value:{account,rows:[]}});
      await f.ui.openPayments();
    }
    wait.resolve([payment]);await opening;
    assert.equal(f.get('local-payments-list').children.length,0,action);
    assert.equal(f.get('local-payments-sheet').open,action==='reopen');
    if(action==='lock'){
      await f.ui.openPayments();assert.equal(f.calls.length,1);assert.match(f.get('local-payments-status').textContent,/unlock/);
    }
  }
});

test('DApps show local saved website and approval time, not live sessions, and clear upon navigation',async()=>{
  let rows=[grant];
  const f=fixture({permissions:()=>rows});
  await f.ui.sync();assert.deepEqual(f.calls,[]);
  f.connections.hidden=false;await f.ui.sync();
  const list=f.get('local-app-permissions-list'),button=f.get('local-app-permissions-refresh'),status=f.get('local-app-permissions-status');
  assert.ok(text(list).includes(grant.origin));assert.match(text(list),/Approved/);
  for(const origin of ['http://example.invalid','https://example.invalid/extra','https://user@example.invalid']){
    rows=[grant,{...grant,origin}];await button.emit('click');
    assert.equal(list.children.length,0);assert.match(status.textContent,/unknown/);
  }
  rows=[];await button.emit('click');assert.match(status.textContent,/No saved address/);
  f.connections.hidden=true;f.ui.sync();assert.equal(status.textContent,'');
  assert.deepEqual(f.calls,Array(5).fill(['local-app-permissions']));
});

test('legacy address read cannot survive account A to B to A, even when lock revision stayed unchanged',async()=>{
  const wait=Promise.withResolvers();let initial=true;
  const f=fixture({permissions:()=>initial?wait.promise:[]});
  f.connections.hidden=false;
  const pending=f.ui.sync();await Promise.resolve();
  initial=false;f.state.account=second;await f.ui.sync();f.state.account=account;await f.ui.sync();
  wait.resolve([grant]);await pending;
  assert.equal(f.get('local-app-permissions-list').children.length,0);
  assert.match(f.get('local-app-permissions-status').textContent,/No saved address/);
});

test('component details accept only known codes and never elevate mode, files or a null error to authority',async()=>{
  let state=sampleReadiness;
  const f=fixture({readiness:()=>state}),root=f.get('runtime-readiness');
  const status=f.get('runtime-readiness-status'),facts=f.get('runtime-readiness-facts');
  root.open=true;await root.emit('toggle');assert.equal(status.textContent,'');
  f.settings.hidden=false;await f.runtime.refresh();
  assert.match(status.textContent,/Not ready/);assert.ok(text(facts).includes(state.firstError));
  assert.match(f.get('runtime-readiness-impact').textContent,/payments are off/);
  state={...state,firstError:null,imagePresent:true,identityLoaded:true,manifestPresent:true};
  await f.runtime.refresh();assert.match(status.textContent,/No authorization/);
  state={...state,firstError:'PRIVATE_PATH_DO_NOT_EXPOSE'};
  await f.runtime.refresh();assert.match(status.textContent,/unavailable/);assert.equal(facts.children.length,0);
  assert.doesNotMatch(status.textContent,/PRIVATE/);
  f.doc.documentElement.lang='zh-CN';state=sampleReadiness;await f.runtime.refresh();
  assert.match(status.textContent,/未就绪/);assert.match(f.get('runtime-readiness-impact').textContent,/未开放/);
});

test('QA identifies each partial refund by its own native hash and the original payment hash across refresh',async()=>{
 const settlementNativeHash='0x'+'5'.repeat(64);
 const refund={...payment,kind:'invoice_refund',refundId:'refund-001',amount:'30',
   settlementNativeHash,nativeHash:'0x'+'6'.repeat(64),submissionPacketSaved:true,queryPacketSaved:true};
 const other={...refund,refundId:'refund-002',operationId:'other_op',hash:'0x'+'7'.repeat(64),
   nativeHash:'0x'+'8'.repeat(64),amount:'10'};
 const f=fixture({payments:()=>[refund,other]});
 await f.ui.openPayments();
 const list=f.get('local-payments-list'),input=f.get('local-payments-search');
 for(const id of [refund.nativeHash,refund.refundId,refund.hash,settlementNativeHash])assert.ok(text(list).includes(id),id);
 assert.match(text(list),/Result unknown/);
 assert.match(text(list),/Query response saved locally/);
 assert.match(text(list),/YNXT atoms/);
 for(const key of [refund.refundId,refund.nativeHash,refund.hash]){
   input.value=key;input.emit('input');assert.equal(list.children.length,1);assert.ok(!text(list).includes(other.refundId));
 }
 input.value=settlementNativeHash;input.emit('input');assert.equal(list.children.length,2);
 input.value=other.refundId;input.emit('input');list.children[0].open=true;
 await f.get('local-payments-refresh').emit('click');
 assert.equal(input.value,other.refundId);assert.equal(list.children.length,1);assert.equal(list.children[0].open,true);
 f.doc.documentElement.lang='zh';await f.ui.relabel();
 assert.ok(text(list).includes('原付款原生哈希'));assert.ok(text(list).includes('结果未知'));
 assert.ok(!text(list).includes(refund.refundId));assert.equal(input.value,other.refundId);
 assert.deepEqual(f.calls,Array(3).fill(['local-payment-records']));
 f.state.account=second;f.state.revision++;await f.ui.sync();
 assert.equal(input.value,'');assert.equal(list.children.length,0);
});

test('malformed refund references and contradictory local progress fail closed and erase the previous selection',async()=>{
 const valid={...payment,kind:'invoice_refund',nativeHash:'0x'+'7'.repeat(64),refundId:'refund-001',
   settlementNativeHash:'0x'+'8'.repeat(64),submissionPacketSaved:true};
 let row=valid;
 const f=fixture({payments:()=>[row]}),list=f.get('local-payments-list'),input=f.get('local-payments-search');
 await f.ui.openPayments();
 input.value=valid.nativeHash;input.emit('input');
 for(const change of [{nativeHash:null},{settlementNativeHash:'missing'},{refundId:undefined},
     {kind:'invoice_settle'},{queryPacketSaved:'true'},{status:'signed-unsubmitted'}]){
   row={...valid,...change};
   await f.get('local-payments-refresh').emit('click');
   assert.equal(input.value,'');assert.equal(list.children.length,0);
   assert.match(f.get('local-payments-status').textContent,/remains unknown/);
 }
});

test('QA refresh retains an expanded original beyond page one only while unlocked on the same sheet',async()=>{
 const rows=Array.from({length:25},(_,n)=>({...payment,hash:'0x'+String(n).padStart(64,'0'),operationId:'item_'+n}));
 const f=fixture({payments:()=>rows});
 await f.ui.openPayments();
 const list=f.get('local-payments-list'),input=f.get('local-payments-search');
 input.value='item_';input.emit('input');f.get('local-payments-more').emit('click');
 list.children[23].open=true;
 await f.get('local-payments-refresh').emit('click');
 assert.equal(list.children.length,25);assert.equal(list.children[23].open,true);
 f.win.emit('blur');
 assert.equal(list.children.length,0);assert.equal(input.value,'');
});

test('QA cannot adopt an old payment page from a replaced store even for the same unlocked account',async()=>{
 const routes=new Map(),wait=Promise.withResolvers(),entered=Promise.withResolvers();
 const store={localPaymentRecords(user,network,guard,includePublicReferences){
   guard();assert.equal(includePublicReferences,true);entered.resolve();return wait.promise;
 }};
 const wallet={accountStatus:async()=>({initialized:true,account}),transactionSender:{submissions:{intentStore:store}}};
 installLocalRecordReaders({handle:(name,fn)=>routes.set(name,fn),reply:fn=>fn(),networkId,
   authority:()=>wallet,changing:()=>false,security:{status:()=>({account,revision:1}),assertUnlocked(){}}});
 const pending=routes.get('wallet:local-payment-records')({});
 await entered.promise;
 wallet.transactionSender.submissions.intentStore={...store};
 wait.resolve([payment]);
 await assert.rejects(pending,/STALE_PAYMENT_STORE/);
});

test('payment lookup finds the exact unknown refund before a full page of similar local references',async()=>{
 const hash=n=>'0x'+n.toString(16).padStart(64,'0');
 const original={...payment,merchant:account,kind:'invoice_refund',refundId:'refund-1',operationId:'Op_1',
   amount:'30',hash:hash(1000),nativeHash:hash(2000),settlementNativeHash:hash(3000),queryPacketSaved:true};
 const similar=Array.from({length:20},(_,i)=>({...original,refundId:'refund-'+(100+i),operationId:'Op_'+(100+i),
   hash:hash(100+i),nativeHash:hash(200+i),amount:'1'}));
 const f=fixture({payments:()=>[...similar,original]});
 await f.get('open-payment-records').emit('click');
 const list=f.get('local-payments-list'),input=f.get('local-payments-search'),more=f.get('local-payments-more');
 assert.equal(list.children.length,20);
 assert.ok(!text(list).includes(original.hash));
 input.value=original.refundId;input.emit('input');
 assert.ok(text(list.children[0]).includes(original.hash),'An exact original refund must not be hidden behind partial hits');
 assert.match(text(list.children[0].children[0]),/Exact match · Refund ID/);
 assert.match(text(list.children[0]),/Result unknown · do not repeat/);
 assert.match(text(list.children[1].children[0]),/Partial match/);
 assert.equal(more.hidden,false);more.emit('click');
 assert.equal(list.children.length,21);
 for(const [i,row] of similar.entries())assert.ok(text(list.children[i+1]).includes(row.hash));
 input.value='  '+original.operationId+'  ';input.emit('input');
 assert.match(text(list.children[0].children[0]),/Exact match · Operation ID/);
 list.children[0].open=true;
 await f.get('local-payments-refresh').emit('click');
 assert.equal(list.children[0].open,true);assert.ok(text(list.children[0]).includes(original.nativeHash));
 input.value=original.operationId.toLowerCase();input.emit('input');assert.equal(list.children.length,0);
 assert.deepEqual(f.calls,[['local-payment-records'],['local-payment-records']]);
});

test('payment lookup distinguishes a referenced payment hash from its unknown refunds without inferring net receipts',async()=>{
 const settlementNativeHash='0x'+'b'.repeat(64);
 const first={...payment,merchant:account,kind:'invoice_refund',refundId:'part-1',operationId:'op_a',
   amount:'30',nativeHash:'0x'+'a'.repeat(64),settlementNativeHash,submissionPacketSaved:true};
 const secondPart={...first,refundId:'part-2',operationId:'op_b',amount:'10',hash:'0x'+'d'.repeat(64),nativeHash:'0x'+'e'.repeat(64)};
 const f=fixture({payments:()=>[first,secondPart]});
 f.doc.documentElement.lang='zh-Hans';
 await f.get('open-payment-records').emit('click');
 const list=f.get('local-payments-list'),input=f.get('local-payments-search');
 input.value=settlementNativeHash;input.emit('input');
 assert.equal(list.children.length,2);
 for(const item of list.children){
   assert.match(text(item.children[0]),/完全匹配 · 原付款原生哈希/);
   assert.match(text(item.children[0]),/结果未知 · 请勿重复操作/);
   assert.doesNotMatch(text(item),/已到账|净支付|累计退款/);
 }
 input.value=secondPart.nativeHash;input.emit('input');
 assert.equal(list.children.length,1);
 assert.match(text(list.children[0].children[0]),/完全匹配 · 原生哈希/);
 assert.ok(text(list).includes(secondPart.hash));
 input.value='';input.emit('input');
 assert.doesNotMatch(text(list),/部分匹配|完全匹配/);
 assert.deepEqual(f.calls,[['local-payment-records']]);
 f.win.emit('blur');assert.equal(list.children.length,0);assert.equal(input.value,'');
});

// The real local IPC registrar consumes the entire list's one-time selection
// on first removal. Only the isolated in-memory selections below can change.
async function removalFixture(){
 const otherSite={...grant,origin:'https://unrelated.invalid'};
 const entered=Promise.withResolvers(),finish=Promise.withResolvers(),removed=[];
 const f=fixture({selections:async(owner,current)=>{
   current();
   const rows=owner===second?[otherSite]:removed.length?[otherSite]:[grant,otherSite];
   return rows.map(row=>({row,remove:async()=>{
     entered.resolve();
     if(await finish.promise!==true)return false;
     removed.push(row.origin);return true;
   }}));
 }});
 f.connections.hidden=false;await f.ui.sync();
 const list=f.get('local-app-permissions-list'),refresh=f.get('local-app-permissions-refresh');
 const status=f.get('local-app-permissions-status');
 const confirmAt=index=>{
   const item=list.children[index];
   item.children.find(n=>n.className==='local-remove').onclick();
   return item.children.find(n=>n.className==='local-confirm');
 };
 const calls=()=>f.calls.map(([name])=>name);
 return {...f,otherSite,entered,finish,removed,list,refresh,status,confirmAt,calls};
}
test('local removal retires all old confirmations and waits for the original result before relabel or readback',async()=>{
 const f=await removalFixture(),first=f.confirmAt(0),secondConfirm=f.confirmAt(1);
 const removing=first.onclick();await f.entered.promise;
 await secondConfirm.onclick();
 assert.deepEqual(f.calls(),['local-app-permissions','remove-local-grant']);
 assert.equal(f.list.children.length,0);assert.equal(f.refresh.disabled,true);
 await f.refresh.emit('click');
 f.doc.documentElement.lang='zh-Hans';
 const relabel=f.ui.relabel();
 assert.match(f.status.textContent,/正在撤销/);assert.equal(f.calls().length,2);
 f.finish.resolve(true);await Promise.all([removing,relabel]);
 assert.deepEqual(f.removed,[grant.origin]);
 assert.deepEqual(f.calls(),['local-app-permissions','remove-local-grant','local-app-permissions']);
 assert.ok(text(f.list).includes(f.otherSite.origin));assert.ok(!text(f.list).includes(grant.origin));
 assert.equal(f.refresh.disabled,false);
});
test('unconfirmed local removal discards every consumed ticket and requires an explicit read, never another removal',async()=>{
 const f=await removalFixture(),first=f.confirmAt(0),stale=f.confirmAt(1);
 const removing=first.onclick();await f.entered.promise;
 f.finish.resolve(false);await removing;
 assert.match(f.status.textContent,/Removal unconfirmed/);
 assert.equal(f.list.children.length,0);assert.equal(f.refresh.disabled,false);
 await stale.onclick();await first.onclick();
 assert.deepEqual(f.calls(),['local-app-permissions','remove-local-grant']);
 await f.refresh.emit('click');
 assert.equal(f.list.children.length,2);assert.ok(text(f.list).includes(grant.origin));
 assert.deepEqual(f.calls(),['local-app-permissions','remove-local-grant','local-app-permissions']);
 assert.deepEqual(f.removed,[]);
});
test('a late local removal never reloads another account or repaints after lock or focus loss',async()=>{
 for(const action of ['switch','lock','blur']){
   const f=await removalFixture(),first=f.confirmAt(0),stale=f.confirmAt(1);
   const removing=first.onclick();await f.entered.promise;
   if(action==='switch'){f.state.account=second;f.state.revision++;await f.ui.sync();}
   if(action==='lock'){f.state.locked=true;f.state.revision++;await f.ui.sync();}
   if(action==='blur')f.win.emit('blur');
   const before=text(f.list),status=f.status.textContent;
   f.finish.resolve(true);await removing;await stale.onclick();
   assert.equal(text(f.list),before);assert.equal(f.status.textContent,status);
   assert.equal(f.calls().filter(name=>name==='remove-local-grant').length,1);
   assert.equal(f.calls().length,action==='switch'?3:2);
   assert.equal(f.list.children.length,action==='switch'?1:0);
   assert.ok(!text(f.list).includes(grant.origin));
 }
});

test('lost reply after a local removal shows uncertainty until a fresh list verifies what is currently saved',async()=>{
 const f=await removalFixture(),remove=f.api.removeLocalGrant;
 f.api.removeLocalGrant=async ticket=>{await remove(ticket);throw Error('PUBLIC lost acknowledgement');};
 const removing=f.confirmAt(0).onclick();await f.entered.promise;
 f.finish.resolve(true);await removing;
 assert.deepEqual(f.removed,[grant.origin]);
 assert.match(f.status.textContent,/Removal unconfirmed/);assert.equal(f.list.children.length,0);
 await f.refresh.emit('click');
 assert.ok(text(f.list).includes(f.otherSite.origin));assert.ok(!text(f.list).includes(grant.origin));
 assert.deepEqual(f.calls(),['local-app-permissions','remove-local-grant','local-app-permissions']);
});

test('local removal A to B to A waits for completion but never adopts a prior selection outcome',async()=>{
 const f=await removalFixture(),removing=f.confirmAt(0).onclick();await f.entered.promise;
 f.state.account=second;await f.ui.sync();
 f.state.account=account;
 const reopened=f.ui.sync();
 assert.equal(f.list.children.length,0);
 assert.equal(f.calls().length,3);
 f.finish.resolve(false);
 await Promise.all([removing,reopened]);
 assert.equal(f.list.children.length,2);assert.ok(text(f.list).includes(grant.origin));
 assert.deepEqual(f.calls(),['local-app-permissions','remove-local-grant','local-app-permissions','local-app-permissions']);
});
