import test from'node:test';import assert from'node:assert/strict';
import{bindDeviceRegistrationUI}from'../src/wallet-device-registration-ui.mjs';
function fixture(){const nodes=new Map(),events={},calls=[];for(const id of ['#app-device-register','#app-device-register-cancel','#app-device-register-status'])nodes.set(id,{disabled:false,hidden:false,textContent:'',addEventListener:(name,fn)=>{events[id+name]=fn;}});
 const context={account:'PUBLIC-account',revision:1,locked:false},creation={phase:'awaiting-original-registration'},status={phase:'idle'},api={async deviceRegistrationStatus(){return{ok:true,value:{...status}};},async prepareDeviceRegistration(...args){calls.push(['prepare',args]);return{ok:true};},async cancelDeviceRegistration(...args){calls.push(['cancel',args]);return{ok:true,value:{phase:'cancelled-before-account'}};}};
 const ui=bindDeviceRegistrationUI({root:{querySelector:id=>nodes.get(id)},api,readContext:()=>context,readCreation:()=>creation});return{nodes,events,calls,context,creation,status,api,ui};}
test('registration panel requests a separate review with zero terms and never approves from the panel',async()=>{const f=fixture();await f.events['#app-device-registerclick']();assert.deepEqual(f.calls,[['prepare',[]]]);assert(!/connected yet/.test(f.nodes.get('#app-device-register-status').textContent));f.ui.render({phase:'review'});assert.equal(f.nodes.get('#app-device-register-cancel').hidden,false);await f.events['#app-device-register-cancelclick']();assert.deepEqual(f.calls[1],['cancel',[]]);});
test('registration panel keeps unknown and saved challenge separate from registration success',()=>{const f=fixture();f.ui.render({phase:'awaiting-original-challenge',queryOnly:true,registered:false});assert.equal(f.nodes.get('#app-device-register').disabled,true);assert.match(f.nodes.get('#app-device-register-status').textContent,/not connected yet/);f.ui.render({phase:'original-pair-unknown',queryOnly:true});assert.match(f.nodes.get('#app-device-register-status').textContent,/query only/);assert.equal(f.nodes.get('#app-device-register-cancel').hidden,true);});
test('locked, foreign, cleanup-debt and pre-creation states cannot prepare another registration',()=>{const f=fixture();f.context.locked=true;f.ui.render();assert.equal(f.nodes.get('#app-device-register').disabled,true);f.context.locked=false;f.ui.render({phase:'review',account:'other'});assert.match(f.nodes.get('#app-device-register-status').textContent,/original account/);f.ui.render({cleanupUnresolved:true});assert.equal(f.nodes.get('#app-device-register').disabled,true);f.creation.phase='idle';f.ui.render({phase:'idle'});assert.equal(f.nodes.get('#app-device-register').disabled,true);});
test('late account switch cannot render an earlier registration result or release duplicate clicks',async()=>{const f=fixture();let done;f.api.prepareDeviceRegistration=()=>new Promise(resolve=>{done=resolve;});const first=f.events['#app-device-registerclick']();assert.equal(f.nodes.get('#app-device-register').disabled,true);await f.events['#app-device-registerclick']();f.context.account='other';f.context.revision++;done({ok:false});await first;assert.doesNotMatch(f.nodes.get('#app-device-register-status').textContent,/request unavailable/);});
test('cold original records are read-only, account fenced and never interpreted as registration success',async()=>{
 class Element{constructor(){this.children=[];this.events={};this.textContent='';}replaceChildren(){this.children=[];}append(...nodes){this.children.push(...nodes);}addEventListener(name,fn){this.events[name]=fn;}}
 const nodes=new Map(['#app-device-register','#app-device-register-cancel','#app-device-register-status','#app-device-registration-history'].map(id=>[id,new Element()])),context={account:'PUBLIC-account',revision:1,locked:false},calls=[];
 const ui=bindDeviceRegistrationUI({root:{querySelector:id=>nodes.get(id),createElement:()=>new Element()},readContext:()=>context,readCreation:()=>({phase:'idle'}),api:{async deviceRegistrationStatus(){return{ok:true,value:{phase:'idle'}};},async deviceRegistrationHistory(){calls.push('history');return{ok:true,value:[{recordVersion:2,productId:'developer',createdAt:'PUBLIC time',requestDigest:'a'.repeat(64),pairEntered:true}]};},async deviceRegistrationOutcome(digest){calls.push(['read',digest]);return{ok:true,value:{status:'response-retained',queryOnly:true,registered:false}};}}});
 await ui.refresh();const list=nodes.get('#app-device-registration-history');assert.equal(list.children.length,1);const item=list.children[0];await item.children[1].events.click();assert.match(item.children[2].textContent,/not established/);assert.deepEqual(calls,['history',['read','a'.repeat(64)]]);context.account='other';context.revision++;ui.render();assert.equal(list.children.length,0);assert.equal(nodes.get('#app-device-register').disabled,true);
});
test('a saved pair only opens a separate completion review; any completion marker prevents a second proof',async()=>{
 class Element{constructor(){this.children=[];this.events={};}replaceChildren(){this.children=[];}append(...nodes){this.children.push(...nodes);}addEventListener(name,fn){this.events[name]=fn;}}
 const nodes=new Map(['#app-device-register','#app-device-register-cancel','#app-device-register-status','#app-device-registration-history'].map(id=>[id,new Element()])),context={account:'PUBLIC-account',revision:1,locked:false},row={recordVersion:2,productId:'developer',createdAt:'PUBLIC',requestDigest:'b'.repeat(64),pairEntered:true,originalResponseRetained:true},calls=[];
 const ui=bindDeviceRegistrationUI({root:{querySelector:id=>nodes.get(id),createElement:()=>new Element()},readContext:()=>context,readCreation:()=>({phase:'idle'}),api:{async deviceRegistrationStatus(){return{ok:true,value:{phase:'awaiting-original-challenge',queryOnly:true}};},async deviceRegistrationHistory(){return{ok:true,value:[{...row}]};},async prepareDeviceCompletion(...args){calls.push(args);return{ok:true};}}});
 await ui.refresh();const history=nodes.get('#app-device-registration-history');assert.equal(history.children[0].children.length,4);await history.children[0].children[3].events.click();assert.deepEqual(calls,[['b'.repeat(64)]]);row.recordVersion=3;row.completionOriginalPresent=true;await ui.refresh();assert.equal(history.children[0].children.length,3);
});
test('held originals can be saved from the locked panel without querying history or preparing a new operation',async()=>{
 class Element{constructor(){this.children=[];this.events={};}replaceChildren(){this.children=[];}append(...nodes){this.children.push(...nodes);}addEventListener(n,f){this.events[n]=f;}}
 const nodes=new Map(['#app-device-register','#app-device-register-cancel','#app-device-register-status','#app-device-local-save','#app-device-local-save-status','#app-device-registration-history'].map(id=>[id,new Element()])),context={account:'PUBLIC-account',revision:2,locked:true},state={phase:'original-completion-unknown',phaseKind:'completion',requestDigest:'e'.repeat(64),localSaveAvailable:true,localSaveRequired:true,queryOnly:true},calls=[];
 const ui=bindDeviceRegistrationUI({root:{querySelector:id=>nodes.get(id),createElement:()=>new Element()},readContext:()=>context,readCreation:()=>({phase:'idle'}),api:{async deviceRegistrationStatus(){return{ok:true,value:{...state}};},async deviceRegistrationHistory(){calls.push('history');return{ok:true,value:[]};},async saveDeviceCompletionOriginal(...args){calls.push(['local-save',args]);state.localSaveRequired=false;return{ok:true,value:{stored:true,queryOnly:true,canRetry:false}};}}});
 await ui.refresh();const save=nodes.get('#app-device-local-save');assert.equal(save.hidden,false);assert.equal(save.disabled,false);await save.events.click();assert.deepEqual(calls,[['local-save',['e'.repeat(64)]]]);assert.equal(save.hidden,true);assert.match(nodes.get('#app-device-local-save-status').textContent,/remains read-only/);
});
test('a successful IPC envelope without confirmed original storage never displays a saved result',async()=>{
 for(const value of [undefined,{stored:false},{stored:true,queryOnly:false},{stored:true,queryOnly:true,canRetry:true}]){
  const nodes=new Map(),events={};for(const id of ['#app-device-register','#app-device-register-cancel','#app-device-register-status','#app-device-local-save','#app-device-local-save-status'])nodes.set(id,{textContent:'',addEventListener:(name,fn)=>{events[id+name]=fn;}});
  const state={phase:'original-completion-unknown',phaseKind:'completion',requestDigest:'f'.repeat(64),localSaveAvailable:true,localSaveRequired:true,queryOnly:true};
  const ui=bindDeviceRegistrationUI({root:{querySelector:id=>nodes.get(id)},readContext:()=>({account:'PUBLIC',revision:1,locked:true}),readCreation:()=>({phase:'idle'}),api:{async deviceRegistrationStatus(){return{ok:true,value:state};},async saveDeviceCompletionOriginal(){return{ok:true,value};}}});
  await ui.refresh();await events['#app-device-local-saveclick']();
  assert.match(nodes.get('#app-device-local-save-status').textContent,/Local save unconfirmed/);assert.equal(nodes.get('#app-device-local-save').hidden,false);
 }
});

