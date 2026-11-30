import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
// Execute the installed Theia FileResource source without browser-only dialog
// modules; actual rendering and Windows filesystem semantics remain untested.
const compiled = { exports: {} };
const fileResourceRequire = id => {
 if (id === '../common/files') return require('@theia/filesystem/lib/common/files');
 if (id === './file-service') return {FileService:class {},TextFileOperationError:class extends Error {}};
 if (id === '@theia/core/lib/browser/dialogs') return {};
 if (id === '@theia/core/lib/browser/label-provider') return {LabelProvider:class {}};
 if (id === '../common/filesystem-preferences') return {};
 if (id === '@theia/core/lib/browser/frontend-application-state') return {FrontendApplicationStateService:class {}};
 if (id === '@theia/core') return {nls:{localize:(_key,value)=>value}};
 return require(id);
};
vm.runInNewContext(readFileSync(require.resolve('@theia/filesystem/lib/browser/file-resource'),'utf8'),{module:compiled,exports:compiled.exports,require:fileResourceRequire,console});
const { FileResource } = compiled.exports;
const URI = require('@theia/core/lib/common/uri').default;
const { EncodingService } = require('@theia/core/lib/common/encoding-service');
const { BinaryBuffer, BinaryBufferReadable } = require('@theia/core/lib/common/buffer');
const { toStream, consumeStream, Readable } = require('@theia/core/lib/common/stream');
const { Resource, ResourceError, DefaultResourceProvider } = require('@theia/core/lib/common/resource');
const { protectResource, projectRelative, install, createConflictNotifier } = require('../../ynx-workbench/lib/windows-identified-editor');
const helpers = { BinaryBuffer, BinaryBufferReadable, toStream, readableToString: Readable.toString, crypto: webcrypto };
const digest = data => createHash('sha256').update(data).digest('hex');
function fixture(input = Buffer.from('original')) {
 let bytes=Buffer.from(input),identity='original',saveCount=0,releaseCount=0,loseReply=false; const leases=new Map();
 const rpc={
  async read(path){assert.equal(path,'main.cpp');const lease=randomUUID(),row={identity,sha256:digest(bytes)};leases.set(lease,row);return{content:bytes.toString('base64'),sha256:row.sha256,lease};},
  async save(path,expected,lease,encoded){saveCount++;const row=leases.get(lease);leases.delete(lease);if(!row||row.identity!==identity||row.sha256!==expected||digest(bytes)!==expected)throw Error('original file changed');
   bytes=Buffer.from(encoded,'base64');if(loseReply)throw Error('reply lost');const next=randomUUID(),sha256=digest(bytes);leases.set(next,{identity,sha256});return{lease:next,sha256};},
  async release(token){releaseCount++;if(!leases.delete(token))throw Error('identity unavailable');return{released:true};},
 };
 const event=()=>({dispose(){}}),service={encodingService:new EncodingService(),preferences:{'files.autoGuessEncoding':false},
  onDidFilesChange:event,onDidRunOperation:event,onDidChangeFileSystemProviderCapabilities:event,onDidChangeFileSystemProviderReadOnlyMessage:event,watch:event,hasCapability:()=>false,
  async getReadEncoding(_uri,opts,detected){return opts.encoding||detected||'utf8';},async getEncodingForResource(_uri,preferred){return preferred||'utf8';},async resolve(){return{mtime:1};}};
 function raw(){const uri=new URI('file:///C:/project/main.cpp');return new FileResource(uri,service,{readOnly:false,shouldOpenAsText:async()=>true,shouldOverwrite:async()=>true});}
 function open(){return protectResource(raw(),'main.cpp',rpc,helpers);}
 return{open,raw,rpc,replace(value){identity=randomUUID();bytes=Buffer.from(value);},lose(){loseReply=true;},get bytes(){return bytes;},get saveCount(){return saveCount;},get releaseCount(){return releaseCount;}};
}
test('real Theia FileResource reads and saves the original identity repeatedly',async()=>{
 const f=fixture(),r=f.open();assert.equal(await r.readContents(),'original');const version=r.version;
 await r.saveContents('first',{version});assert.equal(f.bytes.toString(),'first');await r.saveContents('second');assert.equal(f.bytes.toString(),'second');assert.equal(f.saveCount,2);
 r.dispose();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.releaseCount,1);
});
test('same-content file replacement cannot be authorized by another resource read',async()=>{
 const f=fixture(),a=f.open(),b=f.open();assert.equal(await a.readContents(),'original');f.replace('original');assert.equal(await b.readContents(),'original');
 await assert.rejects(a.saveContents('must not overwrite'),/changed/);assert.equal(f.bytes.toString(),'original');assert.equal(f.saveCount,1);a.dispose();b.dispose();
});
test('an unresolved save cannot be replayed after the host actually wrote',async()=>{
 const f=fixture(),r=f.open();await r.readContents();f.lose();await assert.rejects(r.saveContents('new'),/reply lost/);assert.equal(f.bytes.toString(),'new');
 await assert.rejects(r.saveContents('again'),/read before saving/);assert.equal(f.saveCount,1);r.dispose();
});
test('a proven prewrite conflict preserves edits and allows an explicit reread',async()=>{
 const f=fixture(),r=f.raw(),marker=Error('conflict'),notices=[];let first=true;
 const rpc={...f.rpc,async save(...args){if(first){first=false;throw marker;}return f.rpc.save(...args);}};
 protectResource(r,'main.cpp',rpc,{...helpers,isConflict:error=>error===marker,onConflict:(uri,text)=>notices.push([uri.toString(),text])});await r.readContents();
 await assert.rejects(r.saveContents('edit'),/editor changes remain open/);assert.equal(f.bytes.toString(),'original');
 assert.deepEqual(notices,[[r.uri.toString(),'edit']]);
 await assert.rejects(r.saveContents('edit'),/read before saving/);await r.readContents();await r.saveContents('edit');assert.equal(f.bytes.toString(),'edit');r.dispose();
});
test('a proven prewrite denial preserves the editor and permits an explicit reread',async()=>{
 const {FileOperationError}=require('@theia/filesystem/lib/common/files');const f=fixture(),r=f.raw(),marker=Error('denied');let first=true;
 const rpc={...f.rpc,async save(...args){if(first){first=false;throw marker;}return f.rpc.save(...args);}};
 protectResource(r,'main.cpp',rpc,{...helpers,isDenied:error=>error===marker,denied:()=>new FileOperationError('permission denied',6)});await r.readContents();
 await assert.rejects(r.saveContents('edit'),error=>error instanceof FileOperationError&&error.fileOperationResult===6);assert.equal(f.bytes.toString(),'original');
 await assert.rejects(r.saveContents('edit'),/read before saving/);await r.readContents();await r.saveContents('edit');assert.equal(f.bytes.toString(),'edit');r.dispose();
});
test('conflict recovery is user-selected, durably delegated once, and not repeated after an unknown receipt',async()=>{
 const notes=[],calls=[];let choose;const messages={warn(message,action){notes.push(message);return action?new Promise(resolve=>choose=resolve):Promise.resolve();},info(message){notes.push(message);}};
 const notifier=createConflictNotifier(messages,{async createRecoveryCopy(text,name){calls.push([text,name]);throw Error('receipt lost');}});
 const uri=new URI('file:///C:/project/main.cpp');notifier.notify(uri,'unsaved');notifier.notify(uri,'different');await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls.length,0);choose('Open Recovery Copy');await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(calls,[['unsaved','main.cpp']]);
 notifier.notify(uri,'again');await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.length,1);assert.ok(notes.some(value=>value.includes('unconfirmed')));notifier.dispose();
});
test('a save-conflict recovery choice cannot target a replacement project at the same path',async()=>{
 const current={mode:'local',platform:'win32',workspaceUri:'file:///C:/project',projectId:'original'},binding={...current},notes=[];let choose,copies=0;
 const messages={warn(message,action){notes.push(message);return action?new Promise(resolve=>choose=resolve):Promise.resolve();},info(){}};
 const notifier=createConflictNotifier(messages,{async createRecoveryCopy(){copies++;}}, {}, {async getContext(){return current;}}),uri=new URI('file:///C:/project/main.cpp');
 notifier.notify(uri,'unsaved',binding);await new Promise(resolve=>setImmediate(resolve));current.projectId='replacement';choose('Open Recovery Copy');await new Promise(resolve=>setImmediate(resolve));
 assert.equal(copies,0);assert.ok(notes.some(value=>value.includes('could not be opened')));notifier.dispose();
});
test('the identified editor passes its original project to the selected recovery copy',async()=>{
 const f=fixture(),current={mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project',projectId:'original'},marker=Error('conflict'),calls=[];let choose;
 const context={async getContext(){return current;}},messages={warn(_message,action){return action?new Promise(resolve=>choose=resolve):Promise.resolve();},info(){}};
 const notifier=createConflictNotifier(messages,{async createRecoveryCopy(text,name,id,verify){await verify();calls.push([text,name,id]);}}, {},context);
 const resolver={async resolve(){return f.raw();}},undo=install(resolver,context,{...f.rpc,async save(){throw marker;}},{...helpers,isConflict:error=>error===marker,onConflict:notifier.notify});
 const resource=await resolver.resolve(new URI('file:///C:/project/main.cpp'));await resource.readContents();await assert.rejects(resource.saveContents('unsaved'),/editor changes remain open/);
 await new Promise(resolve=>setImmediate(resolve));choose('Open Recovery Copy');await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,[['unsaved','main.cpp','original']]);assert.equal(f.bytes.toString(),'original');resource.dispose();notifier.dispose();undo();
});
test('original UTF-16 BOM and encoding survive an identified editor save',async()=>{
 const f=fixture(Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from('原文','utf16le')])),r=f.open();assert.equal(await r.readContents(),'原文');
 await r.saveContents('新文');assert.deepEqual(f.bytes,Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from('新文','utf16le')]));r.dispose();
});
test('identified streams and older editor versions retain their own authority',async()=>{
 const f=fixture(),r=f.open();const stream=await r.readStream();assert.equal(await consumeStream(stream,parts=>parts.join('')),'original');const old=r.version;
 assert.equal(await r.readContents(),'original');await assert.rejects(r.saveContents('stale',{version:old}),/version changed/);assert.equal(f.saveCount,0);r.dispose();
});
test('Theia Resource.save carries the editor version through a streamed save',async()=>{
 const f=fixture(),r=f.open();await r.readContents();const version=r.version;
 await Resource.save(r,{content:Readable.fromString('streamed edit'),contentLength:13,options:{version}});
 assert.equal(f.bytes.toString(),'streamed edit');assert.equal(f.saveCount,1);r.dispose();
});
test('only a confirmed missing original becomes the framework not-found error',async()=>{
 const f=fixture(),r=f.raw(),marker=Error('confirmed missing');
 protectResource(r,'main.cpp',{async read(){throw marker;},async release(){}},{...helpers,isNotFound:error=>error===marker,notFound:(uri,error)=>ResourceError.NotFound({message:error.message,data:{uri}})});
 await assert.rejects(r.readContents(),error=>ResourceError.NotFound.is(error));r.dispose();
 const other=f.raw(),denied=Error('permission denied');
 protectResource(other,'main.cpp',{async read(){throw denied;},async release(){}},{...helpers,isNotFound:error=>error===marker,notFound:()=>{throw Error('wrong classification');}});
 await assert.rejects(other.readContents(),error=>error===denied);other.dispose();
});
test('a confirmed denied original remains a permission error rather than a missing file',async()=>{
 const {FileOperationError}=require('@theia/filesystem/lib/common/files');const f=fixture(),r=f.raw(),marker=Error('denied');
 protectResource(r,'main.cpp',{async read(){throw marker;},async release(){}},{...helpers,isDenied:error=>error===marker,denied:()=>new FileOperationError('permission denied',6)});
 await assert.rejects(r.readContents(),error=>error instanceof FileOperationError&&error.fileOperationResult===6);r.dispose();
});
test('only Windows local project files are routed and resolver installation can be removed',async()=>{
 const context={mode:'local',platform:'win32',workspaceUri:'file:///C:/project'};
 assert.equal(projectRelative(new URI('file:///c:/project/src/a.cpp'),context),'src/a.cpp');assert.equal(projectRelative(new URI('file:///C:/other/a.cpp'),context),null);
 let original=0;const resolver={async resolve(){original++;return{sentinel:true};}},undo=install(resolver,{async getContext(){return{mode:'hosted'};}},{},helpers);
 assert.deepEqual(await resolver.resolve(new URI('file:///C:/project/main.cpp')),{sentinel:true});undo();await resolver.resolve(new URI('file:///C:/other/a'));assert.equal(original,2);
});
test('project-root matching never treats JavaScript Unicode folding as Windows file identity',()=>{
 const context={mode:'local',platform:'win32',workspaceUri:'file:///C:/%E9%A1%B9%E7%9B%AE'};
 assert.equal(projectRelative(new URI('file:///c:/%E9%A1%B9%E7%9B%AE/main.cpp'),context),'main.cpp');
 const uncertain={mode:'local',platform:'win32',workspaceUri:'file:///C:/%E2%84%AA'};
 assert.equal(path.win32.relative('C:\\K','C:\\k\\main.cpp'),'main.cpp');
 assert.throws(()=>projectRelative(new URI('file:///C:/k/main.cpp'),uncertain),/casing cannot be confirmed/);
 const lengthChanging={mode:'local',platform:'win32',workspaceUri:'file:///C:/%C4%B0'};
 assert.equal(path.win32.relative('C:\\İ','C:\\i\u0307\\main.cpp'),'main.cpp');
 assert.throws(()=>projectRelative(new URI('file:///C:/i%CC%87/main.cpp'),lengthChanging),/casing cannot be confirmed/);
 assert.equal(projectRelative(new URI('file:///C:/AppData/settings.json'),context),null);
});
test('resolver installs the identity-backed path before the real resource reads or writes',async()=>{
 const f=fixture();let calls=0;const resolver={async resolve(){calls++;return f.raw();}},context={mode:'local',platform:'win32',workspaceUri:'file:///C:/project'};
 const undo=install(resolver,{async getContext(){return context;}},f.rpc,helpers);
 const r=await resolver.resolve(new URI('file:///C:/project/main.cpp'));assert.equal(await r.readContents(),'original');await r.saveContents('edited');assert.equal(f.bytes.toString(),'edited');r.dispose();undo();
 const missing=install(resolver,{async getContext(){return{mode:'local',platform:'win32'};}},f.rpc,helpers);
 const blocked=await resolver.resolve(new URI('file:///C:/project/main.cpp'));
 await assert.rejects(blocked.readContents(),/binding is unavailable/);await assert.rejects(blocked.saveContents('no'),/binding is unavailable/);
 assert.equal(calls,2);assert.equal(f.saveCount,1);blocked.dispose();missing();
});
test('the identified editor never saves after same-path project identity changes',async()=>{
 const f=fixture(),current={mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project',projectId:'original'},resolver={async resolve(){return f.raw();}};
 const undo=install(resolver,{async getContext(){return current;}},f.rpc,helpers),resource=await resolver.resolve(new URI('file:///C:/project/main.cpp'));
 try{assert.equal(await resource.readContents(),'original');current.projectId='replacement';await assert.rejects(resource.saveContents('unsaved edit'),/project changed/i);
  assert.equal(f.saveCount,0);assert.equal(f.bytes.toString(),'original');}finally{resource.dispose();undo();}
});
test('a project replacement during editor encoding prevents identified save dispatch',async()=>{
 const f=fixture(),current={mode:'local',platform:'win32',workspace:'C:\\project',workspaceUri:'file:///C:/project',projectId:'original'},resolver={async resolve(){return f.raw();}};
 const undo=install(resolver,{async getContext(){return current;}},f.rpc,helpers),resource=await resolver.resolve(new URI('file:///C:/project/main.cpp'));let release,entered;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 try{await resource.readContents();resource.fileService.getEncodingForResource=async()=>{entered();await gate;return 'utf8';};const saving=resource.saveContents('unsaved edit');
  await started;current.projectId='replacement';release();await assert.rejects(saving,/project changed/i);assert.equal(f.saveCount,0);assert.equal(f.bytes.toString(),'original');
 }finally{resource.dispose();undo();}
});
test('an explicitly requested identified save completes if its editor closes during encoding',async()=>{
 const f=fixture(),resource=f.open();let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 await resource.readContents();resource.fileService.getEncodingForResource=async()=>{entered();await gate;return 'utf8';};const saving=resource.saveContents('unsaved edit');
 await started;resource.dispose();release();await saving;assert.equal(f.saveCount,1);assert.equal(f.bytes.toString(),'unsaved edit');
});
test('real resource provider does not fall through on length-changing Unicode ambiguity',async()=>{
 const f=fixture();let fallback=0;const resolver={priority:1,async resolve(){return f.raw();}},other={priority:0,async resolve(){fallback++;return f.raw();}};
 const undo=install(resolver,{async getContext(){return{mode:'local',platform:'win32',workspaceUri:'file:///C:/%C4%B0'};}},f.rpc,helpers);
 try{const provider=new DefaultResourceProvider({getContributions:()=>[resolver,other]});provider.init();const blocked=await provider.get(new URI('file:///C:/i%CC%87/main.cpp'));
  await assert.rejects(blocked.readContents(),/binding is unavailable/);assert.equal(fallback,0);assert.equal(f.saveCount,0);blocked.dispose();
 }finally{undo();}
});
