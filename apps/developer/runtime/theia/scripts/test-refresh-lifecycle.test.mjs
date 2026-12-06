import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(new URL('../package.json', import.meta.url));
const source = readFileSync(require.resolve('@theia/test/lib/browser/test-service'), 'utf8');
const begin = source.indexOf('let DefaultTestService = class DefaultTestService'), end = source.indexOf('exports.DefaultTestService = DefaultTestService;', begin) + 'exports.DefaultTestService = DefaultTestService;'.length;
class Emitter { constructor() { this.listeners = []; this.event = cb => { this.listeners.push(cb); return { dispose: () => { this.listeners = this.listeners.filter(value => value !== cb); } }; }; } fire(value) { for (const listener of [...this.listeners]) listener(value); } }
const { CancellationTokenSource } = require('@theia/core/shared/vscode-languageserver-protocol');
const ctx = { exports: {}, common_1: { Emitter }, vscode_languageserver_protocol_1: { CancellationTokenSource } };
vm.runInNewContext(source.slice(begin, end), ctx); const Service = ctx.exports.DefaultTestService;
const lifecycle = require('../ynx-workbench/lib/test-refresh-lifecycle'); lifecycle.installOn(Service.prototype, CancellationTokenSource);
const tick = () => new Promise(resolve => setImmediate(resolve));

test('failed or synchronously throwing discovery ends and can be retried', async () => {
  const service = new Service(), events = [], notices = [], failures = []; service.onDidChangeIsRefreshing(() => events.push(service.isRefreshing));
  lifecycle.setNotification(errors => { failures.push(...errors); notices.push('failed'); });
  try {
    const originalFailure = Error('discovery failed'); service.controllers.set('bad', { refreshTests() { throw originalFailure; } }); service.refresh();
    assert.equal(service.isRefreshing, true); await tick(); assert.equal(service.isRefreshing, false); assert.deepEqual(events, [true, false]); assert.deepEqual(notices, ['failed']); assert.equal(failures[0], originalFailure);
    service.controllers.set('bad', { refreshTests() { return Promise.reject(Error('asynchronous provider failure')); } }); service.refresh(); await tick();
    assert.equal(service.isRefreshing, false); assert.deepEqual(notices, ['failed', 'failed']);
    service.controllers.set('bad', { refreshTests() { return Promise.resolve(); } }); service.refresh(); await tick();
    assert.equal(service.isRefreshing, false); assert.deepEqual(events, [true, false, true, false, true, false]); assert.deepEqual(notices, ['failed', 'failed']);
  } finally { lifecycle.setNotification(); }
});

test('concurrent discoveries retain the spinner until the last original request settles', async () => {
  const service = new Service(), events = []; const pending = []; service.onDidChangeIsRefreshing(() => events.push(service.isRefreshing));
  service.controllers.set('python', { refreshTests() { return new Promise(resolve => pending.push(resolve)); } });
  service.refresh(); service.refresh(); pending[0](); await tick(); assert.equal(service.isRefreshing, true); assert.deepEqual(events, [true]);
  pending[1](); await tick(); assert.equal(service.isRefreshing, false); assert.deepEqual(events, [true, false]);
});

test('cancelled discovery ignores a late failure and does not report a second completion', async () => {
  const service = new Service(), events = [], notices = []; let fail, token;
  lifecycle.setNotification(() => notices.push('failed'));
  try {
    service.onDidChangeIsRefreshing(() => events.push(service.isRefreshing));
    service.controllers.set('python', { refreshTests(value) { token = value; return new Promise((_resolve, reject) => { fail = reject; }); } });
    service.refresh(); assert.equal(service.onControllersChangedEmitter.listeners.length,1);service.cancelRefresh();assert.equal(service.onControllersChangedEmitter.listeners.length,0); assert.equal(token.isCancellationRequested, true); fail(Error('late failure')); await tick();
    assert.equal(service.isRefreshing, false); assert.deepEqual(events, [true, false]); assert.deepEqual(notices, []);
  } finally { lifecycle.setNotification(); }
});

test('synchronous cancellation at the start does not dispatch discovery', () => {
  const service = new Service(); let calls = 0;
  service.controllers.set('python', { refreshTests() { calls++; } });
  service.onDidChangeIsRefreshing(() => { if (service.isRefreshing) service.cancelRefresh(); });
  service.refresh(); assert.equal(service.isRefreshing, false); assert.equal(calls, 0);
});

