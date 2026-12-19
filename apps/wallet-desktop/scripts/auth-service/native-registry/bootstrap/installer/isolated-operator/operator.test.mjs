import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {canonical,sha,roleFor,matchProposal,network,final,device} from './original.mjs';
import {validateDevice,sourcePlan,draftDATA,matchDecision} from './device.mjs';
import {matchParticipants,matchCold} from './reconcile.mjs';
import {checkIdentities,extra} from './directory.mjs';
import {inspectProposalDATA} from '../../../../delta/current-device/issuer-input.mjs';
import {exact} from './original.mjs';
import {scope} from '../export-original.mjs';

const hash=n=>sha('PUBLIC ONLY '+n),role=n=>({operation:hash(n),owner:'0x'+String(n).repeat(40),keyVersion:'1'});
const publicPart=n=>({owner:role(n).owner,pkA:String(n).repeat(5184),pkB:String(n).repeat(128)});
const prior={root:publicPart(1),profile:publicPart(2),current:publicPart(3),subject:publicPart(6)};
const old={version:1,networkId:network,purpose:final,jointReviewSHA256:'160fccf5eb14cd1a16060375c620ceda0371ec9e8e9f4128ee81013df7fb674b',
  roles:{root:role(1),profile:role(2),current:role(3)},subject:prior.subject,notBeforeMs:100,expiresAtMs:150};
const request={version:1,purpose:device,networkId:network,finalOriginal:old,
  sourceSHA256:'a5336c17f51039311c4601c28afd95c1f6e1b371bdb000acdefa525d252ea2e0',
  roles:{profile:role(4),current:role(5)},notBeforeMs:200,expiresAtMs:400};
const items=validateDevice(request,211);
const src=join(import.meta.dirname,'../../.qa/purpose-02');
test('exact Device tree, original host and broker source for both candidate identities',async()=>{
  const source=await sourcePlan(src);
  assert.equal(source.permissionToLaunch,false);
  assert.equal(source.installedByTool,false);
  assert.deepEqual(source.layout.map(x=>x.uid),[484,485]);
  assert.notEqual(source.brokerSourceSHA256.profile,source.brokerSourceSHA256.current);
  const host=readFileSync(join(src,'device/host.mjs'),'utf8');
  assert.ok(host.includes("role!=='root'||config.action==='use-sealed-pair'"));
  assert.ok(host.includes("base===(role==='root'?"));
  assert.ok(host.includes('await route.prepareCurrentRoute()'));
});
test('old operator cannot address Device roles and new request never assigns another root',()=>{
  for(const item of items){
    const original=scope(item.role,hash(1),hash(2));
    assert.equal(original.uid,item.uid-2);
    assert.notEqual(original.base,item.path);
    assert.equal(item.path,roleFor(item.uid).base);
    const d=draftDATA(request,item,{device:'12',inode:'45',ctimeNs:'999'});
    assert.equal(d.approved,false);
    assert.throws(()=>matchDecision(d,d));
    assert.throws(()=>draftDATA(request,{...item,uid:481},{device:'12',inode:'45',ctimeNs:'999'}));
  }
  assert.throws(()=>validateDevice({...request,roles:{...request.roles,root:old.roles.root}},220));
  for(const before of Object.values(old.roles)){
    for(const k of ['owner','operation'])assert.throws(()=>validateDevice({...request,
      roles:{...request.roles,current:{...role(5),[k]:before[k]}}},220));
  }
  assert.throws(()=>checkIdentities({final:{},device:{}}));
  assert.throws(()=>validateDevice(request,400));
  assert.throws(()=>validateDevice({...request,purpose:final},250));
});
function original(n){
  const uid=480+n,p=roleFor(uid),path=join(p.base,'sealed');
  const dir={uid,gid:uid,path,mode:0o700,device:'1',inode:String(n*10)};
  const plan={schema:'ynx-wallet-role/v1',networkId:network,role:p.role,purpose:p.purpose,directory:dir,...role(n)};
  const ref=(key,offset,size)=>({path:join(path,key+'.sealed'),uid,gid:uid,device:'1',inode:String(n*10+offset),mode:'0600',sha256:hash(n+key),bytes:size});
  return {plan,proposal:{participant:publicPart(n),planSHA256:sha(canonical(plan)),refs:{A:ref('A',1,82),B:ref('B',2,178)}}};
}
const inputs={root:original(1),profile:original(4),current:original(5)};
test('Device handoff preserves exact reference tuple but cannot approve a use or impersonate an old report',()=>{
  for(const [role,v] of Object.entries(inputs)){
    const uid=v.plan.directory.uid;
    matchProposal(uid,v.plan,v.proposal);
    assert.throws(()=>matchProposal(uid,v.plan,{participant:v.proposal.participant,planSHA256:v.proposal.planSHA256}));
    const requested={role,participant:v.proposal.participant,binding:v.plan};
    const unsigned={version:role==='root'?2:1,action:'use-sealed-pair',approved:false,plan:v.plan,
      notBeforeMs:100,expiresAtMs:300,emptyDirectoryCTimeNs:null,proposalSHA256:sha(canonical(v.proposal)),
      ...(role==='root'?{targetPurpose:device,enrollmentBodySHA256:hash('request')}:{})};
    assert.throws(()=>inspectProposalDATA({canonical,exact},requested,unsigned,v.proposal,210),
      {code:'DEVICE_ISSUE_USE_REQUIRED'});
    const wrong=structuredClone(v.proposal);
    wrong.refs.B.inode=wrong.refs.A.inode;
    assert.throws(()=>matchProposal(uid,v.plan,wrong));
    assert.throws(()=>matchCold(uid,{},unsigned,Buffer.alloc(0),v.proposal,{}));
  }
});
test('shared Final root remains identical, both Device roles and subject have distinct owners and pairs',()=>{
  const p=matchParticipants(request,prior,inputs);
  assert.deepEqual(p.root,prior.root);assert.deepEqual(p.subject,prior.subject);
  for(const key of ['pkA','pkB']){
    const x=structuredClone(inputs);
    x.current.proposal.participant[key]=prior.profile[key];
    assert.throws(()=>matchParticipants(request,prior,x),{code:'DEVICE_FINAL_ROLE_OVERLAP'});
    const changed=structuredClone(prior);changed.root[key]=publicPart(7)[key];
    assert.throws(()=>matchParticipants(request,changed,inputs),{code:'DEVICE_ROOT_REPLACED'});
  }
  const reuse=structuredClone(inputs);
  reuse.current.proposal.refs.B.sha256=reuse.profile.proposal.refs.A.sha256;
  assert.throws(()=>matchParticipants(request,prior,reuse),{code:'DEVICE_SEALED_OVERLAP'});
});
test('ordinary reviewer cannot query a private role or infer a retry from missing material',()=>{
  assert.ok(process.getuid()<481||process.getuid()>485);
  const child=spawnSync(process.execPath,['--no-addons',join(import.meta.dirname,'original.mjs'),'recover',hash(1),hash(2)],
    {encoding:'utf8',timeout:5000});
  assert.equal(child.status,1);assert.equal(child.stdout,'');
  const refused=JSON.parse(child.stderr);
  assert.equal(refused.code,'ROLE_PUBLIC_UID');
  assert.equal(refused.result,'UNKNOWN');assert.equal(refused.retryAllowed,false);
});
