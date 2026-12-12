// No root generation, no signed fixture, no approval or Native key access.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {file,sha,verifiedStage} from './stage.mjs';
import {checkWindow,prepareSource} from './source.mjs';
import {reviewTransition,renderTransition} from './transition.mjs';
import {prepareObserver} from './observer.mjs';
const s=process.env.YNX_SERVICE6_TEST_STAGE;
assert.ok(s,'provide the pinned, isolated service6 directory for tests only');
const c=await verifiedStage(s);
const dir=mkdtempSync(join(tmpdir(),'ynx-service6-check-'));
const command=fileURLToPath(new URL('./assemble.mjs',import.meta.url));
function run(...args){
  return spawnSync(process.execPath,[command,s,...args],{encoding:'utf8',env:{PATH:'/usr/bin:/bin'},timeout:20000});
}
test('service6 registry, startup entry and SDK installer match, no activation',()=>{
  assert.equal(c.inputs.registryDigest,'75c224ff5478adb78e2722605d07915c7f3a25da01e203646e18e4ca2bec7922');
  assert.notEqual(c.inputs.registryFileDigest,c.inputs.registryDigest);
  assert.match(file(join(c.sdk,'scripts/original-wallet-runtime-observer-native-selection.mjs')).toString(),/ObserverSelection=null;/);
  const current=file(join(c.sdk,'src/original-auth-identity-source-current.js')).toString();
  for(const table of ['admittedSourceServices','admittedSourceIssuance']){
    assert.equal(current.split('const '+table+'=Object.freeze([]);').length,2);
  }
});
test('an ordinary unprivileged JSON file cannot select service inputs',()=>{
  const path=join(dir,'unapproved.json'),out=join(dir,'forbidden');
  writeFileSync(path,'{}',{flag:'wx',mode:0o600});
  const r=run(out,path,sha('{}'));
  assert.equal(r.status,1);
  assert.match(r.stderr,/SERVICE6_APPROVAL_PARENT/);
  assert.deepEqual(readdirSync(dir),['unapproved.json']);
});
test('role binding is not accepted as outer input in place of signed source',async()=>{
  await assert.rejects(prepareObserver(c,{roleBinding:{},instanceSource:{},instance:{}},'observer'),{code:'UNKNOWN_OR_MISSING_FIELD'});
});
test('current and issuer cannot select another product or a raw node address',async()=>{
  for(const mode of ['issuer-request','current']){
    await assert.rejects(prepareSource(c,{root:null,policy:null,action:null,registrationWindow:null,registrations:null,
      node:{origin:'http://127.0.0.1',nativeChainId:'1',spki:'a'.repeat(64)}},mode),/SOURCE_NODE/);
  }
  assert.throws(()=>checkWindow({notBeforeMs:1,expiresAtMs:30002},2,30000),/SOURCE_SELECTION_WINDOW/);
  assert.throws(()=>checkWindow({notBeforeMs:1,expiresAtMs:2},2,30000),/SOURCE_SELECTION_WINDOW/);
});
test('revocation can never select an absent predecessor, wrong profile or an expired operation',()=>{
  const p={profileDigest:'a'.repeat(64),minimumSequence:1,minimumFloor:1,head:'b'.repeat(64),expiresAtMs:300};
  const source={sourceId:'public',profiles:[p]};
  const v={version:1,sourceId:'public',profileDigest:p.profileDigest,status:'revoked',sequence:2,floor:2,
    head:p.head,previousDigest:'',issuedAtMs:2,expiresAtMs:299,journalPath:'/not-used'};
  assert.throws(()=>reviewTransition(v,source,3),/TRANSITION_HISTORY/);
  assert.throws(()=>reviewTransition({...v,status:'active'},source,3),/TRANSITION_HISTORY/);
  assert.throws(()=>reviewTransition({...v,profileDigest:'wrong'},source,3),/TRANSITION_PROFILE/);
  assert.throws(()=>reviewTransition(v,source,299),/TRANSITION_WINDOW/);
});
test('native transition changes are single-location and parse in this exact kernel, no operation performed',()=>{
  const rendered=renderTransition(c,(ctx,rel,changes)=>{
    let text=file(join(c.sdk,rel)).toString();
    for(const [a,b]of changes){
      const pieces=text.split(a);
      assert.equal(pieces.length,2);
      text=pieces.join(b);
    }
    return {rel,text};
  },null);
  for(const item of rendered){
    const syntax=spawnSync(process.execPath,['--input-type=module','--check'],{input:item.text,encoding:'utf8'});
    assert.equal(syntax.status,0,syntax.stderr);
  }
  const [kernel,cmd]=rendered;
  assert.match(kernel.text,/AUTH_ADMIN_PREDECESSOR_CHANGED/);
  assert.ok(cmd.text.indexOf('io.write(loan')<cmd.text.indexOf('await service.transition('));
  assert.ok(cmd.text.indexOf('AUTH_ADMIN_PREVIOUS_ATTEMPT_UNKNOWN')<cmd.text.indexOf('await loadOriginalAuthSourceCurrentService('));
});
