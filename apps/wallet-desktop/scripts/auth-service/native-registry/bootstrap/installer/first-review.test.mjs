// Shape-only public controls. No key, signature, UID allocation or approval.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {validateRequest} from './first-review.mjs';
import {file,sha} from '../../../commissioning/stage.mjs';

const x=n=>n.toString(16);
function request(at){
  return {version:1,networkId:'16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f',
    purpose:'product-session-device-registered-finalization-source-v4',
    jointReviewSHA256:'160fccf5eb14cd1a16060375c620ceda0371ec9e8e9f4128ee81013df7fb674b',
    roles:Object.fromEntries(['root','profile','current'].map((k,i)=>[k,
      {owner:'0x'+x(i+1).repeat(40),operation:x(i+1).repeat(64),keyVersion:'1'}])),
    subject:{owner:'0x'+'a'.repeat(40),pkA:'b'.repeat(5184),pkB:'c'.repeat(128)},
    notBeforeMs:at,expiresAtMs:at+300000};
}
test('public duties stay separate, no operation reused or user-controlled role plan',()=>{
  assert.deepEqual(validateRequest(request(1),2).map(r=>r.binding.role),['root','profile','current']);
  assert.throws(()=>validateRequest(request(1),300001));
  assert.throws(()=>validateRequest(request(1),0));
  for(const mutate of [
    q=>q.approved=true,q=>q.networkId='a'.repeat(64),q=>q.purpose='unknown',q=>q.roles.subject=q.subject,
    q=>q.roles.root.owner=q.subject.owner,q=>q.roles.profile.owner=q.roles.root.owner,
    q=>q.roles.root.operation=q.roles.current.operation,q=>q.roles.profile.uid=0,
    q=>q.roles.profile.keyVersion='18446744073709551616',q=>q.subject.pkA=q.subject.pkA.slice(2),
    q=>q.roles.current.operation='0'.repeat(64),q=>q.roles.root.keyVersion=1,q=>q.jointReviewSHA256='0'.repeat(64)
  ]){
    const q=request(1);mutate(q);
    assert.throws(()=>validateRequest(q,1));
  }
});
test('pre-account deployment does not issue first-use decisions',()=>{
  const joint=process.env.JOINT;
  assert.ok(joint);
  const base=join(import.meta.dirname,'../.qa');
  fs.mkdirSync(base,{mode:0o700,recursive:true});
  const st=fs.lstatSync(base);
  assert.ok(st.isDirectory()&&st.uid===process.getuid()&&(st.mode&0o7777)===0o700);
  const qa=fs.mkdtempSync(join(base,'first-review-'));
  const canonical=v=>v&&typeof v==='object'?
    '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
  const original=canonical(request(Date.now())),input=join(qa,'PUBLIC.json');
  fs.writeFileSync(input,original,{mode:0o600,flag:'wx'});
  function run(mode){
    const out=join(qa,mode);
    const p=spawnSync(process.execPath,['--no-addons',join(import.meta.dirname,'first-review.mjs'),
      mode,joint,input,sha(original),out],{env:{HOME:qa,PATH:'/usr/bin:/bin'},encoding:'utf8',timeout:30000});
    if(mode==='layout'){
      assert.equal(p.status,0,p.stderr);
      assert.deepEqual(fs.readdirSync(out),['REVIEW.json']);
      const proof=JSON.parse(file(join(out,'REVIEW.json')));
      assert.equal(proof.issued,false);
      assert.equal(proof.admitted,false);
      assert.equal(proof.approvedByTool,false);
      assert.equal(proof.cryptographicRoleSignatureVerified,false);
    }else{
      assert.equal(p.status,1);
      assert.equal(JSON.parse(p.stderr).code,'FIRST_REVIEW_ACCOUNTS_UNAVAILABLE');
      assert(!fs.existsSync(out));
    }
  }
  run('layout');run('draft');run('compare');
});
