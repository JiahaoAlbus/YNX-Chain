import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {exchangeReview} from '../scripts/v13-release-review.mjs';

test('verifying a release review never opens another application or overwrites a prior decision',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'cloud-review-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'request.json');
  const request={subject:'PUBLIC',releaseReview:'REQUESTED',authorized:false};
  const sha=await exchangeReview('prepare',file,request);
  assert.equal(await exchangeReview('verify',file,request),sha);
  await assert.rejects(exchangeReview('prepare',file,request),{code:'EEXIST'});
  await assert.rejects(exchangeReview('verify',file,{...request,subject:'CHANGED'}));
  await writeFile(file,'unconfirmed');
  await assert.rejects(exchangeReview('verify',file,request));
  assert.equal(await readFile(file,'utf8'),'unconfirmed');
});