test('Wallet completion history offers read-only reconciliation after interrupted association, never a second finish',async()=>{
 class Element{
  children=[];textContent='';events={};
  replaceChildren(){this.children=[];}
  append(...nodes){this.children.push(...nodes);}
  addEventListener(name,fn){this.events[name]=fn;}
 }
 const nodes=new Map(['#app-device-register','#app-device-register-cancel','#app-device-register-status','#app-device-registration-history'].map(id=>[id,new Element()]));
 const context={account:'PUBLIC-account',revision:1,locked:false},calls=[],requestDigest='f'.repeat(64);
 let unlock;
 const ui=bindDeviceRegistrationUI({root:{querySelector:id=>nodes.get(id),createElement:()=>new Element()},
   readContext:()=>context,readCreation:()=>({phase:'idle'}),api:{
    async deviceRegistrationStatus(){return{ok:true,value:{phase:'idle'}};},
    async deviceRegistrationHistory(){return{ok:true,value:[{recordVersion:3,productId:'wallet',createdAt:'PUBLIC time',requestDigest,completionResponseRetained:true}]};},
    async manageOriginalSession(action,key){
      calls.push([action,key]);
      if(action==='current')await new Promise(resolve=>{unlock=resolve;});
      return {ok:true,value:{account:'PUBLIC-account',requestDigest,phase:action==='status'?'finalizing':action==='stop'?'stopped':'observed',
        transactionAuthorized:false,retryAuthorized:false,remoteRevocationConfirmed:false,expiresAt:new Date(Date.now()+30000).toISOString()}};
    }
   }});
 await ui.refresh();const panel=nodes.get('#app-device-registration-history').children[0].children[3];
 const find=label=>panel.children.find(el=>el.textContent===label);
 await find('检查本机授权记录').events.click();
 assert.equal(find('关联这个设备'),undefined);
 const action=find('核对原关联结果');
 const pending=action.events.click();await action.events.click();context.revision++;unlock();await pending;
 assert.deepEqual(calls,[['status',requestDigest],['current',requestDigest]]);
 assert.doesNotMatch(panel.children[0].textContent,/查询时账户读取权限有效/);
 context.revision++;await ui.refresh();const second=nodes.get('#app-device-registration-history').children[0].children[3];
 const click=label=>second.children.find(el=>el.textContent===label).events.click();
 await click('检查本机授权记录');await click('停用本机权限');await click('确认仅停用本机权限');
 assert.equal(second.children.length,1);
 assert.match(second.children[0].textContent,/服务端撤销尚未确认/);
 assert.deepEqual(calls.at(-1),['stop',requestDigest]);
});

