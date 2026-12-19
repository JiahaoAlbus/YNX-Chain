import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {sha,verifiedWalletReview} from '../../../../scripts/auth-service/commissioning/stage.mjs';
import {parseSelection} from '../../../../scripts/auth-service/client-record/install.mjs';
import {V,REG,A,N,registration} from '../../../../scripts/auth-service/transaction-profile/wire.mjs';
import {inspectRuntime,runtimeInputs} from './runtime.mjs';
import {validateReview,matchMeasurement,describeDATA,registryFor,compareOriginals,app} from './review.mjs';

// PUBLIC byte-grammar and provenance controls only. No credentials, profile
// signatures, admission files, approved identities or test providers.
const {YNX_WALLET_REVIEW_STAGE:stage,YNX_WALLET_QA_SDK:qa,YNX_WALLET_GRAPH:graph,
  YNX_WALLET_EARLIER_GRAPH:earlier,YNX_WALLET_STALE_GRAPH:stale,YNX_REGISTRATION_CONTROL:control}=process.env;
assert.ok(stage&&qa&&graph&&earlier&&stale&&control,'Supply the pinned sources, current and historical materialize outputs and the public C++ control.');
const c=await verifiedWalletReview(stage);
const encode=f=>Buffer.from(JSON.stringify(f)+'\n');
const subject={version:1,purpose:'YNX-WALLET-ISOLATED-PROFILE-REGISTRATION-REVIEW/v1',
  uid:'501',serviceUid:'503',traversalGid:'504',clientTeam:'PUBLIC0001',serviceTeam:'PUBLIC0002',
  cdHash:'a'.repeat(40),daemonCD:'b'.repeat(40),roleDigest:'c'.repeat(64),runtimeDigest:'d'.repeat(64),
  original:{device:'16777240',inode:'9007199254740993',birthtimeNs:'1700000000000000007'},
  inspector:null,request:null,clientRecord:{path:'/PUBLIC/record'},registrations:{root:null,current:null,profile:null,subject:null},
  registrationWindow:{notBeforeMs:100,expiresAtMs:30100},profileDigest:sha('PUBLIC profile'),installationDigest:sha('PUBLIC binding')};

