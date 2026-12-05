import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url),{createWindowsRecoveredTerminal}=require('../../../native/ynx-cpp/src/cpp-windows-terminal-recovery.cjs');
test('Windows recovery shows the original first failure without terminal control bytes',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:true,outputUnavailable:true,firstFailure:'original\u001b[31m failure\nretained'};}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});try{await waitFor(()=>viewUi.text().includes('failure'));assert.match(viewUi.text(),/original.*failure.*retained/);assert.equal(viewUi.text().includes('\u001b'),false);assert.equal(calls.some(frame=>frame.op==='input'||frame.op==='ack'),false);}finally{view.pty.close();}
});
test('a confirmed first failure is shown once across repeated Windows recovery polls',async()=>{
 const request=randomUUID();let inspections=0;const channel={async call(){inspections++;return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false,firstFailure:'original failure'};}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});try{await waitFor(()=>inspections>=3);assert.equal(viewUi.text().split('original failure').length-1,1);}finally{view.pty.close();}
});
test('a changed Windows first failure does not advance the original output cursor',async()=>{
 const request=randomUUID(),calls=[];let polls=0;const channel={async call(frame){calls.push(frame);if(frame.op!=='inspect')return{op:'control-accepted',request};polls++;const data=polls===1?'QQ==':'Qg==';return{op:'snapshot',request,first:0,next:polls,output:[{offset:polls-1,data}],ended:false,unknown:false,outputUnavailable:false,firstFailure:polls===1?'first':'changed'};}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});try{await waitFor(()=>polls>=3);assert.deepEqual(calls.filter(frame=>frame.op==='inspect').slice(0,3).map(frame=>frame.cursor),[0,1,1]);assert.doesNotMatch(viewUi.text(),/changed/);assert.match(viewUi.text(),/recovery is unavailable/i);}finally{view.pty.close();}
});
test('closing a recovered Windows terminal twice notifies its owner once',async()=>{
 const request=randomUUID();let closes=0;const channel={async call(){return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:true,outputUnavailable:true};}};
 const view=createWindowsRecoveredTerminal(ui().vscode,channel,request,{onClose:()=>closes++});view.pty.close();view.pty.close();assert.equal(closes,1);
});
test('reopening the same recovered terminal keeps one output cursor and permits input',async()=>{
 const request=randomUUID(),calls=[],bytes=Buffer.from('READY');let release;const gate=new Promise(resolve=>release=resolve);
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect'){await gate;return{op:'snapshot',request,first:0,next:bytes.length,output:frame.cursor?[]:[{offset:0,data:bytes.toString('base64')}],ended:false,unknown:false,outputUnavailable:false};}return{op:'control-accepted',request};}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try{await waitFor(()=>calls.some(frame=>frame.op==='inspect'));view.pty.open({columns:100,rows:30});release();await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(calls.filter(frame=>frame.op==='inspect').length,1);assert.equal(viewUi.text().split('READY').length-1,1);assert.doesNotMatch(viewUi.text(),/recovery is unavailable/i);
  view.pty.handleInput('hello');await waitFor(()=>calls.some(frame=>frame.op==='input'));assert.equal(calls.find(frame=>frame.op==='input').data,'hello');
 }finally{release();view.pty.close();}
});
test('Windows recovered terminal stops later input after overflow',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};return{op:'control-accepted',request};}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('x'.repeat(1024*1024+1));view.pty.handleInput('later');await new Promise(resolve=>setTimeout(resolve,30));assert.equal(calls.filter(frame=>frame.op==='input').length,0);assert.match(viewUi.text(),/input was not sent/i);}
 finally{view.pty.close();}
});
test('Windows input overflow observes the dispatched chunk but stops the rest',async()=>{
 const request=randomUUID(),calls=[];let release;const gate=new Promise(resolve=>release=resolve);
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='input')await gate;return{op:'control-accepted',request};}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('a'.repeat(8192));await waitFor(()=>calls.some(frame=>frame.op==='input'));
  view.pty.handleInput('x'.repeat(1024*1024));view.pty.handleInput('later');release();await new Promise(resolve=>setTimeout(resolve,40));
  assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['a'.repeat(4096)]);assert.match(viewUi.text(),/input was not sent/i);assert.doesNotMatch(viewUi.text(),/outcome is unknown/i);
 } finally{release();view.pty.close();}
});
test('a proven unsent Windows control does not become an unknown write or replay',async()=>{
 const request=randomUUID(),calls=[];let first=true;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='input'&&first){first=false;return{op:'not-sent',request};}return{op:'control-accepted',request};}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});let reopened;
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('first');await waitFor(()=>viewUi.text().includes('input was not sent'));view.pty.handleInput('later');await new Promise(resolve=>setTimeout(resolve,30));
  assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['first']);assert.doesNotMatch(viewUi.text(),/outcome is unknown/i);
  view.pty.close();const nextUi=ui();reopened=createWindowsRecoveredTerminal(nextUi.vscode,channel,request,{intervalMs:10000});await waitFor(()=>calls.filter(frame=>frame.op==='inspect').length===2);await new Promise(resolve=>setImmediate(resolve));reopened.pty.handleInput('new');await waitFor(()=>calls.filter(frame=>frame.op==='input').length===2);assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['first','new']);
 } finally {view.pty.close();reopened?.pty.close();}
});
test('a proven unsent resize retries only the latest observed dimensions',async()=>{
 const request=randomUUID(),calls=[];let release;const gate=new Promise(resolve=>release=resolve);
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='resize'&&frame.cols===100){await gate;return{op:'not-sent',request};}return{op:'control-accepted',request};}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:25});
 try {await waitFor(()=>calls.some(frame=>frame.op==='resize'&&frame.cols===80));view.pty.setDimensions({columns:100,rows:30});await waitFor(()=>calls.some(frame=>frame.op==='resize'&&frame.cols===100));view.pty.setDimensions({columns:120,rows:40});release();await waitFor(()=>calls.some(frame=>frame.op==='resize'&&frame.cols===120));
  assert.deepEqual(calls.filter(frame=>frame.op==='resize').map(frame=>[frame.cols,frame.rows]),[[80,24],[100,30],[120,40]]);assert.doesNotMatch(viewUi.text(),/outcome is unknown/i);
 } finally {release();view.pty.close();}
});
test('a not-sent result for another task remains an unknown input outcome',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='input')return{op:'not-sent',request:randomUUID()};return{op:'control-accepted',request};}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('first');await waitFor(()=>viewUi.text().includes('outcome is unknown'));view.pty.handleInput('later');await new Promise(resolve=>setTimeout(resolve,20));assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['first']);}
 finally {view.pty.close();}
});
test('input during the first Windows recovery inspection waits for the same ready task',async()=>{
 const request=randomUUID(),calls=[];let release;const gate=new Promise(resolve=>release=resolve);
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect'){await gate;return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};}return{op:'control-accepted',request};}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));view.pty.handleInput('early');assert.equal(calls.some(frame=>frame.op==='input'),false);release();await waitFor(()=>calls.some(frame=>frame.op==='input'));assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['early']);assert.doesNotMatch(viewUi.text(),/input was not sent/i);}
 finally {release();view.pty.close();}
});
for(const kind of ['unknown','ended','failure']) test(`initial ${kind} inspection never replays queued Windows input`,async()=>{
 const request=randomUUID(),calls=[];let release,polls=0;const gate=new Promise(resolve=>release=resolve);
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect'){if(++polls===1){await gate;if(kind==='failure')throw Error('unavailable');return{op:'snapshot',request,first:0,next:0,output:[],ended:kind==='ended',code:kind==='ended'?0:null,unknown:kind==='unknown',outputUnavailable:false};}return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};}return{op:'control-accepted',request};}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:20});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));view.pty.handleInput('early');release();await waitFor(()=>viewUi.text().includes('input was not sent'));if(kind!=='ended')await waitFor(()=>polls>=2);view.pty.handleInput('later');await new Promise(resolve=>setTimeout(resolve,30));assert.equal(calls.some(frame=>frame.op==='input'),false);}
 finally {release();view.pty.close();}
});
test('an empty input event while unknown does not block later confirmed input',async()=>{
 const request=randomUUID(),calls=[];let ready=false;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:!ready,outputUnavailable:false};return{op:'control-accepted',request};}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:20});
 try {await waitFor(()=>viewUi.text().includes('outcome remains unknown'));view.pty.handleInput('');ready=true;await waitFor(()=>calls.filter(frame=>frame.op==='inspect').length>=2);await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('new');await waitFor(()=>calls.some(frame=>frame.op==='input'));assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['new']);}
 finally {view.pty.close();}
});
test('Windows recovery does not send a partial Unicode character after task status changes',async()=>{
 const request=randomUUID(),calls=[];let known=true;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:!known,outputUnavailable:false};return{op:'control-accepted',request};}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:20});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('\uD83D');known=false;await waitFor(()=>viewUi.text().includes('outcome remains unknown'));known=true;await waitFor(()=>calls.filter(frame=>frame.op==='inspect').length>=3);await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('\uDE00\n');await new Promise(resolve=>setTimeout(resolve,30));assert.equal(calls.some(frame=>frame.op==='input'),false);assert.match(viewUi.text(),/input was not sent/i);}
 finally {view.pty.close();}
});
function emitter(){const listeners=new Set();return{event:fn=>(listeners.add(fn),{dispose:()=>listeners.delete(fn)}),fire:value=>{for(const fn of listeners)fn(value);},dispose:()=>listeners.clear()};}
async function waitFor(check){const until=Date.now()+3000;for(;;){if(check())return;if(Date.now()>until)throw Error('Original terminal did not update');await new Promise(resolve=>setTimeout(resolve,10));}}
function ui(){let text='';const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open({columns:80,rows:24});}};}}};return{vscode,text:()=>text};}
test('a stalled read-only recovery query can retry without applying its stale late reply',async()=>{
 const request=randomUUID(),calls=[];let release;const snapshot=text=>({op:'snapshot',request,first:0,next:Buffer.byteLength(text),output:[{offset:0,data:Buffer.from(text).toString('base64')}],ended:true,code:0,unknown:false,outputUnavailable:false});
 const channel={call(frame){calls.push(frame);if(frame.op==='inspect'&&calls.filter(row=>row.op==='inspect').length===1)return new Promise(resolve=>release=resolve);if(frame.op==='inspect')return Promise.resolve(snapshot('fresh'));throw Error('unexpected');}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10,inspectTimeoutMs:20});
 try{
  const outcome=await Promise.race([waitFor(()=>view.ended).then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),200))]);assert.equal(outcome,true);
  assert.match(viewUi.text(),/fresh/);release(snapshot('stale'));await new Promise(resolve=>setImmediate(resolve));assert.doesNotMatch(viewUi.text(),/stale/);assert.equal(calls.filter(row=>row.op==='inspect').length,2);
 }finally{release?.(snapshot('stale'));view.pty.close();}
});
test('recovery limits stalled read-only queries and resumes once one original call settles',async()=>{
 const request=randomUUID(),calls=[],releases=[];const snapshot=text=>({op:'snapshot',request,first:0,next:Buffer.byteLength(text),output:[{offset:0,data:Buffer.from(text).toString('base64')}],ended:true,code:0,unknown:false,outputUnavailable:false});
 const channel={call(frame){calls.push(frame);if(frame.op==='inspect'&&calls.length<=2)return new Promise(resolve=>releases.push(resolve));if(frame.op==='inspect')return Promise.resolve(snapshot('current'));throw Error('unexpected');}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10,inspectTimeoutMs:20});
 try{
  await waitFor(()=>releases.length===2);await new Promise(resolve=>setTimeout(resolve,100));assert.equal(calls.length,2);assert.match(viewUi.text(),/recovery is unavailable/i);
  releases[0](snapshot('obsolete'));await waitFor(()=>view.ended);assert.equal(calls.length,3);assert.match(viewUi.text(),/current/);releases[1](snapshot('obsolete'));await new Promise(resolve=>setImmediate(resolve));assert.doesNotMatch(viewUi.text(),/obsolete/);
 }finally{for(const release of releases)release(snapshot('obsolete'));view.pty.close();}
});
test('recovered Windows view bounds oversized resize and ignores zero dimensions',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};return{op:'control-accepted',request};}},view=createWindowsRecoveredTerminal(ui().vscode,channel,request,{intervalMs:10000});
 try{await waitFor(()=>calls.some(frame=>frame.op==='resize'));view.pty.setDimensions({columns:0,rows:24});view.pty.setDimensions({columns:1200,rows:1500});await new Promise(resolve=>setTimeout(resolve,80));assert.deepEqual(calls.filter(frame=>frame.op==='resize').map(({cols,rows})=>[cols,rows]),[[80,24],[1000,1000]]);}
 finally{view.pty.close();}
});
test('the last valid oversized Windows size is retained while the original task is inspected',async()=>{
 const request=randomUUID(),calls=[];let release;const gate=new Promise(resolve=>release=resolve),channel={async call(frame){calls.push(frame);if(frame.op==='inspect'){await gate;return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};}return{op:'control-accepted',request};}},view=createWindowsRecoveredTerminal(ui().vscode,channel,request,{intervalMs:10000});
 try{view.pty.setDimensions({columns:1200,rows:1500});view.pty.setDimensions({columns:0,rows:0});release();await waitFor(()=>calls.some(frame=>frame.op==='resize'));assert.deepEqual(calls.filter(frame=>frame.op==='resize').map(({cols,rows})=>[cols,rows]),[[1000,1000]]);}
 finally{release();view.pty.close();}
});
test('recovered Windows terminal continues the original task and acknowledges only after exit',async()=>{
 const request=randomUUID(),first=Buffer.from('READY\n'),last=Buffer.from('DONE\n'),calls=[];let running=true;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect'){if(running)return{op:'snapshot',request,first:0,next:first.length,output:frame.cursor?[]:[{offset:0,data:first.toString('base64')}],ended:false,unknown:false,outputUnavailable:false};return{op:'snapshot',request,first:0,next:first.length+last.length,output:[{offset:first.length,data:last.toString('base64')}],ended:true,code:0,unknown:false,outputUnavailable:false};}if(frame.op==='input'){running=false;return{op:'control-accepted',request};}if(frame.op==='resize')return{op:'control-accepted',request};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});await waitFor(()=>viewUi.text().includes('READY'));assert.equal(await view.acknowledge(),false);view.pty.handleInput('go\n');await waitFor(()=>view.ended);assert.match(viewUi.text(),/DONE/);assert.equal(await view.acknowledge(),true);assert.equal(calls.filter(frame=>frame.op==='input').length,1);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);view.pty.close();
});
test('cold unknown status never sends input or fabricates an acknowledgement',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:true,outputUnavailable:true};}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});await waitFor(()=>viewUi.text().includes('unknown'));view.pty.handleInput('danger\n');assert.equal(await view.acknowledge(),false);assert.equal(calls.some(frame=>frame.op==='input'||frame.op==='ack'),false);view.pty.close();
});
test('an ended but unknown original task keeps checking and never offers an unproven acknowledgement',async()=>{
 const request=randomUUID(),calls=[];let confirmed=false;
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:true,code:0,unknown:!confirmed,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected control');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});
 try{await waitFor(()=>viewUi.text().includes('outcome remains unknown'));assert.equal(view.ended,false);assert.doesNotMatch(viewUi.text(),/ended with code/);assert.equal(await view.acknowledge(),false);
 confirmed=true;await waitFor(()=>view.ended);assert.match(viewUi.text(),/ended with code 0/);assert.equal(await view.acknowledge(),true);assert.ok(calls.filter(frame=>frame.op==='inspect').length>=2);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);}
 finally{view.pty.close();}
});
test('unknown completion does not truncate a character split across retained output',async()=>{
 const request=randomUUID(),bytes=Buffer.from('😀');let confirmed=false;const calls=[];
 const channel={async call(frame){calls.push(frame);if(frame.op!=='inspect')throw Error('unexpected control');return{op:'snapshot',request,first:0,next:confirmed?4:2,output:confirmed?[{offset:2,data:bytes.subarray(2).toString('base64')}]:[{offset:0,data:bytes.subarray(0,2).toString('base64')}],ended:true,code:0,unknown:!confirmed,outputUnavailable:false};}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});
 try{await waitFor(()=>viewUi.text().includes('outcome remains unknown'));assert.equal(view.ended,false);confirmed=true;await waitFor(()=>view.ended);assert.match(viewUi.text(),/😀/);assert.doesNotMatch(viewUi.text(),/�/);assert.deepEqual(calls.filter(frame=>frame.op==='inspect').map(frame=>frame.cursor),[0,2]);}
 finally{view.pty.close();}
});
test('a draining original task rejects input until its tail and confirmed exit arrive',async()=>{
 const request=randomUUID(),calls=[];let drained=false;
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:drained?4:0,output:drained?[{offset:0,data:Buffer.from('TAIL').toString('base64')}]:[],ended:drained,code:7,unknown:false,outputUnavailable:false,draining:!drained};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('control must not be sent');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});
 try{await waitFor(()=>calls.some(frame=>frame.op==='inspect'));view.pty.handleInput('do not send');assert.equal(await view.acknowledge(),false);drained=true;await waitFor(()=>view.ended);assert.match(viewUi.text(),/TAIL/);assert.equal(await view.acknowledge(),true);assert.equal(calls.filter(frame=>frame.op==='input'||frame.op==='resize').length,0);}
 finally{view.pty.close();}
});
test('a bounded cold transcript displays retained output and warns that some output is unavailable',async()=>{
 const request=randomUUID(),calls=[],data=Buffer.from('retained');const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:data.length,output:[{offset:0,data:data.toString('base64')}],ended:true,code:7,unknown:false,outputUnavailable:true,draining:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected control');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});
 try{await waitFor(()=>view.ended);assert.match(viewUi.text(),/retained/);assert.match(viewUi.text(),/Some original task output is unavailable/);assert.equal(await view.acknowledge(),true);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);}
 finally{view.pty.close();}
});
test('the recovery terminal accepts a full-size original output snapshot',async()=>{
 const request=randomUUID(),bytes=Buffer.alloc(1024*1024,0x61),calls=[],viewUi=ui();
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:bytes.length,output:[{offset:0,data:bytes.toString('base64')}],ended:true,code:0,unknown:false,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 const view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});
 try{await waitFor(()=>view.ended);assert.ok(viewUi.text().startsWith('a'.repeat(bytes.length)));assert.equal(await view.acknowledge(),true);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);}finally{view.pty.close();}
});
test('the recovery terminal rejects noncanonical output without advancing its cursor',async()=>{
 const request=randomUUID(),calls=[],viewUi=ui();let polls=0;
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect'){polls++;return{op:'snapshot',request,first:0,next:1,output:[{offset:0,data:polls===1?'YR==':'YQ=='}],ended:true,code:0,unknown:false,outputUnavailable:false};}if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 const view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});
 try{await waitFor(()=>view.ended);assert.deepEqual(calls.filter(frame=>frame.op==='inspect').map(frame=>frame.cursor),[0,0]);assert.match(viewUi.text(),/recovery is unavailable/);assert.equal(await view.acknowledge(),true);}finally{view.pty.close();}
});
test('an incomplete snapshot cannot advance the original output cursor or display partial output',async()=>{
 const request=randomUUID(),calls=[],bytes=Buffer.from('ORIGINAL OUTPUT'),uiState=ui();let polls=0;
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect'){polls++;return{op:'snapshot',request,first:0,next:polls===1?bytes.length+1:bytes.length,output:[{offset:0,data:bytes.toString('base64')}],ended:polls>1,...(polls>1?{code:0}:{}),unknown:false,outputUnavailable:false};}return{op:'control-accepted',request};}};
 const view=createWindowsRecoveredTerminal(uiState.vscode,channel,request,{intervalMs:10});
 try{await waitFor(()=>polls>=2);await waitFor(()=>view.ended);assert.deepEqual(calls.filter(frame=>frame.op==='inspect').map(frame=>frame.cursor),[0,0]);assert.equal(uiState.text().split('ORIGINAL OUTPUT').length-1,1);}
 finally{view.pty.close();}
});
test('closing a recovered terminal does not send input still waiting in its queue',async()=>{
 const request=randomUUID(),calls=[];let release;const hold=new Promise(resolve=>release=resolve),channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='resize')return{op:'control-accepted',request};if(frame.op==='input'){await hold;return{op:'control-accepted',request};}throw Error('unexpected');}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('first');await waitFor(()=>calls.some(frame=>frame.op==='input'));view.pty.handleInput('second');view.pty.close();release();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['first']);
});
test('unknown input outcome prevents queued and later input from being sent',async()=>{
 const request=randomUUID(),calls=[],failure=Error('original input reply lost');let rejectInput;
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='resize')return{op:'control-accepted',request};if(frame.op==='input')return new Promise((_,reject)=>{rejectInput=reject;});throw Error('unexpected');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});
 try {
  await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));
  view.pty.handleInput('first');await waitFor(()=>typeof rejectInput==='function');view.pty.handleInput('second');rejectInput(failure);
  await waitFor(()=>viewUi.text().includes('outcome is unknown'));await new Promise(resolve=>setTimeout(resolve,40));view.pty.handleInput('third');await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['first']);
 } finally {view.pty.close();}
});
test('lost acknowledgement is never resent or concurrently duplicated',async()=>{
 const request=randomUUID(),calls=[];let rejectAck;
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:true,unknown:false,outputUnavailable:false,code:0};if(frame.op==='ack')return new Promise((_,reject)=>{rejectAck=reject;});throw Error('unexpected');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});
 try {
  await waitFor(()=>view.ended);assert.equal(view.canAcknowledge,true);const first=view.acknowledge();await waitFor(()=>typeof rejectAck==='function');assert.equal(view.canAcknowledge,false);const second=view.acknowledge();rejectAck(Error('original acknowledgement lost'));
  assert.equal(await first,false);const outcome=await Promise.race([second,new Promise(resolve=>setTimeout(()=>resolve('pending'),100))]);assert.equal(outcome,false);assert.equal(view.canAcknowledge,false);assert.equal(await view.acknowledge(),false);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);
 } finally {view.pty.close();}
});
test('a stalled Windows acknowledgement stays unknown without replay and accepts its late original receipt',async()=>{
 const request=randomUUID(),calls=[];let release;
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:true,unknown:false,outputUnavailable:false,code:0};if(frame.op==='ack')return new Promise(resolve=>release=resolve);throw Error('unexpected');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10,ackTimeoutMs:20});
 try{
  await waitFor(()=>view.ended);const first=view.acknowledge();await waitFor(()=>typeof release==='function');
  assert.equal(await Promise.race([first,new Promise(resolve=>setTimeout(()=>resolve('stalled'),100))]),false);assert.match(viewUi.text(),/acknowledgement is unknown/i);assert.doesNotMatch(viewUi.text(),/record was retained/i);assert.equal(await view.acknowledge(),false);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);
  release({op:'acknowledged',request});await waitFor(()=>viewUi.text().includes('terminal acknowledged'));assert.equal(await view.acknowledge(),false);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);
 }finally{view.pty.close();}
});
test('a Unicode character split across input events is sent intact',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};return{op:'control-accepted',request};}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try {
  await waitFor(()=>calls.some(frame=>frame.op==='resize'));view.pty.handleInput('\uD83D');view.pty.handleInput('\uDE00\n');await waitFor(()=>calls.some(frame=>frame.op==='input'));
  assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['😀\n']);
 } finally {view.pty.close();}
});
test('a paste that exceeds available input slots is rejected before any partial command is sent',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='resize'||frame.op==='input')return{op:'control-accepted',request};throw Error('unexpected');}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('x'.repeat(1024*1024+1));await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.filter(frame=>frame.op==='input').length,0);assert.match(viewUi.text(),/input was not sent/i);}
 finally {view.pty.close();}
});
test('a large paste is delivered once in order and before subsequent input',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='resize'||frame.op==='input')return{op:'control-accepted',request};throw Error('unexpected');}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));const text='x'.repeat(4096*33)+'😀';view.pty.handleInput(text);view.pty.handleInput('next\n');await waitFor(()=>calls.filter(frame=>frame.op==='input').map(frame=>frame.data).join('')===text+'next\n');assert.ok(calls.filter(frame=>frame.op==='input').every(frame=>frame.data.length<=4096));}
 finally {view.pty.close();}
});
test('a lost large-paste receipt never sends its later chunks or subsequent input',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='resize')return{op:'control-accepted',request};if(frame.op==='input'){if(calls.filter(call=>call.op==='input').length===2)throw Error('receipt lost');return{op:'control-accepted',request};}throw Error('unexpected');}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('x'.repeat(4096*33));view.pty.handleInput('next');await waitFor(()=>viewUi.text().includes('outcome is unknown'));assert.equal(calls.filter(frame=>frame.op==='input').length,2);}
 finally {view.pty.close();}
});
test('an earlier rejected paste does not hide a later unknown input outcome',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='resize')return{op:'control-accepted',request};if(frame.op==='input')throw Error('receipt lost');throw Error('unexpected');}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 let reopened;try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('x'.repeat(1024*1024+1));view.pty.handleInput('valid');await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.some(frame=>frame.op==='input'),false);assert.match(viewUi.text(),/input was not sent/);
  view.pty.close();const nextUi=ui();reopened=createWindowsRecoveredTerminal(nextUi.vscode,channel,request,{intervalMs:10000});await waitFor(()=>calls.filter(frame=>frame.op==='inspect').length===2);await new Promise(resolve=>setImmediate(resolve));reopened.pty.handleInput('valid');await waitFor(()=>calls.some(frame=>frame.op==='input'));await waitFor(()=>nextUi.text().includes('outcome is unknown'));assert.equal(calls.filter(frame=>frame.op==='input').length,1);
 }
 finally {view.pty.close();reopened?.pty.close();}
});
test('closing during a large paste never sends the remaining chunks',async()=>{
 const request=randomUUID(),calls=[];let release;const hold=new Promise(resolve=>release=resolve),channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='resize')return{op:'control-accepted',request};if(frame.op==='input'){await hold;return{op:'control-accepted',request};}throw Error('unexpected');}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('x'.repeat(4096*33));await waitFor(()=>calls.some(frame=>frame.op==='input'));view.pty.close();release();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.filter(frame=>frame.op==='input').length,1);}
 finally {release();view.pty.close();}
});
test('a paste within available slots retains Unicode across chunk boundaries',async()=>{
 const request=randomUUID(),calls=[],channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='resize'||frame.op==='input')return{op:'control-accepted',request};throw Error('unexpected');}},viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000});
 try {await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));const text='x'.repeat(4095)+'😀'+'y'.repeat(4096)+'\n';view.pty.handleInput(text);await waitFor(()=>calls.filter(frame=>frame.op==='input').length===3);assert.equal(calls.filter(frame=>frame.op==='input').map(frame=>frame.data).join(''),text);}
 finally {view.pty.close();}
});
for(const transition of ['unknown','ended','unavailable'])test('input queued during inspection is not sent after original task becomes '+transition,async()=>{
 const request=randomUUID(),calls=[];let polls=0,release,entered;const wait=new Promise(resolve=>release=resolve),inspecting=new Promise(resolve=>entered=resolve);
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect'){if(++polls===2){entered();await wait;if(transition==='unavailable')throw Error('original inspection failed');return{op:'snapshot',request,first:0,next:0,output:[],ended:transition==='ended',unknown:transition==='unknown',outputUnavailable:false,...(transition==='ended'?{code:0}:{})};}return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};}return{op:'control-accepted',request};}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});
 try {
  await inspecting;view.pty.handleInput('must not send');release();
  await waitFor(()=>transition==='ended'?view.ended:viewUi.text().includes(transition==='unknown'?'outcome remains unknown':'recovery is unavailable'));
  await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.filter(frame=>frame.op==='input').length,0);
 } finally {release();view.pty.close();}
});
test('input queued during a successful inspection reaches the same running task once',async()=>{
 const request=randomUUID(),calls=[];let polls=0,release,entered;const wait=new Promise(resolve=>release=resolve),inspecting=new Promise(resolve=>entered=resolve);
 const channel={async call(frame){calls.push(frame);if(frame.op==='inspect'){if(++polls===2){entered();await wait;}return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};}return{op:'control-accepted',request};}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});
 try {await inspecting;view.pty.handleInput('continue');release();await waitFor(()=>calls.some(frame=>frame.op==='input'));assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['continue']);}
 finally {release();view.pty.close();}
});
test('a Windows recovery view cannot send input after its original project changes',async()=>{
 const request=randomUUID(),calls=[];let current=true;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};return{op:'control-accepted',request};}};
 const view=createWindowsRecoveredTerminal(ui().vscode,channel,request,{intervalMs:10000,isCurrent:()=>current});try{await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));const before=calls.length;current=false;view.pty.handleInput('do not send');view.pty.setDimensions({columns:80,rows:24});await new Promise(resolve=>setImmediate(resolve));current=true;view.pty.handleInput('do not replay');await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.slice(before).filter(frame=>frame.op==='input'||frame.op==='resize').length,0);}finally{view.pty.close();}
});
test('a Windows recovery view cannot acknowledge after its original project changes',async()=>{
 const request=randomUUID(),calls=[];let current=true;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:true,code:0,unknown:false,outputUnavailable:false};return{op:'acknowledged',request};}};
 const view=createWindowsRecoveredTerminal(ui().vscode,channel,request,{isCurrent:()=>current});try{await waitFor(()=>view.ended);current=false;assert.equal(view.canAcknowledge,false);assert.equal(await view.acknowledge(),false);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);current=true;assert.equal(await view.acknowledge(),false);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);}finally{view.pty.close();}
});
test('project change during Windows input retains its uncertain outcome and stops later chunks',async()=>{
 const request=randomUUID(),calls=[];let current=true,release;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(frame.op==='resize')return{op:'control-accepted',request};if(frame.op==='input')return new Promise(resolve=>{release=resolve;});throw Error('unexpected');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10000,isCurrent:()=>current});try{await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('x'.repeat(8192));await waitFor(()=>typeof release==='function');current=false;release({op:'control-accepted',request});await waitFor(()=>viewUi.text().includes('outcome is unknown'));current=true;view.pty.handleInput('later');await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.filter(frame=>frame.op==='input').length,1);}finally{view.pty.close();}
});
test('project change during Windows acknowledgement never replays or confirms the old request',async()=>{
 const request=randomUUID(),calls=[];let current=true,release;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:true,code:0,unknown:false,outputUnavailable:false};if(frame.op==='ack')return new Promise(resolve=>{release=resolve;});throw Error('unexpected');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{isCurrent:()=>current});try{await waitFor(()=>view.ended);const pending=view.acknowledge();await waitFor(()=>typeof release==='function');current=false;release({op:'acknowledged',request});assert.equal(await pending,false);assert.match(viewUi.text(),/acknowledgement is unknown/i);current=true;assert.equal(await view.acknowledge(),false);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);}finally{view.pty.close();}
});
test('a late Windows inspection after project replacement cannot display or acknowledge the old task',async()=>{
 const request=randomUUID(),calls=[];let current=true,release;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return new Promise(resolve=>{release=resolve;});throw Error('unexpected control');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10,isCurrent:()=>current});try{await waitFor(()=>typeof release==='function');current=false;release({op:'snapshot',request,first:0,next:4,output:[{offset:0,data:Buffer.from('OLD!').toString('base64')}],ended:true,code:0,unknown:false,outputUnavailable:false});await waitFor(()=>viewUi.text().includes('original project changed'));assert.doesNotMatch(viewUi.text(),/OLD!/);assert.equal(view.ended,false);assert.equal(view.canAcknowledge,false);current=true;assert.equal(await view.acknowledge(),false);await new Promise(resolve=>setTimeout(resolve,40));assert.equal(calls.filter(frame=>frame.op==='inspect').length,1);assert.equal(calls.some(frame=>frame.op==='ack'),false);}finally{view.pty.close();}
});
test('an unknown Windows input outcome blocks acknowledgement even after a confirmed task exit',async()=>{
 const request=randomUUID(),calls=[];let inputFailed=false;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:inputFailed,...(inputFailed?{code:0}:{}),unknown:false,outputUnavailable:false};if(frame.op==='resize')return{op:'control-accepted',request};if(frame.op==='input'){inputFailed=true;throw Error('original input receipt lost');}if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});try{await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));view.pty.handleInput('possibly received');await waitFor(()=>viewUi.text().includes('outcome is unknown'));await waitFor(()=>view.ended);assert.equal(view.canAcknowledge,false);assert.equal(await view.acknowledge(),false);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);}finally{view.pty.close();}
});
test('reopened Windows recovery retains an unresolved original input',async()=>{
 const request=randomUUID(),calls=[],controlState={uncertain:false,pending:0};let release,ended=false;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended,...(ended?{code:0}:{}),unknown:false,outputUnavailable:false};if(frame.op==='resize')return{op:'control-accepted',request};if(frame.op==='input')return new Promise(resolve=>{release=resolve;});if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 const first=createWindowsRecoveredTerminal(ui().vscode,channel,request,{controlState,intervalMs:10000});let second;try{await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));first.pty.handleInput('original');await waitFor(()=>typeof release==='function');first.pty.close();ended=true;second=createWindowsRecoveredTerminal(ui().vscode,channel,request,{controlState,intervalMs:10000});await waitFor(()=>second.ended);assert.equal(second.canAcknowledge,false);assert.equal(await second.acknowledge(),false);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);release({op:'control-accepted',request});await waitFor(()=>second.canAcknowledge);assert.equal(await second.acknowledge(),true);assert.equal(calls.filter(frame=>frame.op==='input').length,1);}finally{release?.({op:'control-accepted',request});first.pty.close();second?.pty.close();}
});
test('reopened Windows recovery retains a lost original input receipt',async()=>{
 const request=randomUUID(),calls=[],controlState={uncertain:false,pending:0};let reject,ended=false;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended,...(ended?{code:0}:{}),unknown:false,outputUnavailable:false};if(frame.op==='resize')return{op:'control-accepted',request};if(frame.op==='input')return new Promise((_,fail)=>{reject=fail;});if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 const first=createWindowsRecoveredTerminal(ui().vscode,channel,request,{controlState,intervalMs:10000});let second;try{await waitFor(()=>calls.some(frame=>frame.op==='inspect'));await new Promise(resolve=>setImmediate(resolve));first.pty.handleInput('original');await waitFor(()=>typeof reject==='function');first.pty.close();reject(Error('receipt lost'));await waitFor(()=>controlState.uncertain);ended=true;second=createWindowsRecoveredTerminal(ui().vscode,channel,request,{controlState,intervalMs:10000});await waitFor(()=>second.ended);assert.equal(second.canAcknowledge,false);assert.equal(await second.acknowledge(),false);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);}finally{first.pty.close();second?.pty.close();}
});
test('Windows recovery confirms the exact durable control before sending another input',async()=>{
 const request=randomUUID(),calls=[];let controlPending,observeRelease;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false,controlReceiptVersion:1};if(frame.op==='resize'||frame.op==='input'){assert.equal(controlPending,undefined);controlPending=frame.controlId;return{op:'control-accepted',request,controlId:frame.controlId,receiptToken:'34567890-1234-4234-8234-123456789abc'};}if(frame.op==='control-observed'){assert.equal(frame.controlId,controlPending);assert.equal(frame.receiptToken,'34567890-1234-4234-8234-123456789abc');if(calls.some(item=>item.op==='input'&&item.controlId===frame.controlId))return new Promise(resolve=>{observeRelease=()=>{controlPending=undefined;resolve({op:'control-observed',request,controlId:frame.controlId});};});controlPending=undefined;return{op:'control-observed',request,controlId:frame.controlId};}throw Error('unexpected');}};
 const view=createWindowsRecoveredTerminal(ui().vscode,channel,request,{intervalMs:10000});try{await waitFor(()=>calls.some(frame=>frame.op==='control-observed'));view.pty.handleInput('first');await waitFor(()=>typeof observeRelease==='function');view.pty.handleInput('second');await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['first']);observeRelease();await waitFor(()=>calls.filter(frame=>frame.op==='input').length===2);const inputs=calls.filter(frame=>frame.op==='input');assert.notEqual(inputs[0].controlId,inputs[1].controlId);assert.ok(inputs.every(frame=>/^[0-9a-f-]{36}$/.test(frame.controlId)));}finally{observeRelease?.();view.pty.close();}
});
test('Windows recovery never retries an input whose durable observation response is lost',async()=>{
 const request=randomUUID(),calls=[];let lost=false;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:lost,...(lost?{code:0}:{}),unknown:false,outputUnavailable:false,controlReceiptVersion:1};if(frame.op==='resize'||frame.op==='input')return{op:'control-accepted',request,controlId:frame.controlId,receiptToken:'34567890-1234-4234-8234-123456789abc'};if(frame.op==='control-observed'){if(calls.some(item=>item.op==='input'&&item.controlId===frame.controlId)){lost=true;throw Error('original confirmation lost');}return{op:'control-observed',request,controlId:frame.controlId};}if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});try{await waitFor(()=>calls.some(frame=>frame.op==='control-observed'));view.pty.handleInput('original');await waitFor(()=>viewUi.text().includes('outcome is unknown'));await waitFor(()=>view.ended);assert.equal(view.canAcknowledge,false);assert.equal(await view.acknowledge(),false);assert.equal(calls.filter(frame=>frame.op==='input').length,1);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);}finally{view.pty.close();}
});
test('a recovery view refuses a control-receipt capability downgrade',async()=>{
 const request=randomUUID(),calls=[];let polls=0;const channel={async call(frame){calls.push(frame);if(frame.op==='inspect'){polls++;return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false,...(polls===1?{controlReceiptVersion:1}:{})};}if(frame.op==='resize')return{op:'control-accepted',request,controlId:frame.controlId,receiptToken:'34567890-1234-4234-8234-123456789abc'};if(frame.op==='control-observed')return{op:'control-observed',request,controlId:frame.controlId};if(frame.op==='input')return{op:'control-accepted',request};throw Error('unexpected');}};
 const viewUi=ui(),view=createWindowsRecoveredTerminal(viewUi.vscode,channel,request,{intervalMs:10});try{await waitFor(()=>polls>=2);await waitFor(()=>viewUi.text().includes('recovery is unavailable'));view.pty.handleInput('must not dispatch');await new Promise(resolve=>setTimeout(resolve,20));assert.equal(calls.filter(frame=>frame.op==='input').length,0);}finally{view.pty.close();}
});
