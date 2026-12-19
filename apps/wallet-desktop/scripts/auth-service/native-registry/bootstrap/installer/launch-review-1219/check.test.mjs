// No installed paths are opened by these tests. No service, directory
// identities, approval, sealed bytes or keychain objects are created.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pins,brokers,checkLaunch,checkMarker,checkReport,matchSelection,checkMetadata,
  checkSealedFiles,checkFirstGroup,checkOperation,recoverTemplate,decision,checkOriginal} from './check.mjs';
import {canonical} from '../isolated-operator/original.mjs';
import {approvalFence} from '../../service-runtime/launch/prepare.mjs';
import {stamp} from '../../service-runtime/pins.mjs';
import {pins as firstPins} from '../first-operator/plan.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
const raw=v=>Buffer.from(canonical(v));
const sample=sha('unapproved input');
const roles=Object.keys(brokers);
const top='/Library/Application Support/YNX Wallet QA/ServiceCustody';
const lines=role=>Buffer.from([brokers[role],pins.node,pins.host,''].join('\n'));
const report=(mode,r,d,pin=sha(raw(r)))=>checkReport(mode,raw(r),pin,d);

test('all three launch pins in order with a single trailing LF and dedicated role',()=>{
  for(const k of ['node','host','release','exporter','custodyReview'])assert.equal(firstPins[k],pins[k]);
  for(const role of roles){
    const handoff=lines(role),other=roles.find(k=>k!==role);
    checkLaunch(role,brokers[role],pins.node,pins.host,handoff);
    for(const bad of [lines(other),handoff.subarray(0,194),Buffer.concat([handoff,Buffer.of(10)]),
      Buffer.from(handoff.toString().replaceAll('\n','\r\n'))])
      assert.throws(()=>checkLaunch(role,brokers[role],pins.node,pins.host,bad),/LAUNCH_PIN_CHANGED/);
    assert.throws(()=>checkLaunch(role,brokers[other],pins.node,pins.host,handoff),/LAUNCH_PROGRAM_CHANGED/);
  }
  assert.throws(()=>checkLaunch('developer'),/LAUNCH_ROLE/);
});

test('real open descriptor must match both the initial metadata and the current name',()=>{
  const source=join(import.meta.dirname,'check.mjs');
  const initial=fs.lstatSync(source,{bigint:true});
  const fd=fs.openSync(source,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    checkOriginal(source,fd,initial);
    assert.throws(()=>checkOriginal(import.meta.filename,fd,initial),/LAUNCH_CHANGED/);
    for(const key of ['dev','ino','size','ctimeNs','mtimeNs','uid','gid','mode','nlink']){
      assert.throws(()=>checkOriginal(source,fd,{...initial,[key]:initial[key]+1n}),/LAUNCH_CHANGED/);
    }
  }finally{fs.closeSync(fd);}
});

test('FIRST-USE never falls back to a first attempt and missing state never authorizes recovery',()=>{
  checkMarker('N',undefined);checkMarker('R',Buffer.from('N'));
  for(const b of ['','R','N\n','NN','n']){
    for(const mode of ['N','R'])assert.throws(()=>checkMarker(mode,Buffer.from(b)));
  }
  assert.throws(()=>checkMarker('N',Buffer.from('N')));
  assert.throws(()=>checkMarker('R',undefined));
  assert.throws(()=>checkMarker('X',undefined));
  checkSealedFiles('N',[]);
  const full=['intent.json','proposal.json','B.sealed','A.sealed'];
  checkSealedFiles('R',full);
  for(const name of full){
    assert.throws(()=>checkSealedFiles('N',[name]));
    assert.throws(()=>checkSealedFiles('R',full.filter(f=>f!==name)));
  }
  assert.throws(()=>checkSealedFiles('R',[...full,'.stale']));
});

