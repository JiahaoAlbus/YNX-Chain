import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const require=createRequire(import.meta.url),compiled={exports:{}};
const moduleRequire=id=>{
 if(id==='../../common/plugin-api-rpc')return{MAIN_RPC_CONTEXT:{FILE_SYSTEM_EXT:'fs'}};
 if(id==='@theia/filesystem/lib/browser/file-service')return{FileService:class {}};
 return require(id);
};
vm.runInNewContext(readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/file-system-main-impl'),'utf8'),{module:compiled,exports:compiled.exports,require:moduleRequire,console});
const {FileSystemMainImpl}=compiled.exports,{URI:VSCodeURI}=require('@theia/core/shared/vscode-uri'),URI=require('@theia/core/lib/common/uri').default;
const {BinaryBuffer}=require('@theia/core/lib/common/buffer'),{install}=require('../../ynx-workbench/lib/windows-identified-extension');
const digest=data=>createHash('sha256').update(data).digest('hex'),rawUri=VSCodeURI.parse('file:///C:/project/main.cpp').toJSON();
const context={mode:'local',platform:'win32',workspaceUri:'file:///C:/project'},helpers={toUri:raw=>new URI(VSCodeURI.revive(raw)),wrap:value=>BinaryBuffer.wrap(value),crypto:webcrypto,isConflict:error=>error?.code==='CONFLICT',
 isNotFound:error=>error?.code==='NOT_FOUND',isDenied:error=>error?.code==='DENIED',fileError:(kind,original)=>Object.assign(Error(original.message),{name:kind==='missing'?'EntryNotFound':'NoPermissions'})};
function fixture(){
 let identity='a',bytes=Buffer.from('original'),saves=0,reads=0,releases=0,lose=false,onRead,releaseError=false;const leases=new Map();
 const rpc={async read(path){assert.equal(path,'main.cpp');reads++;const token=randomUUID(),sha256=digest(bytes);leases.set(token,{identity,sha256});const row={content:bytes.toString('base64'),sha256,lease:token};onRead?.();return row;},
  async save(path,expected,token,encoded){saves++;const lease=leases.get(token);leases.delete(token);if(!lease||lease.identity!==identity||lease.sha256!==expected||digest(bytes)!==expected)throw Object.assign(Error('changed'),{code:'CONFLICT'});
   bytes=Buffer.from(encoded,'base64');if(lose)throw Error('receipt lost');const next=randomUUID(),sha256=digest(bytes);leases.set(next,{identity,sha256});return{lease:next,sha256};},
  async release(token){releases++;leases.delete(token);if(releaseError)throw Error('release lost');return{released:true};}};
 const obj=Object.create(FileSystemMainImpl.prototype);let fallback=0;obj._fileService={async writeFile(){fallback++;}};
 return{obj,rpc,context:{async getContext(){return context;}},replace(value){identity=randomUUID();bytes=Buffer.from(value);},afterRead(fn){onRead=fn;},lose(){lose=true;},failRelease(){releaseError=true;},get bytes(){return bytes;},get saves(){return saves;},get reads(){return reads;},get releases(){return releases;},get fallback(){return fallback;}};
}
test('actual Theia extension write binds the current original and releases the confirmed successor',async()=>{
 const f=fixture(),undo=install(FileSystemMainImpl.prototype,f.context,f.rpc,helpers);
 try{await f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('edited')));await new Promise(resolve=>setImmediate(resolve));assert.equal(f.bytes.toString(),'edited');assert.equal(f.reads,1);assert.equal(f.saves,1);assert.equal(f.releases,1);assert.equal(f.fallback,0);}finally{undo();}
});
test('same-content replacement after extension admission is a conflict and never overwritten',async()=>{
 const f=fixture(),undo=install(FileSystemMainImpl.prototype,f.context,f.rpc,helpers);f.afterRead(()=>f.replace('original'));
 try{await assert.rejects(f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('edited'))),/changed before the extension write/);assert.equal(f.bytes.toString(),'original');assert.equal(f.saves,1);assert.equal(f.fallback,0);}finally{undo();}
});
test('concurrent extension writes cannot both overwrite the same observed version',async()=>{
 const f=fixture(),oldRead=f.rpc.read;let count=0,release;const barrier=new Promise(resolve=>release=resolve);
 f.rpc.read=async path=>{const row=await oldRead(path);if(++count===2)release();await barrier;return row;};
 const undo=install(FileSystemMainImpl.prototype,f.context,f.rpc,helpers);
 try{const result=await Promise.allSettled([f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('one'))),f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('two')))]);
  assert.equal(result.filter(row=>row.status==='fulfilled').length,1);assert.equal(result.filter(row=>row.status==='rejected').length,1);assert.ok(['one','two'].includes(f.bytes.toString()));assert.equal(f.saves,2);assert.equal(f.fallback,0);
 }finally{undo();}
});
test('an extension write leaves an earlier editor identity unable to overwrite the new content',async()=>{
 const f=fixture(),editor=await f.rpc.read('main.cpp'),undo=install(FileSystemMainImpl.prototype,f.context,f.rpc,helpers);
 try{await f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('extension edit')));
  await assert.rejects(f.rpc.save('main.cpp',editor.sha256,editor.lease,Buffer.from('stale editor').toString('base64')),{code:'CONFLICT'});
  assert.equal(f.bytes.toString(),'extension edit');assert.equal(f.fallback,0);
 }finally{undo();}
});
test('extension write freezes its input before asynchronous project lookup',async()=>{
 const f=fixture();let resume;const gate=new Promise(resolve=>resume=resolve),slow={async getContext(){await gate;return context;}};
 const undo=install(FileSystemMainImpl.prototype,slow,f.rpc,helpers),content=BinaryBuffer.wrap(Buffer.from('original input'));
 try{const writing=f.obj.$writeFile(rawUri,content);content.buffer.fill(0x78);resume();await writing;assert.equal(f.bytes.toString(),'original input');}finally{undo();}
});
test('project change before extension dispatch releases the original lease without writing',async()=>{
 const f=fixture();let calls=0;const moving={async getContext(){return ++calls===1?context:{...context,workspaceUri:'file:///C:/other'};}};
 const undo=install(FileSystemMainImpl.prototype,moving,f.rpc,helpers);
 try{await assert.rejects(f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('edited'))),/project changed/);assert.equal(f.bytes.toString(),'original');assert.equal(f.saves,0);assert.equal(f.releases,1);}finally{undo();}
});
test('same-path project identity replacement before extension dispatch keeps the original file',async()=>{
 const f=fixture(),current={...context,workspace:'C:\\project',projectId:'original'};f.afterRead(()=>{current.projectId='replacement';});
 const undo=install(FileSystemMainImpl.prototype,{async getContext(){return current;}},f.rpc,helpers);
 try{await assert.rejects(f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('edited'))),/project changed/);assert.equal(f.bytes.toString(),'original');assert.equal(f.saves,0);assert.equal(f.releases,1);assert.equal(f.fallback,0);}finally{undo();}
});
test('actual workspace.fs rejects a same-path project replacement before write',async()=>{
 const {FileSystemExtImpl}=require('@theia/plugin-ext/lib/plugin/file-system-ext-impl'),f=fixture(),current={...context,workspace:'C:\\project',projectId:'original'};
 f.afterRead(()=>{current.projectId='replacement';});const undo=install(FileSystemMainImpl.prototype,{async getContext(){return current;}},f.rpc,helpers),ext=new FileSystemExtImpl({getProxy:()=>({$writeFile:(uri,bytes)=>f.obj.$writeFile(uri,bytes)})});
 try{await assert.rejects(ext.fileSystem.writeFile(VSCodeURI.revive(rawUri),Buffer.from('edited')),/project changed/);assert.equal(f.bytes.toString(),'original');assert.equal(f.saves,0);assert.equal(f.releases,1);assert.equal(f.fallback,0);}finally{ext.dispose();undo();}
});
test('an unknown extension write is dispatched once even if the host wrote',async()=>{
 const f=fixture(),undo=install(FileSystemMainImpl.prototype,f.context,f.rpc,helpers);f.lose();
 try{await assert.rejects(f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('edited'))),/receipt lost/);assert.equal(f.bytes.toString(),'edited');assert.equal(f.saves,1);assert.equal(f.fallback,0);}finally{undo();}
});
test('a lost release cannot turn a confirmed extension write into a retryable failure',async()=>{
 const f=fixture(),undo=install(FileSystemMainImpl.prototype,f.context,f.rpc,helpers);f.failRelease();
 try{await f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('edited')));await new Promise(resolve=>setImmediate(resolve));assert.equal(f.bytes.toString(),'edited');assert.equal(f.saves,1);assert.equal(f.releases,1);}finally{undo();}
});
test('missing original and invalid project context cannot fall through to an ordinary path write',async()=>{
 const f=fixture(),missing=Error('missing');f.rpc.read=async()=>{throw missing;};const undo=install(FileSystemMainImpl.prototype,f.context,f.rpc,helpers);
 try{await assert.rejects(f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('edited'))),error=>error===missing);assert.equal(f.fallback,0);}finally{undo();}
 const undo2=install(FileSystemMainImpl.prototype,{async getContext(){return{mode:'local',platform:'win32'};}},f.rpc,helpers);
 try{await assert.rejects(f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('edited'))),/binding is unavailable/);assert.equal(f.fallback,0);}finally{undo2();}
});
test('extension API distinguishes confirmed missing and denied originals',async()=>{
 for(const [code,name] of [['NOT_FOUND','EntryNotFound'],['DENIED','NoPermissions']]){
  const f=fixture();f.rpc.read=async()=>{throw Object.assign(Error('original unavailable'),{code});};const undo=install(FileSystemMainImpl.prototype,f.context,f.rpc,helpers);
  try{await assert.rejects(f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('edit'))),error=>error.name===name);assert.equal(f.fallback,0);assert.equal(f.saves,0);}finally{undo();}
 }
});
test('actual extension workspace.fs receives distinct missing and denied error codes',async()=>{
 const {FileSystemExtImpl}=require('@theia/plugin-ext/lib/plugin/file-system-ext-impl');
 for(const [code,expected] of [['NOT_FOUND','FileNotFound'],['DENIED','NoPermissions']]){
  const f=fixture();f.rpc.read=async()=>{throw Object.assign(Error('original unavailable'),{code});};const undo=install(FileSystemMainImpl.prototype,f.context,f.rpc,helpers);
  const ext=new FileSystemExtImpl({getProxy:()=>({$writeFile:(uri,bytes)=>f.obj.$writeFile(uri,bytes)})});
  try{await assert.rejects(ext.fileSystem.writeFile(VSCodeURI.revive(rawUri),Buffer.from('edit')),error=>error.code===expected);assert.equal(f.fallback,0);assert.equal(f.saves,0);}
  finally{ext.dispose();undo();}
 }
});
test('actual workspace.fs reports prewrite save denial without changing the original',async()=>{
 const {FileSystemExtImpl}=require('@theia/plugin-ext/lib/plugin/file-system-ext-impl');const f=fixture();let attempts=0;
 f.rpc.save=async()=>{attempts++;throw Object.assign(Error('permission denied'),{code:'DENIED'});};
 const undo=install(FileSystemMainImpl.prototype,f.context,f.rpc,helpers),ext=new FileSystemExtImpl({getProxy:()=>({$writeFile:(uri,bytes)=>f.obj.$writeFile(uri,bytes)})});
 try{await assert.rejects(ext.fileSystem.writeFile(VSCodeURI.revive(rawUri),Buffer.from('edit')),error=>error.code==='NoPermissions');assert.equal(attempts,1);assert.equal(f.bytes.toString(),'original');assert.equal(f.fallback,0);}
 finally{ext.dispose();undo();}
});
test('ambiguous Unicode root casing cannot fall through to a path-only extension write',async()=>{
 const f=fixture(),uri=VSCodeURI.parse('file:///C:/k/main.cpp').toJSON();
 const undo=install(FileSystemMainImpl.prototype,{async getContext(){return{mode:'local',platform:'win32',workspaceUri:'file:///C:/%E2%84%AA'};}},f.rpc,helpers);
 try{await assert.rejects(f.obj.$writeFile(uri,BinaryBuffer.wrap(Buffer.from('edited'))),/casing cannot be confirmed/);assert.equal(f.fallback,0);assert.equal(f.reads,0);assert.equal(f.saves,0);}finally{undo();}
});
test('length-changing Unicode folding cannot fall through to a path-only extension write',async()=>{
 const f=fixture(),uri=VSCodeURI.parse('file:///C:/i%CC%87/main.cpp').toJSON();
 const undo=install(FileSystemMainImpl.prototype,{async getContext(){return{mode:'local',platform:'win32',workspaceUri:'file:///C:/%C4%B0'};}},f.rpc,helpers);
 try{await assert.rejects(f.obj.$writeFile(uri,BinaryBuffer.wrap(Buffer.from('edited'))),/casing cannot be confirmed/);assert.equal(f.fallback,0);assert.equal(f.reads,0);assert.equal(f.saves,0);}finally{undo();}
});
test('hosted extension file writes retain the original framework path',async()=>{
 const f=fixture(),undo=install(FileSystemMainImpl.prototype,{async getContext(){return{mode:'hosted'};}},f.rpc,helpers);
 try{await f.obj.$writeFile(rawUri,BinaryBuffer.wrap(Buffer.from('edited')));assert.equal(f.fallback,1);assert.equal(f.reads,0);}finally{undo();}
});
