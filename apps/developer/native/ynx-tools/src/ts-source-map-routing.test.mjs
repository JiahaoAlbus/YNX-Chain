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
