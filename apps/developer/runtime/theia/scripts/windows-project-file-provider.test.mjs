import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
const require = createRequire(import.meta.url), { projectProvider } = require('../../ynx-workbench/lib/windows-project-file-provider.cjs');
const digestOf = value => createHash('sha256').update(value).digest('hex');
test('the real Theia filesystem server reports a missing brokered project file as not found',async()=>{
 const {FileSystemProviderServer}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 const files=require('@theia/filesystem/lib/common/files');
 const disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};
 const missing=Object.assign(Error('missing'),{code:'PROJECT_NOT_FOUND'}),channel={async stat(){throw missing;},async read(){throw missing;}};
 const server=new FileSystemProviderServer();server.provider=projectProvider(disk,channel,'C:\\project',files);
 for(const operation of [()=>server.stat('file:///C:/project/missing.cpp'),()=>server.readFile('file:///C:/project/missing.cpp')])
  await assert.rejects(operation(),error=>files.toFileSystemProviderErrorCode(error)===files.FileSystemProviderErrorCode.FileNotFound);
});
test('unavailable project channel is never misreported as a missing file',async()=>{
 const files=require('@theia/filesystem/lib/common/files'),failure=Object.assign(Error('channel closed'),{code:'PROJECT_CHANNEL_UNAVAILABLE'});
 const provider=projectProvider({capabilities:2,toFilePath:value=>value},{async stat(){throw failure;}},'C:\\project',files);
 await assert.rejects(provider.stat('C:\\project\\missing.cpp'),error=>error===failure&&files.toFileSystemProviderErrorCode(error)!==files.FileSystemProviderErrorCode.FileNotFound);
});
test('Theia provider routes project browse, read and existing-file save through the original channel', async () => {
 const calls = [], digest = 'a'.repeat(64), next = digestOf('new');
 const disk = { capabilities: 2 | 4 | 8 | 16 | 4096 | 16777216 | 33554432, toFilePath: value => value, readFile: async value => `outside:${value}`, stat: async () => ({type:1}) };
 const channel = { async stat(path) { calls.push(['stat',path]); return {directory:path === '',size:3,ctime:1,mtime:2}; }, async list(path) { calls.push(['list',path]); return [{name:'main.cpp',stat:{directory:false}}]; }, async read(path) { calls.push(['read',path]); return {content:Buffer.from('old'),sha256:digest}; }, async save(path,expected,content) { calls.push(['save',path,expected,content.toString()]); return {sha256:next}; } };
 const provider = projectProvider(disk,channel,'C:\\project');
 assert.equal((await provider.stat('C:\\project')).type,2);
 assert.deepEqual(await provider.readdir('C:\\project'),[['main.cpp',1]]);
 assert.equal((await provider.readFile('C:\\project\\main.cpp')).toString(),'old');
 await provider.writeFile('C:\\project\\main.cpp',Buffer.from('new'),{overwrite:true});
 assert.deepEqual(calls.at(-1),['save','main.cpp',digest,'new']); assert.equal(await provider.readFile('C:\\other\\x'),'outside:C:\\other\\x');
 assert.equal(provider.capabilities & (4 | 8 | 16 | 4096 | 33554432),0);
 await assert.rejects(provider.writeFile('C:\\project\\new.cpp',Buffer.from('x'),{}),/read before saving/);
});
test('lost save acknowledgement invalidates the cached digest and is not retried', async () => {
 let saves = 0; const disk={capabilities:2,toFilePath:value=>value};
 const channel={async read(){return {content:Buffer.from('old'),sha256:'a'.repeat(64)};},async save(){saves++;throw Error('reply lost');}};
 const provider=projectProvider(disk,channel,'C:\\project'); await provider.readFile('C:\\project\\a');
 await assert.rejects(provider.writeFile('C:\\project\\a',Buffer.from('new'),{}),/reply lost/);
 await assert.rejects(provider.writeFile('C:\\project\\a',Buffer.from('new'),{}),/read before saving/); assert.equal(saves,1);
});
test('a save acknowledgement for different bytes remains unknown and cannot authorize a retry',async()=>{
 let saves=0;const disk={capabilities:2,toFilePath:value=>value};
 const channel={async read(){return {content:Buffer.from('old'),sha256:'a'.repeat(64)};},async save(){saves++;return {sha256:'b'.repeat(64)};}};
 const provider=projectProvider(disk,channel,'C:\\project');await provider.readFile('C:\\project\\a');
 await assert.rejects(provider.writeFile('C:\\project\\a',Buffer.from('new'),{}),/unresolved/);
 await assert.rejects(provider.writeFile('C:\\project\\a',Buffer.from('new'),{}),/read before saving/);assert.equal(saves,1);
});
test('an older read resolving after an unknown save cannot reauthorize another write',async()=>{
 let resolveRead,reads=0,saves=0;const disk={capabilities:2,toFilePath:value=>value};
 const channel={read(){reads++;if(reads===1)return Promise.resolve({content:Buffer.from('old'),sha256:'a'.repeat(64)});return new Promise(resolve=>resolveRead=resolve);},
  async save(){saves++;throw Error('reply lost');}};
 const provider=projectProvider(disk,channel,'C:\\project');await provider.readFile('C:\\project\\a');
 const late=provider.readFile('C:\\project\\a');await assert.rejects(provider.writeFile('C:\\project\\a',Buffer.from('new'),{}),/reply lost/);
 resolveRead({content:Buffer.from('old'),sha256:'a'.repeat(64)});await assert.rejects(late,/changed during reading/);
 await assert.rejects(provider.writeFile('C:\\project\\a',Buffer.from('new'),{}),/read before saving/);assert.equal(saves,1);
});
test('a read started during a confirmed save cannot replace its new baseline',async()=>{
 let finishSave,reads=0;const saved=[];const disk={capabilities:2,toFilePath:value=>value};
 const channel={read(){reads++;return Promise.resolve(reads===1?{content:Buffer.from('old'),sha256:'a'.repeat(64)}:{content:Buffer.from('new'),sha256:digestOf('new')});},
  save(_path,expected,content){saved.push(expected);if(saved.length===1)return new Promise(resolve=>finishSave=()=>resolve({sha256:digestOf(content)}));return Promise.resolve({sha256:digestOf(content)});}};
 const provider=projectProvider(disk,channel,'C:\\project');await provider.readFile('C:\\project\\a');
 const write=provider.writeFile('C:\\project\\a',Buffer.from('new'),{});const waiting=provider.readFile('C:\\project\\a');
 assert.equal(reads,1);finishSave();await write;assert.equal((await waiting).toString(),'new');
 await provider.writeFile('C:\\project\\a',Buffer.from('next'),{});assert.deepEqual(saved,['a'.repeat(64),digestOf('new')]);
});
test('a read waiting on an unknown save rejects without issuing another broker read',async()=>{
 let failSave,reads=0;const disk={capabilities:2,toFilePath:value=>value};
 const channel={async read(){reads++;return {content:Buffer.from('old'),sha256:'a'.repeat(64)};},save(){return new Promise((_,reject)=>failSave=reject);}};
 const provider=projectProvider(disk,channel,'C:\\project');await provider.readFile('C:\\project\\a');
 const write=provider.writeFile('C:\\project\\a',Buffer.from('new'),{}),waiting=provider.readFile('C:\\project\\a');
 const failure=Error('original save unknown');failSave(failure);
 await assert.rejects(write,error=>error===failure);await assert.rejects(waiting,error=>error===failure);assert.equal(reads,1);
});
test('a read that finishes after a save cannot return stale editor content',async()=>{
 let finishRead,reads=0;const disk={capabilities:2,toFilePath:value=>value};
 const channel={read(){if(++reads===1)return Promise.resolve({content:Buffer.from('old'),sha256:'a'.repeat(64)});return new Promise(resolve=>finishRead=resolve);},
  async save(_path,_expected,content){return {sha256:digestOf(content)};}};
 const provider=projectProvider(disk,channel,'C:\\project');await provider.readFile('C:\\project\\a');
 const stale=provider.readFile('C:\\project\\a');await provider.writeFile('C:\\project\\a',Buffer.from('new'),{});
 finishRead({content:Buffer.from('old'),sha256:'a'.repeat(64)});await assert.rejects(stale,/changed during reading/);
});
test('a slow older project read cannot replace a newer editor read or save baseline',async()=>{
 let finishOld,reads=0;const disk={capabilities:2,toFilePath:value=>value},old=Buffer.from('old'),newer=Buffer.from('newer'),saved=[];
 const channel={read(){if(++reads===1)return new Promise(resolve=>finishOld=resolve);return Promise.resolve({content:newer,sha256:digestOf(newer)});},async save(_path,expected,bytes){saved.push(expected);return{sha256:digestOf(bytes)};}};
 const provider=projectProvider(disk,channel,'C:\\project'),slow=provider.readFile('C:\\project\\a');
 assert.equal((await provider.readFile('C:\\project\\a')).toString(),'newer');finishOld({content:old,sha256:digestOf(old)});
 await assert.rejects(slow,/changed during reading/);await provider.writeFile('C:\\project\\a',Buffer.from('edited'),{});assert.deepEqual(saved,[digestOf(newer)]);
});
test('concurrent reads of the same original version both remain usable',async()=>{
 let finishOld,reads=0;const disk={capabilities:2,toFilePath:value=>value},content=Buffer.from('same');
 const channel={read(){if(++reads===1)return new Promise(resolve=>finishOld=resolve);return Promise.resolve({content,sha256:digestOf(content)});}};
 const provider=projectProvider(disk,channel,'C:\\project'),slow=provider.readFile('C:\\project\\a');assert.equal((await provider.readFile('C:\\project\\a')).toString(),'same');
 finishOld({content,sha256:digestOf(content)});assert.equal((await slow).toString(),'same');
});
test('a failed later read does not invalidate an earlier successful read',async()=>{
 let finishOld,reads=0;const disk={capabilities:2,toFilePath:value=>value},content=Buffer.from('original');
 const channel={read(){if(++reads===1)return new Promise(resolve=>finishOld=resolve);return Promise.reject(Error('read unavailable'));}};
 const provider=projectProvider(disk,channel,'C:\\project'),slow=provider.readFile('C:\\project\\a');await assert.rejects(provider.readFile('C:\\project\\a'),/unavailable/);
 finishOld({content,sha256:digestOf(content)});assert.equal((await slow).toString(),'original');
});
test('the real Theia server rejects a stale concurrent broker read',async()=>{
 const {FileSystemProviderServer}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 const disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let finishOld,reads=0;
 const channel={read(){if(++reads===1)return new Promise(resolve=>finishOld=resolve);const content=Buffer.from('new');return Promise.resolve({content,sha256:digestOf(content)});}};
 const server=new FileSystemProviderServer();server.provider=projectProvider(disk,channel,'C:\\project');const uri='file:///C:/project/main.cpp',slow=server.readFile(uri);
 assert.equal(Buffer.from(await server.readFile(uri)).toString(),'new');const old=Buffer.from('old');finishOld({content:old,sha256:digestOf(old)});await assert.rejects(slow,/changed during reading/);
});
test('the original Theia filesystem server uses the brokered project provider', async () => {
 const { FileSystemProviderServer } = require('@theia/filesystem/lib/common/remote-file-system-provider');
 const disk={capabilities:2|4|16,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};
 let saved='';const channel={async list(){return [{name:'main.cpp',stat:{directory:false}}];},async read(){return {content:Buffer.from('old'),sha256:'a'.repeat(64)};},async save(path,expected,data){assert.equal(path,'main.cpp');assert.equal(expected,'a'.repeat(64));saved=data.toString();return {sha256:digestOf(data)};}};
 const server=new FileSystemProviderServer();server.provider=projectProvider(disk,channel,'C:\\project');
 assert.deepEqual(await server.readdir('file:///C:/project'),[['main.cpp',1]]);
 assert.equal(Buffer.from(await server.readFile('file:///C:/project/main.cpp')).toString(),'old');
 await server.writeFile('file:///C:/project/main.cpp',Buffer.from('new'),{overwrite:true});assert.equal(saved,'new');
});
test('the real Theia server receives one project update after a confirmed broker save',async()=>{
 const {FileSystemProviderServer}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 const disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\'),onDidChangeCapabilities:()=>({dispose(){}}),onDidChangeFile:()=>({dispose(){}}),onFileWatchError:()=>({dispose(){}})};
 const channel={async read(){const content=Buffer.from('old');return{content,sha256:digestOf(content)};},async save(_path,_expected,data){return{sha256:digestOf(data)};}};
 const server=new FileSystemProviderServer(),events=[];server.provider=projectProvider(disk,channel,'C:\\project');server.setClient({notifyDidChangeFile:event=>events.push(event)});server.init();
 const uri='file:///C:/project/main.cpp';await server.readFile(uri);await server.writeFile(uri,Buffer.from('new'),{overwrite:true});
 const URI=require('@theia/core/lib/common/uri').default;assert.deepEqual(events,[{changes:[{resource:new URI(uri).toString(),type:0}]}]);server.dispose();
});
test('an unconfirmed project save never emits a completed file update',async()=>{
 const disk={capabilities:2,toFilePath:value=>value},channel={async read(){const content=Buffer.from('old');return{content,sha256:digestOf(content)};},async save(){throw Error('unknown');}};
 const provider=projectProvider(disk,channel,'C:\\project'),events=[];provider.onDidChangeFile(value=>events.push(value));await provider.readFile('C:\\project\\a');
 await assert.rejects(provider.writeFile('C:\\project\\a',Buffer.from('new'),{}),/unknown/);assert.deepEqual(events,[]);
});
test('file listeners cannot change a confirmed save result and can unsubscribe',async()=>{
 let upstream,upstreamDisposed=0,saves=0;const disk={capabilities:2,toFilePath:value=>value,onDidChangeFile(fn){upstream=fn;return{dispose(){upstreamDisposed++;}};}},channel={async read(){const content=Buffer.from('old');return{content,sha256:digestOf(content)};},async save(_path,_expected,data){saves++;return{sha256:digestOf(data)};}};
 const provider=projectProvider(disk,channel,'C:\\project'),events=[],throwing=provider.onDidChangeFile(()=>{throw Error('listener failed');}),subscription=provider.onDidChangeFile(value=>events.push(value));
 await provider.readFile('C:\\project\\a');await provider.writeFile('C:\\project\\a',Buffer.from('new'),{});assert.equal(saves,1);assert.deepEqual(events,[[{resource:'C:\\project\\a',type:0}]]);
 upstream([{resource:'C:\\outside',type:1}]);assert.deepEqual(events.at(-1),[{resource:'C:\\outside',type:1}]);subscription.dispose();subscription.dispose();throwing.dispose();assert.equal(upstreamDisposed,2);
});
test('the original Theia filesystem server waits for a save before reading the same file',async()=>{
 const {FileSystemProviderServer}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 const disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};
 let content=Buffer.from('old'),finishSave,reads=0;
 const channel={async read(){reads++;return {content:Buffer.from(content),sha256:digestOf(content)};},
  save(_path,expected,next){assert.equal(expected,digestOf(content));return new Promise(resolve=>finishSave=()=>{content=Buffer.from(next);resolve({sha256:digestOf(content)});});}};
 const server=new FileSystemProviderServer();server.provider=projectProvider(disk,channel,'C:\\project');
 const uri='file:///C:/project/main.cpp';await server.readFile(uri);
 const write=server.writeFile(uri,Buffer.from('new'),{overwrite:true}),read=server.readFile(uri);
 assert.equal(reads,1);finishSave();await write;assert.equal(Buffer.from(await read).toString(),'new');assert.equal(reads,2);
});
