import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';

const sourceRoot=process.env.WALLET_UNLOCK_SOURCE_ROOT??new URL('../src/',import.meta.url).href,parentRoot=process.env.WALLET_UNLOCK_PARENT_SOURCE_ROOT??sourceRoot,callerRoot=process.env.WALLET_UNLOCK_CALLER_SOURCE_ROOT??sourceRoot;
const renderer=fs.readFileSync(new URL('renderer.js',callerRoot),'utf8'),main=fs.readFileSync(new URL('main.mjs',callerRoot),'utf8'),passwordSource=fs.readFileSync(new URL('password-vault-ui.mjs',sourceRoot),'utf8');
const {createTransactionHistoryUI}=await import(new URL('transaction-history-ui.mjs',parentRoot)),{setWalletCopy}=await import(new URL('wallet-locale.mjs',parentRoot)),{createRecoveryFileInput}=await import(new URL('recovery-file-input.mjs',parentRoot)),{DesktopKeyLifecycle}=await import(new URL('key-lifecycle.mjs',parentRoot));
const A='0x'+'11'.repeat(20),B='0x'+'22'.repeat(20),C='0x'+'33'.repeat(20),tick=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve,reject;return {promise:new Promise((yes,no)=>{resolve=yes;reject=no}),resolve:v=>resolve(v),reject:e=>reject(e)}};
const publicStatus=account=>({initialized:true,passwordConfigured:true,account,ynxAccount:account,accounts:[A,B,C].map(account=>({account,ynxAccount:account,state:'protected'}))});
function fixture(){
 const nodes=new Map(),events=new Map(),requests=[],balances=[],historyRequests=[],historyViews=[],audit=[],routes=new Map(),state={account:A,revision:1,locked:true,authenticating:false,unlockAvailable:true};
 let doc,context,replyMap=value=>value,selectCalls=0,replyGate=null,statusReads=0;
 class Node{constructor(id=''){this.id=id;this.children=[];this.handlers={};this.dataset={};this.value='';this.textContent='';this.open=false;this.disabled=false;this.hidden=false;this.ownerDocument=doc}
  cloneNode(){const n=new Node();n.id=this.id;n.disabled=this.disabled;return n}replaceWith(n){nodes.set(this.id,n)}setAttribute(k,v){this[k]=v}append(...items){this.children.push(...items)}replaceChildren(...items){this.children=items}addEventListener(e,fn){this.handlers[e]=fn}emit(e){const event={preventDefault(){},target:this};for(const fn of events.get(e)??[])fn(event);return this.handlers[e]?.(event)}click(){return this.emit('click')}focus(){}showModal(){this.open=true}close(){this.open=false}
 }
 const get=id=>{id=id.replace(/^#/,'');if(!nodes.has(id))nodes.set(id,new Node(id));return nodes.get(id)};
 doc={addEventListener:(e,fn)=>{const list=events.get(e)??[];list.push(fn);events.set(e,list)},querySelector:get,querySelectorAll:selector=>selector==='[data-custody-cancel]'?[get('cancel-custody')]:selector.includes('#password-sheet input')?['local-password','local-confirm'].map(get):selector.includes('#password-form input')?['local-password','local-confirm','submit-password'].map(get):selector.startsWith('#create-account,')?[get('create-account'),get('add-account'),get('prepare-transfer'),...get('account-list').children]:selector==='dialog[open]'?[...nodes.values()].filter(n=>n.open):[],createElement:()=>new Node()};
 const api={balance:()=>{const d=deferred();balances.push({account:state.account,...d});return d.promise},transactionHistory:()=>{const d=deferred();historyRequests.push({account:state.account,...d});return d.promise}};
 context={setTimeout,clearTimeout,document:doc,window:{ynxWallet:api},originalRecoveryUI:null,cctpUI:null,desktopUI:null,desktopHistoryUI:null,transferReviewSummaryUI:null,nativePayProductUI:null,aiTaskReviewObserver:{invalidate(){}},accountSecurityIntent:0,deviceRegistrationUI:null,ideIdentityUI:null,projectControlUI:null,renderDeviceCreationStatus(){},refreshDeviceCreationStatus(){},accountStatusObserved:false,accountState:null,activeAccount:null,accountViewRevision:0,balanceRevision:0,securityViewRevision:0,keyState:{...state},familyUI:{invalidate(){}},multichainUI:{render(){}},
 clearTransactionResolution(){},invalidateWalletConnectSessions(){},clearInvoiceInput(){},contractUI:{clear(){}},invalidatePaymentInput(){},receiveShareUI:{invalidate(){}},receiveCodeUI:{clear(){},refresh(){}},passwordUI:{render(){},cancel(){}},mnemonicUI:{invalidate(){},render(){}},refreshTransactions(){},setView(){},nativeAccountLabel:v=>v,transferReview:null,renderPermissionError:()=>false,setWalletCopy,
 errorText:r=>r?.error?.message??'PUBLIC read unavailable',approvalQueue:{clear(){},suspend(){}},authorizationChoices:new Map(),presentApproval(){},
 // A public-view observer spy, NOT a substitute admission/authorization grant.
 updateOriginalAdmissionSecurity:(before,after)=>audit.push({kind:'unqualified-admission-view-observer',before:before.revision,after:after.revision})};
 for(const [name,id]of Object.entries({accountTitle:'account-title',accountDetail:'account-detail',accountShort:'account-short',signingShort:'signing-short',createAccount:'create-account',addAccount:'add-account',accountList:'account-list'}))context[name]=get(id);
 context.transactionHistoryUI=createTransactionHistoryUI({getAccount:()=>context.activeAccount,request:()=>api.transactionHistory(),render:view=>historyViews.push(view)});
 const section=(text,start,end)=>{const a=text.indexOf(start),b=text.indexOf(end,a);assert(a>=0&&b>a);return text.slice(a,b)};
 vm.runInNewContext(renderer.match(/^function copyUI\([^\n]+/m)[0]+'\n'+renderer.match(/^function showAccountError\([^\n]+/m)[0]+'\n'+
 section(renderer,'function renderAccount(payload)','createAccount.addEventListener')+
 section(renderer,'function clearAssetBalance()','setInterval(() => { if (!balanceFlight')+
 section(renderer,'function renderKeyDetail()','passwordUI = createPasswordVaultUI')+section(renderer,'function reconcileAccountView(','function setView('),context);
 const keyAccess=new DesktopKeyLifecycle({focused:()=>true,authorizer:{inProcess:true,method:'PUBLIC-controlled-authorizer',available:()=>true,authenticate:()=>{const d=deferred();requests.push(d);return d.promise},invalidate(){}},schedule:()=>({unref(){}}),unschedule(){}});
 keyAccess.setAccount(A);Object.assign(state,keyAccess.status());context.keyState={...state};
 let transit = null;
 keyAccess.subscribe(next=>{
   Object.assign(state,next);
   if(transit && !next.authenticating) transit.push({...next});
   else context.renderKeyState({...next});
 });
 const notify=()=>context.renderKeyState({...state});

 Object.assign(context,{accountChangeInProgress:false,walletConnectProposalActions:new Set(),keyAccess,authorizationController:{pending:null,cancel:()=>false},nativeWallet:{clear(){}},walletConnectInbox:{pending:()=>[]},walletConnectProposalAccounts:new Map(),walletConnectRequests:new Map(),walletConnect:{sessions:()=>[]},walletAuthority:{selectAccount:account=>{const d=deferred();requests.push({account,...d});return d.promise},expire(){}},
 mainWindow:{isDestroyed:()=>false,webContents:{send:(name,status)=>{if(name==='wallet:account-status-result')context.renderAccount(status)}}},
 rpcStatus:async()=>({scope:'PUBLIC no provider'}),recordEvidence:async()=>{audit.push({kind:'unqualified-public-record-spy'})},terminateWalletConnectReview:async()=>{},safeCode:()=> 'PUBLIC',
 safeIPC:async fn=>{try{return {ok:true,value:await fn()}}catch(e){return {ok:false,error:{code:e.code??'PUBLIC_SELECT_FAILED',message:e.message}}}},handleWalletIPC:(name,fn)=>routes.set(name,fn)});
 vm.runInNewContext(section(main,'handleWalletIPC("wallet:unlock"','handleWalletIPC("wallet:password-setup"'),context);
 api.unlock=async input=>{selectCalls++;const result=await routes.get('wallet:unlock')({},input);if(replyGate)await replyGate.promise;return replyMap(result)};
 api.lock=async()=>routes.get('wallet:lock')();api.accountStatus=async()=>{statusReads++;return {ok:true,value:publicStatus(state.account)}};
 Object.assign(context,{setWalletCopy,renderPermissionError:()=>false,createRecoveryFileInput,RECOVERY_HISTORY_NOTICE:'PUBLIC unused recovery history',RECOVERY_CONNECTION_NOTICE:'PUBLIC unused recovery connection'});
 vm.runInNewContext(passwordSource.replace(/^import .*$/gm,'').replaceAll('export function ','function '),context);
 context.passwordUI=context.createPasswordVaultUI({api,document:doc,getKeyState:()=>context.keyState,getAccountStatus:()=>context.accountState,renderAccount:context.renderAccount});
 context.renderAccount({ok:true,value:publicStatus(A)});
 const choose=account=>get('account-list').children.find(n=>n.dataset.account===account).emit('click'),button=account=>get('account-list').children.find(n=>n.dataset.account===account),fail=i=>requests[i].reject(Object.assign(Error('PUBLIC selection failed'),{code:'PUBLIC_SELECT_FAILED'}));
 return {delayFinal:()=>{transit=[];return ()=>{const queued=transit;transit=null;for(const next of queued)context.renderKeyState(next)}},context,get,state,requests,balances,historyRequests,historyViews,audit,api,choose,button,fail,keyAccess,statusReads:()=>statusReads,holdReply:()=>{replyGate=deferred();return replyGate},begin:()=>{get('unlock-wallet').click();get('local-password').value='PUBLIC_UI_ONLY_NOT_CREDENTIAL';return {pending:get('password-form').emit('submit')}},selectCalls:()=>selectCalls,mapReply:fn=>replyMap=fn,
 change:value=>{Object.assign(state,value);notify()},publish:account=>context.renderAccount({ok:true,value:publicStatus(account)})};
}
test('R60 ordinary real-lifecycle failed unlock reports failure and allows a fresh explicit retry',async()=>{const f=fixture(),{pending}=f.begin();await tick();assert.equal(f.requests.length,1);f.requests[0].reject(Error('PUBLIC authorizer denied'));await pending;assert.equal(f.state.locked,true);assert.match(f.get('unlock-result').textContent,/authentication was cancelled or failed/);assert.equal(f.get('local-password').value,'');assert.equal(f.get('unlock-wallet').disabled,false);const next=f.begin();await tick();assert.equal(f.requests.length,2);f.requests[1].resolve({});await next.pending;assert.equal(f.state.locked,false);assert.equal(f.get('password-sheet').open,false);assert.match(f.get('unlock-result').textContent,/Wallet unlocked/)});
test('R60 a same-account newer public view owns notice against old unlock IPC success',async()=>{const f=fixture(),gate=f.holdReply(),{pending}=f.begin();await tick();f.requests[0].resolve({});await tick();assert.equal(f.state.locked,false);f.publish(A);f.get('unlock-result').textContent='PUBLIC newer same-account view';const reads=f.statusReads();gate.resolve();await pending;assert.equal(f.get('unlock-result').textContent,'PUBLIC newer same-account view');assert.equal(f.statusReads(),reads)});
test('R60 later actor owns notice against old unlock IPC success',async()=>{const f=fixture(),gate=f.holdReply(),{pending}=f.begin();await tick();f.requests[0].resolve({});await tick();f.keyAccess.setAccount(C);f.publish(C);f.get('unlock-result').textContent='PUBLIC actor C notice';gate.resolve();await pending;assert.equal(f.context.activeAccount,C);assert.equal(f.get('unlock-result').textContent,'PUBLIC actor C notice');assert.equal(f.state.locked,true)});
test('R60 later explicit lock owns notice against already completed unlock IPC',async()=>{const f=fixture(),gate=f.holdReply(),{pending}=f.begin();await tick();f.requests[0].resolve({});await tick();f.keyAccess.lock('manual');f.get('unlock-result').textContent='PUBLIC newer manual lock notice';gate.resolve();await pending;assert.equal(f.get('unlock-result').textContent,'PUBLIC newer manual lock notice');assert.equal(f.state.locked,true)});
test('R60 newer same-account view owns notice against prior failed unlock IPC',async()=>{const f=fixture(),gate=f.holdReply(),{pending}=f.begin();await tick();f.requests[0].reject(Error('PUBLIC authorizer denied'));await tick();f.publish(A);f.get('unlock-result').textContent='PUBLIC newer failed-attempt view';gate.resolve();await pending;assert.equal(f.get('unlock-result').textContent,'PUBLIC newer failed-attempt view')});
test('R60 explicit close and new unlock form retain their own draft and notice',async()=>{const f=fixture(),gate=f.holdReply(),{pending}=f.begin();await tick();f.requests[0].resolve({});await tick();f.get('cancel-custody').click();await tick();f.get('unlock-wallet').click();f.get('local-password').value='PUBLIC_NEW_UI_ONLY';f.get('password-result').textContent='PUBLIC new form error';f.get('unlock-result').textContent='PUBLIC new form notice';gate.resolve();await pending;assert.equal(f.get('local-password').value,'PUBLIC_NEW_UI_ONLY');assert.equal(f.get('password-result').textContent,'PUBLIC new form error');assert.equal(f.get('unlock-result').textContent,'PUBLIC new form notice');assert.equal(f.get('password-sheet').open,true)});
test('R60 duplicate submit while authenticating never starts second authorizer',async()=>{const f=fixture(),{pending}=f.begin();await tick();await f.get('password-form').emit('submit');assert.equal(f.requests.length,1);assert.equal(f.selectCalls(),1);f.requests[0].reject(Error('PUBLIC denied'));await pending;assert.equal(f.get('local-password').value,'')});

test('R60 manual lock during real authorizer wait retires old failure without relocking new view',async()=>{const f=fixture(),{pending}=f.begin();await tick();f.keyAccess.lock('manual');f.get('unlock-result').textContent='PUBLIC manual cancellation notice';f.requests[0].reject(Error('PUBLIC late denied'));await pending;assert.equal(f.state.locked,true);assert.equal(f.state.lockReason,'manual');assert.equal(f.get('unlock-result').textContent,'PUBLIC manual cancellation notice');assert.equal(f.statusReads(),0)});
test('R60 original successful unlock may reconcile its protected selected-account result',async()=>{const f=fixture(),{pending}=f.begin();await tick();f.requests[0].resolve({account:B,commit:()=>f.audit.push({kind:'PUBLIC candidate commit, no custody'})});await pending;assert.equal(f.state.account,B);await tick();assert.equal(f.context.activeAccount,B);assert.equal(f.state.locked,false);assert.equal(f.statusReads(),1);assert.match(f.get('unlock-result').textContent,/Wallet unlocked/);assert.equal(f.audit.filter(a=>a.kind==='PUBLIC candidate commit, no custody').length,1)});
test('R60 original Main refusal before authentication remains visible and explicitly retryable',async()=>{const f=fixture();f.context.accountChangeInProgress=true;const first=f.begin();await first.pending;assert.equal(f.requests.length,0);assert.match(f.get('unlock-result').textContent,/Finish the current account action first/);f.context.accountChangeInProgress=false;const next=f.begin();await tick();assert.equal(f.requests.length,1);f.requests[0].resolve({});await next.pending;assert.equal(f.state.locked,false);assert.match(f.get('unlock-result').textContent,/Wallet unlocked/)});


test('successful IPC before the final security event dismisses only its own dialog', async () => {
  const f = fixture();
  const deliver = f.delayFinal();
  const {pending} = f.begin();
  await tick();
  f.requests[0].resolve({});
  await tick();
  const current = {...f.state};
  await pending;
  assert.equal(f.get('password-sheet').open, true);
  assert.equal(f.get('local-password').value, '');
  deliver();
  assert.equal(f.get('password-sheet').open, false);
  assert.match(f.get('unlock-result').textContent, /Wallet unlocked/);
  assert.equal(f.statusReads(), 1);
  f.change(current);
  assert.equal(f.statusReads(), 1);
});
