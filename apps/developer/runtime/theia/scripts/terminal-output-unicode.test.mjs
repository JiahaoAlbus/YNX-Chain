import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,Module} from 'node:module';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {StringBufferingStream,BufferBufferingStream}=require('@theia/terminal/lib/node/buffering-stream');
const {Uint8ArrayWriteBuffer,Uint8ArrayReadBuffer}=require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer');
const ownedPath=fileURLToPath(new URL('../../ynx-workbench/lib/terminal-output-unicode.js',import.meta.url)),owned=new Module(ownedPath);owned.paths=require.resolve.paths('@theia/terminal/lib/node/buffering-stream');owned._compile(readFileSync(ownedPath,'utf8'),ownedPath);const adapter=owned.exports;
function encoded(value){const writer=new Uint8ArrayWriteBuffer();writer.writeString(value);return new Uint8ArrayReadBuffer(writer.getCurrentContents()).readString();}
adapter.install();
test('terminal RPC preserves a supplementary character split across delayed output events',{timeout:10000},async()=>{
 const stream=new StringBufferingStream({maxChunkSize:4,emitInterval:1}),chunks=[];let resolve;const completed=new Promise(done=>resolve=done);
 stream.onData(chunk=>{chunks.push(encoded(chunk));if(chunks.join('').endsWith('🙂tail'))resolve();});
 stream.push('ready \ud83d');await new Promise(done=>setTimeout(done,15));stream.push('\ude42tail');
 await Promise.race([completed,new Promise((_,reject)=>setTimeout(()=>reject(Error('Unicode output was not restored')),100))]);
 assert.equal(chunks.join(''),'ready 🙂tail');stream.dispose();
});
test('a held terminal surrogate is flushed on exit or followed by ordinary output',async()=>{
 for(const next of [undefined,'x']) {
  const stream=new StringBufferingStream({maxChunkSize:4,emitInterval:1}),chunks=[];stream.onData(chunk=>chunks.push(encoded(chunk)));
  stream.push('ok\ud83d');await new Promise(done=>setTimeout(done,15));assert.equal(chunks.join(''),'ok');
  if(next===undefined)stream.flush();else{stream.push(next);await new Promise(done=>setTimeout(done,15));}
  assert.equal(chunks.join(''),`ok�${next||''}`);stream.dispose();
 }
});
test('a synchronous terminal output listener can complete a held surrogate',async()=>{
 const stream=new StringBufferingStream({maxChunkSize:4,emitInterval:1}),chunks=[];let resolve;const completed=new Promise(done=>resolve=done);
 stream.onData(chunk=>{chunks.push(encoded(chunk));if(chunks.length===1)stream.push('\ude42');else resolve();});
 stream.push('a\ud83d');await Promise.race([completed,new Promise((_,reject)=>setTimeout(()=>reject(Error('Terminal output was not resumed')),100))]);
 assert.equal(chunks.join(''),'a🙂');stream.dispose();
});
test('the actual terminal channel preserves delayed surrogate halves before process exit',{timeout:10000},async()=>{
 require('reflect-metadata');const {EventEmitter}=require('node:events'),{TerminalBackendContribution}=require('@theia/terminal/lib/node/terminal-backend-contribution'),{TerminalProcess}=require('@theia/process/lib/node');
 const output=new EventEmitter();output.dispose=()=>{};const process=Object.create(TerminalProcess.prototype);process.createOutputStream=()=>output;process.write=()=>{};let processClosed,channelClosed;
 Object.defineProperty(process,'onClose',{value:fn=>{processClosed=fn;return{dispose(){}};}});const routes=new Map(),sent=[];const contribution=new TerminalBackendContribution();contribution.processManager={get:()=>process};contribution.configure({registerChannelHandler:(path,handler)=>routes.set(path,handler)});
 routes.get('/services/terminals/:id')({id:'17'},{onMessage(){},onClose(fn){channelClosed=fn;},getWriteBuffer(){let value;return{writeString(chunk){value=encoded(chunk);return this;},commit(){sent.push(value);}};},close(){channelClosed?.();}});
 output.emit('data','start \ud83d');await new Promise(done=>setTimeout(done,40));assert.equal(sent.join(''),'start ');
 output.emit('data','\ude42 end');processClosed();assert.equal(sent.join(''),'start 🙂 end');
});
test('actual terminal RPC encoding preserves supplementary characters at timed and close-flush boundaries',{timeout:10000},async()=>{
 for(const flush of [false,true]){const stream=new StringBufferingStream({maxChunkSize:4,emitInterval:1}),chunks=[];let finish;const completed=new Promise(resolve=>{finish=resolve;});stream.onData(chunk=>{chunks.push(encoded(chunk));if(chunks.join('').length>=10)finish();});stream.push('aaa🙂bc🙂d');
  if(flush)stream.flush();await completed;
  assert.equal(chunks.join(''),'aaa🙂bc🙂d');assert.ok(chunks.every(chunk=>chunk.length<=4));stream.dispose();}
});
test('terminal flush preserves output pushed by a synchronous listener',{timeout:10000},async()=>{
 const stream=new StringBufferingStream({maxChunkSize:4,emitInterval:1}),chunks=[];let added=false,finish;const completed=new Promise(resolve=>{finish=resolve;});stream.onData(chunk=>{chunks.push(encoded(chunk));if(!added){added=true;stream.push('后🙂');}if(chunks.join('').length>=9)finish();});
 stream.push('aaa🙂b');stream.flush();await completed;assert.equal(chunks.join(''),'aaa🙂b后🙂');stream.dispose();
});
test('actual terminal close delivers output added during its final synchronous flush',()=>{
 require('reflect-metadata');const {EventEmitter}=require('node:events'),{TerminalBackendContribution}=require('@theia/terminal/lib/node/terminal-backend-contribution'),{TerminalProcess}=require('@theia/process/lib/node');
 const output=new EventEmitter();output.dispose=()=>{};const process=Object.create(TerminalProcess.prototype);process.createOutputStream=()=>output;process.write=()=>{};let processClosed,channelClosed;
 Object.defineProperty(process,'onClose',{value:fn=>{processClosed=fn;return{dispose(){}};}});const routes=new Map(),sent=[];const contribution=new TerminalBackendContribution();contribution.processManager={get:()=>process};contribution.configure({registerChannelHandler:(path,handler)=>routes.set(path,handler)});
 routes.get('/services/terminals/:id')({id:'17'},{onMessage(){},onClose(fn){channelClosed=fn;},getWriteBuffer(){let value;return{writeString(chunk){value=encoded(chunk);return this;},commit(){sent.push(value);if(sent.length===1)output.emit('data','后🙂');}};},close(){channelClosed?.();}});
 output.emit('data','first');processClosed();assert.equal(sent.join(''),'first后🙂');
});
test('a reentrant flush cannot send newer terminal output ahead of the original buffered tail',()=>{
 const stream=new StringBufferingStream({maxChunkSize:2,emitInterval:1000}),chunks=[];let added=false;
 stream.onData(chunk=>{chunks.push(encoded(chunk));if(!added){added=true;stream.push('新');stream.flush();}});
 stream.push('ABCD');stream.flush();assert.equal(chunks.join(''),'ABCD新');stream.dispose();
});
test('installation is idempotent and byte buffering retains its original contract',()=>{
 const original=StringBufferingStream.prototype.emitBufferedChunk;adapter.installOn(StringBufferingStream.prototype);assert.equal(StringBufferingStream.prototype.emitBufferedChunk,original);
 const stream=new BufferBufferingStream({maxChunkSize:2}),chunks=[];stream.onData(chunk=>chunks.push(chunk));stream.push(Buffer.from([1,2,3]));stream.flush();assert.deepEqual(chunks.map(value=>[...value]),[[1,2],[3]]);stream.dispose();
});
test('actual terminal channel preserves a split emoji when the process closes',async()=>{
 require('reflect-metadata');const {EventEmitter}=require('node:events'),{TerminalBackendContribution}=require('@theia/terminal/lib/node/terminal-backend-contribution'),{TerminalProcess}=require('@theia/process/lib/node');
 const output=new EventEmitter();output.dispose=()=>{};const process=Object.create(TerminalProcess.prototype);process.createOutputStream=()=>output;process.write=()=>{};let processClosed,channelClosed;
 Object.defineProperty(process,'onClose',{value:fn=>{processClosed=fn;return{dispose(){}};}});const routes=new Map(),sent=[];const contribution=new TerminalBackendContribution();contribution.processManager={get:()=>process};contribution.configure({registerChannelHandler:(path,handler)=>routes.set(path,handler)});
 routes.get('/services/terminals/:id')({id:'17'},{onMessage(){},onClose(fn){channelClosed=fn;},getWriteBuffer(){let value;return{writeString(chunk){value=encoded(chunk);return this;},commit(){sent.push(value);}};},close(){channelClosed?.();}});
 const original='a'.repeat(262143)+'🙂tail';output.emit('data',original);processClosed();assert.equal(sent.join(''),original);assert.equal(sent.length,2);
});
test('actual terminal ring stream decodes a UTF-8 character across ring wrap',()=>{
 const {MultiRingBuffer,MultiRingBufferReadableStream}=require('@theia/process/lib/node/multi-ring-buffer'),ring=new MultiRingBuffer({size:8});ring.enq('abcdef');const reader=ring.getReader();assert.equal(ring.deq(reader),'abcdef');ring.enq('🙂');
 const stream=new MultiRingBufferReadableStream(ring,reader);stream.deq(-1);assert.equal(stream.read(),'🙂');stream.destroy();
});
test('actual terminal ring stream retains UTF-8 decoder state between one-byte reads',()=>{
 const {MultiRingBuffer,MultiRingBufferReadableStream}=require('@theia/process/lib/node/multi-ring-buffer'),ring=new MultiRingBuffer({size:16});ring.enq('A🙂中B');const reader=ring.getReader(),stream=new MultiRingBufferReadableStream(ring,reader);
 stream.deq(1);assert.equal(stream.read(),'A🙂中B');stream.destroy();
});
test('a wrapped terminal ring respects small reads without duplicating output',()=>{
 const {MultiRingBuffer,MultiRingBufferReadableStream}=require('@theia/process/lib/node/multi-ring-buffer');
 const ring=new MultiRingBuffer({size:8});ring.enq('abcdef');const reader=ring.getReader();assert.equal(ring.deq(reader,5),'abcde');ring.enq('ghij');
 const stream=new MultiRingBufferReadableStream(ring,reader),chunks=[];stream.more=true;stream.push=value=>{chunks.push(Buffer.from(value));return true;};stream.deq(1);
 assert.equal(Buffer.concat(chunks).toString(),'fghij');assert.ok(chunks.every(chunk=>chunk.length===1));stream.destroy();
});
test('terminal ring advances only readers whose unread output was overwritten',()=>{
 const {MultiRingBuffer}=require('@theia/process/lib/node/multi-ring-buffer'),ring=new MultiRingBuffer({size:8});ring.enq('abcdef');
 const fast=ring.getReader(),slow=ring.getReader();assert.equal(ring.deq(fast,5),'abcde');assert.equal(ring.deq(slow,1),'a');ring.enq('ghij');
 assert.equal(ring.deq(fast,1),'f');assert.equal(ring.deq(fast),'ghij');assert.equal(ring.deq(slow),'cdefghij');
});
test('terminal ring preserves each reader through repeated wraps and small reads',()=>{
 const {MultiRingBuffer}=require('@theia/process/lib/node/multi-ring-buffer'),ring=new MultiRingBuffer({size:8});
 const readers=[ring.getReader(),ring.getReader()],expected=['',''];let state=13;
 const next=()=>{state=(state*1664525+1013904223)>>>0;return state;};
 for(let i=0;i<150;i++){
  const chunk=String.fromCharCode(97+i%26).repeat(next()%4+1);ring.enq(chunk);
  for(let n=0;n<readers.length;n++)expected[n]=(expected[n]+chunk).slice(-8);
  for(let n=0;n<readers.length;n++)if(next()%3){const size=next()%3+1,actual=ring.deq(readers[n],size,'latin1');assert.equal(actual,expected[n].slice(0,size)||undefined);expected[n]=expected[n].slice(size);}
 }
 for(let n=0;n<readers.length;n++)assert.equal(ring.deq(readers[n],-1,'latin1'),expected[n]||undefined);
});
test('independent terminal ring readers retain their own decoder state',()=>{
 const {MultiRingBuffer,MultiRingBufferReadableStream}=require('@theia/process/lib/node/multi-ring-buffer'),ring=new MultiRingBuffer({size:32});ring.enq('A🙂中B');
 const first=new MultiRingBufferReadableStream(ring,ring.getReader()),second=new MultiRingBufferReadableStream(ring,ring.getReader());first.deq(1);second.deq(3);
 assert.equal(first.read(),'A🙂中B');assert.equal(second.read(),'A🙂中B');first.destroy();second.destroy();
});
test('actual terminal channel receives Unicode through the wrapped ring stream',{timeout:10000},async()=>{
 require('reflect-metadata');const {MultiRingBuffer}=require('@theia/process/lib/node/multi-ring-buffer'),{TerminalBackendContribution}=require('@theia/terminal/lib/node/terminal-backend-contribution'),{TerminalProcess}=require('@theia/process/lib/node');
 const ring=new MultiRingBuffer({size:8});ring.enq('abcdef');const advance=ring.getReader();assert.equal(ring.deq(advance),'abcdef');ring.closeReader(advance);
 // A stream created before the output waits at the ring's current tail; drain
 // the old prefix before sending the wrapped character to the channel.
 const output=ring.getStream();let ready;const drained=new Promise(resolve=>{ready=resolve;});output.once('data',value=>{assert.equal(value,'abcdef');output.pause();ready();});await drained;
 const process=Object.create(TerminalProcess.prototype);process.createOutputStream=()=>output;process.write=()=>{};let processClosed,channelClosed,deliver;const received=new Promise(resolve=>{deliver=resolve;});Object.defineProperty(process,'onClose',{value:fn=>{processClosed=fn;return{dispose(){}};}});
 const routes=new Map(),sent=[];const contribution=new TerminalBackendContribution();contribution.processManager={get:()=>process};contribution.configure({registerChannelHandler:(path,handler)=>routes.set(path,handler)});
 routes.get('/services/terminals/:id')({id:'17'},{onMessage(){},onClose(fn){channelClosed=fn;},getWriteBuffer(){let value;return{writeString(chunk){value=encoded(chunk);return this;},commit(){sent.push(value);deliver();}};},close(){channelClosed?.();}});
 output.resume();ring.enq('🙂');await received;processClosed();assert.equal(sent.join(''),'🙂');
});
test('ring stream respects its configured decoder for non-UTF-8 readers',()=>{
 const {MultiRingBuffer,MultiRingBufferReadableStream}=require('@theia/process/lib/node/multi-ring-buffer'),ring=new MultiRingBuffer({size:32});ring.enq('A中B','utf16le');
 const stream=new MultiRingBufferReadableStream(ring,ring.getReader(),'utf16le');stream.deq(1);assert.equal(stream.read(),'A中B');stream.destroy();
});
test('a real PTY preserves unread output through a wrapped ring and one-byte reads',{skip:process.platform!=='darwin',timeout:10000},async t=>{
 require('reflect-metadata');const {MultiRingBuffer,MultiRingBufferReadableStream}=require('@theia/process/lib/node/multi-ring-buffer'),{TerminalProcess}=require('@theia/process/lib/node');
 const ring=new MultiRingBuffer({size:8}),receiver=Object.assign(Object.create(TerminalProcess.prototype),{emitOnStarted(){},emitOnClose(){},onTerminalExit(){}});
 const created=receiver.createPseudoTerminal('/bin/sh',{args:['-c','stty -echo; printf abcdef; IFS= read -r line; printf ghij; IFS= read -r line'],options:{name:'xterm',cols:80,rows:24,env:{PATH:'/usr/bin:/bin',TERM:'xterm'}}},ring);
 let exited=false,stage=0,reader,received='';t.after(()=>{created.inputStream.destroy();if(!exited)created.terminal.kill();});
 let resolve,reject;const completed=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
 created.terminal.onData(data=>{try{received+=data;
  if(stage===0&&received.includes('abcdef')){assert.equal(received,'abcdef');reader=ring.getReader();assert.equal(ring.deq(reader,5),'abcde');stage=1;received='';created.terminal.write('next\n');}
  else if(stage===1&&received.includes('ghij')){assert.equal(received,'ghij');const stream=new MultiRingBufferReadableStream(ring,reader),chunks=[];stream.more=true;stream.push=value=>{chunks.push(Buffer.from(value));return true;};stream.deq(1);assert.equal(Buffer.concat(chunks).toString(),'fghij');assert.ok(chunks.every(chunk=>chunk.length===1));stream.destroy();stage=2;created.terminal.write('done\n');}
 }catch(error){reject(error);}});
 created.terminal.onExit(({exitCode})=>{exited=true;if(stage===2&&exitCode===0)resolve();else reject(Error(`Unexpected PTY exit: ${exitCode}, stage ${stage}`));});
 await completed;
});
test('real Theia macOS PTY carries a wrapped emoji through the terminal channel',{skip:process.platform!=='darwin',timeout:12000},async t=>{
 require('reflect-metadata');const {MultiRingBuffer}=require('@theia/process/lib/node/multi-ring-buffer'),{TerminalProcess}=require('@theia/process/lib/node'),{TerminalBackendContribution}=require('@theia/terminal/lib/node/terminal-backend-contribution');
 require('../../ynx-workbench/lib/macos-bash-input').install(TerminalProcess.prototype,'darwin');const ring=new MultiRingBuffer({size:64});
 const receiver=Object.assign(Object.create(TerminalProcess.prototype),{ringBuffer:ring,emitOnStarted(){},emitOnClose(){},onTerminalExit(){}});let closed=false;
 const created=receiver.createPseudoTerminal('/bin/bash',{args:['--noprofile','--norc'],options:{name:'xterm',cols:120,rows:24,env:{PATH:'/usr/bin:/bin',TERM:'xterm',PS1:'',LC_ALL:'en_US.UTF-8'}}},ring);receiver.terminal=created.terminal;t.after(()=>{created.inputStream.destroy();if(!closed)created.terminal.kill();});
 let processClosed,channelClosed,input,state='ready',received='',padding='',headAtEmoji;Object.defineProperty(receiver,'onClose',{value:fn=>{processClosed=fn;return{dispose(){}};}});
 const routes=new Map(),contribution=new TerminalBackendContribution();contribution.processManager={get:()=>receiver};contribution.configure({registerChannelHandler:(path,handler)=>routes.set(path,handler)});
 let resolve,reject;const completion=new Promise((ok,fail)=>{resolve=ok;reject=fail;});const send=value=>input(()=>({readString:()=>value}));
 const sendEmoji=()=>{headAtEmoji=ring.head;state='emoji';received='';send("printf '%s' '🙂'; printf '__YNX_END__\\n'\n");};
 routes.get('/services/terminals/:id')({id:'17'},{onMessage(fn){input=fn;},onClose(fn){channelClosed=fn;},getWriteBuffer(){let value;return{writeString(chunk){value=encoded(chunk);return this;},commit(){
  try{received+=value;if(state==='ready'&&/(?:^|\r?\n)__YNX_READY__\r?\n/.test(received)){
   const length=(62-((ring.head+1)%64)+64)%64;padding='a'.repeat(length);received='';if(!length)sendEmoji();else{state='padding';send("printf '%s' '"+padding+"'\n");}
  }else if(state==='padding'&&received.includes(padding))sendEmoji();
  else if(state==='emoji'&&received.includes('__YNX_END__')){assert.equal(headAtEmoji,61);assert.match(received,/🙂__YNX_END__/);state='exit';send('exit\n');}}
  catch(error){reject(error);}
 }};},close(){channelClosed?.();}});
 created.terminal.onExit(({exitCode,signal})=>{closed=true;processClosed?.();if(state!=='exit'||exitCode!==0)reject(Error(`Unexpected PTY exit: ${exitCode}, ${signal}, ${state}`));else resolve();});
 send("stty -echo; printf '__YNX_READY__\\n'\n");await completion;
});
test('reconnected terminal channel replays retained Unicode across the ring boundary',{timeout:10000},async()=>{
 require('reflect-metadata');const {MultiRingBuffer}=require('@theia/process/lib/node/multi-ring-buffer'),{TerminalBackendContribution}=require('@theia/terminal/lib/node/terminal-backend-contribution'),{TerminalProcess}=require('@theia/process/lib/node');
 const ring=new MultiRingBuffer({size:8}),process=Object.create(TerminalProcess.prototype);process.createOutputStream=()=>ring.getStream();process.write=()=>{};Object.defineProperty(process,'onClose',{value:()=>({dispose(){}})});
 const routes=new Map(),contribution=new TerminalBackendContribution();contribution.processManager={get:()=>process};contribution.configure({registerChannelHandler:(path,handler)=>routes.set(path,handler)});
 function connect(){let closeListener,deliver;const received=new Promise(resolve=>{deliver=resolve;}),parts=[];const channel={onMessage(){},onClose(fn){closeListener=fn;},getWriteBuffer(){let value;return{writeString(chunk){value=encoded(chunk);return this;},commit(){parts.push(value);deliver();}};},close(){closeListener?.();}};routes.get('/services/terminals/:id')({id:'17'},channel);return{channel,parts,received};}
 const first=connect();ring.enq('abcdef');await first.received;assert.equal(first.parts.join(''),'abcdef');first.channel.close();
 ring.enq('🙂');const second=connect();await second.received;assert.equal(second.parts.join(''),'cdef🙂');second.channel.close();
});
