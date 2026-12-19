// No operator-supplied path for a selection. Only the independent issuer
// publishes protected originals. A digest locates one immutable document.
// No data from a caller may become a selected row in a running application.
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {check,sha,file} from '../../commissioning/stage.mjs';
import {checkWindow} from '../../commissioning/source.mjs';
import {registrations,FINAL} from '../../delta/current-device/scope.mjs';
import {distinct} from '../../native-registry/bootstrap/installer/collect-original.mjs';
import {protectedDirectory,noACL} from '../../native-registry/bootstrap/installer/first-operator/audit.mjs';
import {parseSelection,checkWalletScope} from '../install.mjs';
import {origin,loader,valid,table,directory} from './base.mjs';

export const authority='/Library/Application Support/YNX Wallet QA/ClientRelease/Final';
export const roles=['root','profile','current','subject'];
export const originalSelection='YNX-WALLET-REVIEWED-RUNTIME-IMAGE/v1';
const day=86400000;
const same=(c,x,y)=>c.canonical(x)===c.canonical(y);
const clean=(k,v)=>{
  check(!['__proto__','prototype','constructor'].includes(k),'OWNER_UNSAFE_OBJECT');
  return v;
};

export function location(digest){
  check(valid(digest),'OWNER_SEPARATE_DIGEST');
  return join(authority,digest+'.json');
}
export function heldInputs(c,api){
  const held=[],names=new Set(),parents=new Set();
  function inspect(p,max){
    check(typeof p==='string'&&p===resolve(p)&&fs.realpathSync.native(p)===p&&!names.has(p),
      'OWNER_ORIGINAL_PATH');
    const s=fs.lstatSync(p);
    check(s.isFile()&&s.nlink===1&&s.uid===0&&s.gid===0&&(s.mode&0o7777)===0o444&&
      s.size>0&&s.size<=max,'OWNER_ROOT_ORIGINAL');
    noACL(p);
    for(let q=dirname(p);!parents.has(q);q=dirname(q)){
      protectedDirectory(q);parents.add(q);
      if(q==='/')break;
    }
  }
  function bytes(ref,max){
    check(ref&&valid(ref.sha256)&&ref.uid===0&&ref.gid===0&&ref.mode===0o444,'OWNER_ORIGINAL_PIN');
    inspect(ref.path,max);
    const h=api.holdFile(ref,{publicOriginal:true,max});
    held.push(h);names.add(ref.path);
    return h.bytes;
  }
  function decision(digest){
    const p=location(digest);
    inspect(p,65536);
    const ref=api.ref(p);
    check(ref.sha256===digest,'OWNER_DECISION_PIN');
    const raw=bytes(ref,65536),d=JSON.parse(raw.toString(),clean);
    check(raw.equals(Buffer.from(c.canonical(d))),'OWNER_ORIGINAL_CANONICAL');
    return d;
  }
  const start=Date.now(),mono=performance.now();let last=start;
  return {decision,bytes,now(){
    for(const h of held)h.current();
    const n=Date.now(),elapsed=performance.now()-mono;
    check(n>=last&&elapsed>=0,'OWNER_CLOCK');last=n;
    return Math.max(n,Math.ceil(start+elapsed));
  },close(){
    let first;
    for(const h of held.reverse())try{h.close();}catch(e){first??=e;}
    if(first)throw first;
  }};
}

// Kept separate so nobody can infer admission from a syntactically valid
// proposal. The only call site in the release flow has already held the
// approved, root-owned source original.
export function readSource(c,bytes,record){
  const row=parseSelection(bytes,c);
  checkWalletScope(c,row,record);
  const designated='const released=Object.freeze(';
  const template=file(join(c.sdk,loader)).toString();
  const exact=template.replace(designated+'[]',designated+c.canonical([row]));
  check(bytes.equals(Buffer.from(exact))&&row.policy.rootDigest===sha(record.rootRaw)&&
    row.policy.enrollmentDigest===sha(record.enrollmentRaw),'OWNER_SELECTOR_MISMATCH');
  return row;
}
export function decisionScope(c,d,at){
  c.exact(d,['version','decision','purpose','origin','registryDigest','operatorUid','notBeforeMs','expiresAtMs','input']);
  check(d.version===originalSelection&&d.decision==='approved'&&d.purpose===FINAL&&
    same(c,d.origin,origin)&&d.registryDigest===c.inputs.registryDigest&&
    d.operatorUid===process.getuid()&&d.operatorUid>0,'OWNER_SCOPE');
  checkWindow(d,at,day);
  const i=d.input;
  c.exact(i,['sourceRoot','prefixInventory','reviewedSource','rootOriginal','enrollmentOriginal','registrations',
    'registrationWindow','recordLocation','outputParent','outputParentIdentity','candidateLeaf']);
  c.exact(i.registrationWindow,['notBeforeMs','expiresAtMs']);
  checkWindow(i.registrationWindow,at,30000);
  c.exact(i.registrations,roles);
  c.exact(i.recordLocation,['path','parentIdentity','expected']);
  check(i.recordLocation.expected===null&&typeof i.candidateLeaf==='string'&&
    /^runtime-image-reviewed-[A-Za-z0-9-]{8,96}$/.test(i.candidateLeaf),'OWNER_FIRST_ONLY');
  return i;
}

