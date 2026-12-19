import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createSessionRecoveryUI} from '../src/wallet-session-recovery-ui.mjs';
function original(id='A',digit='a'){
 return {requestId:'public-request-'+id,requestDigest:digit.repeat(64),productId:'wallet',
  createdAt:'2026-12-18T12:00:00.000Z',expiresAt:'2026-12-18T12:05:00.000Z',
  deliveryAttempted:false,signed:true,publicationStatus:'publish-unknown'};
}
function outcome(row,state='pending'){
 return {ok:true,value:{requestId:row.requestId,state,expiresAt:state==='not_found'?null:row.expiresAt,
  expired:true,retryAuthorized:false,callbackEmitted:false,productSessionCreated:false}};
}
function fixture(options={}){
 const nodes=new Map(),node=()=>({children:[],textContent:'',disabled:false,setAttribute(){},append(...items){this.children.push(...items);for(const item of items)if(item.id)nodes.set(item.id,item);},replaceChildren(...items){this.children=[...items];},addEventListener(name,fn){this[name]=fn;}}),root=node(),document={createElement:node,querySelector:()=>root};
 const state={account:'0x'+'1'.repeat(40),revision:1,locked:false,authenticating:false};let lists=0,reads=0;
 const row=original();
 const api={async sessionPublicationRecords(){lists++;return {ok:true,value:[row]};},async sessionPublicationOutcome(digest){reads++;assert.equal(digest,row.requestDigest);return outcome(row);}};
 const ui=createSessionRecoveryUI({api,getKeyState:()=>state,document,...options});ui.render();const section=root.children[0],help=section.children[1],refresh=section.children[2],rows=section.children[3],output=section.children[4];
 return {api,state,ui,help,refresh,rows,output,counts:()=>({lists,reads})};
}
test('session recovery makes local observation persistence explicit',()=>{const f=fixture();assert.match(f.help.textContent,/may save.*locally/i);});
test('an old stalled list cannot block or finish a newer account list',async()=>{
 const f=fixture(),resolvers=[];f.api.sessionPublicationRecords=()=>new Promise(resolve=>resolvers.push(resolve));const old=f.refresh.click();assert.equal(resolvers.length,1);
 f.state.account='0x'+'2'.repeat(40);f.state.revision++;f.ui.render();const current=f.refresh.click();assert.equal(resolvers.length,2);
 resolvers[0]({ok:true,value:[]});await old;assert.equal(f.refresh.disabled,true);resolvers[1]({ok:true,value:[]});await current;assert.equal(f.refresh.disabled,false);assert.match(f.output.textContent,/does not prove/i);
});
test('timed out list retains its physical slot until settlement and needs explicit refresh',async()=>{
 let fire,release,requests=0;const f=fixture({schedule:fn=>{fire=fn;return 1},cancel:()=>{}});f.api.sessionPublicationRecords=()=>{requests++;return new Promise(resolve=>{release=resolve})};
 const pending=f.refresh.click();assert.equal(requests,1);fire();await pending;assert.match(f.output.textContent,/may still be running/i);await f.refresh.click();assert.equal(requests,1);
 release({ok:true,value:[]});await Promise.resolve();await Promise.resolve();assert.equal(requests,1);f.api.sessionPublicationRecords=async()=>{requests++;return {ok:true,value:[]}};await f.refresh.click();assert.equal(requests,2);assert.match(f.output.textContent,/does not prove/i);
});
test('different accounts are bounded by two physical reads until actual settlement',async()=>{
 const resolvers=[],f=fixture({schedule:()=>1,cancel:()=>{}});f.api.sessionPublicationRecords=()=>new Promise(resolve=>resolvers.push(resolve));
 const first=f.refresh.click();f.state.account='0x'+'2'.repeat(40);f.state.revision++;f.ui.render();const second=f.refresh.click();f.state.account='0x'+'3'.repeat(40);f.state.revision++;f.ui.render();await f.refresh.click();assert.equal(resolvers.length,2);assert.match(f.output.textContent,/may still be running/i);
 resolvers[0]({ok:true,value:[]});await first;const third=f.refresh.click();assert.equal(resolvers.length,3);resolvers[2]({ok:true,value:[]});await third;resolvers[1]({ok:true,value:[]});await second;assert.match(f.output.textContent,/does not prove/i);assert.equal(f.refresh.disabled,false);
});
test('timed out original outcome is not queried again while still physically running',async()=>{
 let fire,release,queries=0;const f=fixture({schedule:fn=>{fire=fn;return 1},cancel:()=>{}});await f.refresh.click();f.api.sessionPublicationOutcome=()=>{queries++;return new Promise(resolve=>{release=resolve})};
 const check=f.rows.children[0].children[1],pending=check.click();fire();await pending;assert.match(f.output.textContent,/may save.*locally/i);await check.click();assert.equal(queries,1);
 release(outcome(original(),'completed'));await Promise.resolve();await Promise.resolve();assert.equal(queries,1);assert.match(f.output.textContent,/may still be running/i);
});
test('mounted recovery UI reads local records then explicitly queries one original, never auto-polls or claims a new grant',async()=>{
 const f=fixture();assert.deepEqual(f.counts(),{lists:0,reads:0});await f.refresh.click();assert.deepEqual(f.counts(),{lists:1,reads:0});
 await f.rows.children[0].children[1].click();assert.deepEqual(f.counts(),{lists:1,reads:1});assert.match(f.output.textContent,/Request expired/);assert.match(f.output.textContent,/no new grant or callback/);
});
test('mounted recovery UI discards late response after lock/account change and clears prior account records',async()=>{
 const f=fixture();await f.refresh.click();let release;f.api.sessionPublicationOutcome=()=>new Promise(resolve=>{release=resolve;});
 const waiting=f.rows.children[0].children[1].click();f.state.locked=true;f.state.revision++;f.ui.render();release(outcome(original(),'completed'));await waiting;
 assert.equal(f.rows.children.length,0);assert.equal(f.output.textContent,'');assert.equal(f.refresh.disabled,true);
 f.state.locked=false;f.state.account='0x'+'2'.repeat(40);f.state.revision++;f.ui.render();assert.equal(f.rows.children.length,0);assert.equal(f.refresh.disabled,false);
});
test('retired original-record controls cannot query after account switch or a new list',async()=>{
 const f=fixture();await f.refresh.click();const old=f.rows.children[0].children[1];
 f.state.account='0x'+'2'.repeat(40);f.state.revision++;await old.click();assert.deepEqual(f.counts(),{lists:1,reads:0});
 await f.refresh.click();const previous=f.rows.children[0].children[1];await f.refresh.click();await previous.click();assert.deepEqual(f.counts(),{lists:3,reads:0});
 await f.rows.children[0].children[1].click();assert.deepEqual(f.counts(),{lists:3,reads:1});
});
test('recovery cannot list or query without the selected account and original read bridge',async()=>{
 const f=fixture();f.state.account=null;f.ui.render();assert.equal(f.refresh.disabled,true);await f.refresh.click();assert.deepEqual(f.counts(),{lists:0,reads:0});
 f.state.account='0x'+'1'.repeat(40);delete f.api.sessionPublicationRecords;f.ui.render();assert.equal(f.refresh.disabled,true);await f.refresh.click();assert.deepEqual(f.counts(),{lists:0,reads:0});
});
test('missing outcome bridge disables original query without altering retained records',async()=>{
 const f=fixture();await f.refresh.click();const check=f.rows.children[0].children[1];delete f.api.sessionPublicationOutcome;f.ui.render();assert.equal(check.disabled,true);await check.click();assert.equal(f.counts().reads,0);assert.equal(f.rows.children.length,1);
});
test('mounted recovery UI refuses malformed outcome success flags and preserves UNKNOWN messaging',async()=>{
 const f=fixture();await f.refresh.click();f.api.sessionPublicationOutcome=async()=>({ok:true,value:{...outcome(original(),'completed').value,retryAuthorized:true}});
 await f.rows.children[0].children[1].click();assert.match(f.output.textContent,/retained, no automatic retry/);
});
for(const name of ['preload.cjs','preload-native.cjs'])test('actual '+name+' and main handler bodies route mounted UI reads only through the sensitive original authority',async()=>{
 const f=fixture(),local=f.api.sessionPublicationRecords,read=f.api.sessionPublicationOutcome,handlers=new Map();let sensitive=0,exposed;
 const main=await readFile(new URL('../src/main.mjs',import.meta.url),'utf8'),start=main.indexOf("handleWalletIPC('wallet:session-publication-records'"),end=main.indexOf('\nhandleWalletIPC("wallet:password-setup"',start);
 assert.ok(start>=0&&end>start);
 runInNewContext(main.slice(start,end),{handleWalletIPC:(name,fn)=>handlers.set(name,fn),sensitiveIPC:async action=>{sensitive++;return {ok:true,value:await action()};},walletAuthority:{canonicalPublicationRecords:async()=> (await local()).value,readCanonicalPublicationOutcome:async digest=>(await read(digest)).value}});
 runInNewContext(await readFile(new URL('../src/'+name,import.meta.url),'utf8'),{require:name=>{assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld(name,value){assert.equal(name,'ynxWallet');exposed=value;}},ipcRenderer:{invoke:(name,...args)=>handlers.get(name)({},...args)}};}});
 f.api.sessionPublicationRecords=exposed.sessionPublicationRecords;f.api.sessionPublicationOutcome=exposed.sessionPublicationOutcome;
 await f.refresh.click();await f.rows.children[0].children[1].click();assert.equal(sensitive,2);assert.deepEqual(f.counts(),{lists:1,reads:1});assert.match(f.output.textContent,/may save.*locally/i);
});

