import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
require('@theia/core/lib/common/message-rpc');
const { RpcProxyFactory } = require('@theia/core/lib/common/messaging/proxy-factory');
const { defaultMsgPack } = require('@theia/core/lib/common/message-rpc/rpc-message-encoder');
const rpcModule = { exports: {} };
vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/draft-recovery-rpc.js', import.meta.url), 'utf8'), { module: rpcModule, require });
const { createDraftApi, isRetryableError, isConflictError } = rpcModule.exports;
const recoveryModule = { exports: {} }, recoveryRequire = name => name === './draft-recovery-rpc' ? rpcModule.exports : require(name);
vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/draft-recovery.js', import.meta.url), 'utf8'), { module: recoveryModule, require: recoveryRequire, setTimeout, clearTimeout });
const { DraftRecoveryContribution } = recoveryModule.exports;

test('Theia RPC preserves a confirmed busy listing without reclassifying unknown failures',async()=>{
 for(const [code,expected] of [['RECOVERY_BUSY',true],['PROJECT_WRITE_UNKNOWN',false]]){
  const failure=Object.assign(Error(code),{code}),factory=new RpcProxyFactory(createDraftApi({async list(){throw failure;}}));
  const wire=await factory.onRequest('list',{}).then(()=>{throw Error('expected rejection');},error=>error);
  const decoded=factory.deserializeError(Error('remote request'),defaultMsgPack.decode(defaultMsgPack.encode(wire)));
  assert.equal(isRetryableError(decoded),expected);assert.equal(decoded.message,code);
 }
});

test('Theia RPC retains the confirmed prewrite capacity result and permits later cleanup', async () => {
 const failure = Object.assign(Error('draft capacity reached'), { code: 'RECOVERY_LIMIT' });
 const factory = new RpcProxyFactory(createDraftApi({ async upsertSnapshot() { throw failure; } }));
 const wire = await factory.onRequest('upsertSnapshot', {}).then(() => { throw Error('expected rejection'); }, error => error);
 const decoded = factory.deserializeError(Error('remote request'), defaultMsgPack.decode(defaultMsgPack.encode(wire)));
 assert.equal(isRetryableError(decoded), true); assert.equal(decoded.message, failure.message);
 const recovery = new DraftRecoveryContribution({}, {}, { warn() {} }, {}), actions = [];
 recovery.enqueue('untitled:one', async () => { throw decoded; }); await recovery.serial;
 recovery.enqueue('untitled:one', async () => actions.push('remove')); await recovery.serial; await recovery.flush();
 assert.deepEqual(actions, ['remove']);
});

