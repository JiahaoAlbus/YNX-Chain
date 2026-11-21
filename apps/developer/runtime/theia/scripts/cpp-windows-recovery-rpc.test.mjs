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
