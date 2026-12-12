import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import {WalletConnectRequestInbox} from "../src/walletconnect-request-inbox.mjs";

const source = await readFile(new URL("../src/main.mjs", import.meta.url), "utf8");
function installHandler(name, end, context) {
  let handler;
  const start = source.indexOf(`handleWalletIPC("${name}"`);
  // These cases model legacy personal/provider requests, never PQ approval.
  // Supply the actual authority's false classification explicitly so its
  // newly imported PQ capsule path cannot be accidentally exercised here.
  if(context.walletAuthority)context.walletAuthority={isPendingPQAccountInitialReview:()=>null,isPendingPQMigrationBroadcastReview:()=>false,isPendingPQTransactionReview:()=>false,isPendingPQBroadcastReview:()=>false,...context.walletAuthority};
  runInNewContext(source.slice(start, source.indexOf(end, start)), {
    handleWalletIPC: (_name, value) => { handler = value; }, originalDeviceRegistration:null,originalDeviceCreation:null,originalPayContextBridge:{invalidateAll(){}},walletConnectDisconnectAttempts:new Map(), ...context
  });
  return handler;
}

test("native provider approval retains its existing authority without requiring a Pair inbox entry", async () => {
  let approved = 0;
  const handler = installHandler("wallet:provider-action", "\nasync function handleCallback", {
    sensitiveIPC: async (action, options) => { options.assertCurrent(); return action(); },
    keyAccess: { current: () => ({}) }, walletConnectRequests: new Map(),
    walletConnectInbox: { assertLive: () => { throw new Error("Native requests must not use the Pair inbox"); } },
    walletAuthority: { approve: async id => { assert.equal(id, "native-review"); approved++; return { status: "success" }; } },
    accountChangeInProgress: false
  });
  const result = await handler(null, "native-review", "approve");
  assert.equal(result.status, "success");
  assert.equal(result.responseDelivered, false);
  assert.equal(approved, 1);
});
test('PUBLIC Main oversized inbox produces no response or approval and preserves existing storage',async()=>{
 const values=new Map();let writes=0,responses=0,timers=0,sessionBinding='x'.repeat(262144);const storage={getItem:async key=>structuredClone(values.get(key)),setItem:async(key,value)=>{writes++;values.set(key,structuredClone(value));}},inbox=new WalletConnectRequestInbox({schedule:()=>{timers++;return null;},unschedule:()=>{}}),account='0x'+'a'.repeat(40),origin='https://dapp.example';
 const make=(topic,id)=>({topic,id,params:{chainId:'eip155:6423',request:{method:'personal_sign',params:['0x01',account]}}});await inbox.start(storage);inbox.accept(make('topic-a',1),{origin,sessionBinding:'PUBLIC-original'},account);await inbox.persist();const before=structuredClone([...values.values()][0]);
 const events=[],context={accountChangeInProgress:false,drainingWalletConnectInbox:false,keyAccess:{status:()=>({account,locked:true,authenticating:false})},walletConnectInbox:inbox,mainWindow:{webContents:{send:(...args)=>events.push(args)}},safeCode:e=>e?.data?.code??e?.message};
 context.walletConnect={authorizeRequest:()=>({origin,sessionBinding}),reviewStorage:()=>storage,pendingRequestKeys:()=>[],status:()=>({}),respond:async()=>responses++};
 const start=source.indexOf('async function handleWalletConnectRequest('),end=source.indexOf('\nasync function terminateWalletConnectReview(',start),handle=runInNewContext(source.slice(start,end)+';handleWalletConnectRequest;',context);await handle(make('topic-b',2));
 assert.equal(writes,1);assert.equal(responses,0);assert.equal(timers,1);assert.equal(inbox.pending().length,1);assert.deepEqual([...values.values()][0],before);assert.ok(events.some(([name,p])=>name==='wallet:walletconnect-status-result'&&p.code==='WALLETCONNECT_REVIEW_STORAGE_CAPACITY'));
 sessionBinding='PUBLIC-small';await handle(make('topic-c',3));assert.equal(writes,2);assert.equal(responses,0);assert.equal(timers,2);assert.equal(inbox.pending().length,2);assert.deepEqual([...values.values()][0].records.find(r=>r.key===before.records[0].key),before.records[0]);
});
for(const failure of [false,true])test(`actual Main ends replaced session without responding; storage failure ${failure}`,async()=>{
 const values=new Map(),firstCause=Error('PUBLIC_SAVE_FAILED');let writes=0,failWrite=false,sessionBinding='PUBLIC-old',terminations=[],expired=[],events=[],replies=[];
 const storage={getItem:async key=>structuredClone(values.get(key)),setItem:async(key,value)=>{writes++;if(failWrite)throw firstCause;values.set(key,structuredClone(value));}};
 const account='0x'+'a'.repeat(40),origin='https://dapp.example',event={topic:'topic-a',id:1,params:{chainId:'eip155:6423',request:{method:'personal_sign',params:['0x01',account]}}};
 const context={accountChangeInProgress:false,drainingWalletConnectInbox:false,keyAccess:{status:()=>({account,locked:true,authenticating:false})},walletConnectRequests:new Map(),walletAuthority:{expire:id=>expired.push(id)},mainWindow:{webContents:{send:(...args)=>events.push(args)}},safeCode:e=>e?.message??'PUBLIC_ERROR'};
 context.walletConnect={authorizeRequest:()=>({origin,sessionBinding}),reviewStorage:()=>storage,pendingRequestKeys:()=>[],status:()=>({}),respond:async(...args)=>replies.push(args)};
 context.walletConnectInbox=new WalletConnectRequestInbox({schedule:()=>null,unschedule:()=>{},onExpire:(...args)=>{const work=context.terminateWalletConnectReview(...args);terminations.push(work);return work;}});
 const start=source.indexOf('async function handleWalletConnectRequest('),end=source.indexOf('\nfunction expireWalletConnectRequest(',start);assert.ok(start>=0&&end>start);
 const compiled=runInNewContext(source.slice(start,end)+';({handleWalletConnectRequest,terminateWalletConnectReview})',context);context.terminateWalletConnectReview=compiled.terminateWalletConnectReview;
 await compiled.handleWalletConnectRequest(event);const [old]=context.walletConnectInbox.pending();assert.ok(old);context.walletConnectInbox.stage(old,'PUBLIC-old-review');context.walletConnectRequests.set('PUBLIC-old-review',{entryKey:old.key});
 failWrite=failure;sessionBinding='PUBLIC-new';await compiled.handleWalletConnectRequest(event);await Promise.all(terminations);assert.deepEqual(expired,['PUBLIC-old-review']);assert.equal(context.walletConnectInbox.get(old.key),undefined);assert.equal(replies.length,0);assert.equal(context.walletConnectRequests.size,0);
 assert.equal(events.some(([name])=>name==='wallet:provider-request-expired'),true);assert.equal(events.some(([name,payload])=>name==='wallet:walletconnect-status-result'&&payload.code==='WALLETCONNECT_REVIEW_WRITE_UNCONFIRMED'),failure);
 const afterWrites=writes;await compiled.handleWalletConnectRequest(event);assert.equal(writes,afterWrites);assert.equal(replies.length,0);
 if(failure){failWrite=false;await assert.rejects(context.walletConnectInbox.persist(),cause=>cause===firstCause);assert.equal(writes,afterWrites);}
 const stored=[...values.values()][0];assert.equal(stored.records[0].state,failure?'undecided':'decided');assert.equal(stored.records[0].sessionBinding,'PUBLIC-old');
 const cold=new WalletConnectRequestInbox({schedule:()=>null,unschedule:()=>{}});await cold.start(storage,[old.key]);
 if(failure)assert.throws(()=>cold.accept({...event,restored:true},{origin,sessionBinding:'PUBLIC-new'},account),e=>e.data?.code==='WALLETCONNECT_RESTORED_DEADLINE_UNKNOWN');
 else assert.equal(cold.accept({...event,restored:true},{origin,sessionBinding:'PUBLIC-new'},account).entry,null);
 if(!failure){await compiled.handleWalletConnectRequest({...event,topic:'topic-b'});const [fresh]=context.walletConnectInbox.pending();assert.equal(fresh.event.topic,'topic-b');assert.equal(fresh.sessionBinding,'PUBLIC-new');assert.equal(replies.length,0);}
});