test('Theia RPC never labels an uncertain write as a confirmed capacity limit', async () => {
 const factory = new RpcProxyFactory(createDraftApi({ async upsertSnapshot() { throw Object.assign(Error('write unknown'), { code: 'PROJECT_WRITE_UNKNOWN' }); } }));
 const wire = await factory.onRequest('upsertSnapshot', {}).then(() => { throw Error('expected rejection'); }, error => error);
 const decoded = factory.deserializeError(Error('remote request'), defaultMsgPack.decode(defaultMsgPack.encode(wire)));
 assert.equal(isRetryableError(decoded), false);
});
test('Theia RPC carries a confirmed prewrite lock conflict and permits a later checkpoint',async()=>{
 const failure=Object.assign(Error('draft in use'),{code:'RECOVERY_BUSY'});
 const factory=new RpcProxyFactory(createDraftApi({async upsertSnapshot(){throw failure;}}));
 const wire=await factory.onRequest('upsertSnapshot',{}).then(()=>{throw Error('expected rejection');},error=>error);
 const decoded=factory.deserializeError(Error('remote request'),defaultMsgPack.decode(defaultMsgPack.encode(wire)));
 assert.equal(isRetryableError(decoded),true);
 const recovery=new DraftRecoveryContribution({}, {}, {warn(){}},{}),actions=[];
 recovery.enqueue('untitled:one',async()=>{throw decoded;});await recovery.serial;
 await assert.rejects(recovery.flush(),error=>error===decoded);
 recovery.enqueue('untitled:one',async()=>actions.push('saved'));await recovery.serial;await recovery.flush();assert.deepEqual(actions,['saved']);
});
test('Theia RPC distinguishes a confirmed draft conflict from an unknown write',async()=>{
 for(const [code,expected] of [['RECOVERY_STALE',true],['PROJECT_WRITE_UNKNOWN',false]]){
  const failure=Object.assign(Error(code),{code}),factory=new RpcProxyFactory(createDraftApi({async upsertSnapshot(){throw failure;}}));
  const wire=await factory.onRequest('upsertSnapshot',{}).then(()=>{throw Error('expected rejection');},error=>error);
  const decoded=factory.deserializeError(Error('remote request'),defaultMsgPack.decode(defaultMsgPack.encode(wire)));
  assert.equal(isConflictError(decoded),expected);assert.equal(isRetryableError(decoded),false);
 }
});
test('Theia RPC preserves a confirmed stale snapshot removal without calling it an unknown write',async()=>{
 for(const method of ['removeSnapshot']) {
  const failure=Object.assign(Error('Original draft changed before removal'),{code:'RECOVERY_STALE'});
  const factory=new RpcProxyFactory(createDraftApi({async remove(){throw failure;}}));
  const wire=await factory.onRequest(method,{}).then(()=>{throw Error('expected rejection');},error=>error);
  const decoded=factory.deserializeError(Error('remote request'),defaultMsgPack.decode(defaultMsgPack.encode(wire)));
  assert.equal(isConflictError(decoded),true);assert.equal(isRetryableError(decoded),false);
 }
});
test('Theia RPC distinguishes a prewrite relocation conflict from an unknown relocation',async()=>{
 for(const [code,conflict] of [['RECOVERY_STALE',true],['PROJECT_WRITE_UNKNOWN',false]]){
  let calls=0;const failure=Object.assign(Error('original relocation '+code),{code});
  const factory=new RpcProxyFactory(createDraftApi({async relocate(){calls++;throw failure;}}));
  const wire=await factory.onRequest('relocate',{}).then(()=>{throw Error('expected rejection');},error=>error);
  const decoded=factory.deserializeError(Error('remote request'),defaultMsgPack.decode(defaultMsgPack.encode(wire)));
  assert.equal(calls,1);assert.equal(isConflictError(decoded),conflict);assert.equal(isRetryableError(decoded),false);assert.equal(decoded.message,failure.message);
 }
});
test('a stale removal allows a later edit to reach conflict handling without retrying deletion',async()=>{
 const uri='file:///project/original.cpp',actions=[],stale=()=>Object.assign(Error('Original draft changed'),{code:'RECOVERY_STALE'});
 const factory=new RpcProxyFactory(createDraftApi({async remove(){actions.push('remove');throw stale();},async upsertSnapshot(){actions.push('checkpoint');throw stale();}}));
 const call=method=>(...args)=>Promise.resolve(factory.onRequest(method,...args)).catch(error=>{throw factory.deserializeError(Error('remote request'),defaultMsgPack.decode(defaultMsgPack.encode(error)));});
 const document={dirty:false,version:1,text:'old',getText(){return this.text;}},record={document,baseline:Promise.resolve({hash:null})};
 const recovery=new DraftRecoveryContribution({all:[]},{removeSnapshot:call('removeSnapshot'),upsertSnapshot:call('upsertSnapshot')},{warn(){}},{});
 recovery.tracked.set(uri,record);recovery.snapshots.set(uri,{entry:{uri,text:'old',baseHash:null},generation:1});
 recovery.removeClean(uri);await recovery.serial;
 assert.equal(isConflictError(recovery.errors.get(uri)),true);assert.equal(recovery.prewriteErrors.has(uri),true);assert.equal(recovery.cleanRemovals.has(uri),false);
 document.dirty=true;document.version++;document.text='later unsaved edit';recovery.checkpoint(uri,record);await recovery.serial;
 assert.deepEqual(actions,['remove','checkpoint']);assert.equal(isConflictError(recovery.errors.get(uri)),true);assert.equal(recovery.prewriteErrors.has(uri),true);
 assert.equal(recovery.snapshots.get(uri).entry.text,'old');
});
for(const kind of ['stale','unknown'])test(`${kind==='stale'?'a':'an'} ${kind} separate-draft retirement retains the original and ${kind==='stale'?'allows conflict handling':'blocks further writes'}`,async()=>{
 const uri='untitled:existing-recovery',actions=[],failure=kind==='stale'?Object.assign(Error('snapshot changed'),{code:'RECOVERY_STALE'}):Error('removal receipt lost');
 const factory=new RpcProxyFactory(createDraftApi({async remove(){actions.push('remove');throw failure;},async upsertSnapshot(){actions.push('checkpoint');throw Object.assign(Error('snapshot changed'),{code:'RECOVERY_STALE'});}}));
 const call=method=>(...args)=>Promise.resolve(factory.onRequest(method,...args)).catch(error=>{throw factory.deserializeError(Error('remote request'),defaultMsgPack.decode(defaultMsgPack.encode(error)));});
 const document={dirty:false,version:1,text:'old',getText(){return this.text;}},widget={isDisposed:false,editor:{document}},monitor={uri,document,live:true,widgets:new Set([widget]),confirmed:{version:1,text:'old'}};
 const recovery=new DraftRecoveryContribution({all:[]},{removeSnapshot:call('removeSnapshot'),upsertSnapshot:call('upsertSnapshot')},{warn(){}},{});
 recovery.snapshots.set(uri,{entry:{uri,text:'old',baseHash:null},generation:1});recovery.retireSeparate(monitor);await recovery.serial;
 assert.equal(recovery.prewriteErrors.has(uri),kind==='stale');assert.equal(recovery.snapshots.get(uri).entry.text,'old');
 recovery.retireSeparate(monitor);await recovery.serial;assert.deepEqual(actions,['remove']);
 document.dirty=true;document.version++;document.text='new unsaved edit';recovery.checkpointSeparate(monitor);await recovery.serial;
 assert.deepEqual(actions,kind==='stale'?['remove','checkpoint']:['remove']);assert.equal(recovery.snapshots.get(uri).entry.text,'old');
 assert.equal(recovery.prewriteErrors.has(uri),kind==='stale');
});
for(const kind of ['stale','unknown'])test(`${kind==='stale'?'a':'an'} ${kind} adopted-draft retirement preserves its snapshot and original error boundary`,async()=>{
 const original='file:///project/a.cpp',copy='untitled:existing-copy',failure=kind==='stale'?Object.assign(Error('snapshot changed'),{code:'RECOVERY_STALE'}):Error('removal receipt lost');let removals=0;
 const factory=new RpcProxyFactory(createDraftApi({async remove(){removals++;throw failure;}}));
 const service={removeSnapshot:(...args)=>Promise.resolve(factory.onRequest('removeSnapshot',...args)).catch(error=>{throw factory.deserializeError(Error('remote request'),defaultMsgPack.decode(defaultMsgPack.encode(error)));})};
 const document={dirty:true,version:1,getText:()=> 'original'},monitor={uri:copy,confirmed:{text:'original'}},record={document,adopted:monitor};
 const recovery=new DraftRecoveryContribution({all:[]},service,{warn(){}},{});recovery.tracked.set(original,record);
 recovery.snapshots.set(original,{entry:{uri:original,text:'original',baseHash:null},generation:1});recovery.snapshots.set(copy,{entry:{uri:copy,text:'original',baseHash:null},generation:1});
 recovery.retireAdopted(original,record,1,'original');await recovery.serial;
 assert.equal(removals,1);assert.equal(recovery.prewriteErrors.has(copy),kind==='stale');assert.equal(recovery.snapshots.get(copy).entry.text,'original');assert.equal(record.adopted,monitor);
 recovery.retireAdopted(original,record,1,'original');await recovery.serial;assert.equal(removals,1);
});
