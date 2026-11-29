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
test('actual terminal RPC encoding preserves supplementary characters at timed and close-flush boundaries',{timeout:2000},async()=>{
 for(const flush of [false,true]){const stream=new StringBufferingStream({maxChunkSize:4,emitInterval:1}),chunks=[];let finish;const completed=new Promise(resolve=>{finish=resolve;});stream.onData(chunk=>{chunks.push(encoded(chunk));if(chunks.join('').length>=10)finish();});stream.push('aaa🙂bc🙂d');
  if(flush)stream.flush();await completed;
  assert.equal(chunks.join(''),'aaa🙂bc🙂d');assert.ok(chunks.every(chunk=>chunk.length<=4));stream.dispose();}
});
test('terminal flush preserves output pushed by a synchronous listener',{timeout:2000},async()=>{
 const stream=new StringBufferingStream({maxChunkSize:4,emitInterval:1}),chunks=[];let added=false,finish;const completed=new Promise(resolve=>{finish=resolve;});stream.onData(chunk=>{chunks.push(encoded(chunk));if(!added){added=true;stream.push('后🙂');}if(chunks.join('').length>=9)finish();});
 stream.push('aaa🙂b');stream.flush();await completed;assert.equal(chunks.join(''),'aaa🙂b后🙂');stream.dispose();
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
