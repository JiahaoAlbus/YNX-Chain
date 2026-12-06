import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import * as fsPromises from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require=createRequire(import.meta.url);
test('generated task snapshot accepts complete configuration returned in short reads',async t=>{
 const root=await fsPromises.realpath(await mkdtemp(join(tmpdir(),'ynx-cpp-short-read-')));t.after(()=>fsPromises.rm(root,{recursive:true,force:true}));await mkdir(join(root,'.vscode'));let reads=0,mode='short';const path=join(root,'.vscode/tasks.json');
 const filesystem={...fsPromises,async open(...args){const handle=await fsPromises.open(...args);return new Proxy(handle,{get(target,key){if(key==='read')return async(buffer,offset,length,position)=>{reads++;if(mode==='early'&&reads===2)return{bytesRead:0,buffer};if(mode==='changed'&&reads===2)await fsPromises.appendFile(path,' ');return target.read(buffer,offset,Math.min(length,17),position);};const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});}};
 const source=new URL('../../../native/ynx-cpp/src/build-tasks.cjs',import.meta.url),nativeRequire=createRequire(source),module={exports:{}};
 assert.equal(require('jsonc-parser/package.json').version,'3.3.1');
 const sandbox=vm.createContext({module,exports:module.exports,Buffer,require:name=>name==='node:fs/promises'?filesystem:name==='jsonc-parser'?require(name):nativeRequire(name)});vm.runInContext(readFileSync(source,'utf8'),sandbox);
 const tool=vm.runInContext('({compiler:"/trusted/clang",sdk:"/trusted/sdk",language:"cpp"})',sandbox);await writeFile(path,JSON.stringify(module.exports.taskConfiguration(tool)));
 const snapshot=await module.exports.readGeneratedTasks(root,path,tool);assert.ok(snapshot);assert.ok(reads>1);
 mode='early';reads=0;await assert.rejects(module.exports.readGeneratedTasks(root,path,tool),/configuration changed/i);
 mode='changed';reads=0;await assert.rejects(module.exports.readGeneratedTasks(root,path,tool),/configuration changed/i);
});
test('a FIFO substituted after the configuration check cannot block task discovery',{skip:process.platform==='win32',timeout:5000},async t=>{
 const {spawn}=await import('node:child_process'),{rm}=await import('node:fs/promises');const root=await mkdtemp(join(tmpdir(),'ynx-cpp-task-fifo-'));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'.vscode'));const file=join(root,'.vscode','tasks.json');await writeFile(file,'{}');
 const modulePath=fileURLToPath(new URL('../../../native/ynx-cpp/src/build-tasks.cjs',import.meta.url));const script=`const M=require('node:module'),fs=require('node:fs/promises'),cp=require('node:child_process');const old=M._load;let swapped=false;M._load=function(id,parent,main){if(id==='node:fs/promises')return {...fs,open:async(path,...args)=>{if(path===process.argv[2]&&!swapped){swapped=true;await fs.unlink(path);cp.execFileSync('/usr/bin/mkfifo',[path]);}return fs.open(path,...args);}};return old.call(this,id,parent,main);};const lib=require(process.argv[1]);lib.readGeneratedTasks(process.argv[3],process.argv[2],{}).then(value=>{console.log(value===undefined?'REFUSED':'UNEXPECTED')},error=>{console.error(error);process.exitCode=1});`;
 const child=spawn(process.execPath,['-e',script,modulePath,file,root],{stdio:['ignore','pipe','pipe'],env:{...process.env,NODE_PATH:fileURLToPath(new URL('../node_modules',import.meta.url))}});let out='',err='';child.stdout.on('data',x=>out+=x);child.stderr.on('data',x=>err+=x);const result=await new Promise(resolve=>{const timer=setTimeout(()=>{child.kill('SIGKILL');},1500);child.once('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal});});});assert.deepEqual(result,{code:0,signal:null},err);assert.match(out,/REFUSED/);assert.equal((await (await import('node:fs/promises')).lstat(file)).isFIFO(),true);
});
