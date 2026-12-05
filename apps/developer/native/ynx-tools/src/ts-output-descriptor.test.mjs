import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
const require=createRequire(import.meta.url),skip=process.platform==='darwin'?false:'The descriptor helper is currently available only on macOS.';
const {compile,localWriterOptions,parseOutputIdentity,parseSourceIdentity}=require('./ts-compile.cjs'),ts=require('../../../services/language-service/node_modules/typescript/lib/typescript.js');
test('local compiler identity requires exact decimal device and inode',()=>{
 assert.deepEqual(parseOutputIdentity('7','42'),{dev:7n,ino:42n});
 for(const values of [[undefined,'1'],['1',''],['-1','2'],['01','2'],['1','2x'],['1'.repeat(33),'2']])assert.throws(()=>parseOutputIdentity(...values),/identity is unavailable/);
 for(const values of [[undefined,'1'],['1',''],['-1','2'],['01','2'],['1','2x'],['1'.repeat(33),'2']])assert.throws(()=>parseSourceIdentity(...values),/source identity is unavailable/);
 assert.deepEqual(parseSourceIdentity('1','2','3','-4','5'),{dev:1n,ino:2n,size:3n,mtimeNs:-4n,ctimeNs:5n});
 for(const values of [['1','2','3'],['1','2','-3','4','5'],['1','2','3','-0','5']])assert.throws(()=>parseSourceIdentity(...values),/source identity is unavailable/);
});
test('unsupported local platforms and missing runtime never fall back to path writes',()=>{
 for(const [env,platform] of [[{YNX_WORKSPACE_MODE:'local',THEIA_APP_PROJECT_PATH:'/runtime'},'win32'],[{YNX_WORKSPACE_MODE:'local'},'darwin']])assert.throws(()=>localWriterOptions(env,platform),/unavailable/);
 assert.deepEqual(localWriterOptions({YNX_WORKSPACE_MODE:'hosted'},'win32'),{});
});
async function fixture(run){
 const base=await fsp.realpath(await fsp.mkdtemp(path.join(tmpdir(),'ynx-ts-openat-'))),output=path.join(base,'output'),outside=path.join(base,'outside'),helper=path.join(base,'helper');
 await fsp.mkdir(output,{mode:0o700});await fsp.mkdir(outside,{mode:0o700});
 const source=fileURLToPath(new URL('../../../runtime/ynx-workbench/native/process-tree.c',import.meta.url));
 const built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 try{await run({base,output,outside,helper});}finally{await fsp.rm(base,{recursive:true,force:true});}
}
test('descriptor writer holds original output through a real root replacement',{skip,timeout:10000},()=>fixture(async f=>{
 const fd=fs.openSync(f.output,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW),old=f.output+'-original';
 const child=spawn(f.helper,['--ts-output-write-fd','nested/result.js'],{stdio:['pipe','ignore','pipe',fd]});let error='';child.stderr.on('data',chunk=>error+=chunk);
 try{
  let opened=false;for(let i=0;i<200;i++){try{await fsp.access(path.join(f.output,'nested/result.js'));opened=true;break;}catch{}await new Promise(resolve=>setTimeout(resolve,5));}
  assert.equal(opened,true);await fsp.rename(f.output,old);await fsp.mkdir(f.output,{mode:0o700});const exited=once(child,'exit');child.stdin.end('original bytes');const [code]=await exited;assert.equal(code,0,error);
  assert.equal(await fsp.readFile(path.join(old,'nested/result.js'),'utf8'),'original bytes');assert.deepEqual(await fsp.readdir(f.output),[]);assert.deepEqual(await fsp.readdir(f.outside),[]);
 }finally{if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill('SIGKILL');await exited;}fs.closeSync(fd);}
}));
test('compiler log uses the held original directory, private mode and exact readback',{skip,timeout:10000},()=>fixture(async f=>{
 const fd=fs.openSync(f.output,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW),old=f.output+'-original';
 const child=spawn(f.helper,['--ts-log-write-fd'],{stdio:['pipe','ignore','pipe',fd]});let error='';child.stderr.on('data',chunk=>error+=chunk);
 try{
  let opened=false;for(let i=0;i<200;i++){try{await fsp.access(path.join(f.output,'.ynx-compiler.log'));opened=true;break;}catch{}await new Promise(resolve=>setTimeout(resolve,5));}assert.equal(opened,true);
  await fsp.rename(f.output,old);await fsp.mkdir(f.output,{mode:0o700});const exited=once(child,'exit');child.stdin.end('original compiler output\n');const [code]=await exited;assert.equal(code,0,error);
  const file=path.join(old,'.ynx-compiler.log');assert.equal((await fsp.stat(file)).mode&0o777,0o600);assert.equal(await fsp.readFile(file,'utf8'),'original compiler output\n');assert.deepEqual(await fsp.readdir(f.output),[]);
  const read=spawnSync(f.helper,['--ts-log-read-fd'],{encoding:'utf8',stdio:['ignore','pipe','pipe',fd]});assert.equal(read.status,0,read.stderr);assert.equal(read.stdout,'original compiler output\n');
 }finally{if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill('SIGKILL');await exited;}fs.closeSync(fd);}
}));
test('compiler log refuses a symlink or existing file without touching either',{skip},()=>fixture(async f=>{
 const fd=fs.openSync(f.output,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW),target=path.join(f.outside,'existing');await fsp.writeFile(target,'retain');await fsp.symlink(target,path.join(f.output,'.ynx-compiler.log'));
 try{for(const mode of ['--ts-log-write-fd','--ts-log-read-fd']){const result=spawnSync(f.helper,[mode],{input:'unexpected',encoding:'utf8',stdio:['pipe','pipe','pipe',fd]});assert.notEqual(result.status,0);assert.equal(await fsp.readFile(target,'utf8'),'retain');}}
 finally{fs.closeSync(fd);}
}));
test('owned compiler logs are bounded, readable and refuse a replacement output',{skip,timeout:15000},()=>fixture(async f=>{
 const {createOwnedCompilerLog,readOriginalCompilerLog,LIMIT}=require('./ts-operation-log.cjs'),app=path.join(f.base,'app'),backend=path.join(app,'lib/backend');await fsp.mkdir(backend,{recursive:true});await fsp.copyFile(f.helper,path.join(backend,'ynx-process-tree'));
 const identity=await fsp.lstat(f.output),intent={output:f.output,outputDevice:identity.dev,outputInode:identity.ino},env={THEIA_APP_PROJECT_PATH:app},log=createOwnedCompilerLog(intent,env);
 log.write(Buffer.alloc(LIMIT+1,65));const receipt=await log.finish();assert.equal(receipt.status,'truncated');assert.deepEqual(await log.finish(),receipt);
 const read=await readOriginalCompilerLog(intent,env,receipt);assert.equal(read.status,'available');assert.equal(Buffer.byteLength(read.text),LIMIT);assert.ok(read.text.startsWith('AAAA'));
 await fsp.writeFile(path.join(f.output,'.ynx-compiler.log'),Buffer.alloc(LIMIT,66));assert.deepEqual(await readOriginalCompilerLog(intent,env,receipt),{status:'unavailable'});
 const original=f.output+'-original';await fsp.rename(f.output,original);await fsp.mkdir(f.output,{mode:0o700});await fsp.writeFile(path.join(f.output,'.ynx-compiler.log'),'replacement',{mode:0o600});
 assert.deepEqual(await readOriginalCompilerLog(intent,env,receipt),{status:'unavailable'});assert.equal(await fsp.readFile(path.join(f.output,'.ynx-compiler.log'),'utf8'),'replacement');assert.equal((await fsp.stat(path.join(original,'.ynx-compiler.log'))).size,LIMIT);
}));
test('a pre-existing compiler log is retained and logging is reported unavailable',{skip,timeout:10000},()=>fixture(async f=>{
 const {createOwnedCompilerLog}=require('./ts-operation-log.cjs'),app=path.join(f.base,'app'),backend=path.join(app,'lib/backend');await fsp.mkdir(backend,{recursive:true});await fsp.copyFile(f.helper,path.join(backend,'ynx-process-tree'));
 const file=path.join(f.output,'.ynx-compiler.log');await fsp.writeFile(file,'original data',{mode:0o600});const stat=await fsp.lstat(f.output),log=createOwnedCompilerLog({output:f.output,outputDevice:stat.dev,outputInode:stat.ino},{THEIA_APP_PROJECT_PATH:app});
 log.write('new output');assert.deepEqual(await log.finish(),{status:'unavailable'});assert.equal(await fsp.readFile(file,'utf8'),'original data');
}));
test('an unconfirmed compiler output stream never produces a complete log receipt',{skip,timeout:10000},()=>fixture(async f=>{
 const {createOwnedCompilerLog}=require('./ts-operation-log.cjs'),app=path.join(f.base,'app'),backend=path.join(app,'lib/backend');await fsp.mkdir(backend,{recursive:true});await fsp.copyFile(f.helper,path.join(backend,'ynx-process-tree'));
 const stat=await fsp.lstat(f.output),log=createOwnedCompilerLog({output:f.output,outputDevice:stat.dev,outputInode:stat.ino},{THEIA_APP_PROJECT_PATH:app});log.write('partial output');log.fail();assert.deepEqual(await log.finish(),{status:'unavailable'});assert.equal(await fsp.readFile(path.join(f.output,'.ynx-compiler.log'),'utf8'),'partial output');
}));
test('missing compiler log helper leaves the original output untouched and unavailable',{skip,timeout:10000},()=>fixture(async f=>{
 const {createOwnedCompilerLog,readOriginalCompilerLog}=require('./ts-operation-log.cjs'),app=path.join(f.base,'missing-app');await fsp.mkdir(app);
 const stat=await fsp.lstat(f.output),intent={output:f.output,outputDevice:stat.dev,outputInode:stat.ino},env={THEIA_APP_PROJECT_PATH:app};
 const log=createOwnedCompilerLog(intent,env);log.write('compiler output');assert.deepEqual(await log.finish(),{status:'unavailable'});
 assert.deepEqual(await readOriginalCompilerLog(intent,env,{status:'complete',bytes:0,sha256:'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'}),{status:'unavailable'});
 assert.deepEqual(await fsp.readdir(f.output),[]);
}));
test('compiler log can be written and read under the workspace-only sandbox',{skip,timeout:10000},()=>fixture(async f=>{
 const fd=fs.openSync(f.output,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW),escape=value=>value.replaceAll('\\','\\\\').replaceAll('"','\\"');
 try{
  const policy=`(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "${escape(f.output)}"))`;
  const write=spawnSync('/usr/bin/sandbox-exec',['-p',policy,f.helper,'--ts-log-write-fd'],{input:'compiler diagnostics\n',encoding:'utf8',stdio:['pipe','pipe','pipe',fd]});
  assert.equal(write.status,0,write.stderr);
  const read=spawnSync('/usr/bin/sandbox-exec',['-p',policy,f.helper,'--ts-log-read-fd'],{encoding:'utf8',stdio:['ignore','pipe','pipe',fd]});
  assert.equal(read.status,0,read.stderr);assert.equal(read.stdout,'compiler diagnostics\n');assert.deepEqual(await fsp.readdir(f.outside),[]);
 }finally{fs.closeSync(fd);}
}));
test('descriptor writer rejects symlink, traversal and output collisions without touching targets',{skip},()=>fixture(async f=>{
 const fd=fs.openSync(f.output,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
 const run=(mode,name,input='')=>spawnSync(f.helper,[mode,name],{input,encoding:'utf8',stdio:['pipe','pipe','pipe',fd]});
 try{
  assert.equal(run('--ts-output-check-fd','nested/file.js').status,0);await fsp.symlink(f.outside,path.join(f.output,'nested'));
  assert.notEqual(run('--ts-output-write-fd','nested/file.js','bad').status,0);assert.notEqual(run('--ts-output-write-fd','safe/../../escape','bad').status,0);
  await fsp.writeFile(path.join(f.output,'existing.js'),'keep');assert.notEqual(run('--ts-output-check-fd','existing.js').status,0);assert.notEqual(run('--ts-output-write-fd','existing.js','bad').status,0);
  assert.equal(await fsp.readFile(path.join(f.output,'existing.js'),'utf8'),'keep');assert.deepEqual(await fsp.readdir(f.outside),[]);
 }finally{fs.closeSync(fd);}
}));
test('descriptor writer works inside a workspace-only macOS write sandbox',{skip},()=>fixture(async f=>{
 const fd=fs.openSync(f.output,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW),escape=value=>value.replaceAll('\\','\\\\').replaceAll('"','\\"');
 try{
  const policy=`(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "${escape(f.output)}"))`;
  const result=spawnSync('/usr/bin/sandbox-exec',['-p',policy,f.helper,'--ts-output-write-fd','nested/sandbox.js'],{input:'sandbox output',encoding:'utf8',stdio:['pipe','pipe','pipe',fd]});
  assert.equal(result.status,0,result.stderr);assert.equal(await fsp.readFile(path.join(f.output,'nested/sandbox.js'),'utf8'),'sandbox output');assert.deepEqual(await fsp.readdir(f.outside),[]);
 }finally{fs.closeSync(fd);}
}));
test('real TypeScript compiler uses the native descriptor writer for normal nested output',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-'));
 await fsp.mkdir(path.join(project,'nested'));await fsp.writeFile(path.join(project,'nested','value.ts'),'export const value=42;');const source=path.join(project,'main.ts');await fsp.writeFile(source,'import {value} from "./nested/value"; console.log(value);');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS',emitBOM:true}}));
 const program=compile(ts,project,source,output,{helper:f.helper}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
 assert.deepEqual([...(await fsp.readFile(program)).subarray(0,3)],[0xef,0xbb,0xbf]);
}));
test('native descriptor output maps special-character source names to their original file',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project #1%');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'résumé #1%?.ts');
 await fsp.writeFile(source,'const value = 42;\nthrow new Error(String(value));\n');
 const program=compile(ts,project,source,output,{helper:f.helper}),run=spawnSync(process.execPath,['--enable-source-maps',program],{encoding:'utf8'});
 assert.equal(run.status,1);assert.ok(run.stderr.includes(`${source}:2:`),run.stderr);
}));
test('native descriptor output preserves NodeNext package imports and self-references',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project'),src=path.join(project,'src');await fsp.mkdir(src,{recursive:true});
 const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(src,'main.ts');
 await fsp.writeFile(path.join(project,'package.json'),JSON.stringify({name:'ynx-local-descriptor-test',type:'module',imports:{'#helper':'./dist/helper.js'},exports:'./dist/helper.js'}));
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist',resolveJsonModule:true},include:['src']}));
 await fsp.writeFile(source,'import { value } from "#helper"; import { value as self } from "ynx-local-descriptor-test"; import metadata from "../package.json" with { type: "json" }; console.log(value + self, metadata.imports["#helper"]);\n');
 await fsp.writeFile(path.join(src,'helper.ts'),'export const value: number = 21;\n');
 const program=compile(ts,project,source,output,{helper:f.helper}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 ./dist/helper.js');await assert.rejects(fsp.access(path.join(project,'dist')),{code:'ENOENT'});
}));
test('native descriptor output preserves a package JSON used only by CommonJS require',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project'),src=path.join(project,'src');await fsp.mkdir(src,{recursive:true});
 const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(src,'main.ts');
 await fsp.writeFile(path.join(project,'package.json'),JSON.stringify({version:'5.7',type:'commonjs',imports:{'#helper':'./dist/helper.js'}}));
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist',resolveJsonModule:true},include:['src']}));
 await fsp.writeFile(source,'declare function require(id: string): any; import { value } from "#helper"; const metadata = require("../package.json"); console.log(value, metadata.version, metadata.imports["#helper"]);\n');
 await fsp.writeFile(path.join(src,'helper.ts'),'export const value: number = 42;\n');
 const program=compile(ts,project,source,output,{helper:f.helper}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 5.7 ./dist/helper.js');
}));
test('native descriptor output copies a literal CommonJS JSON resource with the original source bound',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),resource=path.join(project,'settings.json');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./settings.json").value);\n');await fsp.writeFile(resource,'{"value":42}');
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');assert.equal(await fsp.readFile(resource,'utf8'),'{"value":42}');
}));
test('native descriptor output loads an extensionless CommonJS JSON resource',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),resource=path.join(project,'settings.json');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./settings").value);\n');await fsp.writeFile(resource,'{"value":42}');
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');assert.equal(await fsp.readFile(resource,'utf8'),'{"value":42}');
}));
test('native descriptor output supports require.resolve for project JSON resources',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),resource=path.join(project,'settings.json');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));await fsp.writeFile(source,'declare const require: any; const fs = require("node:fs"); console.log(JSON.parse(fs.readFileSync(require.resolve("./settings"), "utf8")).value);\n');await fsp.writeFile(resource,'{"value":42}');
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');assert.equal(await fsp.readFile(resource,'utf8'),'{"value":42}');
}));
test('native descriptor output preserves resolved JSON bytes and cache identity',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),resource=path.join(project,'settings.json'),bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('{ "value": 42 }\r\n')]);
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS',resolveJsonModule:true,esModuleInterop:true}}));await fsp.writeFile(resource,bytes);
 await fsp.writeFile(source,`import value from './settings.json'; declare const require: any; const resolved=require.resolve('./settings.json'); console.log(value.value,require('node:fs').readFileSync(resolved).toString('hex')===${JSON.stringify(bytes.toString('hex'))},require.cache[resolved]?.exports===value);\n`);
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true true');assert.deepEqual(await fsp.readFile(resource),bytes);
}));
test('native descriptor output omits an unused JSON fallback shadowed by emitted JavaScript',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts');
 await fsp.writeFile(path.join(project,'settings.ts'),'export const value=42;\n');await fsp.writeFile(path.join(project,'settings.json'),'{"private":"unused"}');
 await fsp.writeFile(source,`import {value} from './settings'; declare const require: any; console.log(value,require.resolve('./settings').endsWith('settings.js'));\n`);
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true');await assert.rejects(fsp.access(path.join(output,'settings.json')),{code:'ENOENT'});assert.equal(await fsp.readFile(path.join(project,'settings.json'),'utf8'),'{"private":"unused"}');
}));
test('native descriptor output preserves resolved JavaScript bytes and Node cache identity',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),asset=path.join(project,'asset.js'),bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('module.exports = 42;\r\n')]);
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));await fsp.writeFile(asset,bytes);
 await fsp.writeFile(source,`declare const require: any; const fs = require("node:fs"), value = require("./asset.js"), resolved = require.resolve("./asset.js"); console.log(value, fs.readFileSync(resolved).toString("hex") === ${JSON.stringify(bytes.toString('hex'))}, require.cache[resolved]?.exports === value);\n`);
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true true');assert.deepEqual(await fsp.readFile(asset),bytes);
}));
test('a resolved JavaScript resource changed during descriptor output cannot report success',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),asset=path.join(project,'asset.js'),wrapper=path.join(f.base,'change-js-data');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));await fsp.writeFile(source,'declare const require: any; console.log(require.resolve("./asset.js"));\n');await fsp.writeFile(asset,'module.exports = 42;\n');
 const identity=await fsp.lstat(source,{bigint:true}),quote=value=>"'"+value.replaceAll("'", "'\\''")+"'";await fsp.writeFile(wrapper,`#!/bin/sh\nif [ "$1" = "--ts-output-write-fd" ]; then printf 'module.exports = 999;' > ${quote(asset)}; fi\nexec ${quote(f.helper)} "$@"\n`,{mode:0o700});
 assert.throws(()=>compile(ts,project,source,output,{helper:wrapper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),/project input.*changed/i);assert.equal(await fsp.readFile(asset,'utf8'),'module.exports = 999;');
}));
test('a require.resolve resource changed during descriptor output cannot report success',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),resource=path.join(project,'settings.json'),wrapper=path.join(f.base,'change-resolve');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));await fsp.writeFile(source,'declare const require: any; const fs = require("node:fs"); console.log(fs.readFileSync(require.resolve("./settings.json"), "utf8"));\n');await fsp.writeFile(resource,'{"value":42}');
 const identity=await fsp.lstat(source,{bigint:true}),quote=value=>"'"+value.replaceAll("'", "'\\''")+"'";await fsp.writeFile(wrapper,`#!/bin/sh\nif [ "$1" = "--ts-output-write-fd" ]; then printf '{"value":999}' > ${quote(resource)}; fi\nexec ${quote(f.helper)} "$@"\n`,{mode:0o700});
 assert.throws(()=>compile(ts,project,source,output,{helper:wrapper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),/project input.*changed/i);assert.equal(await fsp.readFile(resource,'utf8'),'{"value":999}');
}));
test('native descriptor output runs a JavaScript dependency and its JSON resource',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),dependency=path.join(project,'service.js'),resource=path.join(project,'settings.json');
 await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./service").value);\n');await fsp.writeFile(dependency,'exports.value = require("./settings.json").value;\n');await fsp.writeFile(resource,'{"value":42}');
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');assert.equal(await fsp.readFile(resource,'utf8'),'{"value":42}');
}));
test('native descriptor output maps JavaScript errors to the original project file',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project # %');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),dependency=path.join(project,'service #1%?.js');
 await fsp.writeFile(source,'declare function require(id: string): any; require("./service #1%?.js").fail();\n');await fsp.writeFile(dependency,'exports.fail = function() {\n  throw new Error("expected");\n};\n');
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,['--enable-source-maps',program],{encoding:'utf8'});
 assert.equal(run.status,1);assert.ok(run.stderr.includes(`${dependency}:2:9`),run.stderr);
}));
test('native descriptor output retains an existing JavaScript source map',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),origin=path.join(project,'original.ts'),dependency=path.join(project,'service.js');
 const text='export function fail() {\n  throw new Error("expected");\n}\n',generated=ts.transpileModule(text,{fileName:origin,compilerOptions:{module:ts.ModuleKind.CommonJS,sourceMap:true,inlineSources:true}});
 await fsp.writeFile(origin,text);await fsp.writeFile(dependency,generated.outputText.replace('original.js.map','service.js.map'));await fsp.writeFile(dependency+'.map',generated.sourceMapText);await fsp.writeFile(source,'declare function require(id: string): any; require("./service").fail();\n');
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,['--enable-source-maps',program],{encoding:'utf8'});
 assert.equal(run.status,1);assert.ok(run.stderr.includes(`${origin}:2:`),run.stderr);
}));
test('native descriptor output resolves an indexed map section from a local file',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project'),maps=path.join(project,'maps');await fsp.mkdir(maps,{recursive:true});const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),origin=path.join(project,'original.ts'),dependency=path.join(project,'service.js');
 const text='exports.fail = function() {\n  throw new Error("expected");\n};\n';await fsp.writeFile(origin,text);await fsp.writeFile(dependency,text+'//# sourceMappingURL=service.js.map\n');
 await fsp.writeFile(path.join(maps,'section.map'),JSON.stringify({version:3,sources:['../original.ts'],sourcesContent:[text],names:[],mappings:'AAAA;AACA;AACA'}));
 await fsp.writeFile(dependency+'.map',JSON.stringify({version:3,sections:[{offset:{line:0,column:0},url:'maps/section.map'}]}));await fsp.writeFile(source,'declare function require(id: string): any; require("./service").fail();\n');
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,['--enable-source-maps',program],{encoding:'utf8'});
 assert.equal(run.status,1);assert.ok(run.stderr.includes(`${origin}:2:`),run.stderr);
}));
test('an indexed map section changed during descriptor output cannot report success',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project'),maps=path.join(project,'maps');await fsp.mkdir(maps,{recursive:true});const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),dependency=path.join(project,'service.js'),section=path.join(maps,'section.map'),wrapper=path.join(f.base,'change-section');
 await fsp.writeFile(dependency,'exports.value = 42;\n//# sourceMappingURL=service.js.map\n');await fsp.writeFile(section,JSON.stringify({version:3,sources:['../original.ts'],sourcesContent:['exports.value = 42;\n'],names:[],mappings:'AAAA'}));
 await fsp.writeFile(dependency+'.map',JSON.stringify({version:3,sections:[{offset:{line:0,column:0},url:'maps/section.map'}]}));await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./service").value);\n');
 const identity=await fsp.lstat(source,{bigint:true}),quote=value=>"'"+value.replaceAll("'", "'\\''")+"'";await fsp.writeFile(wrapper,`#!/bin/sh\nif [ "$1" = "--ts-output-write-fd" ]; then printf 'changed' > ${quote(section)}; fi\nexec ${quote(f.helper)} "$@"\n`,{mode:0o700});
 assert.throws(()=>compile(ts,project,source,output,{helper:wrapper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),/project input.*changed/i);assert.equal(await fsp.readFile(section,'utf8'),'changed');
}));
test('an indexed map cannot read a section linked outside the project',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),dependency=path.join(project,'service.js'),outside=path.join(f.outside,'section.map');
 await fsp.writeFile(outside,JSON.stringify({version:3,sources:['hidden.ts'],sourcesContent:['outside-only-sentinel'],names:[],mappings:'AAAA'}));await fsp.symlink(outside,path.join(project,'section.map'));
 await fsp.writeFile(dependency,'exports.value = 42;\n//# sourceMappingURL=service.js.map\n');await fsp.writeFile(dependency+'.map',JSON.stringify({version:3,sections:[{offset:{line:0,column:0},url:'section.map'}]}));await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./service").value);\n');
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,['--enable-source-maps',program],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');assert.equal((await fsp.readFile(path.join(output,'service.js'),'utf8')).includes('outside-only-sentinel'),false);assert.match(await fsp.readFile(outside,'utf8'),/outside-only-sentinel/);
}));
test('a JavaScript source map changed during descriptor output cannot report success',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),origin=path.join(project,'original.ts'),dependency=path.join(project,'service.js'),map=dependency+'.map',wrapper=path.join(f.base,'change-map');
 const text='export const value = 42;\n',generated=ts.transpileModule(text,{fileName:origin,compilerOptions:{module:ts.ModuleKind.CommonJS,sourceMap:true,inlineSources:true}});
 await fsp.writeFile(origin,text);await fsp.writeFile(dependency,generated.outputText.replace('original.js.map','service.js.map'));await fsp.writeFile(map,generated.sourceMapText);await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./service").value);\n');
 const identity=await fsp.lstat(source,{bigint:true}),quote=value=>"'"+value.replaceAll("'", "'\\''")+"'";
 await fsp.writeFile(wrapper,`#!/bin/sh\nif [ "$1" = "--ts-output-write-fd" ]; then printf 'changed' > ${quote(map)}; fi\nexec ${quote(f.helper)} "$@"\n`,{mode:0o700});
 assert.throws(()=>compile(ts,project,source,output,{helper:wrapper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),/project input.*changed/i);assert.equal(await fsp.readFile(map,'utf8'),'changed');
}));
test('native descriptor output preserves package data shared by TypeScript and JavaScript',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project'),src=path.join(project,'src');await fsp.mkdir(src,{recursive:true});const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(src,'main.ts');
 await fsp.writeFile(path.join(project,'package.json'),JSON.stringify({type:'commonjs',version:'1.2.3',imports:{'#helper':'./dist/helper.js'}}));
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},include:['src']}));
 await fsp.writeFile(source,'declare function require(id: string): any; import { value } from "#helper"; const service = require("./service"); const pkg = require("../package.json"); console.log(value, service.version, service.target, pkg === service.pkg);\n');
 await fsp.writeFile(path.join(src,'helper.ts'),'export const value = 42;\n');await fsp.writeFile(path.join(src,'service.js'),'const pkg = require("../package.json"); exports.version = pkg.version; exports.target = pkg.imports["#helper"]; exports.pkg = pkg;\n');
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 1.2.3 ./dist/helper.js true');await assert.rejects(fsp.access(path.join(project,'dist')),{code:'ENOENT'});
}));
test('JavaScript dependency changes during descriptor output prevent successful compilation',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),dependency=path.join(project,'service.js'),wrapper=path.join(f.base,'change-js');
 await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./service").value);\n');await fsp.writeFile(dependency,'exports.value = 42;\n');
 const identity=await fsp.lstat(source,{bigint:true}),quote=value=>"'"+value.replaceAll("'", "'\\''")+"'";
 await fsp.writeFile(wrapper,`#!/bin/sh\nif [ "$1" = "--ts-output-write-fd" ]; then printf 'exports.value = 999;' > ${quote(dependency)}; fi\nexec ${quote(f.helper)} "$@"\n`,{mode:0o700});
 assert.throws(()=>compile(ts,project,source,output,{helper:wrapper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),/project input.*changed/i);assert.equal(await fsp.readFile(dependency,'utf8'),'exports.value = 999;');
}));
test('a JavaScript dependency linked outside the project is not copied',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),outside=path.join(f.outside,'service.js');
 await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./service").value);\n');await fsp.writeFile(outside,'exports.value = 42;');await fsp.symlink(outside,path.join(project,'service.js'));
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.notEqual(run.status,0);await assert.rejects(fsp.access(path.join(output,'service.js')),{code:'ENOENT'});assert.equal(await fsp.readFile(outside,'utf8'),'exports.value = 42;');
}));
test('a CommonJS JSON resource changed during descriptor output cannot report success',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),resource=path.join(project,'settings.json'),wrapper=path.join(f.base,'change-json');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./settings.json").value);\n');await fsp.writeFile(resource,'{"value":42}');
 const identity=await fsp.lstat(source,{bigint:true}),quote=value=>"'"+value.replaceAll("'", "'\\''")+"'";
 await fsp.writeFile(wrapper,`#!/bin/sh\nif [ "$1" = "--ts-output-write-fd" ]; then printf '{"value":999}' > ${quote(resource)}; fi\nexec ${quote(f.helper)} "$@"\n`,{mode:0o700});
 assert.throws(()=>compile(ts,project,source,output,{helper:wrapper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),/project input.*changed/i);assert.equal(await fsp.readFile(resource,'utf8'),'{"value":999}');
}));
test('an extensionless JSON resource changed during descriptor output cannot report success',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),resource=path.join(project,'settings.json'),wrapper=path.join(f.base,'change-json');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./settings").value);\n');await fsp.writeFile(resource,'{"value":42}');
 const identity=await fsp.lstat(source,{bigint:true}),quote=value=>"'"+value.replaceAll("'", "'\\''")+"'";
 await fsp.writeFile(wrapper,`#!/bin/sh\nif [ "$1" = "--ts-output-write-fd" ]; then printf '{"value":999}' > ${quote(resource)}; fi\nexec ${quote(f.helper)} "$@"\n`,{mode:0o700});
 assert.throws(()=>compile(ts,project,source,output,{helper:wrapper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),/project input.*changed/i);assert.equal(await fsp.readFile(resource,'utf8'),'{"value":999}');
}));
test('a CommonJS JSON resource link outside the project is not copied',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),outside=path.join(f.outside,'settings.json');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));await fsp.writeFile(source,'declare function require(id: string): any; console.log(require("./settings.json").value);\n');
 await fsp.writeFile(outside,'{"value":42}');await fsp.symlink(outside,path.join(project,'settings.json'));const identity=await fsp.lstat(source,{bigint:true});
 const program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.notEqual(run.status,0);await assert.rejects(fsp.access(path.join(output,'settings.json')),{code:'ENOENT'});assert.equal(await fsp.readFile(outside,'utf8'),'{"value":42}');
}));
for(const specifier of ['./settings.json','./settings'])test(`a CommonJS JSON link into compiler files is not copied for ${specifier}`,{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts');
 const compilerJson=require.resolve('../../../services/language-service/node_modules/typescript/lib/typesMap.json');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));await fsp.writeFile(source,`declare function require(id: string): any; console.log(require(${JSON.stringify(specifier)}));\n`);
 await fsp.symlink(compilerJson,path.join(project,'settings.json'));const identity=await fsp.lstat(source,{bigint:true});
 const program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.notEqual(run.status,0);await assert.rejects(fsp.access(path.join(output,'settings.json')),{code:'ENOENT'});
}));
test('a TypeScript JSON import through a project link into compiler files is rejected',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts');
 const compilerJson=require.resolve('../../../services/language-service/node_modules/typescript/lib/typesMap.json');
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS',resolveJsonModule:true,esModuleInterop:true}}));
 await fsp.writeFile(source,'import settings from "./settings.json"; console.log(settings);\n');await fsp.symlink(compilerJson,path.join(project,'settings.json'));
 const identity=await fsp.lstat(source,{bigint:true});assert.throws(()=>compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),/Cannot find module|outside|project/i);assert.deepEqual(await fsp.readdir(output),[]);
}));
test('native descriptor output runs the project package main without changing its imported metadata',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project'),src=path.join(project,'src');await fsp.mkdir(src,{recursive:true});
 const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(src,'main.ts');
 await fsp.writeFile(path.join(project,'package.json'),JSON.stringify({version:'1.2.3',type:'commonjs',main:'dist/entry.js'}));
 await fsp.writeFile(path.join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS',rootDir:'./src',outDir:'./dist'},include:['src']}));
 await fsp.writeFile(source,'declare function require(id: string): any; const pkg = require(".."); const metadata = require("../package.json"); console.log(pkg.value, metadata.version, metadata.main);\n');
 await fsp.writeFile(path.join(src,'entry.ts'),'export const value = 42;\n');
 const program=compile(ts,project,source,output,{helper:f.helper}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 1.2.3 dist/entry.js');await assert.rejects(fsp.access(path.join(project,'dist')),{code:'ENOENT'});
}));
test('compiler refuses a new path after its held output is replaced during helper write',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),old=output+'-original',source=path.join(project,'main.ts'),wrapper=path.join(f.base,'swap-helper');
 await fsp.writeFile(source,'console.log(42);');
 // The test wrapper swaps the path only at the first real descriptor write.
 const quote=value=>"'"+value.replaceAll("'", "'\\''")+"'";
 await fsp.writeFile(wrapper,`#!/bin/sh\nif [ "$1" = "--ts-output-write-fd" ] && [ ! -e ${quote(old)} ]; then /bin/mv ${quote(output)} ${quote(old)}; /bin/mkdir ${quote(output)}; fi\nexec ${quote(f.helper)} "$@"\n`,{mode:0o700});
 assert.throws(()=>compile(ts,project,source,output,{helper:wrapper}),/output directory changed/i);
 assert.deepEqual(await fsp.readdir(output),[]);assert.ok((await fsp.readdir(old)).length>0);
}));
test('compiler rejects replacement between output identity checks and descriptor open',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),old=output+'-original',source=path.join(project,'main.ts');await fsp.writeFile(source,'console.log(42);');
 let checks=0;const fakeFs={...fs,lstatSync(name,...args){if(name===output&&++checks===3){fs.renameSync(output,old);fs.mkdirSync(output,{mode:0o700});}return fs.lstatSync(name,...args);}};
 const module={exports:{}},sourceCode=await fsp.readFile(new URL('./ts-compile.cjs',import.meta.url),'utf8');
 vm.runInNewContext(sourceCode,{module,require:name=>name==='node:fs'?fakeFs:require(name),process});
 assert.throws(()=>module.exports.compile(ts,project,source,output,{helper:f.helper}),/output directory changed/i);assert.deepEqual(await fsp.readdir(output),[]);assert.deepEqual(await fsp.readdir(old),[]);
}));
test('compiler rejects output replaced before the original task begins',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),old=output+'-original',source=path.join(project,'main.ts');await fsp.writeFile(source,'console.log(42);');
 const original=await fsp.lstat(output,{bigint:true});await fsp.rename(output,old);await fsp.mkdir(output,{mode:0o700});await fsp.writeFile(path.join(output,'user-data'),'keep');
 assert.throws(()=>compile(ts,project,source,output,{helper:f.helper,expectedIdentity:{dev:original.dev,ino:original.ino}}),/output directory changed/i);
 assert.deepEqual(await fsp.readdir(old),[]);assert.deepEqual(await fsp.readdir(output),['user-data']);assert.equal(await fsp.readFile(path.join(output,'user-data'),'utf8'),'keep');
}));
test('compiler rejects a source replaced before the original task begins',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),original=source+'-original';await fsp.writeFile(source,'console.log(42);');
 const expected=await fsp.lstat(source,{bigint:true});await fsp.rename(source,original);await fsp.writeFile(source,'console.log(999);');
 assert.throws(()=>compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:expected.dev,ino:expected.ino}}),/source.*changed/i);
 assert.deepEqual(await fsp.readdir(output),[]);assert.equal(await fsp.readFile(source,'utf8'),'console.log(999);');assert.equal(await fsp.readFile(original,'utf8'),'console.log(42);');
}));
test('compiler rejects an in-place source edit after task preparation',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts');await fsp.writeFile(source,'console.log(42);');
 const expected=await fsp.lstat(source,{bigint:true});await fsp.writeFile(source,'console.log(43);');await fsp.utimes(source,new Date(),new Date(Date.now()+2000));const current=await fsp.lstat(source,{bigint:true});assert.equal(current.ino,expected.ino);assert.equal(current.size,expected.size);
 assert.throws(()=>compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:expected.dev,ino:expected.ino,size:expected.size,mtimeNs:expected.mtimeNs,ctimeNs:expected.ctimeNs}}),/source.*changed/i);assert.deepEqual(await fsp.readdir(output),[]);
}));
for(const kind of ['in-place','replacement'])test(`compiler retains source data when it changes ${kind} during compilation`,{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),original=source+'-original';await fsp.writeFile(source,'console.log(42);');
 const expected=await fsp.lstat(source,{bigint:true});let changed=false;
 const compiler={...ts,createProgram(...args){const program=ts.createProgram(...args);if(kind==='replacement'){fs.renameSync(source,original);fs.writeFileSync(source,'console.log(999);');}else fs.writeFileSync(source,'console.log(999);');changed=true;return program;}};
 assert.throws(()=>compile(compiler,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:expected.dev,ino:expected.ino}}),/source.*changed/i);
 assert.equal(changed,true);assert.deepEqual(await fsp.readdir(output),[]);assert.equal(await fsp.readFile(source,'utf8'),'console.log(999);');if(kind==='replacement')assert.equal(await fsp.readFile(original,'utf8'),'console.log(42);');
}));
test('source changed during descriptor output never reports successful compilation',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),wrapper=path.join(f.base,'change-source');await fsp.writeFile(source,'console.log(42);');
 const expected=await fsp.lstat(source,{bigint:true}),quote=value=>"'"+value.replaceAll("'", "'\\''")+"'";
 await fsp.writeFile(wrapper,`#!/bin/sh\nif [ "$1" = "--ts-output-write-fd" ]; then printf 'console.log(999);' > ${quote(source)}; fi\nexec ${quote(f.helper)} "$@"\n`,{mode:0o700});
 assert.throws(()=>compile(ts,project,source,output,{helper:wrapper,expectedSourceIdentity:{dev:expected.dev,ino:expected.ino}}),/source.*changed/i);
 assert.equal(await fsp.readFile(source,'utf8'),'console.log(999);');assert.ok((await fsp.readdir(output)).length>0);
}));
test('descriptor source preserves TypeScript BOM decoding for UTF-8 and UTF-16',{skip,timeout:15000},()=>fixture(async f=>{
 const project=path.join(f.base,'project'),source=path.join(project,'main.ts');await fsp.mkdir(project);const text='console.log(42);';
 for(const bytes of [Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(text)]),Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(text,'utf16le')]),Buffer.concat([Buffer.from([0xfe,0xff]),Buffer.from(text,'utf16le').swap16()])]){
  await fsp.writeFile(source,bytes);const identity=await fsp.lstat(source,{bigint:true}),output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-'));
  const program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
 }
}));
test('an in-place change during descriptor source reading is rejected',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts');await fsp.writeFile(source,'console.log(42);');
 const expected=await fsp.lstat(source,{bigint:true});let sourceFd,changed=false;const fakeFs={...fs,openSync(name,...args){const fd=fs.openSync(name,...args);if(name===source)sourceFd=fd;return fd;},readSync(fd,...args){const count=fs.readSync(fd,...args);if(fd===sourceFd&&!changed){changed=true;fs.writeFileSync(source,'console.log(999);');}return count;}};
 const module={exports:{}},sourceCode=await fsp.readFile(new URL('./ts-compile.cjs',import.meta.url),'utf8');vm.runInNewContext(sourceCode,{module,require:name=>name==='node:fs'?fakeFs:require(name),process,Buffer});
 assert.throws(()=>module.exports.compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:expected.dev,ino:expected.ino}}),/source.*changed/i);assert.equal(changed,true);assert.deepEqual(await fsp.readdir(output),[]);assert.equal(await fsp.readFile(source,'utf8'),'console.log(999);');
}));
for(const kind of ['import','config'])test(`compiler rejects a changed project ${kind} before output`,{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),dependency=path.join(project,'value.ts'),config=path.join(project,'tsconfig.json');
 await fsp.writeFile(source,'import { value } from "./value"; console.log(value);');await fsp.writeFile(dependency,'export const value = 42;');await fsp.writeFile(config,JSON.stringify({compilerOptions:{module:'CommonJS'}}));const identity=await fsp.lstat(source,{bigint:true});let changed=false;
 const compiler={...ts,createProgram(...args){const program=ts.createProgram(...args);fs.writeFileSync(kind==='import'?dependency:config,kind==='import'?'export const value = 999;':'{"compilerOptions":{"module":"CommonJS","strict":true}}');changed=true;return program;}};
 assert.throws(()=>compile(compiler,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),/project input.*changed/i);
 assert.equal(changed,true);assert.deepEqual(await fsp.readdir(output),[]);
}));
test('project import changed during descriptor output cannot report success',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts'),dependency=path.join(project,'value.ts'),wrapper=path.join(f.base,'change-import');
 await fsp.writeFile(source,'import { value } from "./value"; console.log(value);');await fsp.writeFile(dependency,'export const value = 42;');const identity=await fsp.lstat(source,{bigint:true}),quote=value=>"'"+value.replaceAll("'", "'\\''")+"'";
 await fsp.writeFile(wrapper,`#!/bin/sh\nif [ "$1" = "--ts-output-write-fd" ]; then printf 'export const value = 999;' > ${quote(dependency)}; fi\nexec ${quote(f.helper)} "$@"\n`,{mode:0o700});
 assert.throws(()=>compile(ts,project,source,output,{helper:wrapper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),/project input.*changed/i);assert.ok((await fsp.readdir(output)).length>0);assert.equal(await fsp.readFile(dependency,'utf8'),'export const value = 999;');
}));
test('descriptor snapshots compile and run a multi-file project with inherited configuration',{skip,timeout:15000},()=>fixture(async f=>{
 const project=path.join(f.base,'project');await fsp.mkdir(project);const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),source=path.join(project,'main.ts');
 await fsp.writeFile(source,'import { value } from "./value"; console.log(value);');await fsp.writeFile(path.join(project,'value.ts'),'export const value = 42;');
 await fsp.writeFile(path.join(project,'base.json'),'{"compilerOptions":{"module":"CommonJS","strict":true}}');await fsp.writeFile(path.join(project,'tsconfig.json'),'{"extends":"./base.json","include":["*.ts"]}');
 const identity=await fsp.lstat(source,{bigint:true}),program=compile(ts,project,source,output,{helper:f.helper,expectedSourceIdentity:{dev:identity.dev,ino:identity.ino}}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
}));
test('real compiler process binds its original task output and refuses a replacement',{skip,timeout:15000},()=>fixture(async f=>{
 const project=path.join(f.base,'project'),bundle=path.join(f.base,'bundle'),app=path.join(f.base,'app'),source=path.join(project,'main.ts');
 await fsp.mkdir(project);await fsp.writeFile(source,'console.log(42);');await fsp.mkdir(path.join(bundle,'src'),{recursive:true});await fsp.mkdir(path.join(bundle,'runtime'),{recursive:true});await fsp.mkdir(path.join(app,'lib','backend'),{recursive:true});
 const script=path.join(bundle,'src','ts-compile.cjs');await fsp.copyFile(fileURLToPath(new URL('./ts-compile.cjs',import.meta.url)),script);
 await fsp.symlink(path.dirname(path.dirname(require.resolve('../../../services/language-service/node_modules/typescript/lib/typescript.js'))),path.join(bundle,'runtime','typescript'));
 await fsp.symlink(f.helper,path.join(app,'lib','backend','ynx-process-tree'));
 const env={...process.env,YNX_WORKSPACE_MODE:'local',THEIA_APP_PROJECT_PATH:app};
 let sourceIdentity=await fsp.lstat(source,{bigint:true});const run=(output,id)=>spawnSync(process.execPath,[script,project,source,output,id.dev.toString(),id.ino.toString(),sourceIdentity.dev.toString(),sourceIdentity.ino.toString(),sourceIdentity.size.toString(),sourceIdentity.mtimeNs.toString(),sourceIdentity.ctimeNs.toString()],{encoding:'utf8',env});
 const good=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),identity=await fsp.lstat(good,{bigint:true}),success=run(good,identity);assert.equal(success.status,0,success.stderr);assert.equal(spawnSync(process.execPath,[path.join(good,'main.js')],{encoding:'utf8'}).stdout.trim(),'42');
 const replaced=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),captured=await fsp.lstat(replaced,{bigint:true}),old=replaced+'-original';await fsp.rename(replaced,old);await fsp.mkdir(replaced);await fsp.writeFile(path.join(replaced,'user-data'),'keep');
 const refused=run(replaced,captured);assert.notEqual(refused.status,0);assert.match(refused.stderr,/output directory changed/i);assert.deepEqual(await fsp.readdir(old),[]);assert.deepEqual(await fsp.readdir(replaced),['user-data']);
 const inPlaceOutput=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),inPlaceId=await fsp.lstat(inPlaceOutput,{bigint:true});await fsp.writeFile(source,'console.log(999);');const inPlace=run(inPlaceOutput,inPlaceId);assert.notEqual(inPlace.status,0);assert.match(inPlace.stderr,/source changed/i);assert.deepEqual(await fsp.readdir(inPlaceOutput),[]);await fsp.writeFile(source,'console.log(42);');sourceIdentity=await fsp.lstat(source,{bigint:true});
 const sourceOld=source+'-original',sourceOutput=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),outputId=await fsp.lstat(sourceOutput,{bigint:true});await fsp.rename(source,sourceOld);await fsp.writeFile(source,'console.log(999);');
 const sourceRefused=run(sourceOutput,outputId);assert.notEqual(sourceRefused.status,0);assert.match(sourceRefused.stderr,/source changed/i);assert.deepEqual(await fsp.readdir(sourceOutput),[]);assert.equal(await fsp.readFile(sourceOld,'utf8'),'console.log(42);');
 for(const encoding of ['le','be']) {
  const text=Buffer.from('console.log("文本 🧪");','utf16le');if(encoding==='be')text.swap16();
  const valid=Buffer.concat([Buffer.from(encoding==='le'?[0xff,0xfe]:[0xfe,0xff]),text]);await fsp.writeFile(source,valid);sourceIdentity=await fsp.lstat(source,{bigint:true});
  const validOutput=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),validId=await fsp.lstat(validOutput,{bigint:true}),compiled=run(validOutput,validId);
  assert.equal(compiled.status,0,compiled.stderr);const executed=spawnSync(process.execPath,[path.join(validOutput,'main.js')],{encoding:'utf8'});assert.equal(executed.status,0,executed.stderr);assert.equal(executed.stdout.trim(),'文本 🧪');
  const truncated=Buffer.concat([valid,Buffer.from([0])]);await fsp.writeFile(source,truncated);sourceIdentity=await fsp.lstat(source,{bigint:true});
  const badOutput=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),badId=await fsp.lstat(badOutput,{bigint:true}),refused=run(badOutput,badId);
  assert.notEqual(refused.status,0);assert.match(refused.stderr,/truncated UTF-16/i);assert.deepEqual(await fsp.readdir(badOutput),[]);assert.deepEqual(await fsp.readFile(source),truncated);
 }
}));
test('real compiler process rejects changed task project input and accepts the original',{skip,timeout:15000},()=>fixture(async f=>{
 const project=path.join(f.base,'project'),bundle=path.join(f.base,'bundle'),app=path.join(f.base,'app'),source=path.join(project,'main.ts'),dependency=path.join(project,'value.ts');
 await fsp.mkdir(project);await fsp.writeFile(source,'import { value } from "./value"; console.log(value);');await fsp.writeFile(dependency,'export const value = 42;');
 await fsp.mkdir(path.join(bundle,'src'),{recursive:true});await fsp.mkdir(path.join(bundle,'runtime'),{recursive:true});await fsp.mkdir(path.join(app,'lib','backend'),{recursive:true});
 const script=path.join(bundle,'src','ts-compile.cjs');await fsp.copyFile(fileURLToPath(new URL('./ts-compile.cjs',import.meta.url)),script);
 await fsp.symlink(path.dirname(path.dirname(require.resolve('../../../services/language-service/node_modules/typescript/lib/typescript.js'))),path.join(bundle,'runtime','typescript'));await fsp.symlink(f.helper,path.join(app,'lib','backend','ynx-process-tree'));
 const src=await fsp.lstat(source,{bigint:true}),dep=await fsp.lstat(dependency,{bigint:true}),manifest=JSON.stringify([[dependency,dependency,...['dev','ino','mode','size','mtimeNs','ctimeNs'].map(key=>String(dep[key]))]]),env={...process.env,YNX_WORKSPACE_MODE:'local',THEIA_APP_PROJECT_PATH:app};
 const run=async()=>{const output=await fsp.mkdtemp(path.join(project,'.ynx-ts-run-')),id=await fsp.lstat(output,{bigint:true}),result=spawnSync(process.execPath,[script,project,source,output,String(id.dev),String(id.ino),String(src.dev),String(src.ino),String(src.size),String(src.mtimeNs),String(src.ctimeNs),manifest],{encoding:'utf8',env});return {output,result};};
 const good=await run();assert.equal(good.result.status,0,good.result.stderr);assert.equal(spawnSync(process.execPath,[path.join(good.output,'main.js')],{encoding:'utf8'}).stdout.trim(),'42');
 await fsp.writeFile(dependency,'export const value = 99;');const bad=await run();assert.notEqual(bad.result.status,0);assert.match(bad.result.stderr,/project input changed/i);assert.deepEqual(await fsp.readdir(bad.output),[]);
}));
test('filesystem-root workspace compiles and runs the selected TypeScript through the descriptor owner',{skip},()=>fixture(async f=>{
 const source=path.join(f.base,'main.ts');await fsp.writeFile(source,'console.log(42);');const root=path.parse(f.base).root;
 const program=compile(ts,root,source,f.output,{helper:f.helper}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
}));
test('compiler rejects source and output outside the selected project',{skip},()=>fixture(async f=>{
 const project=path.join(f.base,'project'),projectOutput=path.join(project,'output'),inside=path.join(project,'main.ts'),outside=path.join(f.outside,'other.ts');await fsp.mkdir(project);await fsp.mkdir(projectOutput);await fsp.writeFile(inside,'console.log(1);');await fsp.writeFile(outside,'console.log(2);');
 assert.throws(()=>compile(ts,project,outside,projectOutput,{helper:f.helper}),/escaped the project/);assert.throws(()=>compile(ts,project,inside,f.output,{helper:f.helper}),/escaped the project/);assert.deepEqual(await fsp.readdir(projectOutput),[]);assert.deepEqual(await fsp.readdir(f.output),[]);
}));
