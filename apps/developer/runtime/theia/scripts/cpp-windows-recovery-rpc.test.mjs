import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Duplex, PassThrough } from 'node:stream';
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
test('a stalled Windows task list fails closed, bounds outstanding reads, and later recovers',async()=>{
 const request=randomUUID(),releases=[];let calls=0;
 const vscode={commands:{executeCommand(_name,frame){assert.deepEqual(frame,{op:'list'});calls++;if(calls<=2)return new Promise(resolve=>releases.push(resolve));return Promise.resolve({op:'list',active:request,unreviewed:{}});}}};
 const channel=createWindowsRecoveryChannel(vscode,{listTimeoutMs:20});
 const attempt=channel.assertClear();const outcome=await Promise.race([attempt.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('stalled'),120))]);
 try{
  assert.notEqual(outcome,'stalled');assert.match(outcome?.message||'',/timed out/i);await assert.rejects(channel.list(),/timed out/i);await assert.rejects(channel.list(),/pending/i);assert.equal(calls,2);
  releases[0]({op:'list',active:null,unreviewed:{}});await new Promise(resolve=>setImmediate(resolve));await assert.rejects(channel.assertClear(),/previous C\/C\+\+ task/);assert.equal(calls,3);
 }finally{for(const release of releases)release({op:'list',active:null,unreviewed:{}});}
});
test('recovery RPC cannot dispatch or abandon a task and rejects malformed input',async()=>{
 let calls=0;const rpc=createRecoveryRpc({async call(){calls++;return{};}}),request=randomUUID();
 for(const frame of [{op:'start',request,command:'cmd.exe'},{op:'prepare',request},{op:'abandon-prepared',request},{op:'resize',request,cols:0,rows:20},{op:'input',request,data:'x',extra:true}])await assert.rejects(rpc.call(frame));
 const channel=createWindowsRecoveryChannel({commands:{executeCommand:(_,frame)=>rpc.call(frame)}});await assert.rejects(channel.prepare(request),/unavailable/);assert.equal(calls,0);
});
test('recovery admission and relay dispatch use the same serialized request',async()=>{
 const {createTaskRelayClient}=require('../../ynx-workbench/lib/cpp-windows-task-relay-channel.cjs'),request=randomUUID(),toHost=new PassThrough(),toClient=new PassThrough(),seen=[];
 const stream=Duplex.from({writable:toHost,readable:toClient});let buffer='',serializations=0;
 toHost.setEncoding('utf8');toHost.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);seen.push(frame);toClient.write(JSON.stringify(frame.op==='list'?{op:'list',active:null,unreviewed:{}}:{op:'control-accepted',request:frame.request})+'\n');}});
 const relay=createTaskRelayClient(stream),rpc=createRecoveryRpc(relay),frame={op:'list'};
 Object.defineProperty(frame,'toJSON',{value(){return ++serializations===1?{op:'list'}:{op:'cancel',request};}});
 try{assert.deepEqual(await rpc.call(frame),{op:'list',active:null,unreviewed:{}});assert.deepEqual(seen,[{op:'list'}]);assert.equal(serializations,1);}
 finally{relay.close();}
});
test('recovery RPC returns a definite unsent result only for unsent terminal controls',async()=>{
 const request=randomUUID(),channel={async call(frame){throw Object.assign(Error('not sent'),{sent:frame.op==='cancel'?true:false});}},rpc=createRecoveryRpc(channel);
 assert.deepEqual(await rpc.call({op:'input',request,data:'x'}),{op:'not-sent',request});
 assert.deepEqual(await rpc.call({op:'resize',request,cols:80,rows:24}),{op:'not-sent',request});
 await assert.rejects(rpc.call({op:'cancel',request}),error=>error.sent===true);
});
test('an unsent terminal control reports its admitted identity despite channel mutation',async()=>{
 const request=randomUUID(),other=randomUUID(),rpc=createRecoveryRpc({async call(frame){frame.request=other;throw Object.assign(Error('not sent'),{sent:false});}});
 assert.deepEqual(await rpc.call({op:'input',request,data:'keep'}),{op:'not-sent',request});
});
test('the original Theia transport preserves a definite unsent control result',async()=>{
 require('@theia/core/lib/common/message-rpc');
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder');
 const request=randomUUID(),api=createRecoveryRpc({async call(){throw Object.assign(Error('not sent'),{sent:false});}}),factory=new RpcProxyFactory(api);
 const wire=await factory.onRequest('call',{op:'input',request,data:'keep'});assert.deepEqual(defaultMsgPack.decode(defaultMsgPack.encode(wire)),{op:'not-sent',request});
});
test('shared relay, Theia RPC and recovery view preserve a cross-view unsent result',async()=>{
 require('@theia/core/lib/common/message-rpc');const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder');
 const {createTaskRelayClient}=require('../../ynx-workbench/lib/cpp-windows-task-relay-channel.cjs'),{createWindowsRecoveredTerminal}=require('../../../native/ynx-cpp/src/cpp-windows-terminal-recovery.cjs');
 const request=randomUUID(),toHost=new PassThrough(),toClient=new PassThrough(),stream=Duplex.from({writable:toHost,readable:toClient}),seen=[];let buffer='',held,inspectCount=0,text='';
 const snapshot=unknown=>({op:'snapshot',request,first:0,next:0,gap:false,ended:false,code:null,unknown,outputUnavailable:false,draining:false,output:[]});
 toHost.setEncoding('utf8');toHost.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);seen.push(frame);if(frame.op==='inspect'){inspectCount++;if(inspectCount===1)toClient.write(JSON.stringify(snapshot(false))+'\n');else held=()=>toClient.write(JSON.stringify(snapshot(true))+'\n');}else toClient.write(JSON.stringify({op:'control-accepted',request})+'\n');}});
 const relay=createTaskRelayClient(stream),factory=new RpcProxyFactory(createRecoveryRpc(relay)),round=value=>defaultMsgPack.decode(defaultMsgPack.encode(value));
 const emitter=()=>{const listeners=new Set();return{event:fn=>(listeners.add(fn),{dispose:()=>listeners.delete(fn)}),fire:value=>{for(const fn of listeners)fn(value);},dispose:()=>listeners.clear()};};
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},commands:{executeCommand:(_id,frame)=>factory.onRequest('call',frame).then(round)},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const channel=createWindowsRecoveryChannel(vscode),view=createWindowsRecoveredTerminal(vscode,channel,request,{intervalMs:10000});
 const wait=async condition=>{const deadline=Date.now()+3000;while(!condition()){if(Date.now()>deadline)throw Error('Recovery condition timed out.');await new Promise(resolve=>setTimeout(resolve,10));}};
 try {await wait(()=>inspectCount===1);await new Promise(resolve=>setImmediate(resolve));const other=channel.call({op:'inspect',request,cursor:0});await wait(()=>held);view.pty.handleInput('keep');held();assert.equal((await other).unknown,true);await wait(()=>text.includes('input was not sent'));
  assert.equal(seen.filter(frame=>frame.op==='input').length,0);assert.doesNotMatch(text,/outcome is unknown/i);
 } finally {view.pty.close();relay.close();}
});
test('recovery RPC forwards only exact original durable-control identities',async()=>{
 const request=randomUUID(),controlId=randomUUID(),receiptToken=randomUUID(),seen=[],rpc=createRecoveryRpc({async call(frame){seen.push(frame);return{op:frame.op==='control-observed'?'control-observed':'control-accepted',request,controlId};}});
 assert.equal((await rpc.call({op:'input',request,controlId,data:'once'})).controlId,controlId);assert.equal((await rpc.call({op:'control-observed',request,controlId,receiptToken})).controlId,controlId);
 await assert.rejects(rpc.call({op:'control-observed',request,controlId:'invalid'}));await assert.rejects(rpc.call({op:'control-observed',request,controlId,receiptToken:'invalid'}));await assert.rejects(rpc.call({op:'control-observed',request,controlId}));await assert.rejects(rpc.call({op:'input',request,controlId,data:'again',extra:true}));assert.deepEqual(seen.map(frame=>frame.op),['input','control-observed']);
});
