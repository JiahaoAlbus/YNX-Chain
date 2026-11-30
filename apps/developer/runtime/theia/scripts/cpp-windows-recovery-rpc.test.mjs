import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {createRecoveryRpc}=require('../../ynx-workbench/lib/cpp-windows-recovery-rpc.cjs');
const {createWindowsRecoveryChannel}=require('../../../native/ynx-cpp/src/cpp-windows-recovery-command.cjs');
test('extension recovery commands reach the original inherited task relay',async()=>{
 const request=randomUUID(),calls=[];const relay={async call(frame){calls.push(frame);if(frame.op==='list')return{op:'list',active:request,unreviewed:{}};if(frame.op==='inspect')return{op:'snapshot',request};return{op:'control-accepted',request};}};
 const rpc=createRecoveryRpc(relay),vscode={commands:{executeCommand:(name,frame)=>{assert.equal(name,'ynx.internal.cppTaskRecovery');return rpc.call(frame);}}};
 const channel=createWindowsRecoveryChannel(vscode);assert.equal((await channel.list()).active,request);
 assert.equal((await channel.call({op:'inspect',request,cursor:0})).request,request);
 assert.equal((await channel.call({op:'input',request,data:'go\n'})).request,request);
 await assert.rejects(channel.assertClear(),/previous C\/C\+\+ task/);
 assert.deepEqual(calls.map(value=>value.op),['list','inspect','input','list']);
});
test('recovery RPC cannot dispatch or abandon a task and rejects malformed input',async()=>{
 let calls=0;const rpc=createRecoveryRpc({async call(){calls++;return{};}}),request=randomUUID();
 for(const frame of [{op:'start',request,command:'cmd.exe'},{op:'prepare',request},{op:'abandon-prepared',request},{op:'resize',request,cols:0,rows:20},{op:'input',request,data:'x',extra:true}])await assert.rejects(rpc.call(frame));
 const channel=createWindowsRecoveryChannel({commands:{executeCommand:(_,frame)=>rpc.call(frame)}});await assert.rejects(channel.prepare(request),/unavailable/);assert.equal(calls,0);
});
test('recovery RPC returns a definite unsent result only for unsent terminal controls',async()=>{
 const request=randomUUID(),channel={async call(frame){throw Object.assign(Error('not sent'),{sent:frame.op==='cancel'?true:false});}},rpc=createRecoveryRpc(channel);
 assert.deepEqual(await rpc.call({op:'input',request,data:'x'}),{op:'not-sent',request});
 assert.deepEqual(await rpc.call({op:'resize',request,cols:80,rows:24}),{op:'not-sent',request});
 await assert.rejects(rpc.call({op:'cancel',request}),error=>error.sent===true);
});
test('the original Theia transport preserves a definite unsent control result',async()=>{
 require('@theia/core/lib/common/message-rpc');
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder');
 const request=randomUUID(),api=createRecoveryRpc({async call(){throw Object.assign(Error('not sent'),{sent:false});}}),factory=new RpcProxyFactory(api);
 const wire=await factory.onRequest('call',{op:'input',request,data:'keep'});assert.deepEqual(defaultMsgPack.decode(defaultMsgPack.encode(wire)),{op:'not-sent',request});
});