test("local disconnect ends only its own queued requests before SDK disconnect, without waiting for a delete event", async () => {
  const ended = [], order = [], entries = [{ key: "a", event: { topic: "topic-a", id:1 } }, { key: "b", event: { topic: "topic-b", id:2 } }];
  const handler = installHandler("wallet:walletconnect-disconnect", '\nhandleWalletIPC("wallet:walletconnect-proposal-action"', {
    safeIPC: action => action(),
    walletConnectInbox: { pending: () => entries, finish: key => { ended.push(key); }, persist:async()=>{order.push("persist");} },
    walletConnectRequests:new Map(),
    walletAuthority: { revokeOrigin: async () => { order.push("revoke"); } },
    walletConnect: { sessionOrigin: () => "https://dapp.example", retireSession:()=>{order.push('retire');return Promise.resolve();},respond:async(_topic,id)=>{order.push(`end:${id}`);},disconnectSession: async () => { order.push("disconnect"); return { disconnected: true }; } },
    mainWindow: null
  });
  const result = await handler(null, "topic-a");
  assert.deepEqual(ended, ["a"]);
  assert.deepEqual(order, ["retire", "revoke", "persist", "end:1", "disconnect"]);
  assert.equal(result.localPermissionRevoked, true);
});
test('Main local disconnect retires the original topic even when permission revocation fails',async()=>{
 let retired=0,remote=0;const original=Error('PUBLIC permission storage failure');
 const handler=installHandler('wallet:walletconnect-disconnect','\nhandleWalletIPC("wallet:walletconnect-proposal-action"',{
  safeIPC:action=>action(),originalPayContextBridge:{invalidateAll(){}},walletConnectInbox:{pending:()=>[]},terminateWalletConnectReview:async()=>{},
  walletAuthority:{revokeOrigin:async()=>{throw original;}},walletConnect:{sessionOrigin:()=>"https://dapp.example",retireSession:()=>{retired++;return Promise.resolve();},disconnectSession:async()=>{remote++;}},mainWindow:null
 });
 await assert.rejects(handler(null,'topic-a'),e=>e===original);assert.equal(retired,1);assert.equal(remote,0);
});
test('Main repeated disconnect keeps original flight after SDK removes session',async()=>{
 let originReads=0,remote=0,revoke=0;const cause=Error('PUBLIC relay lost acknowledgement');
 const handler=installHandler('wallet:walletconnect-disconnect','\nhandleWalletIPC("wallet:walletconnect-proposal-action"',{
  safeIPC:action=>action(),walletConnectInbox:{pending:()=>[]},terminateWalletConnectReview:async()=>{},
  walletAuthority:{revokeOrigin:async()=>{revoke++;}},walletConnect:{sessionOrigin:()=>{if(++originReads>1)throw Error('session no longer present');return 'https://dapp.example';},retireSession:()=>Promise.resolve(),disconnectSession:async()=>{remote++;throw cause;}},mainWindow:null
 });
 await assert.rejects(handler(null,'topic-a'),e=>e===cause);await assert.rejects(handler(null,'topic-a'),e=>e===cause);assert.equal(originReads,1);assert.equal(revoke,1);assert.equal(remote,1);
});
test('invalid or missing original session never consumes bounded disconnect capacity',async()=>{
 const attempts=new Map();let retire=0;const handler=installHandler('wallet:walletconnect-disconnect','\nhandleWalletIPC("wallet:walletconnect-proposal-action"',{
  safeIPC:action=>Promise.resolve().then(action),walletConnectDisconnectAttempts:attempts,walletConnectInbox:{pending:()=>[]},walletAuthority:{revokeOrigin:async()=>{}},
  walletConnect:{sessionOrigin:()=>{throw Error('PUBLIC missing session');},retireSession:()=>{retire++;}},mainWindow:null
 });
 for(let i=0;i<1030;i++)await assert.rejects(handler(null,'invalid-'+i),/missing session/);
 assert.equal(attempts.size,0);assert.equal(retire,0);
});
test("actual provider IPC refuses missing original decision storage before authority signing and keeps rejection distinct",async()=>{
 for(const mode of ["missing","origin","approve","reject"]){const values=new Map(),store={getItem:async key=>structuredClone(values.get(key)),setItem:async(key,value)=>{values.set(key,structuredClone(value));}},inbox=new WalletConnectRequestInbox(),account="0x"+"a".repeat(40);await inbox.start(store);
 const entry=inbox.accept({topic:"topic-a",id:1,params:{chainId:"eip155:6423",request:{method:"personal_sign",params:["0x01",account]}}},{origin:"https://dapp.example",sessionBinding:"bound-session"},account).entry;await inbox.persist();inbox.stage(entry,"review");if(mode==="missing")values.clear();let inconsistent;if(mode==='origin'){const key=[...values.keys()][0],state=structuredClone(values.get(key));state.records[0].origin='https://other.example';values.set(key,state);inconsistent=structuredClone(state);}let signed=0;const replies=[],lease={assert(){},deliver:async use=>use()};
 const handler=installHandler("wallet:provider-action","\nasync function handleCallback",{sensitiveIPC:async(action,options)=>{options.assertCurrent();return action();},keyAccess:{current:()=>lease,status:()=>({account})},walletConnectRequests:new Map([["review",{topic:"topic-a",jsonRpcId:1,entryKey:entry.key}]]),walletConnectInbox:inbox,walletAuthority:{approve:async()=>{signed++;return{status:"success",result:"synthetic-signed-result"};},expire(){},reject(){throw Object.assign(new Error("User rejected"),{code:4001});}},rejectProviderRequest(){throw Object.assign(new Error("User rejected"),{code:4001});},walletConnect:{authorizeRequest:()=>({origin:entry.origin,sessionBinding:entry.sessionBinding}),respond:async(topic,id,response)=>{replies.push({topic,id,response});}},accountChangeInProgress:false});
 if(mode==="missing"||mode==='origin'){await assert.rejects(handler(null,"review","approve"));assert.equal(signed,0);assert.equal(replies.length,0);if(inconsistent)assert.deepEqual([...values.values()][0],inconsistent);}else{await handler(null,"review",mode);assert.equal(signed,mode==="approve"?1:0);assert.equal(replies[0].response.status,mode==="approve"?"success":"error");if(mode==="reject")assert.equal(replies[0].response.code,4001);const cold=new WalletConnectRequestInbox();await cold.start(store,[entry.key]);assert.equal(cold.accept({...entry.event,restored:true},{origin:entry.origin,sessionBinding:"bound-session"},account).entry,null);}
 }
});

