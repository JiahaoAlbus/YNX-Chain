import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {composeNormalAuthClosure} from '../scripts/normal-auth-source-composition.mjs';

test('normal Auth composer preserves original trees on overlapping output and unpinned supply',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloud-normal-source-'));
 try{
  const cloud=join(root,'cloud'),supplier=join(root,'supplier');await mkdir(cloud);await mkdir(supplier);
  const sentinel=join(cloud,'preserve.dirty');await writeFile(sentinel,'PUBLIC original source remains unchanged');
  for(const out of [cloud,supplier,root,join(cloud,'new-candidate'),join(supplier,'new-candidate')]){
   await assert.rejects(composeNormalAuthClosure({cloud,supplier,out,handoffRaw:Buffer.from('{}')}),/overlaps/);
  }
  const out=join(root,'untrusted-candidate');
  await assert.rejects(composeNormalAuthClosure({cloud,supplier,out,handoffRaw:Buffer.from('{"kind":"AUTH_CLOUD_IDE_NORMAL_SOURCE_COMPOSITION/v1"}')}),/Fixed normal Auth closure/);
  await assert.rejects(stat(out),{code:'ENOENT'});
  await assert.rejects(stat(join(cloud,'new-candidate')),{code:'ENOENT'});
  assert.equal(await readFile(sentinel,'utf8'),'PUBLIC original source remains unchanged');
 }finally{await rm(root,{recursive:true,force:true});}
});
