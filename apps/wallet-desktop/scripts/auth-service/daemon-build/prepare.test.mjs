import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {file,sha} from '../commissioning/stage.mjs';
import {reviewedMode} from './reviewed-mode.mjs';
import {checkChannel} from './native-review.mjs';
import {launch} from './graph.mjs';

const {SERVICE6,PREPARED_HOST,QA_PARENT}=process.env;
const exact=(object,fields)=>assert.deepEqual(Object.keys(object).sort(),[...fields].sort());
const command=join(import.meta.dirname,'prepare.mjs');
const execute=args=>execFileSync(process.execPath,['--no-addons',command,...args],
 {env:{PATH:'/usr/bin:/bin'},encoding:'utf8',stdio:'pipe',timeout:90000});
test('non-listener decisions cannot install a live selector',()=>{
  for(const mode of ['issuer','issuer-request','observer-request','current','transition','handoff']){
    assert.throws(()=>reviewedMode({mode,version:1,sdkDigest:'X',request:{}},'X',exact),{code:'REVIEW_OBSERVER_REQUIRED'});
  }
  assert.throws(()=>reviewedMode({mode:'gateway',version:1,sdkDigest:'old',request:{}},'new',exact),{code:'REVIEW_STAGE'});
});
test('the observer and role labels cannot establish a Native credential',()=>{
  assert.throws(()=>checkChannel({roleBinding:{}},null,exact),{code:'DAEMON_ROLE'});
  assert.throws(()=>checkChannel({originalServiceRole:'original-private-daemon'},null,exact),{code:'DAEMON_PID'});
  assert.throws(()=>checkChannel({originalServiceRole:'original-private-daemon',originalServicePID:2,
    originalServiceSocket:'../socket'},null,exact),{code:'DAEMON_SOCKET'});
});
test('exact offline staging includes the previously omitted launcher and selector',()=>{
  assert.ok(QA_PARENT&&SERVICE6&&PREPARED_HOST);
  const out=join(mkdtempSync(join(QA_PARENT,'assembly-')),'candidate');
  const info=JSON.parse(execute([SERVICE6,PREPARED_HOST,out]));
  const raw=file(join(out,'BUILD-REVIEW.json'));
  assert.equal(info.reviewDigest,sha(raw));
  const review=JSON.parse(raw);
  assert.equal(review.mode,'unselected');
  assert.equal(review.admitted,false);assert.equal(review.serviceStarted,false);
  assert.equal(review.selection,null);assert.deepEqual(review.candidates,[]);
  assert.equal(review.nativeServiceSelectionVerified,false);
  assert.equal(review.manifests.auth.files,833);
  assert.equal(review.manifests.relay.files,9693);
  assert.equal(review.manifests.daemon.files,10427);
  const rows=new Map(review.manifests.daemon.stages.map(([p,_,digest])=>[p,digest]));
  for(const script of launch){
    const original=join(PREPARED_HOST,'packages/wallet-auth',script);
    assert.equal(rows.get(script),sha(file(original)));
    assert.equal(rows.get(script),sha(file(join(out,'packages/wallet-auth',script))));
  }
  assert.equal(sha(file(join(out,'daemon-inventory.json'))),review.manifests.daemon.sha256);
  assert.equal(sha(file(join(out,'auth.candidate.json'))),review.manifests.auth.sha256);
  assert.equal(sha(file(join(out,'relay.candidate.json'))),review.manifests.relay.sha256);
  assert.equal(sha(file(join(out,'apps/wallet-desktop/native/original-auth-identity.node'))),
    'd864df0cc0380a559fabf4b5f99bfee318337f924d6b40d4f6731be9d8be0297');
  // A public report from this same build directory is never an approval.
  const rejected=out+'-rejected';
  assert.throws(()=>execute([SERVICE6,PREPARED_HOST,rejected,join(out,'BUILD-REVIEW.json'),sha(raw)]),
    e=>JSON.parse(e.stderr).error==='REVIEW_PROTECTED_PARENT');
  assert.equal(existsSync(rejected),false);
  console.log(JSON.stringify(info));
});
