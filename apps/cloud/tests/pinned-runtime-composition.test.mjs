import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,symlink,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {composePinnedCloudRuntime,composeAuthFiniteGETCloudRuntime} from '../scripts/compose-pinned-cloud-runtime.mjs';

test('pinned runtime rejects symlinked output into supplier and untrusted handoff without writes',async()=>{
  const root=await mkdtemp(join(tmpdir(),'cloud-runtime-compose-'));
  try{
    const supplier=join(root,'supplier'),alias=join(root,'alias');
    await mkdir(supplier);await symlink(supplier,alias,'dir');
    await writeFile(join(supplier,'HANDOFF.json'),'{}');
    await writeFile(join(supplier,'dirty'),'preserve original');
    await assert.rejects(composePinnedCloudRuntime(supplier,join(alias,'candidate')),/overlaps/);
    const out=join(root,'candidate');
    await assert.rejects(composePinnedCloudRuntime(supplier,out),/Pinned runtime input differs/);
    await assert.rejects(composeAuthFiniteGETCloudRuntime(supplier,supplier,join(alias,'candidate')),/overlaps/);
    await assert.rejects(composeAuthFiniteGETCloudRuntime(supplier,supplier,out),/Pinned runtime input differs/);
    await assert.rejects(stat(out),{code:'ENOENT'});
    await assert.rejects(stat(join(supplier,'candidate')),{code:'ENOENT'});
    assert.equal(await readFile(join(supplier,'dirty'),'utf8'),'preserve original');
  }finally{await rm(root,{recursive:true,force:true});}
});

test('unreviewed Cloud overlay is refused before supplier access or output creation, including from the CLI',async()=>{
  const root=await mkdtemp(join(tmpdir(),'cloud-runtime-overlay-'));
  try{
    const cloud=join(root,'cloud'),out=join(root,'candidate'),missing=join(root,'missing-supplier');
    const cleanup=join(cloud,'internal/cloud/ide_deployment_read_cleanup.go');
    await mkdir(join(cloud,'internal/cloud'),{recursive:true});
    await writeFile(cleanup,'original dirty Cloud bytes');
    const message=/Cloud source overlay disabled: complete pinned finite-GET Cloud and Auth owner closure required/;
    for(const supplied of [cloud,'',null]){
      await assert.rejects(composeAuthFiniteGETCloudRuntime(missing,missing,out,missing,supplied),message);
    }
    const script=fileURLToPath(new URL('../scripts/compose-pinned-cloud-runtime.mjs',import.meta.url));
    await assert.rejects(promisify(execFile)(process.execPath,[script,'--auth-finite-get',missing,missing,out,missing,cloud]),err=>{
      assert.equal(err.code,1);assert.match(err.stderr,message);return true;
    });
    await assert.rejects(stat(out),{code:'ENOENT'});
    assert.equal(await readFile(cleanup,'utf8'),'original dirty Cloud bytes');
  }finally{await rm(root,{recursive:true,force:true});}
});
