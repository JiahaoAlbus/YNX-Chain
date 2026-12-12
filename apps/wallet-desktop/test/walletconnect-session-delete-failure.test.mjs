import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {WalletConnectTransport,WALLETCONNECT_CHAIN} from '../src/walletconnect-transport.mjs';
const transportURL=new URL('../src/walletconnect-transport.mjs',import.meta.url).href;
test('actual SDK-style event does not emit an unhandled rejection while local cleanup waits',()=>{
 const source=`import {EventEmitter} from 'node:events';import {WalletConnectTransport} from ${JSON.stringify(transportURL)};
 const events=new EventEmitter(),seen=[];process.on('unhandledRejection',e=>seen.push(e?.code??'UNKNOWN'));
 const session={topic:'PUBLIC-topic',expiry:3000000000,peer:{metadata:{name:'PUBLIC',url:'https://dapp.example'}},namespaces:{eip155:{accounts:['eip155:6423:0x'+'12'.repeat(20)],methods:['personal_sign'],events:[]}}};
 const kit={core:{storage:{async getItem(){},async setItem(){throw Error('PUBLIC write failure')}},relayer:{connected:false}},on:(name,fn)=>events.on(name,fn),getActiveSessions:()=>({'PUBLIC-topic':session}),getPendingSessionProposals:()=>[],getPendingSessionRequests:()=>[]};
 let release;const gate=new Promise(r=>release=r);const transport=new WalletConnectTransport({projectId:'PUBLIC',walletKitFactory:async()=>kit});await transport.start({onSessionDelete:async()=>{await gate;}});
 events.emit('session_delete',{topic:'PUBLIC-topic'});await new Promise(r=>setTimeout(r,20));const before=[...seen];release();await new Promise(r=>setTimeout(r,20));process.stdout.write(JSON.stringify({before,after:seen,remaining:transport.sessions().length}));`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',timeout:5000});assert.equal(child.status,0,child.stderr);const result=JSON.parse(child.stdout);
 assert.deepEqual(result.before,[]);assert.deepEqual(result.after,[]);assert.equal(result.remaining,0);
});
async function controlled({onDelete,setItem,getItem=async()=>undefined}){
 const events=new EventEmitter(),account='0x'+'12'.repeat(20),session={topic:'PUBLIC-topic',expiry:3000000000,peer:{metadata:{name:'PUBLIC',url:'https://dapp.example'}},namespaces:{eip155:{accounts:[`${WALLETCONNECT_CHAIN}:${account}`],methods:['personal_sign'],events:[]}}};
 const kit={core:{storage:{getItem,setItem},relayer:{connected:false}},on:(name,fn)=>events.on(name,fn),getActiveSessions:()=>({'PUBLIC-topic':session}),getPendingSessionProposals:()=>[],getPendingSessionRequests:()=>[]};
 const transport=new WalletConnectTransport({projectId:'PUBLIC',walletKitFactory:async()=>kit});await transport.start({onSessionDelete:onDelete});return{transport,listener:events.listeners('session_delete')[0]};
}
test('early storage failure remains UNKNOWN while cleanup waits, and duplicate events do not repeat cleanup',async()=>{
 const storage=Promise.withResolvers(),handler=Promise.withResolvers(),disk=Error('PUBLIC disk'),cleanup=Error('PUBLIC cleanup');let calls=0,writes=0;
 const {transport,listener}=await controlled({setItem:async()=>{writes++;return storage.promise;},onDelete:()=>{calls++;return handler.promise;}});
 const original=listener({topic:'PUBLIC-topic'}),again=listener({topic:'PUBLIC-topic'});assert.equal(original,again);const completion=original.catch(e=>e);
 storage.reject(disk);await new Promise(resolve=>setImmediate(resolve));const waiting=transport.sessionDeleteOutcome('PUBLIC-topic');
 assert.equal(waiting.storage,'unknown');assert.equal(waiting.handler,'pending');assert.equal(waiting.complete,false);assert.equal(waiting.firstCause.cause,disk);assert.equal(waiting.retryAuthorized,false);
 handler.reject(cleanup);const first=await completion,done=transport.sessionDeleteOutcome('PUBLIC-topic');assert.equal(first,waiting.firstCause);assert.equal(done.storageCause,first);assert.equal(done.handlerCause,cleanup);assert.equal(done.complete,true);assert.equal(calls,1);assert.equal(writes,1);assert.deepEqual(transport.sessions(),[]);
});
test('a synchronous cleanup failure remains first even if storage fails later',async()=>{
 const storage=Promise.withResolvers(),cleanup=Error('PUBLIC cleanup first'),disk=Error('PUBLIC disk later');let calls=0;
 const {transport,listener}=await controlled({setItem:()=>storage.promise,onDelete:()=>{calls++;throw cleanup;}});
 const original=listener({topic:'PUBLIC-topic'}),completion=original.catch(e=>e);assert.equal(transport.sessionDeleteOutcome('PUBLIC-topic').firstCause,cleanup);
 storage.reject(disk);assert.equal(await completion,cleanup);const done=transport.sessionDeleteOutcome('PUBLIC-topic');assert.equal(done.storage,'unknown');assert.equal(done.handlerCause,cleanup);assert.equal(done.storageCause.cause,disk);assert.equal(calls,1);assert.equal(done.retryAuthorized,false);
});
test('falsy cleanup failure remains present and no automatic retry occurs',async()=>{
 const records=new Map();let calls=0;const {transport,listener}=await controlled({setItem:async(k,v)=>records.set(k,v),getItem:async k=>records.get(k),onDelete:()=>{calls++;throw false;}});
 // Support exact tombstone readback for this control.
 const flight=listener({topic:'PUBLIC-topic'});let failure='not-rejected';try{await flight;}catch(error){failure=error;}
 assert.equal(failure,false);const out=transport.sessionDeleteOutcome('PUBLIC-topic');assert.equal(out.firstCausePresent,true);assert.equal(out.firstCause,false);assert.equal(out.handlerCause,false);assert.equal(out.storage,'readback-confirmed');assert.equal(calls,1);assert.equal(out.retryAuthorized,false);
});
test('successful local deletion reports completed custody without authorizing a retry',async()=>{
 const records=new Map();let calls=0;const {transport,listener}=await controlled({setItem:async(k,v)=>records.set(k,v),getItem:async k=>records.get(k),onDelete:()=>{calls++;}});
 const work=listener({topic:'PUBLIC-topic'});await work;const out=transport.sessionDeleteOutcome('PUBLIC-topic');assert.equal(out.storage,'readback-confirmed');assert.equal(out.handler,'completed');assert.equal(out.storageDurable,false);assert.equal(out.remoteFinality,false);assert.equal(out.complete,true);assert.equal(out.firstCausePresent,false);assert.equal(out.retryAuthorized,false);assert.equal(calls,1);assert.deepEqual(transport.sessions(),[]);
});
