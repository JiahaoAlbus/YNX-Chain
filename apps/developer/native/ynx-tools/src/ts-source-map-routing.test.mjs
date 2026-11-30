import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
const require=createRequire(import.meta.url);
const ts=require('../../../services/language-service/node_modules/typescript/lib/typescript.js');
const {compile}=require('./ts-compile.cjs');

test('a retained TypeScript run does not become an input to the next allowJs compilation',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-repeated-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(file,'console.log("first");\n');
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{allowJs:true,module:'CommonJS'},include:['**/*']}));
  const first=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),firstProgram=compile(ts,root,file,first);
  assert.equal(spawnSync(process.execPath,[firstProgram],{encoding:'utf8'}).stdout.trim(),'first');
  await fs.writeFile(file,'console.log("second");\n');
  const second=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),secondProgram=compile(ts,root,file,second);
  const run=spawnSync(process.execPath,[secondProgram],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'second');
  assert.equal((await fs.readFile(firstProgram,'utf8')).includes('first'),true);
  assert.equal((await fs.readdir(second)).some(name=>name.startsWith('.ynx-ts-run-')),false);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

for (const encoding of ['utf16le','utf16be']) test(`bound TypeScript compilation preserves ${encoding} and rejects truncated source`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-source-encoding-')));
 try {
  const file=path.join(root,'main.ts'),bom=Buffer.from(encoding==='utf16le'?[0xff,0xfe]:[0xfe,0xff]);
  const bytes=Buffer.from('console.log("文本 🧪");\n','utf16le');if(encoding==='utf16be')bytes.swap16();
  const source=Buffer.concat([bom,bytes]);await fs.writeFile(file,source);
  let output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),stat=await fs.lstat(file,{bigint:true});
  let program=compile(ts,root,file,output,{expectedSourceIdentity:stat}),run=spawnSync(process.execPath,[program],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'文本 🧪');
  const truncated=Buffer.concat([source,Buffer.from([0])]);await fs.writeFile(file,truncated);
  output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-'));stat=await fs.lstat(file,{bigint:true});
  assert.throws(()=>compile(ts,root,file,output,{expectedSourceIdentity:stat}),/encoding|UTF-16/i);
  assert.deepEqual(await fs.readFile(file),truncated);assert.deepEqual(await fs.readdir(output),[]);
 } finally { await fs.rm(root,{recursive:true,force:true}); }
});
test('bound TypeScript compilation rejects a truncated imported UTF-16 file',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-import-encoding-')));
 try {
  const file=path.join(root,'main.ts'),imported=path.join(root,'value.ts'),output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-'));
  await fs.writeFile(file,'import {value} from "./value"; console.log(value);\n');
  const malformed=Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from('export const value=42;','utf16le'),Buffer.from([0])]);await fs.writeFile(imported,malformed);
  const identity=await fs.lstat(file,{bigint:true});assert.throws(()=>compile(ts,root,file,output,{expectedSourceIdentity:identity}),/truncated UTF-16/i);
  assert.deepEqual(await fs.readFile(imported),malformed);assert.deepEqual(await fs.readdir(output),[]);
 } finally { await fs.rm(root,{recursive:true,force:true}); }
});

