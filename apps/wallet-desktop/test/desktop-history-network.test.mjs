import {initWalletLocale,WALLET_COPY,WALLET_LOCALES} from '../src/wallet-locale.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {desktopNetworkDisplay} from '../src/desktop-network-display.mjs';
import {createDesktopTransactionHistoryUI} from '../src/desktop-transaction-history-ui.mjs';
import {createTransactionHistoryUI} from '../src/transaction-history-ui.mjs';
class Node{constructor(tag){this.tagName=tag;this.children=[];this.attrs={};this.events={};this.disabled=false;this.textContent='';}append(...n){this.children.push(...n);}replaceChildren(...n){this.children=n;}setAttribute(k,v){this.attrs[k]=v;}addEventListener(k,f){this.events[k]=f;}async click(){if(!this.disabled)return this.events.click?.();}}
const account='0x'+'1'.repeat(40),to='0x'+'2'.repeat(40),hash='0x'+'3'.repeat(64);
const record=(suffix='3',successful=true)=>Object.freeze({account,to,hash:'0x'+suffix.repeat(64),amount:'2.0',actualFee:'0.1',blockNumber:'0x2',origin:'https://rpc-testnet.ynxweb4.com',successful,confirmed:true,confirmationScope:'local-snapshot',consensusFinality:false});
const text=n=>n.textContent+' '+n.children.map(text).join(' '),find=(n,p)=>[...(p(n)?[n]:[]),...n.children.flatMap(c=>find(c,p))];
function fixture(writeClipboard,nativeAccountLabel,verifyRecipient,options={}){let context={account,revision:1};const nodes=new Map(),doc={documentElement:{lang:'en'},querySelector:()=>null,querySelectorAll:()=>[],getElementById(id){if(!nodes.has(id))nodes.set(id,this.createElement('div'));return nodes.get(id);},createElement(tag){const n=new Node(tag);n.ownerDocument=this;return n;}};const locale=initWalletLocale({document:doc}),ui=createDesktopTransactionHistoryUI({document:doc,getContext:()=>context,writeClipboard,nativeAccountLabel,verifyRecipient,...options});return {ui,locale,doc,id:doc.getElementById.bind(doc),setContext:c=>context=c};}
const view=(records,extra={})=>({records,nextCursor:null,busy:false,loaded:true,error:null,...extra});
test('network display names only the successfully probed configured YNX test chain, never another chain or hash',()=>{
 assert.deepEqual(desktopNetworkDisplay({available:true,chainId:'0x1917'}),{known:true,label:'YNX Testnet',id:'0x1917',detail:'YNX Testnet · 0x1917'});
 assert.equal(desktopNetworkDisplay({available:true,chainId:'0x1917'},true).label,'YNX 测试网');
 for(const status of [null,{available:false,chainId:'0x1917'},{available:true,chainId:'0x1'},{available:true,chainId:'1'.repeat(64)}]){const v=desktopNetworkDisplay(status);assert.equal(v.known,false);assert.equal(v.id,null);assert(!/Mainnet|verified/.test(v.label));}
});
test('production network chip and detailed network facts consume the same pure projection without changing RPC',()=>{
 const shell=fs.readFileSync(new URL('../src/approved-desktop-ui.mjs',import.meta.url),'utf8'),renderer=fs.readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8');assert(shell.includes('desktopNetworkDisplay(networkState,zh())'));assert(renderer.includes('desktopNetworkDisplay(status,document.documentElement.lang'));assert(renderer.includes('desktopHistoryUI.render(view)'));assert(renderer.includes('writeClipboard:writeReceivingClipboard'));
});
test('real verified producer record becomes compact selected item and complete original detail with honest finality',async()=>{
 const copied=[],f=fixture(async(v,current)=>{assert(current());copied.push(v);return true;});f.ui.render(view([record()]));const row=f.id('transaction-history-list').children[0];assert.equal(row.attrs['aria-pressed'],'true');assert.equal(find(row,n=>n.tagName==='dl').length,0);const detail=f.id('desktop-history-detail');assert.match(text(detail),/2.0 YNXT/);assert.match(text(detail),/0.1 YNXT/);assert.match(text(detail),/Independent consensus finality and signature verification are not supplied/);assert(!text(detail).includes('USDC'));await find(detail,n=>n.tagName==='button')[0].click();assert.deepEqual(copied,[hash]);assert.match(text(detail),/Copied/);
});
test('selection changes to actual failed record; refresh preserves same hash but never invents success',async()=>{
 const f=fixture();f.ui.render(view([record(),record('4',false)]));await f.id('transaction-history-list').children[1].click();assert.match(text(f.id('desktop-history-detail')),/Execution failed/);assert.equal(f.id('transaction-history-list').children[1].attrs['aria-pressed'],'true');f.ui.render(view([record(),record('4',false)]));assert.equal(f.id('transaction-history-list').children[1].attrs['aria-pressed'],'true');assert(!text(f.id('desktop-history-detail')).includes('Copy unavailable'));
});
test('loading, empty and failed refresh preserve exactly actual retained records and disclose stale snapshot',()=>{
 const f=fixture();f.ui.render(view([],{busy:true,loaded:false}));assert.match(f.id('transaction-history-status').textContent,/Reading/);assert.equal(f.id('refresh-transaction-history').disabled,true);assert.equal(f.id('transaction-history-list').attrs['aria-busy'],'true');f.ui.render(view([]));assert.match(f.id('transaction-history-status').textContent,/No verified/);f.ui.render(view([record()],{error:'read failed',loaded:false,nextCursor:hash}));assert.equal(f.id('transaction-history-list').children.length,1);assert.match(text(f.id('desktop-history-detail')),/previously verified/);assert.equal(f.id('older-transaction-history').hidden,false);
});
test('account switch and explicit lifecycle invalidation remove stale selection and retire late clipboard acknowledgement',async()=>{
 let finish,current;const f=fixture((v,check)=>{current=check;return new Promise(r=>finish=r);});f.ui.render(view([record()]));const detail=f.id('desktop-history-detail'),pending=find(detail,n=>n.tagName==='button')[0].click();await Promise.resolve();f.setContext({account:to,revision:2});assert.equal(current(),false);f.ui.invalidate();finish(true);await pending;assert(!text(f.id('desktop-history-detail')).includes('Copied'));f.ui.render(view([record()]));assert.equal(f.id('transaction-history-list').children.length,0);assert(!text(f.id('desktop-history-detail')).includes(hash));
});
test('previously detached list button cannot select a record after current account changes',async()=>{
 const f=fixture();f.ui.render(view([record(),record('4')]));const old=f.id('transaction-history-list').children[1];f.setContext({account:to,revision:2});f.ui.invalidate();await old.click();assert(!text(f.id('desktop-history-detail')).includes('2.0 YNXT'));
});
test('normal history controller feeds the new actual renderer and retains original snapshot after malformed refresh',async()=>{
 const f=fixture();let fail=false;const core=createTransactionHistoryUI({getAccount:()=>account,request:async()=>({ok:true,value:{records:[fail?{...record(),credential:'must not render'}:record()],nextCursor:null}}),render:f.ui.render});await core.refresh();assert.equal(f.id('transaction-history-list').children.length,1);fail=true;await core.refresh();assert.equal(f.id('transaction-history-list').children.length,1);assert.match(text(f.id('desktop-history-detail')),/previously verified/);assert(!text(f.id('desktop-history-detail')).includes('credential'));
});
test('Chinese state copy and unavailable clipboard never claim an action completed',()=>{
 const f=fixture();f.locale.select('zh-Hans');f.ui.render(view([record('4',false)]));assert.match(text(f.id('desktop-history-detail')),/执行失败/);assert(find(f.id('desktop-history-detail'),n=>n.tagName==='button').every(b=>b.disabled));assert(!text(f.id('desktop-history-detail')).includes('已复制'));
});
test('a failed local execution never displays its requested value as an outgoing payment',()=>{const f=fixture();f.ui.render(view([record('4',false)]));assert.match(text(f.id('desktop-history-detail')),/Requested amount/);assert(!text(f.id('desktop-history-detail')).includes('−2.0'));assert(!text(f.id('transaction-history-list')).includes('−2.0'));});
test('Main current account transition cannot retain old rows before the public account refresh arrives',()=>{const f=fixture();f.ui.render(view([record()]));f.setContext({account:null,revision:2});f.ui.render(view([record()]));assert.equal(f.id('transaction-history-list').children.length,0);assert.equal(f.id('refresh-transaction-history').disabled,true);assert(!text(f.id('desktop-history-detail')).includes(hash));});
test('the current account history view resumes after an earlier physical read settles',async()=>{
 const f=fixture(),timers=[],pending=[];let selected=account;
 const history=createTransactionHistoryUI({getAccount:()=>selected,render:f.ui.render,schedule:fn=>{const timer={fn,active:true,unref(){}};timers.push(timer);return timer;},cancel:timer=>{timer.active=false},request:()=>{let resolve;const promise=new Promise(r=>{resolve=r});pending.push({resolve});return promise;}});
 const expire=()=>{const timer=timers.find(t=>t.active);assert.ok(timer);timer.active=false;timer.fn()};
 const first=history.refresh();expire();await first;const second=history.refresh();expire();await second;
 const next='0x'+'7'.repeat(40);selected=next;f.setContext({account:next,revision:2});history.clear();await history.refresh();
 assert.equal(pending.length,2);assert.match(f.id('transaction-history-status').textContent,/unavailable/i);
 pending[0].resolve({ok:true,value:{records:[record()],nextCursor:null}});await new Promise(r=>setImmediate(r));assert.equal(pending.length,3);
 const original={...record('8'),account:next};pending[2].resolve({ok:true,value:{records:[original],nextCursor:null}});await new Promise(r=>setImmediate(r));
 assert.equal(f.id('transaction-history-list').children.length,1);assert.match(text(f.id('desktop-history-detail')),new RegExp(original.hash));assert(!text(f.id('desktop-history-detail')).includes(hash));
 pending[1].resolve({ok:true,value:{records:[record()],nextCursor:null}});await new Promise(r=>setImmediate(r));assert.match(text(f.id('desktop-history-detail')),new RegExp(original.hash));
});
test('a stale detail click before repaint cannot copy an old account record or cross a revision',async()=>{const copied=[],f=fixture(async(v)=>copied.push(v));f.ui.render(view([record()]));const button=find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0];f.setContext({account:to,revision:2});await button.click();assert.deepEqual(copied,[]);f.setContext({account,revision:2});await button.click();assert.deepEqual(copied,[]);});