test('same-product sign-in originals have distinct visible identities and immutable query selectors',async()=>{
 const f=fixture(),a=original(),b=original('B','b'),reads=[];
 f.api.sessionPublicationRecords=async()=>({ok:true,value:[{...a},b]});
 await f.refresh.click();
 const [first,second]=f.rows.children;
 assert.notEqual(first.children[0].textContent,second.children[0].textContent);
 assert.ok(first.children[0].textContent.includes(a.requestId));
 assert.ok(second.children[0].textContent.includes(b.requestId));
 assert.ok(second.children[0].textContent.includes(b.requestDigest));
 const selected={...b};
 Object.assign(b,a);
 f.api.sessionPublicationOutcome=async digest=>{reads.push(digest);return outcome(selected,'not_found');};
 await second.children[1].click();
 assert.deepEqual(reads,[selected.requestDigest]);
 assert.ok(f.output.textContent.includes(selected.requestId));assert.match(f.output.textContent,/UNKNOWN/);
});

test('another sign-in query immediately retires a prior completion and identifies the selected original through failure',async()=>{
 const f=fixture(),a=original(),b=original('B','b'),next=Promise.withResolvers(),reads=[];
 f.api.sessionPublicationRecords=async()=>({ok:true,value:[a,b]});
 f.api.sessionPublicationOutcome=async digest=>{
  reads.push(digest);return digest===a.requestDigest?outcome(a,'completed'):next.promise;
 };
 await f.refresh.click();await f.rows.children[0].children[1].click();
 assert.match(f.output.textContent,/Original service record completed/);
 const waiting=f.rows.children[1].children[1].click(),during=f.output.textContent;
 next.reject(Error('PUBLIC_LOST_REPLY'));await waiting;
 assert.doesNotMatch(during,/completed/);assert.ok(during.includes(b.requestId));
 assert.ok(f.output.textContent.includes(b.requestId));assert.doesNotMatch(f.output.textContent,/completed/);
 assert.match(f.output.textContent,/retained, no automatic retry/);assert.deepEqual(reads,[a.requestDigest,b.requestDigest]);
});

