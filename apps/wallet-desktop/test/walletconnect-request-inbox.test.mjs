import test from "node:test";
import assert from "node:assert/strict";
import { WalletConnectRequestInbox } from "../src/walletconnect-request-inbox.mjs";
import * as inboxModule from '../src/walletconnect-request-inbox.mjs';
import {createHash} from 'node:crypto';
import {captureWalletPQConnection,readWalletPQConnection,parsePQConnectionRequest} from '../src/wallet-pq-connection-contract.mjs';
import { DesktopKeyLifecycle } from "../src/key-lifecycle.mjs";
import { ApprovalReviewQueue } from "../src/approval-review-queue.mjs";
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const account = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", origin = "https://qa.example";
const event = (topic = "topic-a", id = 1) => ({ topic, id, params: { chainId: "eip155:6423", request: { method: "personal_sign", params: ["0x01", account], expiryTimestamp: 1100 } } });
function fixture(options = {}) {
  let now = 1_000_000; const timers = new Map(), ended = [];
  const inbox = new WalletConnectRequestInbox({ now: () => now, schedule: (fn, delay) => { const key = {}; timers.set(key, { fn, at: now + delay }); return key; }, unschedule: key => timers.delete(key), onExpire: (entry, code) => ended.push({ key: entry.key, code }), ...options });
  return { inbox, ended, tick(time) { now = time; for (const timer of [...timers.values()]) if (timer.at <= now) timer.fn(); } };
}
test('actual Main expiry preserves the original JSON-RPC ID type and topic ambiguity',()=>{
 const source=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),start=source.indexOf('function expireWalletConnectRequest('),end=source.indexOf('\nasync function sanitizeProposal(',start);
 assert.ok(start>=0&&end>start);const {inbox}=fixture(),terminated=[];
 const expire=runInNewContext(source.slice(start,end)+';expireWalletConnectRequest;', {walletConnectInbox:inbox,mainWindow:null,terminateWalletConnectReview:entry=>{terminated.push(entry.key);}});
 const numeric=inbox.accept(event('topic-a',37),{origin},account).entry,textual=inbox.accept(event('topic-a','37'),{origin},account).entry;
 inbox.stage(numeric,'numeric-review');inbox.stage(textual,'text-review');
 const result=expire(37,null);assert.deepEqual(Array.from(result.expiredRequestIds),['numeric-review']);assert.deepEqual(terminated,[numeric.key]);assert.equal(inbox.get(textual.key),textual);
 const a=inbox.accept(event('topic-b',38),{origin},account).entry,b=inbox.accept(event('topic-c',38),{origin},account).entry;inbox.stage(a,'a-review');inbox.stage(b,'b-review');
 assert.deepEqual(Array.from(expire(38,null).expiredRequestIds),[]);assert.equal(inbox.get(a.key),a);assert.equal(inbox.get(b.key),b);
 assert.deepEqual(Array.from(expire(38,null,'topic-b').expiredRequestIds),['a-review']);assert.equal(inbox.get(b.key),b);
 assert.deepEqual(Array.from(expire('37',null,'topic-a').expiredRequestIds),['text-review']);
});
test("locked reception preserves public requests and blur retains explicit approval without key execution", async () => {
  const { inbox } = fixture(), key = new DesktopKeyLifecycle({ authorizer: { available: () => true, authenticate: async () => {}, method: "isolated-qa" } }); key.setFocused(true); key.setAccount(account);
  const { entry } = inbox.accept(event(), { origin }, account);
  let executionCount = 0;
  await assert.rejects(() => key.run(async () => executionCount++), error => error.code === 4100);
  assert.equal(executionCount, 0); assert.equal(inbox.pending().length, 1);
  await key.unlock(); await key.run(() => inbox.stage(entry, "review-a"), { assertCurrent: () => inbox.assertLive(entry) });
  const queue = new ApprovalReviewQueue(); queue.enqueue("provider", { id: "review-a" }); key.setFocused(false); queue.suspend();
  assert.equal(queue.current.review.id, "review-a"); assert.equal(entry.stage, "review"); assert.equal(executionCount, 0);
  key.setFocused(true); await key.unlock(); assert.equal(executionCount, 0);
  await key.run(async lease => { lease.assert(); executionCount++; }, { assertCurrent: () => inbox.assertLive(entry) });
  assert.equal(executionCount, 1); inbox.finish(entry.key);
  assert.equal(inbox.accept(event(), { origin }, account).duplicate, true);
});
test("topic and ID are independent; conflicting duplicates end once without replacing reviewed bytes", () => {
  const { inbox, ended } = fixture(); const a = inbox.accept(event(), { origin }, account).entry;
  assert.equal(inbox.accept(event(), { origin }, account).entry, a);
  assert.notEqual(inbox.accept(event("topic-b"), { origin }, account).entry.key, a.key);
  const changed = event(); changed.params.request.params[0] = "0x02";
  assert.equal(inbox.accept(changed, { origin }, account).duplicate, true);
  assert.deepEqual(ended, [{ key: a.key, code: "WALLETCONNECT_REQUEST_ID_CONFLICT" }]); assert.equal(a.event.params.request.params[0], "0x01");
  assert.equal(inbox.accept(event(), { origin }, account).entry, null);
});
test("original deadlines, origin quotas and restored deadline checks survive new traffic", () => {
  const { inbox, tick, ended } = fixture({ perOrigin: 2 }); const first = inbox.accept(event(), { origin }, account).entry;
  inbox.accept(event("topic-a", 2), { origin }, account);
  assert.throws(() => inbox.accept(event("topic-a", 3), { origin }, account), error => error.data.code === "WALLETCONNECT_REQUEST_LIMIT");
  const restored = event("topic-c"); delete restored.params.request.expiryTimestamp; restored.restored = true;
  assert.throws(() => inbox.accept(restored, { origin: "https://other.example" }, account), error => error.data.code === "WALLETCONNECT_RESTORED_DEADLINE_UNKNOWN");
  tick(first.expiresAt); assert.equal(ended.length, 2); assert.equal(inbox.pending().length, 0);
  assert.throws(() => inbox.assertLive(first), error => error.data.code === "WALLETCONNECT_REQUEST_EXPIRED");
});
test("expiration during an asynchronous signing lease prevents the outward effect", async () => {
  const { inbox, tick } = fixture(), entry = inbox.accept(event(), { origin }, account).entry;
  const key = new DesktopKeyLifecycle({ authorizer: { available: () => true, authenticate: async () => {}, method: "isolated-qa" } }); key.setFocused(true); await key.unlock(); let sent = false;
  await assert.rejects(() => key.run(async lease => { await Promise.resolve(); tick(entry.expiresAt); await lease.deliver(async () => { sent = true; }); }, { assertCurrent: () => inbox.assertLive(entry) }), error => error.data.code === "WALLETCONNECT_REQUEST_EXPIRED");
  assert.equal(sent, false);
});
function durableStorage(){const values=new Map();return{values,getItem:async key=>structuredClone(values.get(key)),setItem:async(key,value)=>{values.set(key,structuredClone(value));}};}
test('PUBLIC oversized new request is refused before insertion without blocking a smaller request',async()=>{
 let timers=0;const f=fixture({schedule:()=>{timers++;return null},unschedule:()=>{}}),store=durableStorage();await f.inbox.start(store);
 const old=f.inbox.accept(event('topic-a',1),{origin,sessionBinding:'PUBLIC-original'},account).entry;await f.inbox.persist();const before=structuredClone([...store.values.values()][0]);
 assert.throws(()=>f.inbox.accept(event('topic-b',2),{origin,sessionBinding:'x'.repeat(262144)},account),e=>e.data?.code==='WALLETCONNECT_REVIEW_STORAGE_CAPACITY');
 assert.equal(timers,1);assert.deepEqual([...store.values.values()][0],before);assert.equal(f.inbox.pending().length,1);assert.equal(f.inbox.get(old.key),old);
 const fresh=f.inbox.accept(event('topic-c',3),{origin,sessionBinding:'PUBLIC-small'},account).entry;await f.inbox.persist();assert.equal(timers,2);assert.ok(f.inbox.get(fresh.key));assert.deepEqual([...store.values.values()][0].records.find(x=>x.key===old.key),before.records[0]);
});
test('PUBLIC concurrent genuine write failure remains latched after a small request',async()=>{
 const f=fixture(),store=durableStorage();await f.inbox.start(store);f.inbox.accept(event('topic-a',1),{origin,sessionBinding:'PUBLIC'},account);await f.inbox.persist();
 let enter,release,writes=0;const first=Error('PUBLIC storage outcome unknown'),started=new Promise(r=>enter=r),gate=new Promise(r=>release=r),base=store.setItem.bind(store);
 store.setItem=async(...args)=>{writes++;enter();await gate;throw first;};f.inbox.accept(event('topic-b',2),{origin,sessionBinding:'PUBLIC'},account);const pending=f.inbox.persist();await started;
 f.inbox.accept(event('topic-c',3),{origin,sessionBinding:'PUBLIC'},account);const queued=f.inbox.persist();release();await assert.rejects(pending,e=>e===first);await assert.rejects(queued,e=>e===first);store.setItem=base;await assert.rejects(f.inbox.persist(),e=>e===first);assert.equal(writes,1);
});
test('PUBLIC altered queued record still hits the write-side size guard and retains first failure',async()=>{
 const base=durableStorage(),f=fixture();let writes=0;const set=base.setItem;base.setItem=async(...args)=>{writes++;return set(...args)};await f.inbox.start(base);
 f.inbox.accept(event('topic-a',1),{origin,sessionBinding:'PUBLIC-original'},account);await f.inbox.persist();const before=structuredClone([...base.values.values()][0]);
 const queued=f.inbox.accept(event('topic-b',2),{origin,sessionBinding:'PUBLIC'},account).entry;f.inbox.records.get(queued.key).sessionBinding='x'.repeat(262144);let first;await assert.rejects(f.inbox.persist(),e=>{first=e;return e.data?.code==='WALLETCONNECT_REVIEW_STORAGE_CAPACITY'});
 assert.equal(writes,1);assert.deepEqual([...base.values.values()][0],before);await assert.rejects(f.inbox.persist(),e=>e===first);assert.equal(writes,1);
});
test('PUBLIC inbox write and cold read use the same exact UTF-16 JSON length boundary',async()=>{
 const sample=fixture();sample.inbox.accept(event('topic-a',1),{origin,sessionBinding:'🦊'},account);
 const size=JSON.stringify({version:1,records:[...sample.inbox.records.values()]}).length,pad=262144-size;assert.ok(pad>0);
 for(const delta of [0,1]){const f=fixture(),store=durableStorage();await f.inbox.start(store);
  if(delta===0){f.inbox.accept(event('topic-a',1),{origin,sessionBinding:'🦊'+'x'.repeat(pad)},account);await f.inbox.persist();const saved=[...store.values.values()][0];assert.equal(JSON.stringify(saved).length,262144);const cold=fixture();await cold.inbox.start(store);assert.equal(cold.inbox.records.size,1);}
  else{assert.throws(()=>f.inbox.accept(event('topic-a',1),{origin,sessionBinding:'🦊'+'x'.repeat(pad+delta)},account),e=>e.data?.code==='WALLETCONNECT_REVIEW_STORAGE_CAPACITY');assert.equal(store.values.size,0);}
 }
});
test('PUBLIC cumulative capacity preflight keeps prior state and allows a smaller new request',async()=>{
 const store=durableStorage(),f=fixture();let writes=0;const set=store.setItem;store.setItem=async(...args)=>{writes++;return set(...args)};await f.inbox.start(store);
 f.inbox.accept(event('topic-a',1),{origin,sessionBinding:'x'.repeat(140000)},account);await f.inbox.persist();const before=structuredClone([...store.values.values()][0]);assert.ok(JSON.stringify(before).length<262144);
 assert.throws(()=>f.inbox.accept(event('topic-b',2),{origin,sessionBinding:'y'.repeat(140000)},account),e=>e.data?.code==='WALLETCONNECT_REVIEW_STORAGE_CAPACITY');assert.equal(writes,1);assert.deepEqual([...store.values.values()][0],before);
 f.inbox.accept(event('topic-c',3),{origin,sessionBinding:'PUBLIC-independent'},account);await f.inbox.persist();assert.equal(writes,2);assert.deepEqual([...store.values.values()][0].records.find(r=>r.key===before.records[0].key),before.records[0]);
});
test('unconfirmed durable readback keeps its first cause and refuses another write',async()=>{
 const f=fixture(),base=durableStorage();await f.inbox.start(base);f.inbox.accept(event(),{origin,sessionBinding:'PUBLIC'},account);await f.inbox.persist();
 let writes=0,wrong=true;f.inbox.storage={async setItem(key,value){writes++;await base.setItem(key,value)},async getItem(key){return wrong?{version:1,records:[]}:base.getItem(key)}};
 let first;await assert.rejects(f.inbox.persist(),cause=>{first=cause;return cause.data?.code==='WALLETCONNECT_REVIEW_WRITE_UNCONFIRMED'});
 wrong=false;await assert.rejects(f.inbox.persist(),cause=>cause===first);assert.equal(writes,1);
});
test('finished original during decision read is never decided or written again',async()=>{
 const f=fixture(),base=durableStorage();await f.inbox.start(base);const entry=f.inbox.accept(event(),{origin,sessionBinding:'PUBLIC-session'},account).entry;await f.inbox.persist();
 let enter,release,writes=0;const waiting=new Promise(r=>enter=r),gate=new Promise(r=>release=r),before=structuredClone([...base.values.values()][0]);
 f.inbox.storage={async getItem(key){const snapshot=await base.getItem(key);enter();await gate;return snapshot;},async setItem(key,value){writes++;await base.setItem(key,value);}};
 const decision=f.inbox.markDecided(entry);await waiting;f.inbox.finish(entry.key);release();await assert.rejects(decision,e=>e.data?.code==='WALLETCONNECT_REQUEST_EXPIRED');
 assert.equal(writes,0);assert.deepEqual([...base.values.values()][0],before);assert.equal(f.inbox.get(entry.key),undefined);
});
test('normal request identity is available before response and matches the retained connection lookup',async()=>{
 const e=event('topic-original',37),identity=inboxModule.walletConnectRequestIdentityData(e.topic,e.id),f=fixture(),storage=durableStorage();await f.inbox.start(storage);
 const entry=f.inbox.accept(e,{origin,sessionBinding:'original-session'},account).entry;await f.inbox.persist();assert.equal(identity.requestKey,entry.key);
 const token=captureWalletPQConnection({origin,account,sessionBinding:'original-session',requestKey:entry.key,assertCurrent(){}});assert.equal(readWalletPQConnection(token).requestKeyHash,identity.originalRequestKeyHash);
 const cold=fixture();await cold.inbox.start(storage,[identity.requestKey]);assert.equal(cold.inbox.records.get(identity.requestKey).key,identity.requestKey);
 const query=parsePQConnectionRequest('ynx_getPQContractOriginal',[{version:1,account,originalRequestKeyHash:identity.originalRequestKeyHash,refresh:false}]);assert.equal(query.originalRequestKeyHash,identity.originalRequestKeyHash);assert.throws(()=>readWalletPQConnection(identity));
});
test('cold recovery identity preserves original ID type and exact existing inbox key, never payload or string coercion',()=>{
 const numeric=inboxModule.walletConnectRequestIdentityData('topic-original',37),text=inboxModule.walletConnectRequestIdentityData('topic-original','37');assert.equal(numeric.requestKey,'["topic-original",37]');assert.equal(text.requestKey,'["topic-original","37"]');assert.notEqual(numeric.originalRequestKeyHash,text.originalRequestKeyHash);assert.equal(numeric.originalRequestKeyHash,createHash('sha256').update('["topic-original",37]','utf8').digest('hex'));assert(Object.isFrozen(numeric));assert.equal(numeric.dataOnly,true);
 for(const [topic,id]of [['ab',1],['topic '+ 'x',1],['t'.repeat(257),1],['topic-a',-1],['topic-a',Number.MAX_SAFE_INTEGER+1],['topic-a',NaN],['topic-a',null],['topic-a',{}],['topic-a',''],['topic-a','a'.repeat(65)]])assert.throws(()=>inboxModule.walletConnectRequestIdentityData(topic,id),e=>e.data.code==='INVALID_WALLETCONNECT_REQUEST');
});
test('new-session query retains old original identity without resending an old transport event',async()=>{
 const original=inboxModule.walletConnectRequestIdentityData('topic-old',19),f=fixture(),store=durableStorage(),e=event('topic-old',19);await f.inbox.start(store);const entry=f.inbox.accept(e,{origin,sessionBinding:'old-session'},account).entry;await f.inbox.persist();await f.inbox.markDecided(entry);f.inbox.finish(entry.key);await f.inbox.persist();
 const cold=fixture();await cold.inbox.start(store,[original.requestKey]);assert.equal(cold.inbox.accept({...e,restored:true},{origin,sessionBinding:'old-session'},account).entry,null);
 const query={version:1,account,originalRequestKeyHash:original.originalRequestKeyHash,refresh:false},fresh=event('topic-new',20);fresh.params.request={method:'ynx_getPQContractOriginal',params:[query],expiryTimestamp:1100};const next=cold.inbox.accept(fresh,{origin,sessionBinding:'new-session'},account).entry;assert.equal(next.event.params.request.method,'ynx_getPQContractOriginal');assert.equal(parsePQConnectionRequest(next.event.params.request.method,next.event.params.request.params).originalRequestKeyHash,original.originalRequestKeyHash);assert.notEqual(next.key,entry.key);
});
test("cold inbox restores the original unlocked review deadline without re-signing and binds account/session/wire",async()=>{
 const store=durableStorage(),first=fixture(),e=event();delete e.params.request.expiryTimestamp;const authorized={origin,sessionBinding:"original-session"};await first.inbox.start(store);const original=first.inbox.accept(e,authorized,account).entry;await first.inbox.persist();
 const cold=fixture();cold.tick(1_030_000);await cold.inbox.start(store,[original.key]);const resumed=cold.inbox.accept({...e,restored:true},authorized,account).entry;assert.equal(resumed.expiresAt,original.expiresAt);assert.equal(resumed.stage,"received");
 const key=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>{},method:"isolated-qa"}});key.setFocused(true);key.setAccount(account);let signs=0;await assert.rejects(key.run(()=>signs++));await key.unlock();assert.equal(signs,0);await key.run(async lease=>{await cold.inbox.markDecided(resumed,lease.assert);signs++;});assert.equal(signs,1);cold.inbox.finish(resumed.key);await cold.inbox.persist();
 const afterDecision=fixture();await afterDecision.inbox.start(store,[original.key]);assert.equal(afterDecision.inbox.accept({...e,restored:true},authorized,account).entry,null);
 for(const changed of [{...authorized,sessionBinding:"changed"},{...authorized,origin:"https://changed.example"}]){const isolated=fixture();await isolated.inbox.start(durableStorage());assert.throws(()=>isolated.inbox.accept({...e,restored:true},changed,account));}
});
test("cold inbox never creates a new application TTL from SDK wire expiry or a missing durable record",async()=>{
 const store=durableStorage(),first=fixture(),authorized={origin,sessionBinding:"session"},e=event();e.params.request.expiryTimestamp=5000;await first.inbox.start(store);const original=first.inbox.accept(e,authorized,account).entry;await first.inbox.persist();
 const cold=fixture();cold.tick(original.expiresAt+1);await cold.inbox.start(store,[original.key]);assert.throws(()=>cold.inbox.accept({...e,restored:true},authorized,account));
 const missing=fixture();await missing.inbox.start(durableStorage());assert.throws(()=>missing.inbox.accept({...e,restored:true},authorized,account));
});
test("missing or unconfirmed decision storage prevents the key side effect and reject remains terminal across restart",async()=>{
 const store=durableStorage(),{inbox}=fixture();await inbox.start(store);const entry=inbox.accept(event(),{origin},account).entry;await inbox.persist();store.values.clear();let signs=0;await assert.rejects(async()=>{await inbox.markDecided(entry);signs++;});assert.equal(signs,0);
 const good=durableStorage(),next=fixture();await next.inbox.start(good);const fresh=next.inbox.accept(event("topic-next",2),{origin},account).entry;await next.inbox.persist();await next.inbox.markDecided(fresh);next.inbox.finish(fresh.key);await next.inbox.persist();const restarted=fixture();await restarted.inbox.start(good,[fresh.key]);assert.equal(restarted.inbox.accept({...event("topic-next",2),restored:true},{origin},account).entry,null);
 const retry=restarted.inbox.accept(event("topic-next",3),{origin},account).entry;assert.equal(retry.event.id,3);
});