test('PUBLIC actual session-delete invalidates every matching review and origin before inbox persistence settles',async()=>{
 const {default:vm}=await import('node:vm'),{WalletConnectRequestInbox}=await import('../src/walletconnect-request-inbox.mjs'),{DesktopWalletAuthority,MemoryPermissionStore}=await import('../src/desktop-wallet-authority.mjs');
 const source=await readFile(new URL('../src/main.mjs',import.meta.url),'utf8'),start=source.indexOf('onSessionDelete: async event => {'),end=source.indexOf('\n        onSessionRestore:',start),body=source.slice(start+'onSessionDelete: async event => {'.length,end).replace(/},\s*$/,'');
 const permissions=new MemoryPermissionStore(),origin='https://first.example',other='https://other.example',account='0x'+'11'.repeat(20);await permissions.grantAccount(origin,account,new Date().toISOString());await permissions.grantAccount(other,account,new Date().toISOString());
 const authority=new DesktopWalletAuthority({vault:{},permissions}),lease=permissions.authorizationLease(origin),otherLease=permissions.authorizationLease(other);
 const inbox=new WalletConnectRequestInbox({schedule:()=>null,unschedule:()=>{}}),entries=[];
 for(const [topic,id,owner] of [['topic-a',1,origin],['topic-a',2,origin],['topic-b',3,other]]){const item=inbox.accept({topic,id,params:{chainId:'eip155:6423',request:{method:'personal_sign',params:['0x01',account]}}},{origin:owner},account).entry;inbox.stage(item,`PUBLIC-${id}`);entries.push(item);authority.pending.set(item.requestId,{id:item.requestId,origin:owner});}
 let release,entered;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r),events=[];inbox.storage={async setItem(){entered();await gate},async getItem(){return {version:1,records:[...inbox.records.values()]}}};
 const map=new Map(entries.map(x=>[x.requestId,{entryKey:x.key}])),window={webContents:{send:(...args)=>events.push(args)}};
 const sandbox={retirePayContextsForEvent(){},walletConnectInbox:inbox,walletAuthority:authority,walletConnectRequests:map,window,mainWindow:window,walletConnect:{status:()=>({})},terminateWalletConnectReview:async entry=>{await inbox.persist();authority.expire(entry.requestId)}};
 const handler=vm.compileFunction('return async event=>{'+body+'}',[],{contextExtensions:[sandbox]})();const operation=handler({topic:'topic-a',origin});
 assert.throws(()=>lease.assert(),e=>e.data?.code==='ACCOUNT_PERMISSION_REVOKED');assert.deepEqual(inbox.pending().map(x=>x.event.topic),['topic-b']);assert.equal(authority.pending.has('PUBLIC-1'),false);assert.equal(authority.pending.has('PUBLIC-2'),false);assert.equal(authority.pending.has('PUBLIC-3'),true);
 await ready;await new Promise(r=>setImmediate(r));otherLease.assert();assert.equal(events.some(([name])=>name==='wallet:walletconnect-session-changed'),false);
 release();await operation;assert.equal(inbox.pending().length,1);assert.equal(events.filter(([name])=>name==='wallet:walletconnect-session-changed').length,1);
});
for(const failure of ['revoke','persist'])test(`PUBLIC session delete ${failure} failure keeps first cause and never announces success`,async()=>{
 const vm=await import('node:vm'),start=source.indexOf('onSessionDelete: async event => {'),end=source.indexOf('\n        onSessionRestore:',start),body=source.slice(start+'onSessionDelete: async event => {'.length,end).replace(/},\s*$/,'');
 const first=Error('PUBLIC original '+failure),entry={key:'PUBLIC-entry',requestId:'PUBLIC-request',event:{topic:'PUBLIC-topic'}},ended=[],expired=[],events=[];let release;const gate=new Promise(r=>release=r),unhandled=[];const onUnhandled=e=>unhandled.push(e);process.on('unhandledRejection',onUnhandled);
 const authority={revokeOrigin:()=>failure==='revoke'?Promise.reject(first):Promise.resolve(),expire:id=>expired.push(id)},window={webContents:{send:(name,data)=>events.push({name,data})}};
 const sandbox={retirePayContextsForEvent(){},walletConnectInbox:{pending:()=>[entry],finish:k=>ended.push(k),persist:()=>failure==='persist'?Promise.reject(first):gate},walletConnectRequests:new Map([['PUBLIC-request',{}]]),walletAuthority:authority,window,mainWindow:window,walletConnect:{status:()=>({})}};
 try{
  const handler=vm.compileFunction('return async event=>{'+body+'}',[],{contextExtensions:[sandbox]})(),operation=handler({topic:'PUBLIC-topic',origin:'https://first.example'});
  assert.deepEqual(ended,['PUBLIC-entry']);assert.deepEqual(expired,['PUBLIC-request']);
  if(failure==='revoke'){await new Promise(r=>setImmediate(r));assert.deepEqual(unhandled,[]);release();}
  await assert.rejects(operation,e=>e===first);assert.equal(events.some(e=>e.name==='wallet:walletconnect-session-changed'),false);assert.equal(events.filter(e=>e.name==='wallet:provider-request-expired').length,1);
  if(failure==='persist')assert.equal(events.find(e=>e.name==='wallet:walletconnect-status-result').data.code,'WALLETCONNECT_REVIEW_WRITE_UNCONFIRMED');
 }finally{release();process.off('unhandledRejection',onUnhandled);}
});
test('PUBLIC actual disconnect invalidates original reviews and origin before slow inbox persistence, with one flight',async()=>{
 const {DesktopWalletAuthority,MemoryPermissionStore}=await import('../src/desktop-wallet-authority.mjs'),permissions=new MemoryPermissionStore(),origin='https://first.example',other='https://other.example',account='0x'+'11'.repeat(20);await permissions.grantAccount(origin,account,new Date().toISOString());await permissions.grantAccount(other,account,new Date().toISOString());
 const authority=new DesktopWalletAuthority({vault:{},permissions}),lease=permissions.authorizationLease(origin),otherLease=permissions.authorizationLease(other),inbox=new WalletConnectRequestInbox({schedule:()=>null,unschedule:()=>{}}),entries=[];
 for(const [topic,id,owner] of [['topic-a',1,origin],['topic-a',2,origin],['topic-b',3,other]]){const entry=inbox.accept({topic,id,params:{chainId:'eip155:6423',request:{method:'personal_sign',params:['0x01',account]}}},{origin:owner},account).entry;inbox.stage(entry,`PUBLIC-${id}`);entries.push(entry);authority.pending.set(entry.requestId,{id:entry.requestId,origin:owner});}
 let release,entered;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r),responses=[],remote=[];inbox.storage={async setItem(){entered();await gate},async getItem(){return{version:1,records:[...inbox.records.values()]}}};
 const map=new Map(entries.map(x=>[x.requestId,{entryKey:x.key}]));
 const handler=installHandler('wallet:walletconnect-disconnect','\nhandleWalletIPC("wallet:walletconnect-proposal-action"',{safeIPC:action=>action(),walletConnectInbox:inbox,walletConnectRequests:map,walletAuthority:{revokeOrigin:o=>authority.revokeOrigin(o),expire:id=>authority.expire(id)},walletConnect:{sessionOrigin:()=>origin,retireSession:()=>Promise.resolve(),respond:async(...args)=>responses.push(args),disconnectSession:async topic=>{remote.push(topic);return{disconnected:true}},status:()=>({})},mainWindow:null,terminateWalletConnectReview:async entry=>{await inbox.persist();authority.expire(entry.requestId)}});
 const first=handler(null,'topic-a'),second=handler(null,'topic-a');assert.equal(first,second);assert.throws(()=>lease.assert(),e=>e.data?.code==='ACCOUNT_PERMISSION_REVOKED');assert.deepEqual(inbox.pending().map(x=>x.event.topic),['topic-b']);assert.equal(authority.pending.has('PUBLIC-1'),false);assert.equal(authority.pending.has('PUBLIC-2'),false);assert.equal(authority.pending.has('PUBLIC-3'),true);
 await ready;await new Promise(r=>setImmediate(r));otherLease.assert();assert.equal(responses.length,0);assert.equal(remote.length,0);release();const result=await first;assert.equal(result.localPermissionRevoked,true);assert.equal(responses.length,2);assert.equal(remote.length,1);
});
for(const failure of ['retire','revoke','persist','response'])test(`PUBLIC disconnect ${failure} failure preserves original flight and never reports success`,async()=>{
 const first=Error('PUBLIC original '+failure),entry={key:'PUBLIC-entry',requestId:'PUBLIC-request',event:{topic:'topic-a',id:17}},ended=[],expired=[],events=[],responses=[],remote=[],unhandled=[];let release;const gate=new Promise(r=>release=r),onUnhandled=e=>unhandled.push(e);process.on('unhandledRejection',onUnhandled);
 const mainWindow={webContents:{send:(name,data)=>events.push({name,data})}};
 const handler=installHandler('wallet:walletconnect-disconnect','\nhandleWalletIPC("wallet:walletconnect-proposal-action"',{safeIPC:action=>action(),mainWindow,walletConnectRequests:new Map([['PUBLIC-request',{}]]),walletConnectInbox:{pending:()=>[entry],finish:key=>ended.push(key),persist:()=>failure==='persist'?Promise.reject(first):['retire','revoke'].includes(failure)?gate:Promise.resolve()},walletAuthority:{revokeOrigin:()=>failure==='revoke'?Promise.reject(first):Promise.resolve(),expire:id=>expired.push(id)},walletConnect:{sessionOrigin:()=>'https://first.example',retireSession:()=>failure==='retire'?Promise.reject(first):Promise.resolve(),respond:async(...args)=>{responses.push(args);if(failure==='response')throw first},disconnectSession:async topic=>{remote.push(topic);return{disconnected:true}},status:()=>({})}});
 try{
  const op=handler(null,'topic-a'),again=handler(null,'topic-a');assert.equal(op,again);assert.deepEqual(ended,['PUBLIC-entry']);assert.deepEqual(expired,['PUBLIC-request']);
  if(['retire','revoke'].includes(failure)){await new Promise(r=>setImmediate(r));assert.deepEqual(unhandled,[]);release();}
  await assert.rejects(op,e=>e===first);assert.equal(remote.length,0);assert.equal(events.some(e=>e.name==='wallet:walletconnect-session-changed'),false);assert.equal(responses.length,failure==='response'?1:0);
  if(failure==='persist')assert.equal(events.find(e=>e.name==='wallet:walletconnect-status-result').data.code,'WALLETCONNECT_REVIEW_WRITE_UNCONFIRMED');
  if(failure==='response')assert.equal(events.find(e=>e.name==='wallet:walletconnect-status-result').data.code,'WALLETCONNECT_RESPONSE_UNCONFIRMED');
 }finally{release();process.off('unhandledRejection',onUnhandled);}
});
test('PUBLIC partial disconnect replies never resend an acknowledged original after later reply UNKNOWN',async()=>{
 const first=Error('PUBLIC second response UNKNOWN'),responses=[],remote=[],entries=[1,2,3].map(id=>({key:`entry-${id}`,event:{topic:'topic-a',id}}));
 const handler=installHandler('wallet:walletconnect-disconnect','\nhandleWalletIPC("wallet:walletconnect-proposal-action"',{safeIPC:action=>action(),mainWindow:null,walletConnectRequests:new Map(),walletConnectInbox:{pending:()=>entries,finish(){},persist:async()=>{}},walletAuthority:{revokeOrigin:async()=>{}},walletConnect:{sessionOrigin:()=>'https://first.example',retireSession:async()=>{},respond:async(_topic,id)=>{responses.push(id);if(id===2)throw first;},disconnectSession:async()=>{remote.push('sent')},status:()=>({})}});
 const op=handler(null,'topic-a');await assert.rejects(op,e=>e===first);const again=handler(null,'topic-a');assert.equal(again,op);await assert.rejects(again,e=>e===first);assert.deepEqual(responses,[1,2]);assert.deepEqual(remote,[]);
});
