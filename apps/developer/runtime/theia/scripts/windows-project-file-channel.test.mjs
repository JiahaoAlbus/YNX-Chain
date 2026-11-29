import test from 'node:test';
import assert from 'node:assert/strict';
import { Duplex, PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createProjectFileClient } = require('../../ynx-workbench/lib/windows-project-file-channel.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture(onRequest) {
 const toHost = new PassThrough(), toClient = new PassThrough();
 const stream = Duplex.from({ writable: toHost, readable: toClient }); let buffer = '';
 toHost.setEncoding('utf8'); toHost.on('data', chunk => { buffer += chunk; for (let at; (at = buffer.indexOf('\n')) >= 0;) { const frame = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1); onRequest(frame, toClient); } });
 return { channel: createProjectFileClient(stream), toHost, toClient, stream };
}
test('project monitor carries bounded changes and explicit overflow through the original channel',async()=>{
 const calls=[],{channel}=fixture((frame,output)=>{calls.push(frame.op);const result=frame.op==='watch-start'?{watching:true}:frame.op==='watch-stop'?{stopped:true}:{overflow:false,changes:[{path:'src/main.cpp',type:0}]};output.write(JSON.stringify({id:frame.id,ok:true,result})+'\n');});
 await channel.watchStart();assert.deepEqual(await channel.watchPoll(),{overflow:false,changes:[{path:'src/main.cpp',type:0}]});await channel.watchStop();assert.deepEqual(calls,['watch-start','watch-poll','watch-stop']);channel.close();
});
test('invalid project monitor events retire the original channel',async()=>{
 const {channel}=fixture((frame,output)=>output.write(JSON.stringify({id:frame.id,ok:true,result:{overflow:false,changes:[{path:'../foreign',type:0}]}})+'\n'));
 await assert.rejects(channel.watchPoll(),/Invalid original project change/);await assert.rejects(channel.read('a'),/unavailable/);
});
test('a confirmed unavailable monitor does not disable project reads',async()=>{
 const {channel}=fixture((frame,output)=>{const response=frame.op==='watch-start'?{id:frame.id,ok:false,code:'PROJECT_REQUEST_FAILED'}:{id:frame.id,ok:true,result:{content:Buffer.from('original').toString('base64'),sha256:hash('original')}};output.write(JSON.stringify(response)+'\n');});
 await assert.rejects(channel.watchStart(),{code:'PROJECT_REQUEST_FAILED'});assert.equal((await channel.read('a')).content.toString(),'original');channel.close();
});
test('a confirmed monitor poll failure can release the monitor without disabling project reads',async()=>{
 const calls=[],{channel}=fixture((frame,output)=>{calls.push(frame.op);const response=frame.op==='watch-poll'?{id:frame.id,ok:false,code:'PROJECT_REQUEST_FAILED'}:{id:frame.id,ok:true,result:frame.op==='watch-stop'?{stopped:true}:{content:Buffer.from('original').toString('base64'),sha256:hash('original')}};output.write(JSON.stringify(response)+'\n');});
 await assert.rejects(channel.watchPoll(),{code:'PROJECT_REQUEST_FAILED'});await channel.watchStop();assert.equal((await channel.read('a')).content.toString(),'original');assert.deepEqual(calls,['watch-poll','watch-stop','read']);channel.close();
});
test('the original Theia server reports a monitor failure and still opens the project file',async()=>{
 const {FileSystemProviderServer}=require('@theia/filesystem/lib/common/remote-file-system-provider'),{projectProvider}=require('../../ynx-workbench/lib/windows-project-file-provider.cjs');
 const calls=[],{channel}=fixture((frame,output)=>{calls.push(frame.op);const response=frame.op==='watch-poll'?{id:frame.id,ok:false,code:'PROJECT_REQUEST_FAILED'}:{id:frame.id,ok:true,result:frame.op==='watch-start'?{watching:true}:frame.op==='watch-stop'?{stopped:true}:{content:Buffer.from('original').toString('base64'),sha256:hash('original')}};output.write(JSON.stringify(response)+'\n');});
 const disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\'),onDidChangeCapabilities:()=>({dispose(){}}),onDidChangeFile:()=>({dispose(){}}),onFileWatchError:()=>({dispose(){}})},server=new FileSystemProviderServer();let errors=0;
 server.provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10});server.setClient({notifyDidChangeFile(){},notifyFileWatchError(){errors++;}});server.init();
 try{await server.watch(1,'file:///C:/project',{recursive:true});const deadline=Date.now()+3000;while(!errors||!calls.includes('watch-stop')){if(Date.now()>deadline)throw Error('Monitor failure was not released');await new Promise(resolve=>setTimeout(resolve,10));}assert.equal(Buffer.from(await server.readFile('file:///C:/project/a')).toString(),'original');assert.deepEqual(calls,['watch-start','watch-poll','watch-stop','read']);}
 finally{server.dispose();channel.close();}
});
test('the real Theia server resumes change notifications after a confirmed broker monitor stop',async()=>{
 const {FileSystemProviderServer}=require('@theia/filesystem/lib/common/remote-file-system-provider'),{projectProvider}=require('../../ynx-workbench/lib/windows-project-file-provider.cjs');let starts=0,polls=0,stops=0,errors=0;const events=[];
 const {channel}=fixture((frame,output)=>{let response;if(frame.op==='watch-poll'&&++polls===1)response={id:frame.id,ok:false,code:'PROJECT_REQUEST_FAILED'};else{const result=frame.op==='watch-start'?(starts++,{watching:true}):frame.op==='watch-stop'?(stops++,{stopped:true}):{overflow:false,changes:polls===2?[{path:'main.cpp',type:0}]:[]};response={id:frame.id,ok:true,result};}output.write(JSON.stringify(response)+'\n');});
 const disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\'),onDidChangeCapabilities:()=>({dispose(){}}),onDidChangeFile:()=>({dispose(){}}),onFileWatchError:()=>({dispose(){}})},server=new FileSystemProviderServer();
 server.provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10,retryMs:10});server.setClient({notifyDidChangeFile(event){events.push(event);},notifyFileWatchError(){errors++;}});server.init();
 try{await server.watch(1,'file:///C:/project',{recursive:true});const deadline=Date.now()+3000;while(!events.length){if(Date.now()>deadline)throw Error('Monitor did not resume');await new Promise(resolve=>setTimeout(resolve,10));}assert.equal(starts,2);assert.equal(stops,1);assert.ok(errors>=2);assert.ok(events[0].changes[0].resource.endsWith('/main.cpp'));await server.unwatch(1);}
 finally{server.dispose();channel.close();}
});
test('a burst of project reads waits for bounded channel capacity rather than failing',async()=>{
 const requests=[];let output;
 const {channel}=fixture((frame,stream)=>{requests.push(frame);output=stream;});
 const reads=Array.from({length:12},(_,i)=>channel.read('file'+i));
 await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,8);
 const answer=frame=>output.write(JSON.stringify({id:frame.id,ok:true,result:{content:Buffer.from(frame.path).toString('base64'),sha256:hash(frame.path)}})+'\n');
 for(const frame of requests.slice())answer(frame);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,12);
 for(const frame of requests.slice(8))answer(frame);
 const values=await Promise.all(reads);assert.deepEqual(values.map(row=>row.content.toString()),Array.from({length:12},(_,i)=>'file'+i));channel.close();
});
test('an unresolved write cannot dispatch a later queued write',async()=>{
 const requests=[];let output;const {channel}=fixture((frame,stream)=>{requests.push(frame);output=stream;});
 const first=channel.save('first',hash('old'),Buffer.from('new')).catch(error=>error);
 const second=channel.save('second',hash('old'),Buffer.from('later')).catch(error=>error);
 try {
  await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,1);
  output.write(JSON.stringify({id:requests[0].id,ok:false,code:'PROJECT_WRITE_UNKNOWN'})+'\n');
  assert.equal((await first).code,'PROJECT_WRITE_UNKNOWN');assert.equal((await second).sent,false);assert.equal(requests.length,1);
 } finally {channel.close();}
});
test('an unsent queue-limit rejection does not interrupt the original save',async()=>{
 const requests=[];let output;const {channel}=fixture((frame,stream)=>{requests.push(frame);output=stream;});
 const first=channel.save('first',hash('old'),Buffer.from('new')).then(result=>({result}),error=>({error}));
 const waiting=Array.from({length:256},(_,i)=>channel.save('queued'+i,hash('old'),Buffer.from('next')).catch(error=>error));
 try {
  const overflow=[()=>channel.save('overflow',hash('old'),Buffer.from('next')),()=>channel.saveIdentified('overflow',hash('old'),'11111111-1111-4111-8111-111111111111',Buffer.from('next')),()=>channel.releaseIdentified('11111111-1111-4111-8111-111111111111'),()=>channel.restore('record',hash('old')),()=>channel.reconcile('record',hash('old')),()=>channel.uiSet('layout',{},false),()=>channel.draftCommit('a.json','record',Buffer.from('{}'),[]),()=>channel.watchStart(),()=>channel.watchPoll(),()=>channel.watchStop()];
  for(const invoke of overflow)assert.equal((await invoke().catch(error=>error)).sent,false);
  assert.equal(requests.length,1);
  output.write(JSON.stringify({id:requests[0].id,ok:true,result:{sha256:hash('new')}})+'\n');
  assert.deepEqual(await first,{result:{sha256:hash('new')}});
 } finally {channel.close();await Promise.all(waiting);}
});
test('reads remain concurrent and writes wait for validated earlier receipts',async()=>{
 const requests=[];let output;const {channel}=fixture((frame,stream)=>{requests.push(frame);output=stream;});
 const reads=[channel.read('one'),channel.read('two')];
 const save=channel.save('one',hash('one'),Buffer.from('edit'));const later=channel.read('after');
 const answer=(frame,result)=>output.write(JSON.stringify({id:frame.id,ok:true,result})+'\n');
 const readResult=value=>({content:Buffer.from(value).toString('base64'),sha256:hash(value)});
 try {
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(requests.map(row=>row.op),['read','read']);
  answer(requests[0],readResult('one'));answer(requests[1],readResult('two'));await Promise.all(reads);
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(requests.map(row=>row.op),['read','read','save']);
  answer(requests[2],{sha256:hash('edit')});await save;await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(requests.map(row=>row.op),['read','read','save','read']);answer(requests[3],readResult('after'));
  assert.equal((await later).content.toString(),'after');
 } finally {channel.close();}
});
test('a synchronous stream listener cannot bypass receipt validation',async()=>{
 const requests=[];let output;const {channel,stream}=fixture((frame,writer)=>{requests.push(frame);output=writer;});
 const read=channel.read('one').catch(error=>error);let save;
 stream.once('data',()=>{save=channel.save('one',hash('old'),Buffer.from('edit')).catch(error=>error);});
 try {
  await new Promise(resolve=>setImmediate(resolve));
  output.write(JSON.stringify({id:requests[0].id,ok:true,result:{content:'YQ',sha256:hash('a')}})+'\n');
  assert.ok((await read) instanceof Error);assert.equal((await save).sent,false);assert.equal(requests.length,1);
 } finally {channel.close();}
});
test('two individually bounded draft replies can share one large stream chunk',async()=>{
 const frames=[];let output;const {channel}=fixture((frame,stream)=>{frames.push(frame);output=stream;});
 const reads=[channel.draftRead('a.json'),channel.draftRead('b.json')];
 try {
  await new Promise(resolve=>setImmediate(resolve));assert.equal(frames.length,2);
  const data=Buffer.alloc(9*1024*1024+128*1024,0x61),content=data.toString('base64');
  const lines=frames.map(frame=>JSON.stringify({id:frame.id,ok:true,result:{content}})+'\n').join('');
  assert.ok(Buffer.byteLength(lines)>24*1024*1024);output.write(lines);
  const values=await Promise.all(reads);assert.deepEqual(values[0],data);assert.deepEqual(values[1],data);
 } finally {channel.close();}
});
test('the maximum-size original draft survives many small stream fragments',async()=>{
 const data=Buffer.alloc(16*1024*1024,0x61),{channel}=fixture((frame,output)=>{
  const line=JSON.stringify({id:frame.id,ok:true,result:{content:data.toString('base64')}})+'\n';
  for(let at=0;at<line.length;at+=4096)output.write(line.slice(at,at+4096));
 });
 try{assert.deepEqual(await channel.draftRead('a.json'),data);}finally{channel.close();}
});
test('one oversized complete project reply still closes the channel',async()=>{
 const {channel}=fixture((frame,output)=>output.write(JSON.stringify({id:frame.id,ok:true,result:{Found:true,Value:'x'.repeat(24*1024*1024)}})+'\n'));
 try{await assert.rejects(channel.uiGet('layout'),{code:'PROJECT_CHANNEL_UNAVAILABLE'});await assert.rejects(channel.uiFlush(),/unavailable/);}finally{channel.close();}
});
test('file and draft reads reject noncanonical base64 encodings',async()=>{
 for(const value of ['YQ','YQ==\n','YR==','YQ-_']) for(const op of ['read','draft-read']) {
  const {channel}=fixture((frame,output)=>output.write(JSON.stringify({id:frame.id,ok:true,result:op==='read'?{content:value,sha256:hash('a')}:{content:value}})+'\n'));
  try{await assert.rejects(op==='read'?channel.read('a'):channel.draftRead('a.json'),/Invalid/);}finally{channel.close();}
 }
});
test('malformed project read retires the channel before a queued save can dispatch',async()=>{
 const requests=[];let output;const {channel}=fixture((frame,stream)=>{requests.push(frame);output=stream;});
 const first=channel.read('file0').catch(error=>error);
 const other=Array.from({length:7},(_,i)=>channel.read('file'+(i+1)).catch(error=>error));
 const queued=channel.save('file0',hash('original'),Buffer.from('edit')).catch(error=>error);
 try {
  await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,8);
  output.write(JSON.stringify({id:requests[0].id,ok:true,result:{content:'YQ',sha256:hash('a')}})+'\n');
  assert.match((await first).message,/Invalid project read response/);
  await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,8);
  const error=await queued;assert.equal(error.sent,false);await Promise.all(other);
 } finally {channel.close();}
});
test('a confirmed missing project file leaves the channel usable',async()=>{
 const calls=[],{channel}=fixture((frame,output)=>{
  calls.push(frame.path);const response=frame.path==='missing'?{id:frame.id,ok:false,code:'PROJECT_NOT_FOUND'}:
   {id:frame.id,ok:true,result:{content:Buffer.from('original').toString('base64'),sha256:hash('original')}};
  output.write(JSON.stringify(response)+'\n');
 });
 try{await assert.rejects(channel.read('missing'),{code:'PROJECT_NOT_FOUND'});assert.equal((await channel.read('existing')).content.toString(),'original');assert.deepEqual(calls,['missing','existing']);}
 finally{channel.close();}
});
test('identified file reads, one-use saves and release cross the original channel',async()=>{
 const first='11111111-1111-4111-8111-111111111111',next='22222222-2222-4222-8222-222222222222',calls=[];
 const {channel}=fixture((frame,output)=>{
  calls.push(frame);const value=frame.op==='read-identified'?{content:Buffer.from('old').toString('base64'),sha256:hash('old'),lease:first}:
   frame.op==='save-identified'?{sha256:hash('new'),lease:next}:{released:true};
  output.write(JSON.stringify({id:frame.id,ok:true,result:value})+'\n');
 });
 try{
  const original=await channel.readIdentified('main.cpp');assert.equal(original.content.toString(),'old');
  const saved=await channel.saveIdentified('main.cpp',original.sha256,original.lease,Buffer.from('new'));assert.equal(saved.lease,next);
  await channel.releaseIdentified(saved.lease);assert.deepEqual(calls.map(row=>row.op),['read-identified','save-identified','release-identified']);
  assert.equal(calls[1].lease,first);assert.equal(calls[1].expected,hash('old'));assert.equal(Buffer.from(calls[1].content,'base64').toString(),'new');
 }finally{channel.close();}
});
test('a malformed identified save receipt retires the channel without replay',async()=>{
 const token='11111111-1111-4111-8111-111111111111';let calls=0;
 const {channel}=fixture((frame,output)=>{calls++;output.write(JSON.stringify({id:frame.id,ok:true,result:{sha256:hash('new'),lease:token}})+'\n');});
 await assert.rejects(channel.saveIdentified('main.cpp',hash('old'),token,Buffer.from('new')),/unresolved/);
 await assert.rejects(channel.readIdentified('main.cpp'),/unavailable/);assert.equal(calls,1);
});
test('a proven prewrite identity conflict consumes the token without closing project reads',async()=>{
 const token='11111111-1111-4111-8111-111111111111',calls=[];
 const {channel}=fixture((frame,output)=>{calls.push(frame.op);const response=frame.op==='save-identified'?{id:frame.id,ok:false,code:'PROJECT_CONFLICT'}:
  {id:frame.id,ok:true,result:{content:Buffer.from('newer').toString('base64'),sha256:hash('newer')}};output.write(JSON.stringify(response)+'\n');});
 try{await assert.rejects(channel.saveIdentified('main.cpp',hash('old'),token,Buffer.from('edit')),{code:'PROJECT_CONFLICT'});
  assert.equal((await channel.read('main.cpp')).content.toString(),'newer');assert.deepEqual(calls,['save-identified','read']);}finally{channel.close();}
});
test('a proven prewrite permission denial leaves project reads available',async()=>{
 const token='11111111-1111-4111-8111-111111111111',calls=[];
 const {channel}=fixture((frame,output)=>{calls.push(frame.op);const response=frame.op==='save-identified'?{id:frame.id,ok:false,code:'PROJECT_NO_PERMISSIONS'}:
  {id:frame.id,ok:true,result:{content:Buffer.from('original').toString('base64'),sha256:hash('original')}};output.write(JSON.stringify(response)+'\n');});
 try{await assert.rejects(channel.saveIdentified('main.cpp',hash('original'),token,Buffer.from('edit')),{code:'PROJECT_NO_PERMISSIONS'});
  assert.equal((await channel.read('main.cpp')).content.toString(),'original');assert.deepEqual(calls,['save-identified','read']);}finally{channel.close();}
});
test('identified file RPC carries the original capability and rejects invalid content before dispatch',async()=>{
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{identifiedFileRpc}=require('../../ynx-workbench/lib/windows-identified-file-rpc.cjs');
 const token='11111111-1111-4111-8111-111111111111',next='22222222-2222-4222-8222-222222222222',writes=[];
 const api=new RpcProxyFactory(identifiedFileRpc({async readIdentified(){return{content:Buffer.from('old'),sha256:hash('old'),lease:token};},
  async saveIdentified(path,expected,lease,content){writes.push({path,expected,lease,content:content.toString()});return{sha256:hash(content),lease:next};},async releaseIdentified(){}}));
 const original=await api.onRequest('read','main.cpp');assert.equal(original.lease,token);
 await assert.rejects(api.onRequest('save','main.cpp',original.sha256,token,'YQ'),/Invalid/);assert.equal(writes.length,0);
 const receipt=await api.onRequest('save','main.cpp',original.sha256,token,Buffer.from('new').toString('base64'));
 assert.equal(receipt.lease,next);assert.deepEqual(writes,[{path:'main.cpp',expected:hash('old'),lease:token,content:'new'}]);
});
test('identified file RPC distinguishes a confirmed missing file from an unknown read failure',async()=>{
 const {ApplicationError}=require('@theia/core/lib/common/application-error');
 const {identifiedFileRpc,IDENTIFIED_NOT_FOUND}=require('../../ynx-workbench/lib/windows-identified-file-rpc.cjs');
 const {IDENTIFIED_DENIED}=require('../../ynx-workbench/lib/windows-identified-protocol');
 const missing=identifiedFileRpc({async readIdentified(){throw Object.assign(Error('missing'),{code:'PROJECT_NOT_FOUND'});}},error=>ApplicationError.fromJson(IDENTIFIED_NOT_FOUND,{message:error.message}));
 await assert.rejects(missing.read('missing.cpp'),error=>ApplicationError.is(error)&&error.code===IDENTIFIED_NOT_FOUND);
 const unknown=Error('access denied');const denied=identifiedFileRpc({async readIdentified(){throw unknown;}},()=>{throw Error('not a confirmed absence');});
 await assert.rejects(denied.read('file.cpp'),error=>error===unknown);
 const actualDenied=identifiedFileRpc({async readIdentified(){throw Object.assign(Error('permission'),{code:'PROJECT_NO_PERMISSIONS'});}},undefined,undefined,error=>ApplicationError.fromJson(IDENTIFIED_DENIED,{message:error.message}));
 await assert.rejects(actualDenied.read('file.cpp'),error=>ApplicationError.is(error)&&error.code===IDENTIFIED_DENIED);
 const saveDenied=identifiedFileRpc({async saveIdentified(){throw Object.assign(Error('permission'),{code:'PROJECT_NO_PERMISSIONS'});}},undefined,undefined,error=>ApplicationError.fromJson(IDENTIFIED_DENIED,{message:error.message}));
 await assert.rejects(saveDenied.save('file.cpp',hash('original'),'11111111-1111-4111-8111-111111111111',Buffer.from('edit').toString('base64')),error=>ApplicationError.is(error)&&error.code===IDENTIFIED_DENIED);
});
for(const [label,invoke,invalid] of [
 ['metadata',c=>c.stat('file'),{}], ['directory',c=>c.list(''),{}],
 ['save recovery inventory',c=>c.pending(),{}],
 ['UI state',c=>c.uiGet('layout'),{}], ['UI flush',c=>c.uiFlush(),{}],
 ['draft inventory',c=>c.draftList(),{}], ['draft manifest',c=>c.draftManifest(),{records:[{name:'a.json',sha256:'bad'}]}], ['draft content',c=>c.draftRead('a.json'),{content:'YQ'}],
 ['draft location',c=>c.draftCheck('file:///project/a',true),{}], ['draft baseline',c=>c.draftBaseline('file:///project/a','text'),{}],
]) test(`invalid ${label} receipt retires queued writes`,async()=>{
 const requests=[];let output;const {channel}=fixture((frame,stream)=>{requests.push(frame);output=stream;});
 const first=invoke(channel).catch(error=>error);
 const other=Array.from({length:7},(_,i)=>channel.read('file'+i).catch(error=>error));
 const queued=channel.save('file',hash('original'),Buffer.from('edit')).catch(error=>error);
 try {
  const dispatched=label==='UI flush'?1:8;
  await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,dispatched);
  output.write(JSON.stringify({id:requests[0].id,ok:true,result:invalid})+'\n');
  assert.ok((await first) instanceof Error);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.length,dispatched);assert.equal((await queued).sent,false);await Promise.all(other);
 } finally {channel.close();}
});
test('save recovery inventory preserves a missing target beside an observed original',async()=>{
 const original=hash('original'),replacement=hash('replacement');
 const rows=[{Id:'a'.repeat(32),Path:'missing.cpp',OriginalSha256:original,ReplacementSha256:replacement,CurrentSha256:null,State:'missing'},
  {Id:'b'.repeat(32),Path:'src/main.cpp',OriginalSha256:original,ReplacementSha256:replacement,CurrentSha256:original,State:'original'},
  {Id:'c'.repeat(32),Path:'busy.cpp',OriginalSha256:original,ReplacementSha256:replacement,CurrentSha256:null,State:'unavailable'}];
 const {channel}=fixture((frame,output)=>output.write(JSON.stringify({id:frame.id,ok:true,result:rows})+'\n'));
 try{assert.deepEqual(await channel.pending(),rows);}finally{channel.close();}
});
test('save recovery does not treat an inaccessible target as an observed original',async()=>{
 const row={Id:'a'.repeat(32),Path:'busy.cpp',OriginalSha256:hash('original'),ReplacementSha256:hash('replacement'),CurrentSha256:hash('original'),State:'unavailable'};
 const {channel}=fixture((frame,output)=>output.write(JSON.stringify({id:frame.id,ok:true,result:[row]})+'\n'));
 await assert.rejects(channel.pending(),/Invalid original save recovery state/);await assert.rejects(channel.read('file'),/unavailable/);
});
test('save recovery inventory rejects a missing target mislabeled as completed',async()=>{
 const row={Id:'a'.repeat(32),Path:'missing.cpp',OriginalSha256:hash('original'),ReplacementSha256:hash('replacement'),CurrentSha256:null,State:'replacement'};
 const {channel}=fixture((frame,output)=>output.write(JSON.stringify({id:frame.id,ok:true,result:[row]})+'\n'));
 await assert.rejects(channel.pending(),/Invalid original save recovery state/);await assert.rejects(channel.read('file'),/unavailable/);
});
test('original save backup is read once and verified against the selected record',async()=>{
 const bytes=Buffer.from('retained original');let calls=0;
 const {channel}=fixture((frame,output)=>{calls++;assert.equal(frame.op,'save-backup');assert.equal(frame.record,'a'.repeat(32));output.write(JSON.stringify({id:frame.id,ok:true,result:{content:bytes.toString('base64'),sha256:hash(bytes)}})+'\n');});
 try{assert.deepEqual(await channel.saveBackup('a'.repeat(32),hash(bytes)),bytes);assert.equal(calls,1);}finally{channel.close();}
});
test('a damaged original save backup closes the project channel',async()=>{
 const {channel}=fixture((frame,output)=>output.write(JSON.stringify({id:frame.id,ok:true,result:{content:Buffer.from('changed').toString('base64'),sha256:hash('original')}})+'\n'));
 await assert.rejects(channel.saveBackup('a'.repeat(32),hash('original')),/digest does not match/);await assert.rejects(channel.pending(),/unavailable/);
});
test('channel loss rejects queued requests as unsent and never dispatches them',async()=>{
 const requests=[];const {channel,toClient}=fixture(frame=>requests.push(frame));
 const calls=Array.from({length:10},(_,i)=>channel.read('file'+i).then(()=>({ok:true}),error=>({error})));
 await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,8);toClient.end();
 const result=await Promise.all(calls);assert.equal(requests.length,8);
 assert.ok(result.slice(0,8).every(row=>row.error.sent===true));assert.ok(result.slice(8).every(row=>row.error.sent===false));channel.close();
});
test('unknown write reply retires queued work before it can be sent',async()=>{
 const requests=[];let output;const {channel}=fixture((frame,stream)=>{requests.push(frame);output=stream;});
 const first=channel.save('file0','a'.repeat(64),Buffer.from('new')).then(()=>({ok:true}),error=>({error}));
 const rest=Array.from({length:8},(_,i)=>channel.read('file'+(i+1)).then(()=>({ok:true}),error=>({error})));
 await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,1);
 output.write(JSON.stringify({id:requests[0].id,ok:false,code:'PROJECT_WRITE_UNKNOWN'})+'\n');
 const [original,...others]=await Promise.all([first,...rest]);assert.equal(original.error.code,'PROJECT_WRITE_UNKNOWN');
 assert.equal(requests.length,1);assert.ok(others.every(row=>row.error.sent===false));channel.close();
});
test('unknown reconciliation retires the channel without resending the original record',async()=>{
 let calls=0;const {channel}=fixture((frame,output)=>{assert.equal(frame.op,'reconcile');calls++;output.write(JSON.stringify({id:frame.id,ok:false,code:'PROJECT_WRITE_UNKNOWN'})+'\n');});
 await assert.rejects(channel.reconcile('original-record','a'.repeat(64)),{code:'PROJECT_WRITE_UNKNOWN'});
 await assert.rejects(channel.pending(),/unavailable/);assert.equal(calls,1);
});
for(const [name,invoke,result] of [
 ['reconciliation',channel=>channel.reconcile('original-record','a'.repeat(64)),{reconciled:false}],
 ['restore',channel=>channel.restore('original-record','a'.repeat(64)),'invalid'],
 ['UI write',channel=>channel.uiSet('layout',{tabs:[]},false),{saved:false}],
]) test(`invalid ${name} receipt retires the original channel`,async()=>{
 let calls=0;const {channel}=fixture((frame,output)=>{calls++;output.write(JSON.stringify({id:frame.id,ok:true,result})+'\n');});
 await assert.rejects(invoke(channel),/unresolved/);await assert.rejects(channel.pending(),/unavailable/);assert.equal(calls,1);
});
test('valid original reconciliation and restore receipts preserve their results',async()=>{
 const digest='c'.repeat(64),seen=[];const {channel}=fixture((frame,output)=>{
  seen.push([frame.op,frame.record,frame.expected]);const result=frame.op==='reconcile'?{reconciled:true}:digest;
  output.write(JSON.stringify({id:frame.id,ok:true,result})+'\n');
 });
 assert.deepEqual(await channel.reconcile('record','a'.repeat(64)),{reconciled:true});
 assert.equal(await channel.restore('record','b'.repeat(64)),digest);
 assert.deepEqual(seen,[['reconcile','record','a'.repeat(64)],['restore','record','b'.repeat(64)]]);channel.close();
});
test('invalid draft receipt is checked before admitting queued requests',async()=>{
 const requests=[];let output;const {channel}=fixture((frame,stream)=>{requests.push(frame);output=stream;});
 const write=channel.draftCommit('a.json','12345678-1234-1234-1234-123456789abc',Buffer.from('{}'),[]).then(()=>({ok:true}),error=>({error}));
 const rest=Array.from({length:8},(_,i)=>channel.read('file'+i).then(()=>({ok:true}),error=>({error})));
 await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,1);
 output.write(JSON.stringify({id:requests[0].id,ok:true,result:{saved:true,generation:1,sha256:'a'.repeat(64)}})+'\n');
 const [original,...others]=await Promise.all([write,...rest]);assert.match(original.error.message,/unresolved/);
 assert.equal(requests.length,1);assert.ok(others.every(row=>row.error.sent===false));channel.close();
});
test('invalid original save receipt retires the channel before admitting queued requests',async()=>{
 const requests=[];let output;const {channel}=fixture((frame,stream)=>{requests.push(frame);output=stream;});
 const write=channel.save('file0','a'.repeat(64),Buffer.from('new')).then(()=>({ok:true}),error=>({error}));
 const rest=Array.from({length:8},(_,i)=>channel.read('file'+i).then(()=>({ok:true}),error=>({error})));
 await new Promise(resolve=>setImmediate(resolve));assert.equal(requests.length,1);
 output.write(JSON.stringify({id:requests[0].id,ok:true,result:{sha256:'b'.repeat(64)}})+'\n');
 const original=await write;if(!original.error){channel.close();await Promise.all(rest);assert.fail('Invalid save receipt was accepted.');}assert.match(original.error.message,/unresolved/);
 const others=await Promise.all(rest);
 assert.equal(requests.length,1);assert.ok(others.every(row=>row.error.sent===false));
 await assert.rejects(channel.read('file0'),/unavailable/);
});
test('bounded project channel carries the original read and save once', async () => {
 let content = Buffer.from('old'), saves = 0;
 const { channel } = fixture((frame, output) => {
  if (frame.op === 'stat') return output.write(JSON.stringify({ id: frame.id, ok: true, result: { Directory:true, Size:0, Ctime:1, Mtime:2 } }) + '\n');
  if (frame.op === 'list') return output.write(JSON.stringify({ id: frame.id, ok: true, result: [{Name:'main.cpp',Stat:{Directory:false,Size:3,Ctime:1,Mtime:2}}] }) + '\n');
  if (frame.op === 'read') return output.write(JSON.stringify({ id: frame.id, ok: true, result: { content: content.toString('base64'), sha256: hash(content) } }) + '\n');
  assert.equal(frame.op, 'save'); assert.equal(frame.expected, hash(content)); content = Buffer.from(frame.content, 'base64'); saves++;
  output.write(JSON.stringify({ id: frame.id, ok: true, result: { sha256: hash(content) } }) + '\n');
 });
 assert.equal((await channel.stat('')).directory,true); assert.equal((await channel.list(''))[0].name,'main.cpp');
 const original = await channel.read('src/main.cpp'); assert.equal(original.content.toString(), 'old');
 assert.equal((await channel.save('src/main.cpp', original.sha256, Buffer.from('new'))).sha256, hash(Buffer.from('new')));
 assert.equal(saves, 1); channel.close();
});
test('a lost save reply remains unknown and is never resent', async () => {
 let saves = 0; const { channel, toClient } = fixture(frame => { assert.equal(frame.op, 'save'); saves++; toClient.end(); });
 await assert.rejects(channel.save('src/main.cpp', 'a'.repeat(64), Buffer.from('new')), error => error.sent === true && /lost/.test(error.message));
 assert.equal(saves, 1); await assert.rejects(channel.pending(), /unavailable/); channel.close();
});
test('a project read with a digest for different bytes is rejected',async()=>{
 const {channel}=fixture((frame,output)=>{assert.equal(frame.op,'read');output.write(JSON.stringify({id:frame.id,ok:true,result:{content:Buffer.from('actual').toString('base64'),sha256:'a'.repeat(64)}})+'\n');});
 await assert.rejects(channel.read('src/main.cpp'),/digest/);channel.close();
});
test('project channel restores and flushes presentation state through the original broker', async () => {
 const state = new Map(); const operations = [];
 const { channel } = fixture((frame, output) => {
  operations.push(frame.op); let result;
  if (frame.op === 'ui-get') result = { Found: state.has(frame.key), Value: state.get(frame.key) ?? null };
  else if (frame.op === 'ui-set') { if (frame.remove) state.delete(frame.key); else state.set(frame.key, frame.value); result = { saved: true }; }
  else { assert.equal(frame.op, 'ui-flush'); result = { flushed: true }; }
  output.write(JSON.stringify({ id: frame.id, ok: true, result }) + '\n');
 });
 assert.deepEqual(await channel.uiGet('layout'), { found: false });
 await channel.uiSet('layout', { tabs: ['main.cpp'] }, false); await channel.uiFlush();
 assert.deepEqual(await channel.uiGet('layout'), { found: true, value: { tabs: ['main.cpp'] } });
 assert.deepEqual(operations, ['ui-get', 'ui-set', 'ui-flush', 'ui-get']); channel.close();
});
test('a lost UI write acknowledgement is not repeated', async () => {
 let writes = 0; const { channel, toClient } = fixture(frame => { assert.equal(frame.op, 'ui-set'); writes++; toClient.end(); });
 await assert.rejects(channel.uiSet('layout', { tabs: [] }, false), error => error.sent === true && /lost/.test(error.message));
 assert.equal(writes, 1); await assert.rejects(channel.uiFlush(), /unavailable/); channel.close();
});
test('a lost original draft commit retires the inherited channel without replay',async()=>{
 let commits=0;const {channel,toClient}=fixture(frame=>{assert.equal(frame.op,'draft-commit');commits++;toClient.end();});
 await assert.rejects(channel.draftCommit('a.json','12345678-1234-1234-1234-123456789abc',Buffer.from('{}'),[]),error=>error.sent===true);
 await assert.rejects(channel.draftList(),/unavailable/);assert.equal(commits,1);
});
test('an unresolved draft commit reply also prevents a new write',async()=>{
 let commits=0;const {channel}=fixture((frame,output)=>{assert.equal(frame.op,'draft-commit');commits++;output.write(JSON.stringify({id:frame.id,ok:false,code:'PROJECT_WRITE_UNKNOWN'})+'\n');});
 await assert.rejects(channel.draftCommit('a.json','12345678-1234-1234-1234-123456789abc',Buffer.from('{}'),[]),{code:'PROJECT_WRITE_UNKNOWN'});
 await assert.rejects(channel.draftList(),/unavailable/);assert.equal(commits,1);
});
test('a draft acknowledgement with a different snapshot digest retires the channel',async()=>{
 let commits=0;const {channel}=fixture((frame,output)=>{commits++;output.write(JSON.stringify({id:frame.id,ok:true,result:{saved:true,generation:1,sha256:'a'.repeat(64)}})+'\n');});
 await assert.rejects(channel.draftCommit('a.json','12345678-1234-1234-1234-123456789abc',Buffer.from('{}'),[]),/unresolved/);
 await assert.rejects(channel.draftList(),/unavailable/);assert.equal(commits,1);
});