test('installation constraints and independent roles cannot be substituted or extended',()=>{
  const check=(delta,time=101)=>validateReview(c,{...subject,...delta},'501',time);
  check({});
  for(const delta of [{uid:'505'},{serviceUid:'501'},{serviceUid:'0'},{traversalGid:'-1'},
    {cdHash:subject.daemonCD},{daemonCD:'0'.repeat(40)},{serviceTeam:'DEV'},{profileDigest:undefined},
    {installationDigest:'0'.repeat(64)},{original:{...subject.original,inode:1}},
    {registrationWindow:{notBeforeMs:100,expiresAtMs:30101}},{trusted:true}]){
    assert.throws(()=>check(delta));
  }
  for(const t of [99,30100])assert.throws(()=>check({},t),{code:'PQ_REGISTER_ROLE_WINDOW'});
});
test('Darwin measurements reject substitution of every field, missing LF and unsigned fact output',()=>{
  const f=[V,'measurement','501','503','504',subject.clientTeam,subject.serviceTeam,subject.cdHash,subject.daemonCD,
    subject.roleDigest,subject.runtimeDigest,subject.original.device,subject.original.inode,'1700000000','7',c.inputs.registryFileDigest];
  matchMeasurement(subject,encode(f));
  for(const i of f.keys()){
    const change=f.slice();change[i]=i===1?'unapproved-facts':'0';
    assert.throws(()=>matchMeasurement(subject,encode(change)),{code:'PQ_REGISTER_MEASUREMENTS'});
  }
  assert.throws(()=>matchMeasurement(subject,encode(f).subarray(0,-1)));
  const compare=sha('PUBLIC reviewed line'),reply=encode([V,'comparison',...f.slice(2),compare]);
  matchMeasurement(subject,reply,compare);
  assert.throws(()=>matchMeasurement(subject,reply,sha('other')));
  assert.throws(()=>matchMeasurement(subject,encode(f),compare));
});
test('the exact native Row and service parser agree on LF and the full unsigned inode',()=>{
  const record={rootRaw:'PUBLIC root',profileRaw:'PUBLIC profile',enrollmentRaw:'PUBLIC enrollment',headRaw:'PUBLIC head'};
  const summary=describeDATA(subject,record);
  const raw=Buffer.from(summary.admissionCandidate),r=registration(raw);
  assert.equal(r.profile,subject.profileDigest);assert.equal(r.root,sha(record.rootRaw));
  assert.equal(r.enrollment,sha(record.enrollmentRaw));assert.equal(r.image,subject.installationDigest);
  assert.equal(r.inode,subject.original.inode);
  for(const key of ['authorized','current','NativeAdmission','SourceAdmission','registered','installed','transactionAuthorized'])
    assert.equal(summary[key],false);
  assert.throws(()=>registration(raw.subarray(0,-1)));
  const result=spawnSync(control,[],{env:{LANG:'C'},input:raw,encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout,summary.registrationDigest+'\n');
});
test('installed QA metadata matches the reviewed Wallet registry but the real selector admits no original',async()=>{
  const bytes=readFileSync(join(qa,'product-session-registry.json'));
  const client=await registryFor(c,bytes);
  assert.equal(client.applicationId,A);assert.deepEqual(client.scopes,['account:read']);
  await assert.rejects(registryFor(c,Buffer.concat([bytes,Buffer.from(' ')])),{code:'PQ_REGISTER_REGISTRY'});
  const selector=readFileSync(join(qa,'src/original-auth-runtime-image-source-v1.js'));
  assert.throws(()=>parseSelection(selector,c),{code:'AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED'});
});
test('different client, unsigned bytes or changed profile cannot be mixed into the original record',()=>{
  const role='product-session-device-registered-finalization-source-v4';
  const rootRaw=c.canonical({purpose:role,networkId:N});
  const body=c.canonical({purpose:role,sourceId:'PUBLIC',applicationId:A,platform:'macos',productId:'wallet',registryDigest:REG});
  const enrollmentRaw=c.canonical({body:Buffer.from(body).toString('base64url'),algorithmVersion:'YNX-BATCH/v0.1',version:2});
  const record={rootRaw,enrollmentRaw,profileRaw:'{}',headRaw:'{}'};
  const row={sourceId:'PUBLIC',recordPath:'/PUBLIC/record',policy:{applicationId:A,productId:'wallet',
    rootDigest:sha(rootRaw),enrollmentDigest:sha(enrollmentRaw),signatureContract:{purpose:role}}};
  const request={version:1,sdkDigest:c.inputs.stamp.digest,selectorSHA256:'',recordPath:row.recordPath,
    runtimeImageBindingV1:{normalPackageRoot:app+'/Contents/Resources/packages/wallet-auth'},
    originals:{root:rootRaw,enrollment:enrollmentRaw,profile:'{}',head:'{}'}};
  const read=raw=>Buffer.from(raw);
  assert.throws(()=>compareOriginals(c,subject,request,row,record,read),{code:'PQ_REGISTER_DIGEST'});
  assert.throws(()=>compareOriginals(c,subject,request,row,{...record,headRaw:'[]'},read),{code:'PQ_REGISTER_ORIGINAL_MISMATCH'});
  assert.throws(()=>compareOriginals(c,subject,request,{...row,policy:{...row.policy,productId:'developer'}},record,read),
    {code:'CLIENT_WALLET_SCOPE'});
  assert.throws(()=>compareOriginals(c,subject,{...request,recordPath:'/OTHER'},row,record,read),
    {code:'PQ_REGISTER_CLIENT_REQUEST'});
});
test('materialized release holds the exact commissioning service, old graph is ineligible',()=>{
  const selected=inspectRuntime(graph);
  assert.equal(selected.authorized,false);assert.equal(selected.installed,false);
  assert.throws(()=>inspectRuntime(stale),{code:'PQ_REGISTER_SERVICE_DRIFT'});
  assert.throws(()=>inspectRuntime(earlier),{code:'PQ_REGISTER_RUNTIME_INCOMPLETE'});
  const t=readFileSync(join(graph,'runtime.tsv'),'utf8');
  const change=t.replace(/^[a-f0-9]{64}(?=\t.*\/commission\.mjs$)/m,'0'.repeat(64));
  assert.notEqual(change,t);
  assert.throws(()=>runtimeInputs(Buffer.from(change)),{code:'PQ_REGISTER_SERVICE_DRIFT'});
  assert.throws(()=>runtimeInputs(Buffer.from(t.slice(0,-1))),{code:'PQ_REGISTER_RUNTIME_SIZE'});
});

test('comparison CLI requires an independent approved digest and never emits a candidate on refusal',()=>{
  const cli=fileURLToPath(new URL('./review.mjs',import.meta.url));
  for(const args of [['--compare-installed',stage,'/PUBLIC/not-provisioned',sha('PUBLIC')],
    ['--compare-installed',stage,'/PUBLIC/not-provisioned',sha('PUBLIC'),'0'.repeat(64)]]){
    const r=spawnSync(process.execPath,['--no-addons',cli,...args],{env:{LANG:'C'},encoding:'utf8',timeout:10000});
    assert.equal(r.status,1);assert.equal(r.stdout,'');
    const issue=JSON.parse(r.stderr);
    assert.equal(issue.code,'PQ_REGISTER_USAGE');
    assert.equal(issue.registered,false);assert.equal(issue.transactionAuthorized,false);
  }
});
