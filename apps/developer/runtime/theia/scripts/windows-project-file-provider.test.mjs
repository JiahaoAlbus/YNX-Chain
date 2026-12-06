import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
const require = createRequire(import.meta.url), { projectProvider } = require('../../ynx-workbench/lib/windows-project-file-provider.cjs');
const digestOf = value => createHash('sha256').update(value).digest('hex');
async function waitFor(check){const end=Date.now()+3000;while(!check()){if(Date.now()>end)throw Error('Original project monitor timed out');await new Promise(resolve=>setTimeout(resolve,10));}}
test('closing a Windows project unblocks a read waiting for an original save without replaying it',async()=>{
 let release,entered,saves=0;const pending=new Promise(resolve=>{release=resolve;}),requested=new Promise(resolve=>{entered=resolve;}),old=Buffer.from('old'),fresh=Buffer.from('new');
 const provider=projectProvider({capabilities:2,toFilePath:value=>value},{async read(){return{content:old,sha256:digestOf(old)};},save(){saves++;entered();return pending;}},'C:\\project'),file='C:\\project\\main.cpp';
 await provider.readFile(file);const save=provider.writeFile(file,fresh,{overwrite:true});await requested;const read=provider.readFile(file).then(()=>null,error=>error);provider.dispose();
 try{const result=await Promise.race([read,new Promise(resolve=>setTimeout(()=>resolve('timed out'),100))]);assert.match(result?.message||'',/provider.*closed/i);assert.equal(saves,1);}
 finally{release({sha256:digestOf(fresh)});await save;await read;}
});
test('closing a Windows project unblocks a read waiting for monitor startup',async()=>{
 const URI=require('@theia/core/lib/common/uri').default;let release,starts=0,stops=0,reads=0;const gate=new Promise(resolve=>{release=resolve;});
 const disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')},channel={async watchStart(){starts++;await gate;},async watchStop(){stops++;},async read(){reads++;return{content:Buffer.from('old'),sha256:digestOf('old')};}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10000});provider.watch(new URI('file:///C:/project'),{recursive:true});await waitFor(()=>starts===1);
 const read=provider.readFile(new URI('file:///C:/project/main.cpp')).then(()=>null,error=>error);provider.dispose();
 try{const result=await Promise.race([read,new Promise(resolve=>setTimeout(()=>resolve('timed out'),100))]);assert.match(result?.message||'',/provider.*closed/i);assert.equal(reads,0);}
 finally{release();await read;await waitFor(()=>stops===1);}
});
test('closed Windows project provider suppresses late underlying file notifications',async()=>{
 let notify;const events=[],disk={capabilities:2,toFilePath:value=>value,onDidChangeFile(callback){notify=callback;return{dispose(){}};}};
 const provider=projectProvider(disk,{},'C:\\project');provider.onDidChangeFile(value=>events.push(value));notify(['before']);provider.dispose();notify(['after']);assert.deepEqual(events,[['before']]);
});
test('closed Windows project provider stops its original monitor without reporting late poll failure',async()=>{
 const URI=require('@theia/core/lib/common/uri').default;let rejectPoll,stops=0,errors=0;
 const disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};
 const channel={async watchStart(){},watchPoll(){return new Promise((_,reject)=>{rejectPoll=reject;});},async watchStop(){stops++;}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10});provider.onFileWatchError(()=>errors++);provider.watch(new URI('file:///C:/project'),{recursive:true});
 await waitFor(()=>rejectPoll);provider.dispose();rejectPoll(Error('late poll failure'));await waitFor(()=>stops===1);await new Promise(resolve=>setImmediate(resolve));assert.equal(errors,0);assert.equal(stops,1);
});
test('the real Theia filesystem server reports a missing brokered project file as not found',async()=>{
 const {FileSystemProviderServer}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 const files=require('@theia/filesystem/lib/common/files');
 const disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};
 const missing=Object.assign(Error('missing'),{code:'PROJECT_NOT_FOUND'}),channel={async stat(){throw missing;},async read(){throw missing;}};
 const server=new FileSystemProviderServer();server.provider=projectProvider(disk,channel,'C:\\project',files);
 for(const operation of [()=>server.stat('file:///C:/project/missing.cpp'),()=>server.readFile('file:///C:/project/missing.cpp')])
  await assert.rejects(operation(),error=>files.toFileSystemProviderErrorCode(error)===files.FileSystemProviderErrorCode.FileNotFound);
});
for(const operation of ['stat','readdir','readFile'])test(`disposed Windows project provider rejects delayed ${operation} and does not dispatch another`,async()=>{
 let release,entered,calls=0;const requested=new Promise(resolve=>{entered=resolve;}),pending=new Promise(resolve=>{release=resolve;});
 const disk={capabilities:2,toFilePath:uri=>uri},channel={stat:async()=>{calls++;entered();return pending;},list:async()=>{calls++;entered();return pending;},read:async()=>{calls++;entered();return pending;}};
 const provider=projectProvider(disk,channel,'C:\\project'),request=provider[operation]('C:\\project\\file.cpp');await requested;provider.dispose();
 release(operation==='stat'?{directory:false,size:0,ctime:0,mtime:0}:operation==='readdir'?[]:{content:Buffer.from('old'),sha256:digestOf(Buffer.from('old'))});
 await assert.rejects(request,/provider.*closed|provider.*disposed/i);await assert.rejects(provider[operation]('C:\\project\\file.cpp'),/provider.*closed|provider.*disposed/i);assert.equal(calls,1);
});
test('a delayed Windows project read keeps its original channel failure after disposal',async()=>{
 let reject,entered;const requested=new Promise(resolve=>{entered=resolve;}),pending=new Promise((_resolve,fail)=>{reject=fail;}),failure=Object.assign(Error('original read failed'),{code:'PROJECT_CHANNEL_UNAVAILABLE'});
 const provider=projectProvider({capabilities:2,toFilePath:uri=>uri},{read(){entered();return pending;}},'C:\\project');
 const request=provider.readFile('C:\\project\\file.cpp');await requested;provider.dispose();reject(failure);await assert.rejects(request,error=>error===failure);
});
test('a disposed Windows project provider cannot start a new existing-file save',async()=>{
 let saves=0;const bytes=Buffer.from('old'),provider=projectProvider({capabilities:2,toFilePath:uri=>uri},{async read(){return{content:bytes,sha256:digestOf(bytes)};},async save(){saves++;return{sha256:digestOf('new')};}},'C:\\project');
 const file='C:\\project\\file.cpp';await provider.readFile(file);provider.dispose();await assert.rejects(provider.writeFile(file,Buffer.from('new'),{overwrite:true}),/provider.*closed|provider.*disposed/i);assert.equal(saves,0);
});
test('an existing-file save already sent before provider disposal retains its original receipt',async()=>{
 let release,entered,saves=0;const requested=new Promise(resolve=>{entered=resolve;}),pending=new Promise(resolve=>{release=resolve;}),old=Buffer.from('old'),fresh=Buffer.from('new');
 const provider=projectProvider({capabilities:2,toFilePath:uri=>uri},{async read(){return{content:old,sha256:digestOf(old)};},save(){saves++;entered();return pending;}},'C:\\project');
 const events=[];provider.onDidChangeFile(event=>events.push(event));const file='C:\\project\\file.cpp';await provider.readFile(file);const request=provider.writeFile(file,fresh,{overwrite:true});await requested;provider.dispose();release({sha256:digestOf(fresh)});await request;
 await assert.rejects(provider.writeFile(file,fresh,{overwrite:true}),/provider.*closed|provider.*disposed/i);assert.equal(saves,1);assert.deepEqual(events,[]);
});
test('an existing-file save failure after provider disposal remains unresolved without replay',async()=>{
 let reject,entered,saves=0;const requested=new Promise(resolve=>{entered=resolve;}),pending=new Promise((_,fail)=>{reject=fail;}),old=Buffer.from('old'),failure=Error('save acknowledgement lost');
 const provider=projectProvider({capabilities:2,toFilePath:uri=>uri},{async read(){return{content:old,sha256:digestOf(old)};},save(){saves++;entered();return pending;}},'C:\\project');
 const events=[];provider.onDidChangeFile(event=>events.push(event));const file='C:\\project\\file.cpp';await provider.readFile(file);const request=provider.writeFile(file,Buffer.from('new'),{overwrite:true});await requested;provider.dispose();reject(failure);
 await assert.rejects(request,error=>error===failure);await assert.rejects(provider.writeFile(file,Buffer.from('new'),{overwrite:true}),/provider.*closed|provider.*disposed/i);assert.equal(saves,1);assert.deepEqual(events,[]);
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
test('Unicode case folding cannot authorize a save to a different unread project file',async()=>{
 const disk={capabilities:2,toFilePath:value=>value},original=Buffer.from('same'),files=new Map([['K.txt',Buffer.from(original)],['k.txt',Buffer.from(original)]]);let saves=0;
 const channel={async read(path){const content=files.get(path);return{content,sha256:digestOf(content)};},async save(path,_expected,bytes){saves++;files.set(path,Buffer.from(bytes));return{sha256:digestOf(bytes)};}};
 const provider=projectProvider(disk,channel,'C:\\project');await provider.readFile('C:\\project\\K.txt');
 await assert.rejects(provider.writeFile('C:\\project\\k.txt',Buffer.from('unexpected'),{}),/read before saving/);
 assert.equal(saves,0);assert.equal(files.get('K.txt').toString(),'same');assert.equal(files.get('k.txt').toString(),'same');
});
test('a save invalidates other Unicode-folded baselines while ASCII path aliases still work',async()=>{
 const disk={capabilities:2,toFilePath:value=>value},files=new Map([['K.txt',Buffer.from('same')],['k.txt',Buffer.from('same')]]);let saves=0;
 const channel={async read(path){const content=files.get(path);return{content,sha256:digestOf(content)};},async save(path,_expected,bytes){saves++;files.set(path,Buffer.from(bytes));return{sha256:digestOf(bytes)};}};
 const provider=projectProvider(disk,channel,'C:\\project');await provider.readFile('C:\\project\\K.txt');await provider.readFile('C:\\project\\k.txt');
 await provider.writeFile('C:\\project\\K.txt',Buffer.from('edited'),{});await assert.rejects(provider.writeFile('C:\\project\\k.txt',Buffer.from('wrong'),{}),/read before saving/);
 await provider.readFile('C:\\project\\k.txt');await provider.writeFile('C:\\project\\K.txt',Buffer.from('second'),{});assert.equal(saves,2);
});
test('Unicode folding cannot route a different project root to the original host',async()=>{
 let reads=0,fallback=0;const disk={capabilities:2,toFilePath:value=>value,async readFile(){fallback++;}},channel={async read(){reads++;return{content:Buffer.from('wrong project'),sha256:digestOf('wrong project')};}};
 const provider=projectProvider(disk,channel,'C:\\K');await assert.rejects(provider.readFile('C:\\k\\main.cpp'),/casing cannot be confirmed/i);
 assert.equal(reads,0);assert.equal(fallback,0);
});
test('project watch delivers distinct Unicode-folded file changes',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let polled=false;const events=[];
 const channel={async watchStart(){},async watchStop(){},async watchPoll(){if(polled)return{overflow:false,changes:[]};polled=true;return{overflow:false,changes:[{path:'K.txt',type:0},{path:'k.txt',type:0}]};}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10});provider.onDidChangeFile(changes=>events.push(...changes));const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await waitFor(()=>polled);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(events.map(event=>event.resource.path.base).sort(),['k.txt','K.txt']);}finally{watch.dispose();provider.dispose();}
});
test('a Unicode-folded sibling change is never reported inside a different watched directory',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let polled=false,errors=0;const events=[];
 const channel={async watchStart(){},async watchStop(){},async watchPoll(){if(polled)return{overflow:false,changes:[]};polled=true;return{overflow:false,changes:[{path:'k/a.txt',type:0}]};}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10});provider.onDidChangeFile(changes=>events.push(...changes));provider.onFileWatchError(()=>errors++);const watch=provider.watch(new URI('file:///C:/project/%E2%84%AA'),{recursive:true});
 try{await waitFor(()=>polled);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(events,[]);assert.equal(errors,1);}finally{watch.dispose();provider.dispose();}
});
test('a watch added during an older poll is refreshed without receiving the old batch',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let releasePoll,errors=0;const events=[];
 const channel={async watchStart(){},async watchStop(){},watchPoll(){return new Promise(resolve=>releasePoll=resolve);}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10});provider.onDidChangeFile(changes=>events.push(...changes));provider.onFileWatchError(()=>errors++);
 const old=provider.watch(new URI('file:///C:/project'),{recursive:true});let replacement;
 try{await waitFor(()=>releasePoll);old.dispose();replacement=provider.watch(new URI('file:///C:/project'),{recursive:true});releasePoll({overflow:false,changes:[{path:'before.cpp',type:0}]});
  await waitFor(()=>events.length||errors);assert.deepEqual(events,[]);assert.equal(errors,1);
 }finally{old.dispose();replacement?.dispose();provider.dispose();}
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
test('the real Theia server receives scoped external changes and releases its monitor',async()=>{
 const {FileSystemProviderServer}=require('@theia/filesystem/lib/common/remote-file-system-provider'),URI=require('@theia/core/lib/common/uri').default,{minimatch}=require('minimatch');
 const disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\'),onDidChangeCapabilities:()=>({dispose(){}}),onDidChangeFile:()=>({dispose(){}}),onFileWatchError:()=>({dispose(){}})};
 let starts=0,stops=0;const batches=[{overflow:false,changes:[{path:'src/main.cpp',type:0},{path:'src/node_modules/x.js',type:1},{path:'other/foreign.txt',type:2}]}],channel={async watchStart(){starts++;},async watchPoll(){return batches.shift()||{overflow:false,changes:[]};},async watchStop(){stops++;}};
 const server=new FileSystemProviderServer(),events=[],errors=[];server.provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10,matches:(value,pattern)=>minimatch(value,pattern,{dot:true,nocase:true})});server.setClient({notifyDidChangeFile:e=>events.push(e),notifyFileWatchError:()=>errors.push(true)});server.init();
 try{await server.watch(1,'file:///C:/project/src',{recursive:true,excludes:['**/node_modules/**']});await waitFor(()=>events.length>0);assert.deepEqual(events,[{changes:[{resource:new URI('file:///C:/project/src/main.cpp').toString(),type:0}]}]);assert.equal(starts,1);assert.deepEqual(errors,[]);await server.unwatch(1);await waitFor(()=>stops===1);}
 finally{server.dispose();}
});
test('nonrecursive project watches ignore nested paths and preserve direct changes',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let polled=false;const events=[];
 const channel={async watchStart(){},async watchStop(){},async watchPoll(){if(polled)return{overflow:false,changes:[]};polled=true;return{overflow:false,changes:[{path:'src/direct.cpp',type:1},{path:'src/nested/child.cpp',type:2},{path:'elsewhere.cpp',type:0}]};}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10});provider.onDidChangeFile(changes=>events.push(...changes));const watch=provider.watch(new URI('file:///C:/project/src'),{recursive:false});
 try{await waitFor(()=>events.length);assert.deepEqual(events.map(value=>[value.resource.toString(),value.type]),[[new URI('file:///C:/project/src/direct.cpp').toString(),1]]);}finally{watch.dispose();provider.dispose();}
});
test('an ancestor replacement requests a refresh of a nested project watch',async()=>{
 const {FileSystemProviderServer}=require('@theia/filesystem/lib/common/remote-file-system-provider'),disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\'),onDidChangeCapabilities:()=>({dispose(){}}),onDidChangeFile:()=>({dispose(){}}),onFileWatchError:()=>({dispose(){}})};let polled=false,errors=0;
 const channel={async watchStart(){},async watchStop(){},async watchPoll(){if(polled)return{overflow:false,changes:[]};polled=true;return{overflow:false,changes:[{path:'src',type:2}]};}};
 const server=new FileSystemProviderServer();server.provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10});server.setClient({notifyDidChangeFile(){},notifyFileWatchError(){errors++;}});server.init();
 try{await server.watch(1,'file:///C:/project/src/nested',{recursive:true});await waitFor(()=>polled);assert.equal(errors,1);}finally{server.dispose();}
});
test('an external project change invalidates an in-flight older read and its save baseline',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let finishRead,releasePoll,reads=0,events=0,saves=0;
 const channel={async watchStart(){},async watchStop(){},watchPoll(){return new Promise(resolve=>releasePoll=resolve);},read(){if(++reads===1)return Promise.resolve({content:Buffer.from('old'),sha256:digestOf('old')});return new Promise(resolve=>finishRead=resolve);},async save(){saves++;}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10}),uri=new URI('file:///C:/project/main.cpp');provider.onDidChangeFile(()=>events++);const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await provider.readFile(uri);const stale=provider.readFile(uri);await waitFor(()=>releasePoll);releasePoll({overflow:false,changes:[{path:'main.cpp',type:0}]});await waitFor(()=>events===1);finishRead({content:Buffer.from('old'),sha256:digestOf('old')});await assert.rejects(stale,/changed during reading/);await assert.rejects(provider.writeFile(uri,Buffer.from('edit'),{}),/read before saving/);assert.equal(saves,0);}
 finally{watch.dispose();provider.dispose();}
});
test('starting project monitoring invalidates reads obtained during the unmonitored gap',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let started=0,saves=0;
 const channel={async watchStart(){started++;},async watchStop(){},async watchPoll(){return{overflow:false,changes:[]};},async read(){return{content:Buffer.from('old'),sha256:digestOf('old')};},async save(){saves++;}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10000}),uri=new URI('file:///C:/project/main.cpp');let watch;
 try{await provider.readFile(uri);watch=provider.watch(new URI('file:///C:/project'),{recursive:true});await waitFor(()=>started===1);await assert.rejects(provider.writeFile(uri,Buffer.from('edit'),{}),/read before saving/);assert.equal(saves,0);}
 finally{watch?.dispose();provider.dispose();}
});
test('opening a project file waits for its in-flight monitor startup',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let release,starts=0,reads=0;const gate=new Promise(resolve=>release=resolve);
 const channel={async watchStart(){starts++;await gate;},async watchStop(){},async watchPoll(){return{overflow:false,changes:[]};},async read(){reads++;return{content:Buffer.from('original'),sha256:digestOf('original')};}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10000}),watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{const read=provider.readFile(new URI('file:///C:/project/main.cpp'));await waitFor(()=>starts===1);assert.equal(reads,0);release();assert.equal((await read).toString(),'original');assert.equal(reads,1);}
 finally{release();watch.dispose();provider.dispose();}
});
test('a confirmed unavailable project monitor does not prevent opening a file',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let errors=0;
 const channel={async watchStart(){throw Object.assign(Error('monitor unavailable'),{code:'PROJECT_REQUEST_FAILED'});},async read(){return{content:Buffer.from('original'),sha256:digestOf('original')};}};
 const provider=projectProvider(disk,channel,'C:\\project');provider.onFileWatchError(()=>errors++);const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{assert.equal((await provider.readFile(new URI('file:///C:/project/main.cpp'))).toString(),'original');assert.equal(errors,1);}
 finally{watch.dispose();provider.dispose();}
});
test('a confirmed failed monitor start recovers once and reports later file changes',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let starts=0,stops=0,errors=0;const events=[];
 const channel={async watchStart(){if(++starts===1)throw Object.assign(Error('temporarily unavailable'),{code:'PROJECT_REQUEST_FAILED'});},async watchStop(){stops++;},async watchPoll(){return{overflow:false,changes:[{path:'main.cpp',type:0}]};}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10,retryMs:10});provider.onFileWatchError(()=>errors++);provider.onDidChangeFile(changes=>events.push(...changes));const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await waitFor(()=>starts===2&&events.length);assert.equal(stops,0);assert.ok(errors>=1);assert.equal(events[0].resource.toString(),new URI('file:///C:/project/main.cpp').toString());}finally{watch.dispose();provider.dispose();}
});
test('a lost monitor start receipt does not start another monitor',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let starts=0,errors=0;
 const channel={async watchStart(){starts++;throw Object.assign(Error('receipt lost'),{code:'PROJECT_CHANNEL_UNAVAILABLE',sent:true});}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{retryMs:10});provider.onFileWatchError(()=>errors++);const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await waitFor(()=>errors);await new Promise(resolve=>setTimeout(resolve,60));assert.equal(starts,1);}finally{watch.dispose();provider.dispose();}
});
test('repeated confirmed monitor start failures do not retry indefinitely',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let starts=0,errors=0;
 const channel={async watchStart(){starts++;throw Object.assign(Error('unavailable'),{code:'PROJECT_REQUEST_FAILED'});}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{retryMs:10});provider.onFileWatchError(()=>errors++);const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await waitFor(()=>errors===2);await new Promise(resolve=>setTimeout(resolve,50));assert.equal(starts,2);}finally{watch.dispose();provider.dispose();}
});
test('closing the last watch cancels recovery after a confirmed start failure',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let starts=0,errors=0;
 const channel={async watchStart(){starts++;throw Object.assign(Error('unavailable'),{code:'PROJECT_REQUEST_FAILED'});}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{retryMs:60});provider.onFileWatchError(()=>errors++);const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await waitFor(()=>errors);watch.dispose();await new Promise(resolve=>setTimeout(resolve,90));assert.equal(starts,1);}finally{watch.dispose();provider.dispose();}
});
test('a monitor overflow invalidates old project baselines even without an event path',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let releasePoll,errors=0,saves=0;
 const channel={async watchStart(){},async watchStop(){},watchPoll(){return new Promise(resolve=>releasePoll=resolve);},async read(){return{content:Buffer.from('old'),sha256:digestOf('old')};},async save(){saves++;}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10}),uri=new URI('file:///C:/project/main.cpp');provider.onFileWatchError(()=>errors++);const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await provider.readFile(uri);await waitFor(()=>releasePoll);releasePoll({overflow:true,changes:[]});await waitFor(()=>errors===1);await assert.rejects(provider.writeFile(uri,Buffer.from('edit'),{}),/read before saving/);assert.equal(saves,0);}
 finally{watch.dispose();provider.dispose();}
});
test('the real Theia server rejects a stale read after its project directory changes',async()=>{
 const {FileSystemProviderServer}=require('@theia/filesystem/lib/common/remote-file-system-provider'),disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\'),onDidChangeCapabilities:()=>({dispose(){}}),onDidChangeFile:()=>({dispose(){}}),onFileWatchError:()=>({dispose(){}})};
 let releasePoll,finishRead,events=0,reads=0;const channel={async watchStart(){},async watchStop(){},watchPoll(){return new Promise(resolve=>releasePoll=resolve);},read(){if(++reads===1)return Promise.resolve({content:Buffer.from('old'),sha256:digestOf('old')});return new Promise(resolve=>finishRead=resolve);}};
 const server=new FileSystemProviderServer();server.provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10});server.setClient({notifyDidChangeFile(){events++;},notifyFileWatchError(){}});server.init();
 try{await server.watch(1,'file:///C:/project',{recursive:true});const uri='file:///C:/project/src/main.cpp';await server.readFile(uri);const stale=server.readFile(uri);await waitFor(()=>releasePoll&&finishRead);releasePoll({overflow:false,changes:[{path:'src',type:2}]});await waitFor(()=>events===1);finishRead({content:Buffer.from('old'),sha256:digestOf('old')});await assert.rejects(stale,/changed during reading/);}
 finally{server.dispose();}
});
test('an external change during a confirmed save requires a fresh read before another save',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let releasePoll,finishSave,events=0,saves=0;
 const channel={async watchStart(){},async watchStop(){},watchPoll(){return new Promise(resolve=>releasePoll=resolve);},async read(){return{content:Buffer.from('old'),sha256:digestOf('old')};},save(_path,_expected,bytes){saves++;return new Promise(resolve=>finishSave=()=>resolve({sha256:digestOf(bytes)}));}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10}),uri=new URI('file:///C:/project/main.cpp');provider.onDidChangeFile(()=>events++);const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await provider.readFile(uri);const save=provider.writeFile(uri,Buffer.from('edit'),{});await waitFor(()=>releasePoll&&finishSave);releasePoll({overflow:false,changes:[{path:'main.cpp',type:0}]});await waitFor(()=>events===1);finishSave();await save;await assert.rejects(provider.writeFile(uri,Buffer.from('edit again'),{}),/read before saving/);assert.equal(saves,1);}
 finally{watch.dispose();provider.dispose();}
});
test('monitor overflow or lost polling reports an error without inventing file deletions',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let polls=0,errors=0;const events=[];
 const channel={async watchStart(){},async watchPoll(){if(++polls===1)return{overflow:true,changes:[]};throw Error('lost monitor');},async watchStop(){}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10});provider.onDidChangeFile(value=>events.push(value));provider.onFileWatchError(()=>errors++);
 const watcher=provider.watch(new URI('file:///C:/project'),{recursive:true});try{await waitFor(()=>errors===2);assert.deepEqual(events,[]);assert.equal(polls,2);}finally{watcher.dispose();provider.dispose();}
});
test('a confirmed monitor stop permits one recovery and refresh for existing watchers',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let starts=0,stops=0,polls=0,errors=0;const events=[];
 const channel={async watchStart(){starts++;},async watchStop(){stops++;},async watchPoll(){if(++polls===1)throw Error('monitor unavailable');return{overflow:false,changes:[{path:'main.cpp',type:0}]};}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10,retryMs:10});provider.onFileWatchError(()=>errors++);provider.onDidChangeFile(changes=>events.push(...changes));const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await waitFor(()=>starts===2&&events.length>0);assert.equal(stops,1);assert.ok(errors>=2);assert.equal(events[0].resource.toString(),new URI('file:///C:/project/main.cpp').toString());}
 finally{watch.dispose();provider.dispose();}
});
test('an unconfirmed monitor stop never starts another monitor',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let starts=0,stops=0,errors=0;
 const channel={async watchStart(){starts++;},async watchStop(){stops++;throw Error('stop result unknown');},async watchPoll(){throw Error('lost monitor');}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10,retryMs:10});provider.onFileWatchError(()=>errors++);const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await waitFor(()=>errors&&stops);await new Promise(resolve=>setTimeout(resolve,60));assert.equal(starts,1);}
 finally{watch.dispose();provider.dispose();}
});
test('a failed recovery is bounded and does not repeatedly start monitors',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let starts=0,stops=0,errors=0;
 const channel={async watchStart(){if(++starts===2)throw Error('recovery unavailable');},async watchStop(){stops++;},async watchPoll(){throw Error('lost monitor');}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10,retryMs:10});provider.onFileWatchError(()=>errors++);const watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await waitFor(()=>starts===2&&errors===2);await new Promise(resolve=>setTimeout(resolve,60));assert.equal(starts,2);assert.equal(stops,1);}
 finally{watch.dispose();provider.dispose();}
});
test('closing the last project watch cancels pending monitor recovery',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let starts=0,stops=0;
 const channel={async watchStart(){starts++;},async watchStop(){stops++;},async watchPoll(){throw Error('lost monitor');}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10,retryMs:80}),watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await waitFor(()=>stops===1);watch.dispose();await new Promise(resolve=>setTimeout(resolve,120));assert.equal(starts,1);}
 finally{watch.dispose();provider.dispose();}
});
test('disposing the last watch during startup stops the original monitor once',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let release,starts=0,stops=0,polls=0;
 const gate=new Promise(resolve=>release=resolve),channel={async watchStart(){starts++;await gate;},async watchPoll(){polls++;return{overflow:false,changes:[]};},async watchStop(){stops++;}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10}),watch=provider.watch(new URI('file:///C:/project'),{recursive:true});
 try{await waitFor(()=>starts===1);watch.dispose();release();await waitFor(()=>stops===1);await new Promise(resolve=>setTimeout(resolve,30));assert.equal(polls,0);assert.equal(starts,1);}finally{release();watch.dispose();provider.dispose();}
});
test('a watcher added while the old monitor stops is told to refresh',async()=>{
 const URI=require('@theia/core/lib/common/uri').default,disk={capabilities:2,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};let release,starts=0,stops=0,errors=0;
 const gate=new Promise(resolve=>release=resolve),channel={async watchStart(){starts++;},async watchPoll(){return{overflow:false,changes:[]};},async watchStop(){if(++stops===1)await gate;}};
 const provider=projectProvider(disk,channel,'C:\\project',undefined,{intervalMs:10000});provider.onFileWatchError(()=>errors++);const first=provider.watch(new URI('file:///C:/project'),{recursive:true});let second;
 try{await waitFor(()=>starts===1);first.dispose();await waitFor(()=>stops===1);second=provider.watch(new URI('file:///C:/project'),{recursive:true});release();await waitFor(()=>starts===2);assert.equal(errors,1);}finally{release();second?.dispose();provider.dispose();}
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