test('metadata requires exact single-link, owner, group and mode with representable identities',()=>{
  const s={dev:1n,ino:2n,uid:481n,gid:481n,mode:0o600n,nlink:1n,isFile:()=>true,isDirectory:()=>false};
  checkMetadata(s,481,[0o600],false);
  for(const diff of [{nlink:2n},{uid:0n},{gid:482n},{mode:0o640n},{isFile:()=>false},
      {dev:0n},{ino:9007199254740993n}])
    assert.throws(()=>checkMetadata({...s,...diff},481,[0o600],false),/LAUNCH_METADATA/);
  assert.throws(()=>checkMetadata(s,481,[0o600],true));
  checkMetadata({...s,isDirectory:()=>true,nlink:6n,mode:0o700n},481,[0o700],true);
});

// A non-authorizing structural projection, not a custody approval. The
// digest refers to a marker with no decision schema or cryptographic key.
function planRows(){
  const table={};
  for(const [i,role] of roles.entries()){
    const dir=join(top,role);
    const approval={path:join(dir,'first-approval.json'),uid:0,gid:0,mode:0o444,device:'1',
      inode:String(i+2),bytes:32,sha256:sha('no approval '+role)};
    const text=canonical({version:1,action:'seal-first-pair',approval,role,serviceUid:481+i,
      serviceGid:481+i,releaseDigest:pins.release});
    const files=['mac-keychain','node','host.mjs','launch.sha256','export-original.mjs'].map((name,n)=>
      ({path:join(dir,name),hashVerified:n!==0&&n!==3,administratorMustReadHash:n===0||n===3}));
    table[role]={selectionExists:true,selectionSHA256:sha(text),reviewBytes:text,files};
  }
  return {review:table,planSHA256:pins.plan,started:false,independentPasswordAndGroupReviewRequired:true,
    rootOnlyBytesVerified:false,administratorActionRequired:true,approvedByTool:false,admitted:false};
}
test('only the second inspection binds the pinned plan, original approval reference and exact selector',()=>{
  const r=planRows();
  const parsed=report('N',r,pins.plan);
  const bytes=Buffer.from(parsed.review.profile.reviewBytes),ref=JSON.parse(bytes).approval;
  matchSelection('N','profile',parsed,bytes,ref);
  assert.throws(()=>matchSelection('N','profile',parsed,bytes,{...ref,inode:'22'}),/REPLACED/);
  assert.throws(()=>matchSelection('N','root',parsed,bytes,ref),/CHANGED/);
  assert.throws(()=>report('N',r,pins.plan,sample),/REPORT_PIN/);
  assert.throws(()=>report('N',{...r,planSHA256:sample},sample),/INSPECTION/);
  assert.throws(()=>report('N',{...r,approvedByTool:true},pins.plan),/INSPECTION/);
  const wrong=planRows();wrong.review.root.selectionExists=false;
  assert.throws(()=>report('N',wrong,pins.plan),/POST_INSTALL/);
  const swapped=planRows();swapped.review.current.files.reverse();
  assert.throws(()=>report('N',swapped,pins.plan),/INSPECTION_FILES/);
  for(const t of ['serviceUid','serviceGid']){
    const changed=planRows(),item=changed.review.profile;
    item.reviewBytes=canonical({...JSON.parse(item.reviewBytes),[t]:484});
    item.selectionSHA256=sha(item.reviewBytes);
    assert.throws(()=>report('N',changed,pins.plan),/SELECTION/);
  }
  assert.throws(()=>decision(Buffer.from('no approval profile'),'profile','N',{},1),/FORMAT/);
  assert.throws(()=>checkFirstGroup([]),/FIRST_GROUP/);
});
test('R excludes empty, current, Device identities, alternate issuer decisions and mismatched original operations',()=>{
  const r={version:1,stage:'uninstalled-final-issuer',role:'root',serviceUid:481,
    release:{files:10433,sha256:sample},hostSHA256:pins.host,selectionSHA256:sample,decisionSHA256:sample,
    marker:sample,messageSHA256:sample,bodySHA256:sample,operation:'enrollment',
    installed:false,issued:false,admitted:false,started:false,authorized:false};
  report('R',r,sample);
  for(const diff of [{stage:'unselected'},{role:'current',serviceUid:483},{role:'profile',serviceUid:484},
    {operation:'profile'},{decisionSHA256:pins.host},{release:{files:10433,sha256:pins.release}},
    {release:{files:10432,sha256:sample}},{started:true},{issued:true}]){
    assert.throws(()=>report('R',{...r,...diff},sample),/FINAL_SELECTION/);
  }
  const bodyRaw='unapproved input',approvalDigest=sha('no approval');
  const plan={role:r.operation,rootRaw:'',enrollmentRaw:null,bodyRaw,binding:{},policy:{productId:'developer'},
    approvalDigest,journalPath:join(top,r.role,'issuance',sample)};
  const issuer={plan,approval:{sha256:approvalDigest},roleKeys:{},node:{},subjectOwner:''};
  assert.throws(()=>checkOperation(r,issuer,{sha256:sample}),/ISSUANCE_BINDING/);
  const marker=sha(canonical({approvalDigest,bodySHA256:sample,role:r.operation}));
  assert.throws(()=>checkOperation({...r,marker},issuer,{sha256:sample}),/CLIENT_SCOPE/);
});
test('unprivileged caller cannot reach the fixed installation, even with plausible arguments',()=>{
  assert.notEqual(process.getuid(),0);
  const p=spawnSync(process.execPath,[join(import.meta.dirname,'check.mjs'),'N',
    '/no-operator/UNINSTALLED.json',sample,pins.plan],{encoding:'utf8'});
  assert.equal(p.status,1);assert.equal(p.stdout,'');
  const error=JSON.parse(p.stderr);
  assert.equal(error.code,'LAUNCH_ADMIN_REQUIRED');
  assert.equal(error.operationResult,'UNKNOWN');
  assert.equal(error.retryAllowed,false);assert.equal(error.authorized,false);
  assert.ok(!p.stderr.includes('no-operator')&&!p.stderr.includes(sample));
});

