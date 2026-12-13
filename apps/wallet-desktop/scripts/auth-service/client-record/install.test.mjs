import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {bindProjection,parseSelection} from './install.mjs';
import {verifiedStage} from '../commissioning/stage.mjs';
const {YNX_SERVICE6_TEST_STAGE:stage,YNX_TEST_BUILD7_APP:app}=process.env;
assert.ok(stage&&app,'provide original isolated stage and unmodified Build 7');
const ctx=await verifiedStage(stage);
const source=readFileSync(join(app,'Contents/Resources/packages/wallet-auth/src/original-auth-runtime-image-source-v1.js'));
test('unselected actual Build 7 cannot request a profile, touch a credential or leave a partial record',()=>{
  const dir=mkdtempSync(join(tmpdir(),'ynx-approval-public-'));
  const exec=spawnSync(process.execPath,[fileURLToPath(new URL('./install.mjs',import.meta.url)),stage,app,
    join(dir,'nonexistent'),'0'.repeat(64),join(dir,'record')],{encoding:'utf8',env:{PATH:'/usr/bin:/bin'}});
  assert.equal(exec.status,1);
  assert.deepEqual(JSON.parse(exec.stderr),{code:'AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED',installed:false,admitted:false});
  assert.equal(exec.stdout,'');
  assert.deepEqual(readdirSync(dir),[]);
});
test('reject changed program bytes and executable selector text without evaluation',()=>{
  const selector=s=>Buffer.from(source.toString().replace('released=Object.freeze([])','released=Object.freeze('+s+')'));
  assert.throws(()=>parseSelection(Buffer.concat([source,Buffer.from(' ')]),ctx),{code:'CLIENT_SELECTOR_PREIMAGE'});
  assert.throws(()=>parseSelection(selector('null'),ctx),{code:'CLIENT_SELECTOR_CANONICAL'});
  assert.throws(()=>parseSelection(selector('process.exit(9)'),ctx),SyntaxError);
  assert.throws(()=>parseSelection(selector('[{},{}]'),ctx),{code:'CLIENT_SELECTOR_CANONICAL'});
});
test('identity, revocation, historical replay, wrong final path and expired observations fail the post-dispatch check',()=>{
  const row={instanceId:'sample',sourceId:'scope'}, image={normalPackageRoot:'/PUBLIC/a'};
  const p={...row,runtimeImageBindingV1DATA:image,timeFloor:1,expiresAtMs:10,dataOnly:true,nativeAdmission:false,status:'active'};
  for(const mismatch of [{instanceId:'other'},{sourceId:'other'},{runtimeImageBindingV1DATA:{normalPackageRoot:'/PUBLIC/b'}},
    {historical:true},{status:'revoked'},{status:'retired'},{timeFloor:3},{expiresAtMs:2},{dataOnly:false},{nativeAdmission:true}]){
    assert.throws(()=>bindProjection({...p,...mismatch},row,image,ctx.canonical,2),{code:'CLIENT_IMAGE_OR_LEASE'});
  }
});