export async function consume(base,a,d){
  const {c,api,layout,prefix}=base;
  const i=decisionScope(c,d,a.now());
  check(i.sourceRoot===c.sdk&&i.outputParent===layout.output&&
    same(c,i.outputParentIdentity,api.identity(fs.lstatSync(layout.output)))&&
    fs.readdirSync(layout.output).length===0,'OWNER_DESTINATION');
  check(a.bytes(i.prefixInventory,16*1024*1024).equals(prefix),'OWNER_PREFIX_ORIGINAL');
  const source=a.bytes(i.reviewedSource,1048576);
  const {verify,record}=await verifyFirst(base,a,i,source,now=>decisionScope(c,d,now));
  const original=file(join(c.sdk,table)).toString(),needle='const reviewedRuntimeImageBuilds=Object.freeze([]);';
  const parts=original.split(needle);
  check(parts.length===2,'OWNER_SELECTOR_TOOL');
  // Never import user text. This single literal contains held metadata only,
  // and is written only into the private tool copy, never the source prefix.
  const literal=c.canonical([i]);
  check(same(c,JSON.parse(literal),[i]),'OWNER_BAD_LITERAL');
  const tool=Buffer.from(parts.join('const reviewedRuntimeImageBuilds=Object.freeze('+literal+');'));
  return {tool,source,verify,record};
}

async function verifyFirst(base,a,i,source,scope){
  const {c,api}=base;
  const record={rootRaw:a.bytes(i.rootOriginal,16384).toString(),enrollmentRaw:a.bytes(i.enrollmentOriginal,393216).toString()};
  const row=readSource(c,source,record);
  const parent=dirname(row.recordPath);
  check(i.recordLocation.path===row.recordPath&&same(c,i.recordLocation.parentIdentity,api.identity(fs.lstatSync(parent)))&&
    !fs.lstatSync(row.recordPath,{throwIfNoEntry:false}),'OWNER_EXISTING_RECORD');
  for(let dir=parent;;dir=dirname(dir)){
    protectedDirectory(dir);
    if(dir==='/')break;
  }
  const raw=Object.fromEntries(roles.map(role=>[role,a.bytes(i.registrations[role],393216).toString()]));
  const views=await registrations(c,raw);
  const {inspectPQAuthorizationView}=await c.load('src/pq-wallet-policy.js');
  const participants={};
  for(const role of roles){
    const {activeRecord:r}=inspectPQAuthorizationView(views[role]);
    check(r&&r.revision===views[role].activeRevision,'OWNER_REGISTERED_KEY');
    participants[role]={owner:views[role].owner,pkA:r.pkA,pkB:r.pkB};
  }
  distinct(participants);
  const {verifyOriginalAuthSourceEnrollmentV2}=await c.load(join(directory,'original-sdk.mjs'));
  function verify(){
    const now=a.now();
    scope(now);
    const result=verifyOriginalAuthSourceEnrollmentV2(record.rootRaw,record.enrollmentRaw,row.policy,views,now);
    check(result.dataOnly===true&&result.nativeAdmission===false&&result.enrollment.sourceId===row.sourceId&&
      result.enrollment.registryDigest===c.inputs.registryDigest&&result.enrollment.purpose===FINAL&&
      result.enrollment.productId==='wallet'&&result.enrollment.applicationId==='com.ynxweb4.wallet.macos'&&
      result.enrollment.platform==='macos'&&result.root.purpose===FINAL,'OWNER_ENROLLMENT');
    check(!fs.lstatSync(row.recordPath,{throwIfNoEntry:false})&&
      same(c,api.identity(fs.lstatSync(parent)),i.recordLocation.parentIdentity),'OWNER_LOCATION_CHANGED');
    scope(a.now());
  }
  verify();
  return {record,verify};
}

// The release owner may request review bytes before the final, separately
// commissioned selection. The original role views here cannot be reused
// after their observation window. No reviewer sets an approval in this step.
export async function proposal(base,a,d){
  const {c}=base;
  c.exact(d,['version','purpose','origin','registryDigest','operatorUid','entry','rootOriginal',
    'enrollmentOriginal','registrations','registrationWindow','recordLocation']);
  check(d.version==='YNX-WALLET-CLIENT-SOURCE-REVIEW/v1'&&d.purpose===FINAL&&
    same(c,d.origin,origin)&&d.registryDigest===c.inputs.registryDigest&&
    d.operatorUid===process.getuid()&&d.operatorUid>0,'OWNER_DRAFT_SCOPE');
  c.exact(d.registrationWindow,['notBeforeMs','expiresAtMs']);
  c.exact(d.recordLocation,['path','parentIdentity','expected']);
  c.exact(d.registrations,roles);
  check(d.recordLocation.expected===null,'OWNER_FIRST_ONLY');
  const scope=at=>checkWindow(d.registrationWindow,at,30000);
  scope(a.now());
  const parts=file(join(c.sdk,loader)).toString().split('const released=Object.freeze([]),owners=');
  check(parts.length===2,'OWNER_DRAFT_ANCHOR');
  const source=Buffer.from(parts[0]+'const released=Object.freeze('+c.canonical([d.entry])+'),owners='+parts[1]);
  const {verify}=await verifyFirst(base,a,d,source,scope);
  return {source,verify};
}