test('ordinary pre-approval references expose a single local lookup and retire on lock or account switch',async()=>{
 class Element{
  constructor(tag){this.tag=tag;this.children=[];this.events={};this.textContent='';}
  replaceChildren(){this.children=[];}
  append(...nodes){this.children.push(...nodes);}
  addEventListener(name,fn){this.events[name]=fn;}
 }
 const nodes=new Map(['#app-device-register','#app-device-register-cancel','#app-device-register-status','#app-device-registration-history'].map(id=>[id,new Element('div')]));
 const context={account:'PUBLIC-account',revision:20,locked:false},calls=[];
 const row={productId:'wallet',localReferenceOnly:true,requestDigest:'3'.repeat(64),applicationOperationId:'7'.repeat(64),
   createdAt:'2026-12-19T11:00:00.000Z',expiresAt:'2026-12-19T11:03:00.000Z',phase:'unknown',queryOnly:true,
   registered:false,newSession:false,transactionAuthorized:false,retryAuthorized:false,remoteRevocationConfirmed:false,
   outcomeUnknown:true};
 let pending;
 const api={
  async deviceRegistrationStatus(){return {ok:true,value:{phase:'idle'}};},
  async deviceRegistrationHistory(){return {ok:true,value:[row,{localReferenceUnavailable:true,productId:'wallet'}]};},
  async manageOriginalSession(...args){calls.push(args);pending=Promise.withResolvers();return pending.promise;},
  prepareDeviceCompletion(){assert.fail('no completion');},
  deviceRegistrationOutcome(){assert.fail('no pairing lookup');},
  deviceCompletionOutcome(){assert.fail('no completion lookup');}
 };
 const root={documentElement:{lang:'en'},querySelector:id=>nodes.get(id),createElement:name=>new Element(name)};
 const ui=bindDeviceRegistrationUI({root,readContext:()=>context,readCreation:()=>({phase:'idle'}),api});
 await ui.refresh();
 const history=nodes.get('#app-device-registration-history'),[reference,missing]=history.children;
 assert.equal(calls.length,0);assert.equal(history.children.length,2);
 assert.ok(reference.children.some(c=>c.textContent===row.requestDigest));
 assert.ok(reference.children.some(c=>c.textContent===row.applicationOperationId));
 assert.deepEqual(missing.children.filter(el=>el.tag==='button').map(el=>el.textContent),['Read local history again']);
 const buttons=reference.children.filter(c=>c.tag==='button');
 assert.equal(buttons.length,1);
 const lookup=buttons[0],status=reference.children.at(-2);
 assert.match(status.textContent,/unknown/);
 const reply=async patch=>{
   const pass=lookup.events.click();
   await lookup.events.click();
   pending.resolve({ok:true,value:{...row,account:'PUBLIC-account',...patch}});
   await pass;
 };
 await reply({requestDigest:'4'.repeat(64)});
 assert.deepEqual(calls,[['reference',row.requestDigest]]);
 assert.match(status.textContent,/could not be fully checked/);
 await reply({phase:'observed',transactionAuthorized:true});
 assert.match(status.textContent,/could not be fully checked/);
 await reply({phase:'stopped'});assert.match(status.textContent,/Server revocation is unconfirmed/);
 const late=lookup.events.click();context.revision++;context.locked=true;ui.render();
 pending.resolve({ok:true,value:{...row,account:'PUBLIC-account',phase:'stopped'}});
 await late;assert.equal(history.children.length,0);
 assert.doesNotMatch(status.textContent,/Stopped on this Mac/);
 context.locked=false;context.account='different';context.revision++;await lookup.events.click();
 assert.equal(calls.length,4);
});


