import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {principals} from '../preflight.mjs';
import {scan,checkCase,directoryState,validGuids} from './audit.mjs';
import {pins,review} from './plan.mjs';
import {matchReview} from './inspect.mjs';
import {parseResponse} from './status.mjs';
import {file,sha} from '../../../../commissioning/stage.mjs';

test('ambiguity or a remote-only primary group member prevents reservation',()=>{
  const p=principals[0];
  for(const unverified of ['DIRECTORY_CONFLICT','ID_OR_MEMBERSHIP_CONFLICT','SERVICE_ISOLATION_UNVERIFIED']){
    assert.notEqual(directoryState(p,unverified,()=>''),'UNASSIGNED');
  }
  for(const field of ['UniqueID','PrimaryGroupID','RecordName','GroupMembership'])
    assert.equal(directoryState(p,'UNASSIGNED_LOCAL',(_,key)=>key===field?'foreign alias':''),'CONFLICT');
  assert.equal(checkCase([p.name.toUpperCase()],p.name,'UNASSIGNED'),false);
  assert.equal(checkCase([p.name,p.name],p.name,'PRESENT'),false);
  assert.equal(checkCase([p.name.toUpperCase()],p.name,'PRESENT'),false);
  assert.equal(checkCase(['other'],p.name,'UNASSIGNED'),true);
});
test('reject missing, duplicated or generated fallback identities',()=>{
  assert.throws(()=>validGuids({}));
  for(const id of ['FFFFEEEE-DDDD-CCCC-BBBB-AAAA000001E1','ABCDEFAB-CDEF-ABCD-EFAB-CDEF000001E1',
    '00000000-0000-0000-0000-000000000000','00000000-0000-0F00-0000-000000000000']){
    const invalid=Object.fromEntries(principals.map(p=>[p.role,{userGeneratedUID:id,groupGeneratedUID:id}]));
    assert.throws(()=>validGuids(invalid),/OPERATOR_GUID_INVALID_OR_SHARED/);
  }
});
test('partial output and authorization fields never qualify as an original proposal',()=>{
  for(const raw of ['{}','bad-output','null','{"result":"UNKNOWN"}','{"proposalSHA256":"123"}',
    '{"proposalSHA256":"'+'1'.repeat(64)+'","issued":true,"admitted":false}\n'])
    assert.throws(()=>parseResponse(Buffer.from(raw)));
  const p=spawnSync(process.execPath,['--no-addons',join(import.meta.dirname,'status.mjs')],
    {encoding:'utf8',timeout:10000,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty'}});
  assert.equal(p.status,1);
  assert.equal(p.stdout,'');
  assert.deepEqual(JSON.parse(p.stderr),{code:'OPERATOR_STATUS_USAGE',result:'UNKNOWN',retryAllowed:false});
});
test('actual candidate pair and frozen SDK generate inert plans only',()=>{
  const qa=process.env.QA;
  const plan=review(join(qa,'joint'),join(qa,'installer_02'),join(qa,'standalone-01'));
  assert.equal(plan.activated,false);
  assert.equal(plan.approved,false);
  assert.equal(plan.clientIdentifierMatches,false);
  assert.equal(plan.readyForService,false);
  assert.equal(plan.roles.length,3);
  for(const row of plan.roles){
    assert.equal(row.files[3].sha256,sha(row.launchLines.join('\n')+'\n'));
    assert.equal(row.launchLines[1],pins.node);
    assert.equal(row.launchLines[2],pins.host);
    assert.equal(row.userGeneratedUID,null);
    assert.equal(row.release.tree.digest,pins.release);
  }
  assert.throws(()=>matchReview(plan,plan));
  assert.throws(()=>matchReview({version:1,planSHA256:'0'.repeat(64),principals:{},requestSHA256:'0'.repeat(64),
    originalApprovals:{}},plan),/OPERATOR_INDEPENDENT_PLAN/);
  const observed=scan();
  assert.equal(observed.runtime.sha256,sha(file(process.execPath)));
  assert.equal(observed.runtime.sha256,pins.node);
  assert.equal(observed.runtime.nonSystemDependencies,0);
  assert.equal(observed.matchedIndependentIdentities,false);
  assert.equal(observed.activationAllowed,false);
  assert.equal(observed.passwordPolicyConfirmed,false);
  for(const role of principals)assert.match(observed.operationStatus[role.role],/_UNKNOWN$/);
});
