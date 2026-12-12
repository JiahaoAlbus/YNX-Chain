import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {WalletConnectTransport,WALLETCONNECT_CHAIN} from '../src/walletconnect-transport.mjs';
import {createWalletConnectDeleteStatusUI} from '../src/walletconnect-delete-status-ui.mjs';
const id='ab'.repeat(32),base={id,storage:'unknown',handler:'pending',complete:false,scope:'current-process',storageDurable:false,remoteFinality:false,retryAuthorized:false};
function node(){return{hidden:false,textContent:'',children:[],append(x){this.children.push(x)},replaceChildren(){this.children=[]}};}
function document(){return{createElement:()=>node()};}
const text=root=>root.children.map(x=>x.textContent).join('\n');
async function makeTransport(onDelete,onOutcome){
 const emitter=new EventEmitter(),account='0x'+'12'.repeat(20),topic='PRIVATE-topic',session={topic,expiry:3000000000,peer:{metadata:{name:'PUBLIC',url:'https://dapp.example'}},namespaces:{eip155:{accounts:[`${WALLETCONNECT_CHAIN}:${account}`],methods:['personal_sign'],events:[]}}};
 let rejectStorage;const storage=new Promise((_,reject)=>rejectStorage=reject);
 const kit={core:{storage:{async getItem(){},setItem:()=>storage},relayer:{connected:false}},on:(name,fn)=>emitter.on(name,fn),getActiveSessions:()=>({[topic]:session}),getPendingSessionProposals:()=>[],getPendingSessionRequests:()=>[]};
 const transport=new WalletConnectTransport({projectId:'PUBLIC',walletKitFactory:async()=>kit});await transport.start({onSessionDelete:onDelete,onSessionDeleteOutcome:onOutcome});return{transport,emitter,topic,rejectStorage};
}
test('transport publishes sanitized UNKNOWN while handler hangs and never exposes original errors or topic',async()=>{
 const gate=Promise.withResolvers(),notifications=[],f=await makeTransport(()=>gate.promise,value=>notifications.push(value));
 f.emitter.emit('session_delete',{topic:f.topic});f.rejectStorage(Error('PRIVATE-credential'));await new Promise(resolve=>setImmediate(resolve));
 const data=f.transport.sessionDeleteSummaries(),row=data.records[0];assert.equal(row.storage,'unknown');assert.equal(row.handler,'pending');assert.equal(row.complete,false);assert.equal(row.storageDurable,false);assert.equal(row.remoteFinality,false);assert.equal(row.retryAuthorized,false);
 for(const p of [data,...notifications]){const encoded=JSON.stringify(p);assert.equal(encoded.includes('PRIVATE'),false);assert.equal(encoded.includes('firstCause'),false);assert.equal(encoded.includes('credential'),false);}
 gate.resolve();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.transport.sessionDeleteSummaries().records[0].handler,'completed');
});
test('UI reports each distinct local result, does not expose extra error data, and offers no action',async()=>{
 const root=node(),doc=document(),ui=createWalletConnectDeleteStatusUI({document:doc,root,read:async()=>({ok:true,value:{records:[{...base,cause:'SECRET-DIAGNOSTIC'}],overflow:false}})});
 assert.equal(await ui.refresh(),true);assert.equal(root.hidden,false);assert.match(text(root),/Local record outcome unknown/);assert.match(text(root),/Deletion handler pending/);assert.match(text(root),/Remote finality unconfirmed/);assert.doesNotMatch(text(root),/SECRET|PRIVATE/);assert.equal(root.children.length,3);
});
test('stale page or account refresh cannot overwrite the newest original status',async()=>{
 const root=node(),a=Promise.withResolvers(),b=Promise.withResolvers();let calls=0;
 const ui=createWalletConnectDeleteStatusUI({document:document(),root,read:()=>++calls===1?a.promise:b.promise});const old=ui.refresh(),current=ui.refresh();
 b.resolve({ok:true,value:{records:[{...base,storage:'readback-confirmed',handler:'completed',complete:true}],overflow:false}});assert.equal(await current,true);
 a.resolve({ok:true,value:{records:[base],overflow:false}});assert.equal(await old,false);assert.match(text(root),/durability unconfirmed/);assert.match(text(root),/handler returned/);assert.doesNotMatch(text(root),/outcome unknown/);
});
test('failed/invalid IPC data cannot erase existing status and capacity overflow is explicit',async()=>{
 const root=node();let answer={ok:true,value:{records:[base],overflow:true}};const ui=createWalletConnectDeleteStatusUI({document:document(),root,read:async()=>answer});await ui.refresh();const original=text(root);assert.match(original,/More records are not displayed/);
 answer={ok:true,value:{records:[{...base,retryAuthorized:true}],overflow:false}};assert.equal(await ui.refresh(),false);assert.match(text(root),/Status refresh unconfirmed/);assert.match(text(root),/Local record outcome unknown/);assert.match(text(root),/More records are not displayed/);
});
test('real Main read-only IPC selects actual transport summaries and rejects arguments',async()=>{
 const gate=Promise.withResolvers(),f=await makeTransport(()=>gate.promise,()=>{});f.emitter.emit('session_delete',{topic:f.topic});f.rejectStorage(Error('PRIVATE'));await new Promise(resolve=>setImmediate(resolve));
 const source=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),needle='handleWalletIPC("wallet:walletconnect-delete-status"',start=source.indexOf(needle),end=source.indexOf('\n',start);assert.ok(start>=0);let handler;
 runInNewContext(source.slice(start,end),{handleWalletIPC:(_name,fn)=>handler=fn,safeIPC:fn=>{try{return{ok:true,value:fn()}}catch{return{ok:false}}},walletConnect:f.transport});
 const result=handler(null);assert.equal(result.ok,true);assert.equal(result.value.records[0].storage,'unknown');assert.equal(JSON.stringify(result).includes('PRIVATE'),false);assert.equal(handler(null,'not-allowed').ok,false);gate.resolve();
});
test('display capacity prioritizes unresolved originals without removing underlying outcomes',async()=>{
 const emitter=new EventEmitter(),account='0x'+'12'.repeat(20),records=new Map(),gate=Promise.withResolvers();let hold='';
 const sessions={};for(let i=0;i<65;i++){const topic=`PUBLIC-topic-${i}`;sessions[topic]={topic,expiry:3000000000,peer:{metadata:{name:'PUBLIC',url:'https://dapp.example'}},namespaces:{eip155:{accounts:[`${WALLETCONNECT_CHAIN}:${account}`],methods:['personal_sign'],events:[]}}};}
 const kit={core:{storage:{async getItem(k){return records.get(k)},async setItem(k,v){records.set(k,structuredClone(v))}},relayer:{connected:false}},on:(n,fn)=>emitter.on(n,fn),getActiveSessions:()=>sessions,getPendingSessionProposals:()=>[],getPendingSessionRequests:()=>[]};
 const transport=new WalletConnectTransport({projectId:'PUBLIC',walletKitFactory:async()=>kit});await transport.start({onSessionDelete:e=>e.topic===hold?gate.promise:undefined});
 const listener=emitter.listeners('session_delete')[0];for(let i=0;i<64;i++)await listener({topic:`PUBLIC-topic-${i}`});hold='PUBLIC-topic-64';const last=listener({topic:hold});await new Promise(resolve=>setImmediate(resolve));
 const summary=transport.sessionDeleteSummaries();assert.equal(summary.overflow,true);assert.equal(summary.records.length,64);assert.equal(summary.records[0].handler,'pending');assert.equal(transport.sessionDeleteOutcome('PUBLIC-topic-0').handler,'completed');assert.equal(transport.sessionDeleteOutcome(hold).handler,'pending');gate.resolve();await last;
});
test('real Main notification bridge forwards only the transport sanitized payload',async()=>{
 const source=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),line=source.split('\n').find(x=>x.includes('onSessionDeleteOutcome: outcome =>'));assert.ok(line);const sent=[];
 const handler=runInNewContext(`({${line.trim()}})`,{window:{webContents:{send:(...args)=>sent.push(args)}}}).onSessionDeleteOutcome;
 const gate=Promise.withResolvers(),f=await makeTransport(()=>gate.promise,handler);f.emitter.emit('session_delete',{topic:f.topic});f.rejectStorage(Error('PRIVATE-token'));await new Promise(resolve=>setImmediate(resolve));
 assert.ok(sent.some(([,value])=>value.storage==='unknown'&&value.handler==='pending'));for(const [channel,value] of sent){assert.equal(channel,'wallet:walletconnect-delete-status-changed');assert.doesNotMatch(JSON.stringify(value),/PRIVATE|token|firstCause/);}gate.resolve();
});
test('handler-first failure and duplicate SDK event retain a single sanitized UNKNOWN',async()=>{
 const seen=[];let calls=0;const f=await makeTransport(()=>{calls++;throw Error('PRIVATE-handler');},value=>seen.push(value));
 f.emitter.emit('session_delete',{topic:f.topic});const count=seen.length;f.emitter.emit('session_delete',{topic:f.topic});assert.equal(calls,1);assert.equal(seen.length,count);
 f.rejectStorage(Error('PRIVATE-storage'));await new Promise(resolve=>setImmediate(resolve));
 const row=f.transport.sessionDeleteSummaries().records[0];assert.equal(row.handler,'failed');assert.equal(row.storage,'unknown');assert.equal(row.complete,true);assert.doesNotMatch(JSON.stringify({row,seen}),/PRIVATE/);
});
test('account switch triggers the same account-neutral read-only status refresh',()=>{
 const source=readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8'),start=source.indexOf('window.ynxWallet.onWalletConnectSessionChanged(event => {'),end=source.indexOf('\n});',start);assert.ok(start>=0&&end>start);
 let handler,reads=0,invalidations=0;const notice={textContent:''};
 runInNewContext(source.slice(start,end+4),{window:{ynxWallet:{onWalletConnectSessionChanged:fn=>handler=fn}},walletConnectDeleteUI:{refresh:async()=>{reads++;}},invalidateWalletConnectSessions:()=>invalidations++,refreshWalletConnectSessions:async()=>{},approvalQueue:{remove(){}},document:{querySelector:()=>notice}});
 handler({type:'account-switched',cancelledProposalIds:[]});assert.equal(reads,1);assert.equal(invalidations,1);assert.match(notice.textContent,/account changed/);
});
test('empty current run explicitly states older outcomes are not restored',async()=>{
 const root=node(),ui=createWalletConnectDeleteStatusUI({document:document(),root,read:async()=>({ok:true,value:{records:[],overflow:false}})});await ui.refresh();assert.equal(root.hidden,false);assert.match(text(root),/earlier unconfirmed outcomes are not restored/);
});