test('a failed history read replaces prior controls with one explicit read, never another registration',async()=>{
 class Element{
  constructor(tag){this.tag=tag;this.children=[];this.events={};}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(){this.children=[];}
  addEventListener(name,fn){this.events[name]=fn;}
 }
 const nodes=new Map(['#app-device-register','#app-device-register-cancel','#app-device-register-status','#app-device-registration-history'].map(id=>[id,new Element('div')]));
 const root={documentElement:{lang:'zh'},querySelector:id=>nodes.get(id),createElement:name=>new Element(name)};
 const ctx={account:'PUBLIC',locked:false,revision:1},entry={recordVersion:2,productId:'wallet',
  requestDigest:'b'.repeat(64),createdAt:'PUBLIC',pairEntered:true,originalResponseRetained:true};
 let reads=0;
 const api={deviceRegistrationStatus:async()=>({ok:true,value:{phase:'idle'}}),
   prepareDeviceCompletion:()=>assert.fail('no new review'),prepareDeviceRegistration:()=>assert.fail('no registration'),
   deviceRegistrationHistory:async()=>++reads===2?{ok:false}:{ok:true,value:[entry]}};
 const ui=bindDeviceRegistrationUI({root,api,readContext:()=>ctx,readCreation:()=>({phase:'idle'})});
 const current=()=>nodes.get('#app-device-registration-history').children[0].children;
 await ui.refresh();assert.equal(current().length,4);
 await ui.refresh();assert.equal(current().length,2);
 const [info,reload]=current();assert.match(info.textContent,/未能完整核对/);
 assert.equal(reload.textContent,'重新读取本机记录');
 const reloadTask=reload.events.click();await reload.events.click();await reloadTask;
 assert.equal(reads,3);assert.equal(current().length,4);
 await reload.events.click();assert.equal(reads,3);
});