test('NodeNext project package imports resolve from the generated runtime scope',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-package-imports-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'module',imports:{'#helper':'./src/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext'},include:['src']}));
  await fs.writeFile(file,'import { value } from "#helper"; console.log(value);\n');await fs.writeFile(path.join(src,'helper.ts'),'export const value: number = 42;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');assert.deepEqual(JSON.parse(await fs.readFile(path.join(output,'package.json'),'utf8')).imports,{'#helper':'./src/helper.js'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('NodeNext self-references work without copying project lifecycle scripts',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-self-reference-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({name:'ynx-test-local-package',type:'module',exports:'./src/helper.js',scripts:{postinstall:'do-not-run'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext'},include:['src']}));
  await fs.writeFile(file,'import { value } from "ynx-test-local-package"; console.log(value);\n');await fs.writeFile(path.join(src,'helper.ts'),'export const value: number = 43;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'}),metadata=JSON.parse(await fs.readFile(path.join(output,'package.json'),'utf8'));
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'43');assert.equal(metadata.name,'ynx-test-local-package');assert.equal(metadata.exports,'./src/helper.js');assert.equal(Object.hasOwn(metadata,'scripts'),false);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('NodeNext package imports honor configured source and output directories',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-imports-outdir-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({name:'ynx-outdir-self',type:'module',imports:{'#helper':'./dist/helper.js','#wild/*':'./dist/*.js'},exports:{types:'./src/helper.ts',default:'./dist/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},include:['src']}));
  await fs.writeFile(file,'import { value } from "#helper"; import { value as other } from "#wild/helper"; import { value as self } from "ynx-outdir-self"; console.log(value + other + self);\n');
  await fs.writeFile(path.join(src,'helper.ts'),'export const value: number = 21;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'63');await assert.rejects(fs.access(path.join(root,'dist')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('NodeNext package imports work while the original package JSON remains importable as data',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-manifest-data-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  const metadata={name:'ynx-package-data-test',version:'1.2.3',type:'module',imports:{'#helper':'./dist/helper.js','#metadata':'./package.json'},custom:{keep:true}};
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify(metadata));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist',resolveJsonModule:true},include:['src']}));
  await fs.writeFile(file,'import { value } from "#helper"; import metadata from "../package.json" with { type: "json" }; import viaAlias from "#metadata" with { type: "json" }; const dynamic = await import("../package.json", { with: { type: "json" } }); console.log(value, metadata.version, metadata.imports["#helper"], metadata === viaAlias && metadata === dynamic.default);\nthrow new Error("mapped");\n');
  await fs.writeFile(path.join(src,'helper.ts'),'export const value: number = 42;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1,run.stderr);assert.equal(run.stdout.trim(),'42 1.2.3 ./dist/helper.js true');assert.ok(run.stderr.includes(`${file}:2:`),run.stderr);assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8')),metadata);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('CommonJS package metadata imports keep original data alongside relocated imports',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-commonjs-package-data-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({version:'2.3.4',type:'commonjs',imports:{'#helper':'./dist/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist',resolveJsonModule:true},include:['src']}));
  await fs.writeFile(file,'declare function require(id: string): any; import { value } from "#helper"; import metadata = require("../package.json"); const again = require("../package.json"); console.log(value, metadata.version, metadata.imports["#helper"], metadata === again);\n');
  await fs.writeFile(path.join(src,'helper.ts'),'export const value: number = 44;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'44 2.3.4 ./dist/helper.js true');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('CommonJS require alone reads original package data with relocated imports',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-require-package-data-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({version:'5.7',type:'commonjs',imports:{'#helper':'./dist/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist',resolveJsonModule:true},include:['src']}));
  await fs.writeFile(file,'declare function require(id: string): any; import { value } from "#helper"; const metadata = require("../package.json"); console.log(value, metadata.version, metadata.imports["#helper"]);\n');
  await fs.writeFile(path.join(src,'helper.ts'),'export const value: number = 42;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 5.7 ./dist/helper.js');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
for(const configured of [false,true])test(`CommonJS require alone retains package data ${configured?'with classic tsconfig':'without a tsconfig'}`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-require-simple-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({version:'6.2.1',type:'commonjs'}));
  if(configured)await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));
  await fs.writeFile(file,'declare function require(id: string): any; const metadata = require("./package.json"); console.log(metadata.version);\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'6.2.1');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('a project function named require is not rewritten as Node module loading',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-shadow-require-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({version:'1.0',type:'commonjs'}));
  await fs.writeFile(file,'export {}; function use(require: (id: string) => string) { return require("./package.json"); } console.log(use(id => id));\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'./package.json');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
for(const configured of [false,true])test(`CommonJS literal require loads a project JSON resource ${configured?'with classic tsconfig':'without a tsconfig'}`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-require-json-')));
 try{
  const file=path.join(root,'main.ts'),config=path.join(root,'config','settings.json'),data={name:'配置',value:42};await fs.mkdir(path.dirname(config));
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(config,JSON.stringify(data));
  if(configured)await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'}}));
  await fs.writeFile(file,'declare function require(id: string): any; const settings = require("./config/settings.json"); console.log(settings.name, settings.value);\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'配置 42');assert.deepEqual(JSON.parse(await fs.readFile(config,'utf8')),data);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('a shadowed require does not copy an unrelated project JSON resource',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-json-shadow-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(root,'settings.json'),'{"value":42}');
  await fs.writeFile(file,'export {}; function use(require: (id: string) => string) { return require("./settings.json"); } console.log(use(id => id));\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'./settings.json');await assert.rejects(fs.access(path.join(output,'settings.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
for(const extension of ['.json',''])test(`CommonJS require.resolve loads a project JSON resource ${extension?'with':'without'} an extension`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-require-resolve-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(root,'settings.json'),'{"value":42}');
  await fs.writeFile(file,`declare const require: any; const fs = require("node:fs"); const resource = require.resolve("./settings${extension}"); console.log(JSON.parse(fs.readFileSync(resource, "utf8")).value);\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
for(const extension of ['.json',''])test(`require.resolve preserves JSON bytes and cache identity ${extension?'with':'without'} an extension`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-json-bytes-')));
 try{
  const file=path.join(root,'main.ts'),resource=path.join(root,'settings.json'),bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('{ "value": 42 }\r\n')]);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(resource,bytes);
  await fs.writeFile(file,`declare const require: any; const fs = require("node:fs"), value = require("./settings${extension}"), resolved = require.resolve("./settings${extension}"); console.log(value.value, fs.readFileSync(resolved).toString("hex") === ${JSON.stringify(bytes.toString('hex'))}, require.cache[resolved]?.exports === value);\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true true');assert.deepEqual(await fs.readFile(resource),bytes);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('resolved JSON retains its original bytes when TypeScript also imports it',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-imported-json-')));
 try{
  const file=path.join(root,'main.ts'),bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('{ "value": 42 }\r\n')]);
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'commonjs',resolveJsonModule:true,esModuleInterop:true}}));
  await fs.writeFile(path.join(root,'settings.json'),bytes);
  await fs.writeFile(file,`import value from "./settings.json"; declare const require: any; const resolved = require.resolve("./settings.json"); console.log(value.value, require("node:fs").readFileSync(resolved).toString("hex") === ${JSON.stringify(bytes.toString('hex'))}, require.cache[resolved]?.exports === value);\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true true');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('a JavaScript dependency resolves and reads original JSON bytes',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-resolve-json-bytes-')));
 try{
  const file=path.join(root,'main.ts'),bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('{ "value": 42 }\r\n')]);
  await fs.writeFile(path.join(root,'settings.json'),bytes);
  await fs.writeFile(path.join(root,'helper.js'),`const value=require('./settings.json'), resolved=require.resolve('./settings.json'); module.exports=[value.value,require('node:fs').readFileSync(resolved).toString('hex')===${JSON.stringify(bytes.toString('hex'))},require.cache[resolved].exports===value];\n`);
  await fs.writeFile(file,`declare const require: any; console.log(...require('./helper.js'));\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true true');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('package aliases preserve resolved JSON bytes and CommonJS cache identity',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-alias-json-')));
 try{
  const file=path.join(root,'main.ts'),bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('{ "value": 42 }\r\n')]);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',imports:{'#config':'./settings.json'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',resolveJsonModule:true}}));
  await fs.writeFile(path.join(root,'settings.json'),bytes);
  await fs.writeFile(file,`declare const require: any; const value=require('#config'), resolved=require.resolve('#config'); console.log(value.value,require('node:fs').readFileSync(resolved).toString('hex')===${JSON.stringify(bytes.toString('hex'))},require.cache[resolved]?.exports===value);\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true true');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('require.resolve uses the CommonJS condition of a JSON package alias',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-conditional-json-')));
 try{
  const file=path.join(root,'main.ts'),bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('{ "value": "require" }\r\n')]);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',imports:{'#config':{import:'./import.json',require:'./require.json'}}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',resolveJsonModule:true}}));
  await fs.writeFile(path.join(root,'import.json'),'{"value":"import"}');await fs.writeFile(path.join(root,'require.json'),bytes);
  await fs.writeFile(file,`declare const require: any; const value=require('#config'), resolved=require.resolve('#config'); console.log(value.value,require('node:fs').readFileSync(resolved).toString('hex')===${JSON.stringify(bytes.toString('hex'))},require.cache[resolved]?.exports===value);\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'require true true');await assert.rejects(fs.access(path.join(output,'import.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('require.resolve does not copy a JSON fallback shadowed by emitted JavaScript',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-shadowed-json-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  await fs.writeFile(path.join(root,'settings.ts'),'export const value = 42;\n');await fs.writeFile(path.join(root,'settings.json'),'{"private":"not used"}');
  await fs.writeFile(file,`import {value} from './settings'; declare const require: any; console.log(value, require.resolve('./settings').endsWith('settings.js'));\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true');await assert.rejects(fs.access(path.join(output,'settings.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('a shadowed JSON symlink is not read when emitted JavaScript is selected',async()=>{
 const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-shadowed-link-'))),root=path.join(base,'project');await fs.mkdir(root);
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  await fs.writeFile(path.join(root,'settings.ts'),'export const value=42;\n');await fs.writeFile(path.join(base,'outside.json'),'{"private":true}');await fs.symlink(path.join(base,'outside.json'),path.join(root,'settings.json'));
  await fs.writeFile(file,`import {value} from './settings'; declare const require: any; console.log(value,require.resolve('./settings').endsWith('settings.js'));\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true');await assert.rejects(fs.access(path.join(output,'settings.json')),{code:'ENOENT'});assert.equal(await fs.readFile(path.join(base,'outside.json'),'utf8'),'{"private":true}');
 }finally{await fs.rm(base,{recursive:true,force:true});}
});
test('JavaScript dependencies do not copy a JSON fallback shadowed by emitted JavaScript',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-resolve-shadowed-json-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  await fs.writeFile(path.join(root,'settings.ts'),'export const value=42;\n');await fs.writeFile(path.join(root,'settings.json'),'{"private":"unused"}');
  await fs.writeFile(path.join(root,'helper.js'),`module.exports = require.resolve('./settings').endsWith('settings.js');\n`);
  await fs.writeFile(file,`import {value} from './settings'; declare const require: any; console.log(value,require('./helper.js'));\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true');await assert.rejects(fs.access(path.join(output,'settings.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('an explicit JSON resolution is retained even when an extensionless reference resolves to JavaScript',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-explicit-json-')));
 try{
  const file=path.join(root,'main.ts'),bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('{ "value": 7 }\r\n')]);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(root,'settings.ts'),'export const value = 42;\n');await fs.writeFile(path.join(root,'settings.json'),bytes);
  await fs.writeFile(file,`import {value} from './settings'; declare const require: any; const js=require.resolve('./settings'), json=require.resolve('./settings.json'); console.log(value,js.endsWith('settings.js'),require('node:fs').readFileSync(json).toString('hex')===${JSON.stringify(bytes.toString('hex'))});\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true true');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('JavaScript dependencies preserve resolved package-alias JSON bytes',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-resolve-alias-json-')));
 try{
  const file=path.join(root,'main.ts'),bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('{ "value": 42 }\r\n')]);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',imports:{'#config':'./settings.json'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',resolveJsonModule:true}}));
  await fs.writeFile(path.join(root,'settings.json'),bytes);
  await fs.writeFile(path.join(root,'helper.js'),`const value=require('#config'), resolved=require.resolve('#config'); module.exports=[value.value,require('node:fs').readFileSync(resolved).toString('hex')===${JSON.stringify(bytes.toString('hex'))},require.cache[resolved]?.exports===value];\n`);
  await fs.writeFile(file,`declare const require: any; console.log(...require('./helper.js'));\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true true');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('resolved package data preserves raw bytes alongside relocated runtime metadata',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolved-package-bytes-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  const bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('{ "type": "commonjs", "imports": { "#helper": "./dist/helper.js" } }\r\n')]);
  await fs.writeFile(path.join(root,'package.json'),bytes);
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},include:['src']}));
  await fs.writeFile(path.join(src,'helper.ts'),'export const value=42;\n');
  await fs.writeFile(file,`declare const require: any; import {value} from '#helper'; const pkg=require('../package.json'), resolved=require.resolve('../package.json'); console.log(value,require('node:fs').readFileSync(resolved).toString('hex')===${JSON.stringify(bytes.toString('hex'))},require.cache[resolved]?.exports===pkg,pkg.imports['#helper']);\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 true true ./dist/helper.js');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('a JavaScript dependency can use require.resolve on a project JSON resource',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-require-resolve-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(root,'settings.json'),'{"value":42}');
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./service").value);\n');await fs.writeFile(path.join(root,'service.js'),'const fs = require("node:fs"); exports.value = JSON.parse(fs.readFileSync(require.resolve("./settings.json"), "utf8")).value;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('require.resolve exposes an unexecuted JavaScript resource without changing its contents',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-js-data-')));
 try{
  const file=path.join(root,'main.ts'),asset=path.join(root,'asset.js'),text='module.exports = "untouched";\n';await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(asset,text);
  await fs.writeFile(file,`declare const require: any; const fs = require("node:fs"); const value = require("./asset.js"), resolved = require.resolve("./asset.js"); console.log(value, fs.readFileSync(resolved, "utf8") === ${JSON.stringify(text)}, require.cache[resolved]?.exports === value);\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'untouched true true');assert.equal(await fs.readFile(asset,'utf8'),text);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('a JavaScript dependency resolves an unmodified JavaScript resource as data',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-resolve-js-data-')));
 try{
  const file=path.join(root,'main.ts'),asset=path.join(root,'asset.js'),text='module.exports = "untouched";\n';await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(asset,text);
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./service").same);\n');
  await fs.writeFile(path.join(root,'service.js'),`const fs = require("node:fs"); exports.same = fs.readFileSync(require.resolve("./asset.js"), "utf8") === ${JSON.stringify(text)};\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'true');assert.equal(await fs.readFile(asset,'utf8'),text);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('require.resolve preserves the exact bytes of a JavaScript resource with a BOM',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-js-bom-')));
 try{
  const file=path.join(root,'main.ts'),asset=path.join(root,'asset.js'),bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('module.exports = 42;\r\n')]);await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(asset,bytes);
  await fs.writeFile(file,`declare const require: any; const fs = require("node:fs"); console.log(fs.readFileSync(require.resolve("./asset.js")).toString("hex") === ${JSON.stringify(bytes.toString('hex'))});\n`);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'true');assert.deepEqual(await fs.readFile(asset),bytes);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('a JavaScript file used as data is not silently rewritten for relocated package metadata',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-rewrite-conflict-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts'),service=path.join(src,'service.js');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',imports:{'#helper':'./dist/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},include:['src']}));
  await fs.writeFile(file,'declare const require: any; import { value } from "#helper"; require("./service"); console.log(value, require.resolve("./service"));\n');
  await fs.writeFile(path.join(src,'helper.ts'),'export const value = 42;\n');const original='exports.pkg = require("../package.json");\n';await fs.writeFile(service,original);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-'));assert.throws(()=>compile(ts,root,file,output),/Resolved JavaScript resource needs rewriting/);assert.equal(await fs.readFile(service,'utf8'),original);assert.deepEqual(await fs.readdir(output),[]);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
for(const specifier of ['../package.json','../package'])test(`require.resolve preserves original relocated package data for ${specifier}`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-package-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',version:'1.2.3',imports:{'#helper':'./dist/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},include:['src']}));
  await fs.writeFile(file,`declare const require: any; import { value } from "#helper"; const fs = require("node:fs"); const metadata = JSON.parse(fs.readFileSync(require.resolve(${JSON.stringify(specifier)}), "utf8")); console.log(value, metadata.version, metadata.imports["#helper"]);\n`);
  await fs.writeFile(path.join(src,'helper.ts'),'export const value = 42;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 1.2.3 ./dist/helper.js');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('a custom require.resolve is not treated as Node resource resolution',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-shadow-resolve-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(root,'settings.json'),'{"private":true}');
  await fs.writeFile(file,'export {}; function use(require: {resolve(id: string): string}) { return require.resolve("./settings.json"); } console.log(use({resolve: id => id}));\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'./settings.json');await assert.rejects(fs.access(path.join(output,'settings.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('a JavaScript require.resolve parameter does not hide or impersonate the Node resolver',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-shadow-resolve-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(root,'settings.json'),'{"value":42}');await fs.writeFile(path.join(root,'private.json'),'{"secret":true}');
  await fs.writeFile(file,'declare function require(id: string): any; const service = require("./service"); console.log(service.value, service.echo({resolve: (id: string) => id}));\n');
  await fs.writeFile(path.join(root,'service.js'),'const fs = require("node:fs"); exports.value = JSON.parse(fs.readFileSync(require.resolve("./settings.json"), "utf8")).value; exports.echo = require => require.resolve("./private.json");\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 ./private.json');await assert.rejects(fs.access(path.join(output,'private.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('require.resolve with custom search paths is not copied as a default local reference',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-resolve-options-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(root,'settings.json'),'{"private":true}');
  await fs.writeFile(file,'declare const require: any; if (false) require.resolve("./settings.json", {paths:["elsewhere"]}); console.log("ok");\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'ok');await assert.rejects(fs.access(path.join(output,'settings.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('extensionless CommonJS require loads a project JSON resource',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-json-extensionless-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(root,'settings.json'),'{"value":42}');
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./settings").value);\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('extensionless require keeps JavaScript precedence over a same-name JSON resource',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-json-precedence-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'},include:['*.ts']}));
  await fs.writeFile(path.join(root,'settings.json'),'{"value":"json"}');await fs.writeFile(path.join(root,'settings.ts'),'export const value = "javascript";\n');
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./settings").value);\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'javascript');await assert.rejects(fs.access(path.join(output,'settings.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('extensionless require loads an unemitted JavaScript file before same-name JSON',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-json-unemitted-js-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(root,'settings.json'),'{"value":"json"}');
  await fs.writeFile(path.join(root,'settings.js'),'module.exports = {value:"javascript"};\n');await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./settings").value);\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'javascript');await assert.rejects(fs.access(path.join(output,'settings.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('TypeScript CommonJS runs a project JavaScript dependency and its local resources',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-js-dependency-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.mkdir(path.join(root,'lib'));
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./service").value);\n');
  await fs.writeFile(path.join(root,'service.js'),'module.exports = {value: require("./lib/settings.json").value + require("./lib/util").offset};\n');
  await fs.writeFile(path.join(root,'lib','settings.json'),'{"value":40}');await fs.writeFile(path.join(root,'lib','util.js'),'exports.offset = 2;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');assert.equal(await fs.readFile(path.join(root,'service.js'),'utf8'),'module.exports = {value: require("./lib/settings.json").value + require("./lib/util").offset};\n');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('stack traces for project JavaScript dependencies map back to the original file',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-map #%-')));
 try{
  const file=path.join(root,'main.ts'),dependency=path.join(root,'service #1%?.js');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  await fs.writeFile(file,'declare function require(id: string): any; require("./service #1%?.js").fail();\n');
  await fs.writeFile(dependency,'exports.fail = function() {\n  throw new Error("expected");\n};\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${dependency}:2:`),run.stderr);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('JavaScript stack columns remain mapped after package data references are relocated',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-map-edit-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts'),dependency=path.join(src,'service.js');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',imports:{'#helper':'./dist/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},include:['src']}));
  await fs.writeFile(file,'declare function require(id: string): any; import { value } from "#helper"; require("./service").fail(value);\n');
  await fs.writeFile(path.join(src,'helper.ts'),'export const value = 42;\n');const js='const pkg = require("../package.json"); const pkg2 = require("../package.json"); exports.fail = value => { throw new Error(String(value) + pkg.type + pkg2.type); };\n';await fs.writeFile(dependency,js);
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${dependency}:1:${js.indexOf('new Error')+1}`),run.stderr);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
for(const inline of [false,true])test(`an existing ${inline?'inline':'external'} JavaScript source map resolves to its original project source`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-existing-map-')));
 try{
  const file=path.join(root,'main.ts'),origin=path.join(root,'original.ts'),dependency=path.join(root,'service.js');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  const source='export function fail() {\n  throw new Error("expected");\n}\n';await fs.writeFile(origin,source);
  const generated=ts.transpileModule(source,{fileName:origin,compilerOptions:{module:ts.ModuleKind.CommonJS,sourceMap:!inline,inlineSourceMap:inline,inlineSources:true}});
  await fs.writeFile(dependency,generated.outputText.replace('original.js.map','service.js.map'));if(!inline)await fs.writeFile(dependency+'.map',generated.sourceMapText);
  await fs.writeFile(file,'declare function require(id: string): any; require("./service").fail();\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${origin}:2:`),run.stderr);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('an existing JavaScript source map handles unescaped special characters in its source name',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-map-special-')));
 try{
  const file=path.join(root,'main.ts'),origin=path.join(root,'original #1%?.ts'),dependency=path.join(root,'service.js');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  const source='export function fail() {\n  throw new Error("expected");\n}\n';await fs.writeFile(origin,source);
  const generated=ts.transpileModule(source,{fileName:origin,compilerOptions:{module:ts.ModuleKind.CommonJS,sourceMap:true,inlineSources:true}});
  await fs.writeFile(dependency,generated.outputText.replace(/sourceMappingURL=[^\r\n]+/,'sourceMappingURL=service.js.map'));await fs.writeFile(dependency+'.map',generated.sourceMapText);
  await fs.writeFile(file,'declare function require(id: string): any; require("./service").fail();\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${origin}:2:`),run.stderr);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('an existing JavaScript source map filename can contain hash and question marks',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-map-name-special-')));
 try{
  const file=path.join(root,'main.ts'),origin=path.join(root,'service #1%?.ts'),dependency=path.join(root,'service #1%?.js');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  const source='export function fail() {\n  throw new Error("expected");\n}\n';await fs.writeFile(origin,source);
  const generated=ts.transpileModule(source,{fileName:origin,compilerOptions:{module:ts.ModuleKind.CommonJS,sourceMap:true,inlineSources:true}});
  await fs.writeFile(dependency,generated.outputText);await fs.writeFile(dependency+'.map',generated.sourceMapText);
  await fs.writeFile(file,'declare function require(id: string): any; require("./service #1%?.js").fail();\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${origin}:2:`),run.stderr);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
for(const mode of ['embedded','external','data'])test(`indexed JavaScript source maps resolve ${mode} sections`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-indexed-map-')));
 try{
  const file=path.join(root,'main.ts'),first=path.join(root,'first.ts'),second=path.join(root,'second.ts'),dependency=path.join(root,'service.js');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  const firstText='const n = 42;\n',secondText='exports.fail = function() {\n  throw new Error(String(n));\n};\n';await fs.writeFile(first,firstText);await fs.writeFile(second,secondText);
  const firstMap={version:3,sources:[mode==='external'?'../first.ts':'first.ts'],sourcesContent:[firstText],names:[],mappings:'AAAA'},secondMap={version:3,sources:[mode==='external'?'../second.ts':'second.ts'],sourcesContent:[secondText],names:[],mappings:'AAAA;AACA;AACA',ignoreList:[0],x_google_ignoreList:[0]};
  if(mode==='external'){await fs.mkdir(path.join(root,'maps'));await fs.writeFile(path.join(root,'maps','first.map'),JSON.stringify(firstMap));await fs.writeFile(path.join(root,'maps','second.map'),JSON.stringify(secondMap));}
  const section=(map,name)=>mode==='external'?{url:`maps/${name}.map`}:mode==='data'?{url:'data:application/json;base64,'+Buffer.from(JSON.stringify(map)).toString('base64')}:{map};
  const sections=[{offset:{line:0,column:0},...section(firstMap,'first')},{offset:{line:1,column:0},...section(secondMap,'second')}];
  await fs.writeFile(dependency,'const n = 42;\nexports.fail = function() {\n  throw new Error(String(n));\n};\n//# sourceMappingURL=service.js.map\n');await fs.writeFile(dependency+'.map',JSON.stringify({version:3,sections}));
  await fs.writeFile(file,'declare function require(id: string): any; require("./service").fail();\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${second}:2:`),run.stderr);
  const emitted=await fs.readFile(path.join(output,'service.js'),'utf8'),encoded=[...emitted.matchAll(/sourceMappingURL=data:application\/json;base64,([^\s]+)/g)].at(-1)?.[1],flat=JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));
  const index=flat.sources.findIndex(value=>value.endsWith('/second.ts'));assert.ok(index>=0);assert.ok(flat.ignoreList.includes(index));assert.ok(flat.x_google_ignoreList.includes(index));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('nested indexed source maps preserve a nonzero column after package reference relocation',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-indexed-column-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts'),second=path.join(src,'second.ts'),dependency=path.join(src,'service.js');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',imports:{'#helper':'./dist/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},files:['src/main.ts','src/helper.ts']}));
  await fs.writeFile(file,'declare function require(id: string): any; import { value } from "#helper"; require("./service").fail(value);\n');await fs.writeFile(path.join(src,'helper.ts'),'export const value = 42;\n');
  const prefix='const pkg = require("../package.json"); ',suffix='exports.fail = value => { throw new Error(String(value) + pkg.type); };',column=suffix.indexOf('new Error');await fs.writeFile(second,suffix+'\n');
  const generator=ts.createSourceMapGenerator({getCurrentDirectory:()=>src,getCanonicalFileName:name=>name},'service.js','',src,{}),id=generator.addSource(second);generator.setSourceContent(id,suffix+'\n');generator.addMapping(0,0,id,0,0);generator.addMapping(0,column,id,0,column);
  const sections=[{offset:{line:0,column:0},map:{version:3,sources:[],names:[],mappings:''}},{offset:{line:0,column:prefix.length},map:{version:3,sections:[{offset:{line:0,column:0},map:generator.toJSON()}]}}];
  await fs.writeFile(dependency,prefix+suffix+'\n//# sourceMappingURL=service.js.map\n');await fs.writeFile(dependency+'.map',JSON.stringify({version:3,sections}));
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${second}:1:${column+1}`),run.stderr);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('invalid or cyclic indexed maps do not prevent the JavaScript program from running',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-indexed-invalid-')));
 try{
  const file=path.join(root,'main.ts'),dependency=path.join(root,'service.js'),map=dependency+'.map';await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./service").value);\n');await fs.writeFile(dependency,'exports.value = 42;\n//# sourceMappingURL=service.js.map\n');
  const cases=[{version:3,sections:null},{version:3,sections:[null]},{version:3,sections:[{offset:{line:0,column:0},url:'service.js.map'}]},{version:3,sections:[{offset:{line:0,column:0},map:{version:3,sources:[],names:[],mappings:''}},{offset:{line:0,column:0},map:{version:3,sources:[],names:[],mappings:''}}]}];
  for(const value of cases){await fs.writeFile(map,JSON.stringify(value));const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');}
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('indexed maps with conflicting contents for one source are not silently merged',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-indexed-conflict-')));
 try{
  const file=path.join(root,'main.ts'),dependency=path.join(root,'service.js');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./service").value);\n');await fs.writeFile(dependency,'exports.value = 42;\n//# sourceMappingURL=service.js.map\n');
  const section=content=>({version:3,sources:['same.ts'],sourcesContent:[content],names:[],mappings:'AAAA'});
  await fs.writeFile(dependency+'.map',JSON.stringify({version:3,sections:[{offset:{line:0,column:0},map:section('first')},{offset:{line:0,column:1},map:section('different')}]}));
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'}),emitted=await fs.readFile(path.join(output,'service.js'),'utf8');
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');assert.equal(emitted.includes('sourceMappingURL=data:'),false);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('an empty indexed section resets the preceding source mapping',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-indexed-gap-')));
 try{
  const file=path.join(root,'main.ts'),dependency=path.join(root,'service.js');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./service").value);\n');await fs.writeFile(dependency,'exports.value = 42;\n//# sourceMappingURL=service.js.map\n');
  const first={version:3,sources:['first.ts'],sourcesContent:['exports.value = 42;\n'],names:[],mappings:'AAAA'},empty={version:3,sources:[],names:[],mappings:''};
  await fs.writeFile(dependency+'.map',JSON.stringify({version:3,sections:[{offset:{line:0,column:0},map:first},{offset:{line:0,column:5},map:empty}]}));
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);
  const emitted=await fs.readFile(path.join(output,'service.js'),'utf8'),encoded=[...emitted.matchAll(/sourceMappingURL=data:application\/json;base64,([^\s]+)/g)].at(-1)?.[1],flat=JSON.parse(Buffer.from(encoded,'base64').toString('utf8')),decoder=ts.decodeMappings(flat.mappings),mappings=[];
  for(let item=decoder.next();!item.done;item=decoder.next())mappings.push(item.value);assert.ok(mappings.some(item=>item.generatedLine===0 && item.generatedCharacter===5 && item.sourceIndex===undefined));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('existing JavaScript source maps retain source columns after package reference relocation',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-js-existing-map-edit-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts'),origin=path.join(src,'original.ts'),dependency=path.join(src,'service.js');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',version:'1.2.3',imports:{'#helper':'./dist/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},files:['src/main.ts','src/helper.ts']}));
  const source='declare function require(id: string): any;\nconst pkg = require("../package.json"); export function fail(value: number) { throw new Error(pkg.version + value); }\n';await fs.writeFile(origin,source);
  const generated=ts.transpileModule(source,{fileName:origin,compilerOptions:{module:ts.ModuleKind.CommonJS,sourceMap:true,inlineSources:true}});
  await fs.writeFile(dependency,generated.outputText.replace('original.js.map','service.js.map'));await fs.writeFile(dependency+'.map',generated.sourceMapText);
  await fs.writeFile(file,'declare function require(id: string): any; import { value } from "#helper"; require("./service").fail(value);\n');await fs.writeFile(path.join(src,'helper.ts'),'export const value = 42;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'}),column=source.split('\n')[1].indexOf('new Error')+1;
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${origin}:2:${column}`),run.stderr);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('JavaScript dependency distinguishes a local require parameter from Node require',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-js-shadow-scope-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  await fs.writeFile(file,'declare function require(id: string): any; const service = require("./service"); console.log(service.value, service.echo((id: string) => id));\n');
  await fs.writeFile(path.join(root,'service.js'),'exports.value = require("./settings.json").value; exports.echo = require => require("./not-needed.json");\n');
  await fs.writeFile(path.join(root,'settings.json'),'{"value":42}');await fs.writeFile(path.join(root,'not-needed.json'),'{"private":true}');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 ./not-needed.json');await assert.rejects(fs.access(path.join(output,'not-needed.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('TypeScript ESM runs a project JavaScript dependency and its nested module',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-esm-js-dependency-')));
 try{
  const file=path.join(root,'main.mts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'module'}));
  await fs.writeFile(file,'import { value } from "./service.mjs"; console.log(value);\n');
  await fs.writeFile(path.join(root,'service.mjs'),'import { offset } from "./util.mjs"; export const value = 40 + offset;\n');await fs.writeFile(path.join(root,'util.mjs'),'export const offset = 2;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('TypeScript resolves a package alias to a project JavaScript dependency',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-js-package-alias-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',imports:{'#service':'./dist/service.js','#config':'./src/config.json'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist',resolveJsonModule:true},include:['src']}));
  await fs.writeFile(file,'import { value } from "#service"; console.log(value);\n');await fs.writeFile(path.join(src,'service.js'),'exports.value = require("#config").value;\n');await fs.writeFile(path.join(src,'config.json'),'{"value":42}');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('ESM JavaScript dependencies resolve the import condition of package aliases',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-js-esm-condition-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.mts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'module',imports:{'#config':{import:'./src/esm.json',require:'./src/cjs.json'}}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist',resolveJsonModule:true},include:['src']}));
  await fs.writeFile(file,'import { value } from "./service.mjs"; console.log(value);\n');await fs.writeFile(path.join(src,'service.mjs'),'import config from "#config" with {type:"json"}; export const value = config.value;\n');
  await fs.writeFile(path.join(src,'esm.json'),'{"value":"esm"}');await fs.writeFile(path.join(src,'cjs.json'),'{"value":"commonjs"}');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'esm');await assert.rejects(fs.access(path.join(output,'src','cjs.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('a JavaScript dependency can read the original project package data',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-js-package-data-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',version:'1.2.3'}));
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./service").version);\n');
  await fs.writeFile(path.join(root,'service.js'),'exports.version = require("./package.json").version;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'1.2.3');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
for(const shared of [false,true])test(`a JavaScript dependency reads relocated package data ${shared?'shared with TypeScript':'without a TypeScript import'}`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-js-relocated-package-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',version:'1.2.3',imports:{'#helper':'./dist/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},include:['src']}));
  await fs.writeFile(file,'declare function require(id: string): any; import { value } from "#helper"; const service = require("./service"); '+(shared?'const pkg = require("../package.json"); console.log(value, service.version, service.target, pkg === service.pkg);':'console.log(value, service.version, service.target);')+'\n');
  await fs.writeFile(path.join(src,'helper.ts'),'export const value = 42;\n');await fs.writeFile(path.join(src,'service.js'),'const pkg = require("../package.json"); exports.version = pkg.version; exports.target = pkg.imports["#helper"]; exports.pkg = pkg;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),shared?'42 1.2.3 ./dist/helper.js true':'42 1.2.3 ./dist/helper.js');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('an ESM JavaScript dependency retains original JSON data with relocated package aliases',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-js-esm-package-data-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.mts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'module',version:'1.2.3',imports:{'#helper':'./dist/helper.mjs'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},include:['src']}));
  await fs.writeFile(file,'import { value } from "#helper"; import { version, target } from "./service.mjs"; console.log(value, version, target);\n');
  await fs.writeFile(path.join(src,'helper.mts'),'export const value = 42;\n');await fs.writeFile(path.join(src,'service.mjs'),'import pkg from "../package.json" with { type: "json" }; export const version = pkg.version; export const target = pkg.imports["#helper"];\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 1.2.3 ./dist/helper.mjs');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('cyclic CommonJS JavaScript dependencies are copied once and retain Node semantics',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-js-cycle-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./a").value);\n');
  await fs.writeFile(path.join(root,'a.js'),'exports.base = 40; exports.value = require("./b").value;\n');await fs.writeFile(path.join(root,'b.js'),'exports.value = require("./a").base + 2;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('JavaScript dependencies resolve local package directories and their main entry',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-js-package-dir-')));
 try{
  const file=path.join(root,'main.ts'),lib=path.join(root,'lib');await fs.mkdir(lib);await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./service").value);\n');await fs.writeFile(path.join(root,'service.js'),'module.exports = require("./lib");\n');
  await fs.writeFile(path.join(lib,'package.json'),JSON.stringify({main:'entry.js'}));await fs.writeFile(path.join(lib,'entry.js'),'exports.value = require("./settings.json").value;\n');await fs.writeFile(path.join(lib,'settings.json'),'{"value":42}');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('extensionless package JSON require retains the original package data',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-package-extensionless-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',version:'7.1'}));
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./package").version);\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'7.1');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('extensionless package require does not replace a generated JavaScript module',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-package-js-first-')));
 try{
  const file=path.join(root,'main.ts');await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',version:'json'}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'},include:['*.ts']}));
  await fs.writeFile(path.join(root,'package.ts'),'export const version = "javascript";\n');await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./package").version);\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'javascript');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('extensionless package JSON require coexists with relocated package imports',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-package-extensionless-map-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs',version:'7.1',imports:{'#helper':'./dist/helper.js'}}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',rootDir:'./src',outDir:'./dist'},include:['src']}));
  await fs.writeFile(path.join(src,'helper.ts'),'export const value = 42;\n');await fs.writeFile(file,'declare function require(id: string): any; import { value } from "#helper"; const pkg = require("../package"); console.log(value, pkg.version, pkg.imports["#helper"]);\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 7.1 ./dist/helper.js');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
for(const main of ['./entry.js','entry.js'])test(`CommonJS directory loading preserves package main ${main}`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-package-main-')));
 try{
  const file=path.join(root,'main.ts'),lib=path.join(root,'lib');await fs.mkdir(lib);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({type:'commonjs'}));await fs.writeFile(path.join(lib,'package.json'),JSON.stringify({type:'commonjs',main}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS'},include:['**/*.ts']}));
  await fs.writeFile(file,'declare function require(id: string): any; console.log(require("./lib").value);\n');await fs.writeFile(path.join(lib,'entry.ts'),'export const value = 42;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');assert.equal(JSON.parse(await fs.readFile(path.join(lib,'package.json'),'utf8')).main,main);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('CommonJS package main follows the isolated output while imported metadata stays original',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-main-outdir-')));
 try{
  const src=path.join(root,'src'),file=path.join(src,'main.ts');await fs.mkdir(src);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({version:'1.2.3',type:'commonjs',main:'dist/entry.js'}));
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS',rootDir:'./src',outDir:'./dist'},include:['src']}));
  await fs.writeFile(file,'declare function require(id: string): any; const pkg = require(".."); const metadata = require("../package.json"); console.log(pkg.value, metadata.version, metadata.main);\n');
  await fs.writeFile(path.join(src,'entry.ts'),'export const value = 42;\n');
  const output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-')),result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 1.2.3 dist/entry.js');await assert.rejects(fs.access(path.join(root,'dist')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('IDE debug maps use the original local source despite configured deployment paths',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-map-')));
 try {
  const file=path.join(root,'src','main.ts'),output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-'));
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file,'const answer: number = 42;\nthrow new Error(String(answer));\n');
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS',sourceMap:true,sourceRoot:'/deployed/source/',mapRoot:'https://example.invalid/maps/'}}));
  const result=compile(ts,root,file,output),code=await fs.readFile(result,'utf8'),map=JSON.parse(await fs.readFile(result+'.map','utf8'));
  assert.match(code,/sourceMappingURL=main\.js\.map/);
  assert.equal(path.resolve(path.dirname(result),map.sourceRoot||'',map.sources[0]),file);
  assert.match(map.sourcesContent[0],/answer/);
  const run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${file}:2:`),run.stderr);
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
test('the IDE compiler retains the project emitBOM option in generated JavaScript',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-bom-')));
 try {
  const file=path.join(root,'main.ts'),output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-'));
  await fs.writeFile(file,'console.log("ready");\nthrow new Error("expected");\n');
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS',emitBOM:true}}));
  const result=compile(ts,root,file,output),bytes=await fs.readFile(result);
  assert.deepEqual([...bytes.subarray(0,3)],[0xef,0xbb,0xbf]);
  const run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});assert.equal(run.status,1);assert.equal(run.stdout.trim(),'ready');assert.ok(run.stderr.includes(`${file}:2:`),run.stderr);
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
test('BOM-enabled JSON package imports preserve metadata and run',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-bom-json-')));
 try {
  const file=path.join(root,'main.ts'),output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-'));
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({name:'original',version:'1.2.3'}));
  await fs.writeFile(file,'import metadata from "./package.json"; console.log(metadata.version);\n');
  await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'CommonJS',emitBOM:true,resolveJsonModule:true,esModuleInterop:true}}));
  const result=compile(ts,root,file,output),run=spawnSync(process.execPath,[result],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'1.2.3');
  assert.equal(JSON.parse((await fs.readFile(path.join(output,'package.json'),'utf8')).replace(/^\uFEFF/,'')).name,'original');
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
test('debug source maps preserve spaces, Unicode, hash and percent in project paths',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx map # %-')));
 try {
  const file=path.join(root,'résumé #1%?.ts'),output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-'));
  await fs.writeFile(file,'const value = 42;\nthrow new Error(String(value));\n');
  const result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${file}:2:`),run.stderr);
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
for(const encoded of ['%20','%23','%25'])test(`debug source maps preserve a literal ${encoded} filename`,async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-ts-literal-percent-')));
 try{
  const file=path.join(root,`literal${encoded}name.ts`),output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-'));
  await fs.writeFile(file,'const value = 42;\nthrow new Error(String(value));\n');
  const result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${file}:2:`),run.stderr);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('debug maps for an imported TypeScript file preserve URL delimiters',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx map imported-')));
 try {
  const file=path.join(root,'main.ts'),dependency=path.join(root,'helper #1%?.ts'),output=await fs.mkdtemp(path.join(root,'.ynx-ts-run-'));
  await fs.writeFile(file,'import { fail } from "./helper #1%?"; fail();\n');
  await fs.writeFile(dependency,'export function fail() {\n  throw new Error("expected");\n}\n');
  const result=compile(ts,root,file,output),run=spawnSync(process.execPath,['--enable-source-maps',result],{encoding:'utf8'});
  assert.equal(run.status,1);assert.ok(run.stderr.includes(`${dependency}:2:`),run.stderr);
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