test('a missing or wrong request ID cannot attach a completed observation to a different original',async()=>{
 for(const requestId of [undefined,original('B','b').requestId]){
  const f=fixture(),a=original();await f.refresh.click();
  f.api.sessionPublicationOutcome=async()=>({ok:true,value:{...outcome(a,'completed').value,requestId}});
  await f.rows.children[0].children[1].click();
  assert.doesNotMatch(f.output.textContent,/completed/);
  assert.match(f.output.textContent,/retained, no automatic retry/);
  assert.equal(f.rows.children.length,1);
 }
});

test('malformed or repeated request selectors cannot leave actionable rows from a partial refresh',async()=>{
 const a=original();
 for(const patch of [{requestId:''},{requestDigest:'invalid'},{requestDigest:a.requestDigest}]){
  const f=fixture();await f.refresh.click();const old=f.rows.children[0].children[1];
  f.api.sessionPublicationRecords=async()=>({ok:true,value:[a,{...original('B','b'),...patch}]});
  await f.refresh.click();await old.click();
  assert.equal(f.rows.children.length,0);assert.match(f.output.textContent,/Local records unavailable/);
  assert.equal(f.counts().reads,0);
 }
});

test('identical request IDs retain distinct digest selection and row status until the next list begins',async()=>{
 const f=fixture(),a=original(),b=original('A','b'),reads=[];
 f.api.sessionPublicationRecords=async()=>({ok:true,value:[a,b]});
 f.api.sessionPublicationOutcome=async digest=>{reads.push(digest);return outcome(b,'completed');};
 await f.refresh.click();
 const [first,second]=f.rows.children;
 assert.ok(first.children[0].textContent.includes(a.requestDigest));
 assert.ok(second.children[0].textContent.includes(b.requestDigest));
 await second.children[1].click();
 assert.deepEqual(reads,[b.requestDigest]);assert.match(f.output.textContent,/^#2 .*completed/);
 const pending=Promise.withResolvers();f.api.sessionPublicationRecords=()=>pending.promise;
 const refreshing=f.refresh.click();
 assert.equal(f.rows.children.length,0);assert.doesNotMatch(f.output.textContent,/completed|public-request-A/);
 pending.resolve({ok:false});await refreshing;await second.children[1].click();
 assert.deepEqual(reads,[b.requestDigest]);assert.match(f.output.textContent,/Local records unavailable/);
});

test('local-only and unsigned originals never become queryable; a result with no expiry observation stays unconfirmed',async()=>{
 const f=fixture(),a=original(),b={...original('B','b'),publicationStatus:'not-published'},
  c={...original('C','c'),signed:false,publicationStatus:'not-published'};
 f.api.sessionPublicationRecords=async()=>({ok:true,value:[a,b,c]});
 await f.refresh.click();
 for(const row of f.rows.children.slice(1)){assert.equal(row.children[1].disabled,true);await row.children[1].click();}
 assert.equal(f.counts().reads,0);
 const reply=outcome(a,'completed');delete reply.value.expired;
 f.api.sessionPublicationOutcome=async()=>reply;
 await f.rows.children[0].children[1].click();
 assert.match(f.output.textContent,/Original outcome unavailable/);assert.doesNotMatch(f.output.textContent,/completed/);
});