test('real history detail changes all twelve languages without changing failed state, amounts or original identifiers',async()=>{
 const f=fixture(),failed={...record('4',false),amount:'9007199254740993.0012300',actualFee:'0.00000001'};f.ui.render(view([record(),failed],{error:'unavailable'}));await f.id('transaction-history-list').children[1].click();
 const detail=f.id('desktop-history-detail'),keys=['Execution failed','Requested amount; this failed transfer is not shown as an outgoing payment.','Failed in local snapshot','Transaction hash','Actual fee','Retained local snapshot only. Independent consensus finality and signature verification are not supplied here. Unresolved transactions remain in their original recovery panel; never resend an UNKNOWN operation.','Refresh did not complete. These are previously verified records retained on this device.'];
 for(const language of WALLET_LOCALES){f.locale.select(language);const displayed=text(detail);for(const key of keys)assert(displayed.includes(WALLET_COPY[language][key]),language+': '+key);assert(displayed.includes(failed.amount+' YNXT'));assert(displayed.includes(failed.actualFee+' YNXT'));assert(displayed.includes(failed.hash));assert(displayed.includes(failed.to));assert(!displayed.includes('−'+failed.amount));assert.equal(f.id('transaction-history-list').children[1].attrs['aria-pressed'],'true');}
});
test('recipient copy matches the complete shown YNX address and verifies the same original identity',async()=>{
 const {ynxAddressFromEVM}=await import('@ynx-chain/wallet-auth'),{parsePaymentRecipient}=await import('../src/payment-recipient.mjs');const address=ynxAddressFromEVM(to),copied=[];
 const f=fixture(async v=>{copied.push(v);return true;},value=>value===to?address:value,async value=>({ok:true,value:parsePaymentRecipient(value)}));
 f.ui.render(view([record()]));const detail=f.id('desktop-history-detail');assert.match(text(detail),new RegExp(address));await find(detail,n=>n.tagName==='button')[1].click();assert.deepEqual(copied,[address]);
});
for(const variant of ['wrong-owner','wrong-network','parser-failure'])test(`native recipient ${variant} cannot reach clipboard`,async()=>{
 const {ynxAddressFromEVM}=await import('@ynx-chain/wallet-auth'),address=ynxAddressFromEVM(to),copied=[];
 const f=fixture(async v=>copied.push(v),value=>value===to?address:value,async value=>variant==='parser-failure'?{ok:false}:{ok:true,value:{ynxAccount:value,account:variant==='wrong-owner'?account:to,chainId:variant==='wrong-network'?'wrong':'ynx_6423-1',asset:'YNXT'}});
 f.ui.render(view([record()]));const detail=f.id('desktop-history-detail');await find(detail,n=>n.tagName==='button')[1].click();assert.deepEqual(copied,[]);assert.match(text(detail),/could not be verified/);
});
test('truncated recipient label displays and copies the complete original address',async()=>{
 const copied=[],f=fixture(async v=>{copied.push(v);return true;},value=>value===to?'ynx1abcd…wxyz':value,async()=>{throw Error('Unexpected parse');});
 f.ui.render(view([record()]));const detail=f.id('desktop-history-detail');assert.match(text(detail),new RegExp(to));assert(!text(detail).includes('ynx1abcd'));await find(detail,n=>n.tagName==='button')[1].click();assert.deepEqual(copied,[to]);
});
test('native recipient verification arriving after account change cannot write the clipboard',async()=>{
 const {ynxAddressFromEVM}=await import('@ynx-chain/wallet-auth'),address=ynxAddressFromEVM(to),copied=[];let finish;
 const f=fixture(async v=>copied.push(v),value=>value===to?address:value,()=>new Promise(r=>finish=r));
 f.ui.render(view([record()]));const pending=find(f.id('desktop-history-detail'),n=>n.tagName==='button')[1].click();await Promise.resolve();f.setContext({account:to,revision:2});f.ui.invalidate();finish({ok:true,value:{ynxAccount:address,account:to,chainId:'ynx_6423-1',asset:'YNXT'}});await pending;assert.deepEqual(copied,[]);
});
test('late native recipient verification cannot copy after selecting another original transaction',async()=>{
 const {ynxAddressFromEVM}=await import('@ynx-chain/wallet-auth'),address=ynxAddressFromEVM(to),copied=[];let finish;
 const f=fixture(async v=>copied.push(v),value=>value===to?address:value,()=>new Promise(r=>finish=r));
 f.ui.render(view([record(),record('4')]));const pending=find(f.id('desktop-history-detail'),n=>n.tagName==='button')[1].click();await Promise.resolve();await f.id('transaction-history-list').children[1].click();finish({ok:true,value:{ynxAccount:address,account:to,chainId:'ynx_6423-1',asset:'YNXT'}});await pending;assert.deepEqual(copied,[]);
});
test('history UI keeps the verified original and reenables refresh after a hung IPC',async()=>{
 const f=fixture();let timer,resolveRead,count=0;const core=createTransactionHistoryUI({getAccount:()=>account,render:f.ui.render,schedule:fn=>(timer={fn,unref(){}}),cancel:()=>{},request:()=>++count===1?{ok:true,value:{records:[record()],nextCursor:null}}:new Promise(resolve=>resolveRead=resolve)});
 await core.refresh();const hung=core.refresh();assert.equal(f.id('refresh-transaction-history').disabled,true);timer.fn();await hung;
 assert.equal(f.id('refresh-transaction-history').disabled,false);assert.match(text(f.id('desktop-history-detail')),/previously verified/);assert.match(f.id('transaction-history-status').textContent,/unavailable/);
 resolveRead({ok:true,value:{records:[],nextCursor:null}});await new Promise(r=>setImmediate(r));assert.match(text(f.id('desktop-history-detail')),/2.0 YNXT/);
});
test('PUBLIC history repaint cannot queue a second copy while the original clipboard write is physically pending',async()=>{
 const source=fs.readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8'),start=source.indexOf('let receivingClipboardWrites=Promise.resolve();'),end=source.indexOf('\nconst receiveShareUI=',start);assert(start>=0&&end>start);let release,entered;const gate=new Promise(r=>{release=r;}),ready=new Promise(r=>{entered=r;}),writes=[],adapter=new Function('navigator',source.slice(start,end)+'\nreturn writeReceivingClipboard;')({clipboard:{async writeText(value){writes.push(value);entered();await gate;}}});let attempts=0;
 const f=fixture((...args)=>{attempts++;return adapter(...args)}),saved=record(),page=view([saved]);f.ui.render(page);const first=find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0].click();await ready;f.ui.render(page);const second=find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0].click();await Promise.resolve();assert.equal(attempts,1,'a repainted button must not queue a second physical clipboard operation');assert.match(text(f.id('desktop-history-detail')),/may still be running/i);release();await Promise.all([first,second]);assert.deepEqual(writes,[hash]);
});
test('PUBLIC timed-out history clipboard remains physically occupied until settlement',async()=>{
 const timers=[],writes=[];let release;const gate=new Promise(r=>{release=r;}),f=fixture(async value=>{writes.push(value);if(writes.length===1)await gate;return true;},undefined,undefined,{schedule:fn=>(timers.push(fn),fn),cancel:()=>{}}),saved=record(),page=view([saved]);f.ui.render(page);const first=find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0].click();await Promise.resolve();timers[0]();await first;assert.match(text(f.id('desktop-history-detail')),/may still be running/i);f.ui.render(page);await find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0].click();assert.deepEqual(writes,[hash]);release();await new Promise(r=>setImmediate(r));await find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0].click();assert.deepEqual(writes,[hash,hash]);
});
test('PUBLIC timed-out recipient verification cannot later enter clipboard',async()=>{
 const {ynxAddressFromEVM}=await import('@ynx-chain/wallet-auth'),address=ynxAddressFromEVM(to),timers=[],writes=[];let resolve,checks=0;const f=fixture(async value=>{writes.push(value);return true;},value=>value===to?address:value,()=>++checks===1?new Promise(r=>{resolve=r;}):Promise.resolve({ok:true,value:{ynxAccount:address,account:to,chainId:'ynx_6423-1',asset:'YNXT'}}),{schedule:fn=>(timers.push(fn),fn),cancel:()=>{}});f.ui.render(view([record()]));const first=find(f.id('desktop-history-detail'),n=>n.tagName==='button')[1].click();await Promise.resolve();timers[0]();await first;resolve({ok:true,value:{ynxAccount:address,account:to,chainId:'ynx_6423-1',asset:'YNXT'}});await new Promise(r=>setImmediate(r));assert.deepEqual(writes,[]);await find(f.id('desktop-history-detail'),n=>n.tagName==='button')[1].click();assert.equal(checks,2);assert.deepEqual(writes,[address]);
});

