import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createSessionRecoveryUI} from '../src/wallet-session-recovery-ui.mjs';
function fixture(options={}){
 const nodes=new Map(),node=()=>({children:[],textContent:'',disabled:false,setAttribute(){},append(...items){this.children.push(...items);for(const item of items)if(item.id)nodes.set(item.id,item);},replaceChildren(...items){this.children=[...items];},addEventListener(name,fn){this[name]=fn;}}),root=node(),document={createElement:node,querySelector:()=>root};
 const state={account:'0x'+'1'.repeat(40),revision:1,locked:false,authenticating:false};let lists=0,reads=0;
 const api={async sessionPublicationRecords(){lists++;return {ok:true,value:[{requestDigest:'digest-original',productId:'finance',signed:true,publicationStatus:'publish-unknown'}]};},async sessionPublicationOutcome(digest){reads++;assert.equal(digest,'digest-original');return {ok:true,value:{state:'pending',expired:true,retryAuthorized:false,callbackEmitted:false,productSessionCreated:false}};}};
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
 release({ok:true,value:{state:'completed',retryAuthorized:false,callbackEmitted:false,productSessionCreated:false}});await Promise.resolve();await Promise.resolve();assert.equal(queries,1);assert.match(f.output.textContent,/may still be running/i);
});
test('mounted recovery UI reads local records then explicitly queries one original, never auto-polls or claims a new grant',async()=>{
 const f=fixture();assert.deepEqual(f.counts(),{lists:0,reads:0});await f.refresh.click();assert.deepEqual(f.counts(),{lists:1,reads:0});
 await f.rows.children[0].children[1].click();assert.deepEqual(f.counts(),{lists:1,reads:1});assert.match(f.output.textContent,/Request expired/);assert.match(f.output.textContent,/no new grant or callback/);
});
test('mounted recovery UI discards late response after lock/account change and clears prior account records',async()=>{
 const f=fixture();await f.refresh.click();let release;f.api.sessionPublicationOutcome=()=>new Promise(resolve=>{release=resolve;});
 const waiting=f.rows.children[0].children[1].click();f.state.locked=true;f.state.revision++;f.ui.render();release({ok:true,value:{state:'completed',retryAuthorized:false,callbackEmitted:false,productSessionCreated:false}});await waiting;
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
 const f=fixture();await f.refresh.click();f.api.sessionPublicationOutcome=async()=>({ok:true,value:{state:'completed',retryAuthorized:true,callbackEmitted:false,productSessionCreated:false}});
 await f.rows.children[0].children[1].click();assert.match(f.output.textContent,/retained, no automatic retry/);
});
test('actual preload and main handler bodies route mounted UI reads only through the sensitive original authority',async()=>{
 const f=fixture(),local=f.api.sessionPublicationRecords,read=f.api.sessionPublicationOutcome,handlers=new Map();let sensitive=0,exposed;
 const main=await readFile(new URL('../src/main.mjs',import.meta.url),'utf8'),start=main.indexOf("handleWalletIPC('wallet:session-publication-records'"),end=main.indexOf('\nhandleWalletIPC("wallet:password-setup"',start);
 assert.ok(start>=0&&end>start);
 runInNewContext(main.slice(start,end),{handleWalletIPC:(name,fn)=>handlers.set(name,fn),sensitiveIPC:async action=>{sensitive++;return {ok:true,value:await action()};},walletAuthority:{canonicalPublicationRecords:async()=> (await local()).value,readCanonicalPublicationOutcome:async digest=>(await read(digest)).value}});
 runInNewContext(await readFile(new URL('../src/preload.cjs',import.meta.url),'utf8'),{require:name=>{assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld(name,value){assert.equal(name,'ynxWallet');exposed=value;}},ipcRenderer:{invoke:(name,...args)=>handlers.get(name)({},...args)}};}});
 f.api.sessionPublicationRecords=exposed.sessionPublicationRecords;f.api.sessionPublicationOutcome=exposed.sessionPublicationOutcome;
 await f.refresh.click();await f.rows.children[0].children[1].click();assert.equal(sensitive,2);assert.deepEqual(f.counts(),{lists:1,reads:1});assert.match(f.output.textContent,/may save.*locally/i);
});