test('a cancelled old discovery cannot finish a replacement provider refresh', async () => {
  const service = new Service(), pending = [], notices = []; lifecycle.setNotification(() => notices.push('failed'));
  try {
    service.controllers.set('python', { refreshTests() { return new Promise((resolve, reject) => pending.push({ resolve, reject })); } });
    service.refresh(); service.cancelRefresh(); service.controllers.set('python', { refreshTests() { return new Promise((resolve, reject) => pending.push({ resolve, reject })); } }); service.refresh(); pending[0].reject(Error('old request failed')); await tick();
    assert.equal(service.isRefreshing, true); assert.deepEqual(notices, []);
    pending[1].resolve(); await tick(); assert.equal(service.isRefreshing, false);
  } finally { lifecycle.setNotification(); }
});
test('a cancelled provider request is not repeated until its original reply arrives',async()=>{
 const service=new Service(),notices=[];let finish,calls=0,otherCalls=0;lifecycle.setNotification(errors=>notices.push(errors));
 try{
  service.controllers.set('python',{id:'python',refreshTests(){calls++;return calls===1?new Promise(resolve=>finish=resolve):Promise.resolve();}});
  service.controllers.set('other',{id:'other',refreshTests(){otherCalls++;return Promise.resolve();}});
  service.refresh();await tick();service.cancelRefresh();service.refresh();await tick();
  assert.equal(calls,1);assert.equal(otherCalls,2);assert.equal(service.isRefreshing,false);const pending=notices.find(errors=>errors.some(error=>error.code==='TEST_DISCOVERY_ORIGINAL_UNCONFIRMED'));assert.ok(pending);
  assert.match(lifecycle.failureMessage(pending,'zh-CN'),/原.*请求.*回复/);assert.match(lifecycle.failureMessage(pending,'en'),/original.*request/i);
  finish();await tick();service.refresh();await tick();assert.equal(calls,2);assert.equal(otherCalls,3);
 }finally{lifecycle.setNotification();}
});
test('actual Theia RPC retains a cancelled discovery until the provider replies', {timeout:5000},async t=>{
 const {TestingExtImpl}=require('@theia/plugin-ext/lib/plugin/tests'),{RPCProtocolImpl}=require('@theia/plugin-ext/lib/common/rpc-protocol'),{MAIN_RPC_CONTEXT,PLUGIN_RPC_CONTEXT}=require('@theia/plugin-ext/lib/common/plugin-api-rpc'),{BasicChannel}=require('@theia/core/lib/common/message-rpc/channel'),{Uint8ArrayReadBuffer,Uint8ArrayWriteBuffer}=require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer');
 let left,right;const channel=receiver=>new BasicChannel(()=>{const writer=new Uint8ArrayWriteBuffer();writer.onCommit(bytes=>receiver().onMessageEmitter.fire(()=>new Uint8ArrayReadBuffer(bytes)));return writer;});left=channel(()=>right);right=channel(()=>left);
 const mainRpc=new RPCProtocolImpl(left),extRpc=new RPCProtocolImpl(right),main=new Proxy({}, {get:()=>()=>{}});mainRpc.set(PLUGIN_RPC_CONTEXT.TESTING_MAIN,main);
 const host=new TestingExtImpl(extRpc,{registerArgumentProcessor(){}});extRpc.set(MAIN_RPC_CONTEXT.TESTING_EXT,host);
 const provider=host.createTestController('python','Python');let calls=0,finish,cancelled=false;
 provider.refreshHandler=token=>{calls++;token.onCancellationRequested(()=>{cancelled=true;});return calls===1?new Promise(resolve=>finish=resolve):Promise.resolve();};
 t.after(()=>{finish?.();provider.dispose();mainRpc.dispose();extRpc.dispose();left.close();right.close();});
 const proxy=mainRpc.getProxy(MAIN_RPC_CONTEXT.TESTING_EXT),service=new Service(),notices=[];lifecycle.setNotification(errors=>notices.push(errors));t.after(()=>lifecycle.setNotification());
 const controllerSource=readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/test-main'),'utf8'),start=controllerSource.indexOf('    refreshTests(token) {'),end=controllerSource.indexOf('    applyDelta(',start);
 const {refreshTests}=vm.runInNewContext(`({${controllerSource.slice(start,end).trim()}})`);service.controllers.set('python',{id:'python',proxy,refreshTests});
 service.refresh();for(let n=0;n<50&&!finish;n++)await tick();assert.equal(calls,1);service.cancelRefresh();for(let n=0;n<50&&!cancelled;n++)await tick();assert.equal(cancelled,true);
 service.refresh();await tick();assert.equal(calls,1);assert.ok(notices.some(errors=>errors.some(error=>/unconfirmed/i.test(error.message))));
 finish();for(let n=0;n<50;n++)await tick();service.refresh();for(let n=0;n<50&&calls<2;n++)await tick();assert.equal(calls,2);
});
test('refresh does not dispatch to a provider removed during earlier provider startup',async()=>{
 const service=new Service(),notices=[],events=[];let removedCalls=0;lifecycle.setNotification(errors=>notices.push(errors));
 try{service.onDidChangeIsRefreshing(()=>events.push(service.isRefreshing));service.controllers.set('first',{refreshTests(){service.controllers.delete('removed');return Promise.resolve();}});service.controllers.set('removed',{refreshTests(){removedCalls++;return Promise.resolve();}});
  service.refresh();await tick();assert.equal(removedCalls,0);assert.equal(service.isRefreshing,false);assert.deepEqual(events,[true,false]);assert.equal(notices.length,1);assert.match(notices[0][0].message,/provider changed/i);
 }finally{lifecycle.setNotification();}
});
test('replacement with the same provider ID does not inherit the original refresh request',async()=>{
 const service=new Service(),notices=[];let oldCalls=0,newCalls=0,independentCalls=0;lifecycle.setNotification(errors=>notices.push(errors));
 try{service.controllers.set('first',{refreshTests(){service.controllers.set('python',{refreshTests(){newCalls++;}});}});service.controllers.set('python',{refreshTests(){oldCalls++;}});service.controllers.set('other',{refreshTests(){independentCalls++;}});
  service.refresh();await tick();assert.equal(oldCalls,0);assert.equal(newCalls,0);assert.equal(independentCalls,1);assert.equal(service.isRefreshing,false);assert.equal(notices.length,1);assert.match(notices[0][0].message,/provider changed/i);
 }finally{lifecycle.setNotification();}
});
test('a removed and re-registered provider cannot make its old discovery look current',async()=>{
 const service=new Service(),notices=[];let finish,calls=0;lifecycle.setNotification(errors=>notices.push(errors));
 try{const original={id:'python',refreshTests(){calls++;return new Promise(resolve=>finish=resolve);}};service.controllers.set(original.id,original);service.refresh();assert.equal(calls,1);
  service.controllers.delete(original.id);service.onControllersChangedEmitter.fire({removed:[original.id]});service.controllers.set(original.id,original);service.onControllersChangedEmitter.fire({added:[original]});finish();await tick();
  assert.equal(calls,1);assert.equal(service.isRefreshing,false);assert.equal(service.onControllersChangedEmitter.listeners.length,0);assert.equal(notices.length,1);assert.match(notices[0][0].message,/provider changed/i);
 }finally{lifecycle.setNotification();}
});
test('provider retirement after its reply still makes the shared discovery incomplete',async()=>{
 const service=new Service(),notices=[];let finishFast,finishSlow;lifecycle.setNotification(errors=>notices.push(errors));
 try{const fast={id:'fast',refreshTests:()=>new Promise(resolve=>finishFast=resolve)},slow={id:'slow',refreshTests:()=>new Promise(resolve=>finishSlow=resolve)};service.controllers.set(fast.id,fast);service.controllers.set(slow.id,slow);service.refresh();
  finishFast();await tick();assert.equal(service.isRefreshing,true);service.controllers.delete(fast.id);service.onControllersChangedEmitter.fire({removed:[fast.id]});finishSlow();await tick();assert.equal(service.isRefreshing,false);assert.equal(notices.length,1);assert.match(notices[0][0].message,/provider changed/i);
 }finally{lifecycle.setNotification();}
});
test('provider retirement does not erase an independent discovery failure',async()=>{
 const service=new Service(),notices=[];let finishFast,rejectSlow;const failure=Error('original slow provider failure');lifecycle.setNotification(errors=>notices.push(errors));
 try{const fast={id:'fast',refreshTests:()=>new Promise(resolve=>finishFast=resolve)},slow={id:'slow',refreshTests:()=>new Promise((_,reject)=>rejectSlow=reject)};service.controllers.set(fast.id,fast);service.controllers.set(slow.id,slow);service.refresh();finishFast();await tick();service.controllers.delete(fast.id);service.onControllersChangedEmitter.fire({removed:[fast.id]});rejectSlow(failure);await tick();
  assert.equal(notices.length,1);assert.ok(notices[0].includes(failure));assert.ok(notices[0].some(error=>/provider changed/i.test(error.message)));assert.equal(service.isRefreshing,false);
 }finally{lifecycle.setNotification();}
});
test('retired provider with an unresolved reply cannot leave discovery spinning',async()=>{
 const service=new Service(),notices=[],events=[];let rejectOld,finishOther,calls=0;lifecycle.setNotification(errors=>notices.push(errors));
 try{service.onDidChangeIsRefreshing(()=>events.push(service.isRefreshing));const old={id:'old',refreshTests(){calls++;return new Promise((_,reject)=>rejectOld=reject);}},other={id:'other',refreshTests:()=>new Promise(resolve=>finishOther=resolve)};service.controllers.set(old.id,old);service.controllers.set(other.id,other);service.refresh();service.controllers.delete(old.id);service.onControllersChangedEmitter.fire({removed:[old.id]});await tick();assert.equal(service.isRefreshing,true);finishOther();await tick();assert.equal(service.isRefreshing,false);assert.deepEqual(events,[true,false]);assert.equal(notices.length,1);assert.match(notices[0][0].message,/provider changed/i);assert.equal(calls,1);
  rejectOld(Error('late original failure'));await tick();assert.equal(notices.length,1);assert.equal(calls,1);
 }finally{lifecycle.setNotification();}
});
test('a re-registered provider waits for its unconfirmed original discovery', async () => {
 const service = new Service(), notices = []; let finish, calls = 0, otherCalls = 0;
 lifecycle.setNotification(errors => notices.push(errors));
 try {
  const original = { id: 'python', refreshTests() { calls++; return calls === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(); } };
  service.controllers.set(original.id, original); service.refresh();
  service.controllers.delete(original.id); service.onControllersChangedEmitter.fire({ removed: [original.id] }); await tick();
  service.controllers.set(original.id, original); service.onControllersChangedEmitter.fire({ added: [original] });
  service.controllers.set('other', { id: 'other', refreshTests() { otherCalls++; return Promise.resolve(); } });
  service.refresh(); await tick();
  assert.equal(calls, 1); assert.equal(otherCalls, 1); assert.equal(notices.length, 2); assert.match(notices[1][0].message, /unconfirmed/i);
  finish(); await tick(); service.refresh(); await tick();
  assert.equal(calls, 2); assert.equal(otherCalls, 2); assert.equal(notices.length, 2);
 } finally { lifecycle.setNotification(); }
});
test('a new provider with the same ID can discover while the old provider is unconfirmed', async () => {
 const service = new Service(), notices = []; let finishOld, oldCalls = 0, newCalls = 0;
 lifecycle.setNotification(errors => notices.push(errors));
 try {
  const old = { id: 'python', refreshTests() { oldCalls++; return new Promise(resolve => { finishOld = resolve; }); } };
  const replacement = { id: 'python', refreshTests() { newCalls++; return Promise.resolve(); } };
  service.controllers.set(old.id, old); service.refresh(); service.controllers.delete(old.id);
  service.onControllersChangedEmitter.fire({ removed: [old.id] }); await tick();
  service.controllers.set(replacement.id, replacement); service.onControllersChangedEmitter.fire({ added: [replacement] });
  service.refresh(); await tick(); assert.equal(oldCalls, 1); assert.equal(newCalls, 1); assert.equal(notices.length, 1);
  finishOld(); await tick(); assert.equal(notices.length, 1);
 } finally { lifecycle.setNotification(); }
});