test('PUBLIC expired queued history copy cannot write after an earlier clipboard operation settles',async()=>{
 const source=fs.readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8'),start=source.indexOf('let receivingClipboardWrites=Promise.resolve();'),end=source.indexOf('\nconst receiveShareUI=',start);assert(start>=0&&end>start);let release,entered;const gate=new Promise(r=>{release=r;}),ready=new Promise(r=>{entered=r;}),writes=[],adapter=new Function('navigator',source.slice(start,end)+'\nreturn writeReceivingClipboard;')({clipboard:{async writeText(value){writes.push(value);if(value==='earlier'){entered();await gate;}}}}),timers=[];
 const earlier=adapter('earlier',()=>true);await ready;const f=fixture(adapter,undefined,undefined,{schedule:fn=>(timers.push(fn),fn),cancel:()=>{}});f.ui.render(view([record()]));const copy=find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0].click();await Promise.resolve();timers[0]();await copy;release();await earlier;await new Promise(r=>setImmediate(r));assert.deepEqual(writes,['earlier']);await find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0].click();assert.deepEqual(writes,['earlier',hash]);
});
test('PUBLIC recipient verification from previous account cannot copy or replace the new account feedback',async()=>{
 const {ynxAddressFromEVM}=await import('@ynx-chain/wallet-auth'),address=ynxAddressFromEVM(to),writes=[];let finish,checks=0;const result={ok:true,value:{ynxAccount:address,account:to,chainId:'ynx_6423-1',asset:'YNXT'}};const f=fixture(async value=>{writes.push(value);return true;},value=>value===to?address:value,()=>++checks===1?new Promise(r=>{finish=r;}):Promise.resolve(result));
 f.ui.render(view([record()]));const old=find(f.id('desktop-history-detail'),n=>n.tagName==='button')[1].click();await Promise.resolve();const nextAccount='0x'+'4'.repeat(40);f.setContext({account:nextAccount,revision:2});f.ui.render(view([{...record(),account:nextAccount}]));await find(f.id('desktop-history-detail'),n=>n.tagName==='button')[1].click();assert.deepEqual(writes,[address]);assert.match(text(f.id('desktop-history-detail')),/Copied/);finish(result);await old;assert.deepEqual(writes,[address]);assert.match(text(f.id('desktop-history-detail')),/Copied/);
});
test('PUBLIC a removed and restored original history row cannot revive a queued clipboard write',async()=>{
 const source=fs.readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8'),start=source.indexOf('let receivingClipboardWrites=Promise.resolve();'),end=source.indexOf('\nconst receiveShareUI=',start);assert(start>=0&&end>start);let release,entered;const gate=new Promise(r=>{release=r;}),ready=new Promise(r=>{entered=r;}),writes=[],adapter=new Function('navigator',source.slice(start,end)+'\nreturn writeReceivingClipboard;')({clipboard:{async writeText(value){writes.push(value);if(value==='earlier'){entered();await gate;}}}});
 const earlier=adapter('earlier',()=>true);await ready;const f=fixture(adapter),original=record(),page=view([original]);f.ui.render(page);const old=find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0].click();await Promise.resolve();f.ui.render(view([]));f.ui.render(page);await find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0].click();assert.match(text(f.id('desktop-history-detail')),/may still be running/i);assert.deepEqual(writes,['earlier']);release();await Promise.all([earlier,old]);assert.deepEqual(writes,['earlier']);await find(f.id('desktop-history-detail'),n=>n.tagName==='button')[0].click();assert.deepEqual(writes,['earlier',hash]);
});
