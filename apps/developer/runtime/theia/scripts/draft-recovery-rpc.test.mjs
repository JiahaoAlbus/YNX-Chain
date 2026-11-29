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
