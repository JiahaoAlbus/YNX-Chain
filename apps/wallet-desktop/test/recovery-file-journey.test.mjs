import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {DesktopKeyLifecycle} from "../src/key-lifecycle.mjs";
const {createPasswordVaultUI}=await import(process.env.YNX_RECOVERY_UI_SOURCE??"../src/password-vault-ui.mjs");
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};
function fixture(clock=null){
  const nodes=new Map(),calls=[],renders=[];let keyState={locked:true,revision:1};
  const accounts=["account-a","account-b"].map(account=>({account,ynxAccount:account,state:"protected"}));
  let status={initialized:true,passwordConfigured:true,account:"account-a",accounts};
  const fieldIDs=["local-password","local-confirm","recovery-value","recovery-file","recovery-backup-password","recovery-current-password","recovery-new-password","recovery-confirm"];
  class Node{
    constructor(id=""){this.id=id;this.listeners={};this._value="";this.files=[];this.open=false;this.hidden=false;this.disabled=false;this.children=[];this.ownerDocument=doc;this.textContent=""}
    set value(value){this._value=value;if(this.id==="recovery-file"&&value==="")this.files=[]}
    get value(){return this._value}
    set textContent(value){this.children=[];this._text=String(value)}
    get textContent(){return this.children.length?this.children.map(child=>child.textContent??"").join(""):this._text??""}
    addEventListener(type,handler){this.listeners[type]=handler}
    emit(type){return this.listeners[type]?.({preventDefault(){}})}
    showModal(){this.open=true} close(){this.open=false} focus(){}
    append(...items){this.children.push(...items)} replaceChildren(...items){this.children=items}
    cloneNode(){const node=new Node(this.id);node.disabled=this.disabled;return node}
    replaceWith(node){if(nodes.get(this.id)===this)nodes.set(this.id,node)}
  }
  const get=id=>{id=id.replace(/^#/,"");if(!nodes.has(id))nodes.set(id,new Node(id));return nodes.get(id)};
  const doc={documentElement:{},querySelector:get,querySelectorAll:selector=>{
    if(selector==="[data-custody-cancel]")return[get("cancel-custody")];
    if(selector.includes("#password-sheet input"))return fieldIDs.map(get);
    if(selector.includes("#password-form input"))return [...fieldIDs,"commit-recovery","submit-password","recovery-kind","recovery-account","recovery-password-mode"].map(get);
    return[];
  },createElement:()=>new Node(),createTextNode:text=>({textContent:text})};
  const api={lock:async()=>{keyState={locked:true,revision:keyState.revision+1};return keyState},accountStatus:async()=>({ok:true,value:status}),recoveryHistory:async()=>({ok:true,value:[]}),
    prepareRecovery:async input=>{calls.push({...input});return{ok:true,value:{previewId:"review-a",account:input.account,resetPassword:input.resetPassword,recoveryRequiredAccounts:[],expiresAt:Date.now()+60_000}}},commitRecovery:async id=>{calls.push({commit:id});return{ok:true,value:{...status,remoteDisconnectFailures:[]}}}};
  const ui=createPasswordVaultUI({api,schedule:clock?.schedule,cancelTimeout:clock?.cancel,document:doc,getKeyState:()=>keyState,getAccountStatus:()=>status,renderAccount:payload=>renders.push(payload)});
  const open=async()=>{await get("recover-wallet").emit("click");get("recovery-account").value=status.account;get("recovery-kind").value="encrypted-json";get("recovery-password-mode").value="keep";};
  const choose=(node,file)=>{node.emit("click");node.files=[file];node.emit("change")};
  const submit=()=>get("recovery-form").emit("submit");
  return{get,api,ui,calls,get status(){return status;},publishStatus:value=>{status=value;ui.render();},open,choose,submit,renders,setKeyState:value=>{keyState=value}};
}
const backup=text=>({size:Buffer.byteLength(text),text:async()=>text.replace(/^\uFEFF/,""),arrayBuffer:async()=>new TextEncoder().encode(text).buffer,slice(start,end){return backup(text.slice(start,end))}});
for(const change of ['new-account','later-unlock'])test(`R38 old recovery receipt after ${change} cannot announce success or refresh a newer owner`,async()=>{
 const h=fixture();await h.open();h.choose(h.get('recovery-file'),backup('PUBLIC current encrypted JSON'));await h.submit();
 const pending=deferred();h.api.commitRecovery=()=>pending.promise;const completing=h.get('commit-recovery').emit('click');
 const oldResult={...h.status,account:'account-a',remoteDisconnectFailures:[]},renderCount=h.renders.length;
 h.ui.cancel();h.status.account=change==='new-account'?'account-b':'account-a';h.setKeyState({locked:change==='new-account',revision:50,account:h.status.account,authenticating:false});
 h.get('unlock-result').textContent='New owner notice';h.get('recovery-current-password').value='New fictional draft';
 pending.resolve({ok:true,value:oldResult});await completing;
 assert.equal(h.get('unlock-result').textContent,'New owner notice');assert.equal(h.get('recovery-current-password').value,'New fictional draft');assert.equal(h.renders.length,renderCount);
});
test('R38 exact own main custody notifications still publish the recovered public account once',async t=>{
 const h=fixture(),life=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>{},method:'PUBLIC no-key fixture'}});life.setFocused(true);life.setAccount('account-b');t.after(()=>life.lock());
 h.status.account='account-b';h.setKeyState(life.status());
 const unsubscribe=life.subscribe(state=>{h.setKeyState(state);h.ui.cancel()});t.after(unsubscribe);
 h.api.lock=async()=>{life.lock();return life.status()};
 await h.open();h.get('recovery-account').value='account-a';h.get('recovery-account').emit('change');h.choose(h.get('recovery-file'),backup('PUBLIC current encrypted JSON'));await h.submit();
 let publishes=0,revokes=0;
 const context={accountChangeInProgress:false,walletConnectProposalActions:new Set(),keyAccess:life,walletConnectInbox:{pending:()=>[]},walletAuthority:{permissions:{revokeAll:async()=>{revokes++}}},walletConnect:{sessions:()=>[]},mainWindow:{webContents:{send:(name,value)=>{if(name==='wallet:account-status-result')h.publishStatus(value)}}}};
 const source=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),start=source.indexOf('async function custodyChange('),end=source.indexOf('app.on("open-url"',start);assert.ok(start>=0&&end>start);runInNewContext(source.slice(start,end),context);
 h.api.commitRecovery=async()=>({ok:true,value:await context.custodyChange(async(guard,beforePublish)=>{guard.assert();await beforePublish();guard.assert();publishes++;return {...h.status,account:'account-a'};})});
 await h.get('commit-recovery').emit('click');assert.equal(life.status().account,'account-a');assert.equal(life.status().locked,true);assert.equal(h.status.account,'account-a');assert.equal(h.renders.at(-1).value.account,'account-a');assert.match(h.get('unlock-result').textContent,/Account recovery is saved/);assert.equal(publishes,1);assert.equal(revokes,1);assert.equal(context.accountChangeInProgress,false);
});
test('R38 own recovery public refresh cannot publish after a same-revision later unlock',async()=>{
 const h=fixture();await h.open();h.choose(h.get('recovery-file'),backup('PUBLIC current encrypted JSON'));await h.submit();
 const read=deferred();let reading;const entered=new Promise(resolve=>reading=resolve);
 h.api.accountStatus=async()=>{reading();return read.promise};
 h.api.commitRecovery=async()=>{h.ui.cancel();h.setKeyState({locked:true,revision:4,account:'account-a',authenticating:false});h.publishStatus({...h.status});return {ok:true,value:{...h.status,remoteDisconnectFailures:[]}}};
 const pending=h.get('commit-recovery').emit('click');await entered;const renders=h.renders.length;
 h.setKeyState({locked:false,revision:4,account:'account-a',authenticating:false});h.get('unlock-result').textContent='Later unlock notice';
 read.resolve({ok:true,value:h.status});await pending;assert.equal(h.renders.length,renders);assert.equal(h.get('unlock-result').textContent,'Later unlock notice');
});
for(const boundary of ["same-account-reopen","account-switch","source-change"])test(`native chooser from ${boundary} cannot supply a backup to the new recovery draft`,async()=>{
  const h=fixture();await h.open();const old=h.get("recovery-file");old.emit("click");
  if(boundary==="source-change"){h.get("recovery-kind").value="private-key";h.get("recovery-kind").emit("change");h.get("recovery-kind").value="encrypted-json";h.get("recovery-kind").emit("change")}
  else{h.ui.cancel();if(boundary==="account-switch")h.status.account="account-b";await h.open()}
  old.files=[backup("OLD encrypted JSON")];old.emit("change");await h.submit();
  assert.equal(h.calls.length,0);assert.equal(h.get("recovery-review").hidden,true);
});
test("an old chooser cannot overwrite the fresh file deliberately selected in a reopened same-account recovery",async()=>{
  const h=fixture();await h.open();const old=h.get("recovery-file");old.emit("click");h.ui.cancel();await h.open();
  h.choose(h.get("recovery-file"),backup("NEW encrypted JSON"));old.files=[backup("OLD encrypted JSON")];old.emit("change");await h.submit();
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].value,"NEW encrypted JSON");assert.equal(h.calls[0].account,"account-a");
});
for(const bad of [null,{accounts:null},{accounts:[null]},{account:'missing',passwordConfigured:true,accounts:[{account:'account-a',ynxAccount:'account-a'}]},{account:'account-a',passwordConfigured:true,accounts:[{account:'account-a',ynxAccount:'account-a'},{account:'account-a',ynxAccount:'account-a'}]}])test('invalid public account status does not open recovery or publish a replacement',async()=>{
 const h=fixture();h.api.accountStatus=async()=>({ok:true,value:bad});await h.get('recover-wallet').emit('click');
 assert.equal(h.get('recovery-sheet').open,false);assert.equal(h.renders.length,0);assert.match(h.get('unlock-result').textContent,/could not enter recovery/i);assert.equal(h.calls.length,0);
});
for(const rows of [[null],[{id:'bad',revision:1}],[{id:'a'.repeat(64),revision:-1}],[{id:'a'.repeat(64),revision:1},{id:'a'.repeat(64),revision:1}]])test('malformed recovery history keeps offline backup recovery available',async()=>{
 const h=fixture();h.api.recoveryHistory=async()=>({ok:true,value:rows});
 await h.open();assert.equal(h.get('recovery-sheet').open,true);assert.match(h.get('recovery-result').textContent,/history is unavailable/);assert.equal(h.get('recovery-history').children.length,0);
 h.choose(h.get('recovery-file'),backup('PUBLIC independent offline backup'));await h.submit();
 assert.equal(h.calls.length,1);assert.equal(h.calls[0].account,'account-a');assert.equal(h.calls[0].value,'PUBLIC independent offline backup');assert.equal(h.get('recovery-review').hidden,false);
});
test('sparse public recovery status and history remain safely unavailable',async()=>{
 const status=fixture(),accounts=new Array(2);accounts[0]={account:'account-a',ynxAccount:'account-a'};
 status.api.accountStatus=async()=>({ok:true,value:{account:'account-a',passwordConfigured:true,accounts}});
 await status.get('recover-wallet').emit('click');assert.equal(status.get('recovery-sheet').open,false);assert.equal(status.renders.length,0);
 const history=fixture(),rows=new Array(2);rows[0]={id:'a'.repeat(64),revision:1};history.api.recoveryHistory=async()=>({ok:true,value:rows});
 await history.open();assert.equal(history.get('recovery-sheet').open,true);assert.equal(history.get('recovery-history').children.length,0);assert.match(history.get('recovery-result').textContent,/history is unavailable/);
});
test('valid original recovery history stays selectable',async()=>{
 const h=fixture(),id='a'.repeat(64);h.api.recoveryHistory=async()=>({ok:true,value:[{id,revision:7,accounts:['account-a']}]});await h.open();
 assert.equal(h.get('recovery-sheet').open,true);assert.equal(h.get('recovery-history').children.length,1);assert.equal(h.get('recovery-history').children[0].value,id);assert.doesNotMatch(h.get('recovery-result').textContent,/history is unavailable/);
});
for(const change of ['unlock','authenticating','account'])test(`same-revision ${change} retires an in-flight recovery preview`,async()=>{
 const h=fixture();await h.open();h.choose(h.get('recovery-file'),backup('PUBLIC backup'));const read=deferred();h.api.prepareRecovery=()=>read.promise;const pending=h.submit();
 h.setKeyState({locked:change!=='unlock',authenticating:change==='authenticating',revision:2,account:change==='account'?'foreign-account':undefined});
 read.resolve({ok:true,value:{previewId:'old-review',account:'account-a',resetPassword:false,recoveryRequiredAccounts:[],expiresAt:Date.now()+60000}});await pending;
 assert.equal(h.get('recovery-review').hidden,true);await h.get('commit-recovery').emit('click');assert.equal(h.calls.length,0);
});
for(const change of ['unlock','authenticating','account'])test(`same-revision ${change} retires a displayed recovery preview`,async()=>{
 const h=fixture();await h.open();h.choose(h.get('recovery-file'),backup('PUBLIC backup'));await h.submit();assert.equal(h.get('recovery-review').hidden,false);
 h.setKeyState({locked:change!=='unlock',authenticating:change==='authenticating',revision:2,account:change==='account'?'foreign-account':undefined});h.ui.render();
 assert.equal(h.get('recovery-review').hidden,true);await h.get('commit-recovery').emit('click');assert.equal(h.calls.filter(x=>x.commit).length,0);
});
test('same-revision unlocked recovery preview cannot commit before a render event',async()=>{
 const h=fixture();await h.open();h.choose(h.get('recovery-file'),backup('PUBLIC backup'));await h.submit();
 h.setKeyState({locked:false,revision:2});await h.get('commit-recovery').emit('click');
 assert.equal(h.calls.filter(x=>x.commit).length,0);assert.equal(h.get('recovery-review').hidden,true);
});
test('new same-account public view retires an in-flight recovery preview',async()=>{
 const h=fixture();await h.open();h.choose(h.get('recovery-file'),backup('PUBLIC backup'));const read=deferred();h.api.prepareRecovery=()=>read.promise;
 const pending=h.submit();h.publishStatus({...h.status,accounts:[h.status.accounts[0]]});
 read.resolve({ok:true,value:{previewId:'old-review',account:'account-a',resetPassword:false,recoveryRequiredAccounts:[],expiresAt:Date.now()+60000}});await pending;
 assert.equal(h.get('recovery-review').hidden,true);await h.get('commit-recovery').emit('click');assert.equal(h.calls.length,0);
});
test('new same-account public view prevents committing an older recovery preview',async()=>{
 const h=fixture();await h.open();h.choose(h.get('recovery-file'),backup('PUBLIC backup'));await h.submit();assert.equal(h.get('recovery-review').hidden,false);
 h.publishStatus({...h.status,accounts:[h.status.accounts[0]]});assert.equal(h.get('recovery-review').hidden,true);await h.get('commit-recovery').emit('click');
 assert.equal(h.calls.filter(x=>x.commit).length,0);assert.equal(h.get('recovery-review').hidden,true);
});
test("normal explicit file selection, bounded read, account preview and commit use only the current draft",async()=>{
  const h=fixture();await h.open();h.choose(h.get("recovery-file"),backup("CURRENT encrypted JSON"));await h.submit();
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].value,"CURRENT encrypted JSON");assert.equal(h.get("recovery-review").hidden,false);
  await h.get("commit-recovery").emit("click");assert.equal(h.calls[1].commit,"review-a");
});
for(const delta of [{account:"account-b"},{initialized:false},{passwordConfigured:false},{accounts:[]},{accounts:[{account:"account-a",state:"protected"}]},{accounts:[{account:"account-a",state:"protected"},{account:"account-a",state:"protected"}]},{accounts:[{account:"account-a",state:"recovery-required"},{account:"account-b",state:"protected"}]}])test(`commit acknowledgement cannot report a different recovery outcome: ${JSON.stringify(delta)}`,async()=>{
  const h=fixture();await h.open();h.choose(h.get("recovery-file"),backup("CURRENT encrypted JSON"));await h.submit();
  h.api.commitRecovery=async()=>({ok:true,value:{...h.status,remoteDisconnectFailures:[],...delta}});
  await h.get("commit-recovery").emit("click");assert.equal(h.get("recovery-sheet").open,true);
  assert.ok(!h.get("unlock-result").textContent.includes("Account recovery is saved"));
  assert.match(h.get("recovery-result").textContent,/Recovery did not finish/);
});
for(const failures of [[{topic:"retained-topic",code:"RELAY_UNAVAILABLE"}],undefined,"invalid",[null]])test(`saved recovery does not silently claim remote cleanup for ${JSON.stringify(failures)}`,async()=>{
  const h=fixture();await h.open();h.choose(h.get("recovery-file"),backup("CURRENT encrypted JSON"));await h.submit();
  h.api.commitRecovery=async()=>({ok:true,value:{...h.status,remoteDisconnectFailures:failures}});
  await h.get("commit-recovery").emit("click");assert.equal(h.get("recovery-sheet").open,false);
  assert.match(h.get("unlock-result").textContent,/Account recovery is saved/);
  assert.match(h.get("unlock-result").textContent,/Remote app connection cleanup is unconfirmed/);
});
test("successful exact recovery with confirmed empty failures remains locked-facing without an extra cleanup warning",async()=>{
  const h=fixture();await h.open();h.choose(h.get("recovery-file"),backup("CURRENT encrypted JSON"));await h.submit();await h.get("commit-recovery").emit("click");
  assert.match(h.get("unlock-result").textContent,/Unlock with the current local password/);
  assert.ok(!h.get("unlock-result").textContent.includes("cleanup is unconfirmed"));assert.equal(h.get("recovery-sheet").open,false);
});
test("reset-password preview must enumerate every other retained account before explicit commit",async()=>{
  const h=fixture();await h.open();h.get("recovery-password-mode").value="reset";h.get("recovery-password-mode").emit("change");
  h.choose(h.get("recovery-file"),backup("CURRENT encrypted JSON"));await h.submit();await h.get("commit-recovery").emit("click");
  assert.equal(h.calls.some(call=>call.commit),false);assert.equal(h.get("recovery-review").hidden,true);
});
test("matching reset-password outcome confirms the reviewed account and keeps every other account recovery-required",async()=>{
  const h=fixture();await h.open();h.get("recovery-password-mode").value="reset";h.get("recovery-password-mode").emit("change");
  h.api.prepareRecovery=async input=>({ok:true,value:{previewId:"reset-review",account:input.account,resetPassword:true,recoveryRequiredAccounts:["account-b"],expiresAt:Date.now()+60_000}});
  h.choose(h.get("recovery-file"),backup("CURRENT encrypted JSON"));await h.submit();
  h.api.commitRecovery=async()=>({ok:true,value:{...h.status,accounts:h.status.accounts.map(item=>({...item,state:item.account==="account-a"?"protected":"recovery-required"})),remoteDisconnectFailures:[]}});
  await h.get("commit-recovery").emit("click");assert.equal(h.get("recovery-sheet").open,false);assert.match(h.get("unlock-result").textContent,/Account recovery is saved/);
});
test("late saved acknowledgement after explicit cancel/reopen cannot close or alter the new recovery draft",async()=>{
  const h=fixture();await h.open();h.choose(h.get("recovery-file"),backup("CURRENT encrypted JSON"));await h.submit();
  const pending=deferred();h.api.commitRecovery=()=>pending.promise;const old=h.get("commit-recovery").emit("click");
  h.ui.cancel({explicit:true});await h.open();h.get("recovery-current-password").value="new fictional draft";h.get("unlock-result").textContent="new view notice";
  pending.resolve({ok:true,value:{...h.status,remoteDisconnectFailures:[]}});await old;
  assert.equal(h.get("recovery-sheet").open,true);assert.equal(h.get("recovery-current-password").value,"new fictional draft");assert.equal(h.get("unlock-result").textContent,"new view notice");
});
for(const remoteFailure of [false,true])test(`actual main custody-change result composes with recovery UI; remoteFailure=${remoteFailure}`,async t=>{
  const h=fixture();await h.open();h.choose(h.get("recovery-file"),backup("CURRENT encrypted JSON"));await h.submit();
  const life=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>{},method:"controlled-no-key-custody"}});
  life.setFocused(true);life.setAccount("account-a");t.after(()=>life.lock());
  const calls=[],events=[],pending=[{key:"old-request"}],sessions=[{topic:"old-session"}];
  const context={accountChangeInProgress:false,walletConnectProposalActions:new Set(),keyAccess:life,
    walletConnectInbox:{pending:()=>pending,finish:key=>calls.push(`finish:${key}`)},terminateWalletConnectReview:async(entry,reason)=>calls.push(`terminate:${reason}`),
    walletAuthority:{permissions:{revokeAll:async()=>{assert.equal(life.status().locked,true);calls.push("revoke-local")}}},
    walletConnect:{sessions:()=>sessions,disconnectSession:async()=>{calls.push("disconnect-remote");if(remoteFailure)throw Error("controlled remote failure")}},
    mainWindow:{webContents:{send:(name,value)=>events.push({name,value})}},safeCode:()=>"CONTROLLED_REMOTE_FAILURE"};
  const source=readFileSync(new URL("../src/main.mjs",import.meta.url),"utf8"),start=source.indexOf("async function custodyChange("),end=source.indexOf('app.on("open-url"',start);
  assert.ok(start>=0&&end>start);runInNewContext(source.slice(start,end),context);
  h.api.commitRecovery=async()=>({ok:true,value:await context.custodyChange(async(guard,beforePublish)=>{guard.assert();await beforePublish();guard.assert();calls.push("publish-controlled-status");return h.status;})});
  await h.get("commit-recovery").emit("click");
  assert.deepEqual(calls,["finish:old-request","terminate:ACCOUNT_CHANGED","revoke-local","publish-controlled-status","disconnect-remote"]);
  assert.equal(life.status().locked,true);assert.equal(context.accountChangeInProgress,false);
  assert.equal(events.at(-1).value.type,"custody-changed");assert.equal(events.at(-1).value.remoteDisconnectFailures.length,remoteFailure?1:0);
  assert.equal(h.get("unlock-result").textContent.includes("cleanup is unconfirmed"),remoteFailure);
  assert.equal(h.get("recovery-sheet").open,false);
});
test("late backup read after cancel cannot call prepareRecovery or clear a new form draft",async()=>{
  const h=fixture();await h.open();const pending=deferred(),file={size:4,text:()=>pending.promise,arrayBuffer:async()=>new TextEncoder().encode(await pending.promise).buffer,slice(){return this}};
  h.choose(h.get("recovery-file"),file);const old=h.submit();h.ui.cancel();await h.open();h.get("recovery-current-password").value="new fictional draft";
  pending.resolve("OLD!");await old;assert.equal(h.calls.length,0);assert.equal(h.get("recovery-current-password").value,"new fictional draft");
});
test("file text exceeding the declared selection size is refused before custody IPC",async()=>{
  const h=fixture();await h.open();h.choose(h.get("recovery-file"),{size:4,text:async()=>"longer changed file",arrayBuffer:async()=>new TextEncoder().encode("longer changed file").buffer,slice(){return this}});await h.submit();
  assert.equal(h.calls.length,0);assert.equal(h.get("recovery-review").hidden,true);
});
for(const control of ["recovery-account","recovery-kind","recovery-password-mode"])test(`late local backup bytes cannot become custody input after a new ${control} draft`,async()=>{
  const h=fixture();await h.open();const pending=deferred(),file={size:4,text:()=>pending.promise,arrayBuffer:async()=>new TextEncoder().encode(await pending.promise).buffer,slice(){return this}};
  h.choose(h.get("recovery-file"),file);const old=h.submit();
  h.get(control).value=control==="recovery-account"?"account-b":control==="recovery-kind"?"private-key":"reset";h.get(control).emit("change");
  h.get("recovery-new-password").value="new fictional password draft";pending.resolve("OLD!");await old;
  assert.equal(h.calls.length,0);assert.equal(h.get("recovery-new-password").value,"new fictional password draft");assert.equal(h.get("commit-recovery").disabled,false);
});
test("bounded UTF-8 recovery read preserves existing BOM and Unicode JSON compatibility",async()=>{
  const h=fixture();await h.open();const text='\uFEFF{"label":"离线备份"}';h.choose(h.get("recovery-file"),backup(text));await h.submit();
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].value,'{"label":"离线备份"}');
});
for(const delta of [{account:"account-b"},{previewId:""},{previewId:"x".repeat(129)},{resetPassword:true},{recoveryRequiredAccounts:["unknown-account"]},{recoveryRequiredAccounts:["account-a"]},{recoveryRequiredAccounts:["account-b","account-b"]},{expiresAt:0}])test(`a recovery review projection must match the selected account, mode and retained accounts: ${JSON.stringify(delta)}`,async()=>{
  const h=fixture();await h.open();h.api.prepareRecovery=async input=>({ok:true,value:{previewId:"review-a",account:input.account,resetPassword:input.resetPassword,recoveryRequiredAccounts:[],expiresAt:Date.now()+60_000,...delta}});
  h.choose(h.get("recovery-file"),backup("CURRENT encrypted JSON"));await h.submit();await h.get("commit-recovery").emit("click");
  assert.equal(h.get("recovery-review").hidden,true);assert.equal(h.calls.length,0);assert.match(h.get("recovery-result").textContent,/Recovery did not finish/);
});
test("changing the selected historic Wallet invalidates its pending preview, not a later recovery draft",async()=>{
  const h=fixture();await h.open();h.get("recovery-kind").value="previous-password";h.get("recovery-kind").emit("change");h.get("recovery-history").value="old-history";
  const pending=deferred();h.api.prepareRecovery=()=>pending.promise;const old=h.submit();
  h.get("recovery-history").value="new-history";h.get("recovery-history").emit("change");h.get("recovery-backup-password").value="new fictional password draft";
  pending.resolve({ok:true,value:{previewId:"old-review",account:"account-a",resetPassword:false,recoveryRequiredAccounts:[],expiresAt:Date.now()+60_000}});await old;
  assert.equal(h.get("recovery-review").hidden,true);assert.equal(h.get("recovery-backup-password").value,"new fictional password draft");await h.get("commit-recovery").emit("click");assert.equal(h.calls.length,0);
});
const recoveryClock=()=>{const timers=[];return{schedule(fn,ms){const t={fn,ms,active:true,unref(){}};timers.push(t);return t},cancel(t){t.active=false},expire(){const t=timers.find(v=>v.active);assert.ok(t,'expected recovery history deadline');t.active=false;t.fn()}}};
for(const boundary of ['status','history'])test(`new same-account public status retires an older recovery ${boundary} read`,async()=>{
 const h=fixture(),read=deferred(),old=h.status;h.api[boundary==='status'?'accountStatus':'recoveryHistory']=()=>read.promise;
 const opening=h.get('recover-wallet').emit('click');await new Promise(resolve=>setImmediate(resolve));
 h.publishStatus({...h.status,accounts:[h.status.accounts[0]]});const renders=h.renders.length;
 read.resolve(boundary==='status'?{ok:true,value:old}:{ok:true,value:[]});await opening;
 assert.equal(h.get('recovery-sheet').open,false);assert.equal(h.renders.length,renders);assert.equal(h.status.accounts.length,1);assert.equal(h.calls.length,0);
});
test('hung recovery history opens offline backup recovery with an explicit unavailable notice',async()=>{
 const clock=recoveryClock(),h=fixture(clock),read=deferred();h.api.recoveryHistory=()=>read.promise;const opening=h.get('recover-wallet').emit('click');await new Promise(r=>setImmediate(r));clock.expire();await opening;
 assert.equal(h.get('recovery-sheet').open,true);assert.match(h.get('recovery-result').textContent,/history is unavailable/);assert.equal(h.get('recovery-history').children.length,0);
 read.resolve({ok:true,value:[{id:'late-PUBLIC',revision:7}]});await new Promise(r=>setImmediate(r));assert.equal(h.get('recovery-history').children.length,0);assert.match(h.get('recovery-result').textContent,/history is unavailable/);
});
test('hung recovery history reads are bounded even across recovery reopens',async()=>{
 const clock=recoveryClock(),h=fixture(clock),reads=[];h.api.recoveryHistory=()=>{const p=deferred();reads.push(p);return p.promise};
 for(let i=0;i<2;i++){const opening=h.get('recover-wallet').emit('click');await new Promise(r=>setImmediate(r));clock.expire();await opening;assert.equal(h.get('recovery-sheet').open,true);h.ui.cancel();}
 const capped=h.get('recover-wallet').emit('click');await capped;assert.equal(reads.length,2);assert.match(h.get('recovery-result').textContent,/history is unavailable/);h.ui.cancel();
 reads[0].resolve({ok:true,value:[]});await new Promise(r=>setImmediate(r));const next=h.get('recover-wallet').emit('click');await new Promise(r=>setImmediate(r));assert.equal(reads.length,3);reads[2].resolve({ok:true,value:[]});await next;assert.equal(h.get('recovery-sheet').open,true);reads[1].resolve({ok:true,value:[{id:'late',revision:1}]});await new Promise(r=>setImmediate(r));assert.equal(h.get('recovery-history').children.length,0);
});
test('recovery history timeout cannot open an invalidated recovery view',async()=>{
 const clock=recoveryClock(),h=fixture(clock),read=deferred();h.api.recoveryHistory=()=>read.promise;const opening=h.get('recover-wallet').emit('click');await new Promise(r=>setImmediate(r));h.ui.cancel();h.setKeyState({locked:false,revision:99});clock.expire();await opening;assert.equal(h.get('recovery-sheet').open,false);read.resolve({ok:true,value:[]});
});
for(const boundary of ['unlock','revision','account'])test(`hung recovery history cannot reopen after ${boundary} without relying on UI cancellation`,async()=>{
 const clock=recoveryClock(),h=fixture(clock),read=deferred();h.api.recoveryHistory=()=>read.promise;const opening=h.get('recover-wallet').emit('click');await new Promise(r=>setImmediate(r));
 h.setKeyState(boundary==='unlock'?{locked:false,revision:2}:boundary==='revision'?{locked:true,revision:3}:{locked:true,revision:2,account:'different-public-account'});clock.expire();await opening;assert.equal(h.get('recovery-sheet').open,false);read.resolve({ok:true,value:[]});
});
test('history unavailable still permits the original offline backup review path',async()=>{
 const clock=recoveryClock(),h=fixture(clock),read=deferred();h.api.recoveryHistory=()=>read.promise;const opening=h.get('recover-wallet').emit('click');await new Promise(r=>setImmediate(r));clock.expire();await opening;
 h.get('recovery-account').value='account-a';h.get('recovery-kind').value='encrypted-json';h.get('recovery-password-mode').value='keep';h.choose(h.get('recovery-file'),backup('PUBLIC encrypted backup'));await h.submit();assert.equal(h.calls.length,1);assert.equal(h.calls[0].account,'account-a');assert.equal(h.calls[0].kind,'encrypted-json');assert.equal(h.calls[0].value,'PUBLIC encrypted backup');read.resolve({ok:true,value:[]});
});
test('malformed history is unavailable rather than an invented empty history',async()=>{
 const h=fixture();h.api.recoveryHistory=async()=>({ok:true,value:null});await h.get('recover-wallet').emit('click');assert.equal(h.get('recovery-sheet').open,true);assert.match(h.get('recovery-result').textContent,/history is unavailable/);assert.equal(h.get('recovery-history').children.length,0);
});