if(process.argv[2])test('original public payload bytes, full joint release and inverse of the exact two compiler transforms',()=>{
  const qa=resolve(process.argv[2]);
  const payload=join(qa,'installer_02/check/expanded/Payload');
  const digest=p=>sha(fs.readFileSync(p));
  assert.equal(digest(join(payload,'REVIEW.json')),pins.custodyReview);
  const node=digest(join(qa,'standalone-01/package/expanded/Payload/node.arm64'));
  for(const role of roles)checkLaunch(role,digest(join(payload,'custodian-'+role)),node,
    digest(join(payload,'host.mjs')),lines(role));
  const release=join(qa,'joint/release'),sdk=join(release,'packages/wallet-auth');
  assert.deepEqual(stamp(release),{files:10433,sha256:pins.release});
  const guard='src/sealed-release.mjs',selector='src/original-auth-identity-source-current.js';
  const reference=JSON.parse(planRows().review.root.reviewBytes).approval;
  const fence=approvalFence({canonical},{sdk},reference)[guard];
  const tpl=fs.readFileSync(join(sdk,selector),'utf8');
  const disabled={disabled:true};
  const candidate=tpl.replace('const admittedSourceIssuance=Object.freeze([]);',
    'const admittedSourceIssuance=Object.freeze(JSON.parse('+JSON.stringify(canonical([disabled]))+'));');
  for(const [file,body,expected] of [[guard,fence,reference],[selector,candidate,disabled]]){
    const rel=join('packages/wallet-auth',file);
    const restored=recoverTemplate(rel,Buffer.from(body));
    assert.equal(restored.digest,digest(join(sdk,file)));
    assert.deepEqual(restored.selected,expected);
    assert.throws(()=>recoverTemplate(rel,Buffer.from(body+'\n')),/SOURCE/);
    assert.throws(()=>recoverTemplate(rel,fs.readFileSync(join(sdk,file))),/TEMPLATE/);
  }
});
