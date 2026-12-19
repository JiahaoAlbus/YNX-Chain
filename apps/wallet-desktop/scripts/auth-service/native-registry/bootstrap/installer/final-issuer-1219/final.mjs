// Ordinary Wallet registered finalization only. The application, gateway and
// custodian never import this compiler. It neither issues nor installs.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {verifiedWalletReview,check,file,sha,inventory} from '../../../../commissioning/stage.mjs';
import {checkWindow,prepareSource} from '../../../../commissioning/source.mjs';
import {registrations} from '../../../../delta/current-device/scope.mjs';
import {validateRequest} from '../first-review.mjs';
import {distinct} from '../collect-original.mjs';
import {review,pins,pin} from '../first-operator/plan.mjs';
import {protectedDirectory,noACL} from '../first-operator/audit.mjs';
import {roleFor,valid,final} from '../isolated-operator/original.mjs';
import {matchCold} from '../isolated-operator/reconcile.mjs';
import {baseSDK,pinnedParent,stamp} from '../../service-runtime/pins.mjs';
import {approvalFence} from '../../service-runtime/launch/prepare.mjs';
import {one,packageDir,source} from '../../service-runtime/launch/templates.mjs';

const denied={installed:false,issued:false,authorized:false,admitted:false,started:false};
const save=(p,b)=>fs.writeFileSync(p,b,{flag:'wx',mode:0o400});
const roles=['root','profile','current'];
const fields=['approval','answer','proposal','status'];
const day=86400000;
const same=(c,x,y)=>c.canonical(x)===c.canonical(y);
const releaseName='YNX-WALLET-FINAL-ISSUER-RELEASE/v1';

export function heldPublic(c,api){
  const files=new Map(),parents=new Set();
  function administrative(path){
    check(typeof path==='string'&&path===resolve(path)&&fs.realpathSync.native(path)===path,'FINAL_PUBLIC_PATH');
    const s=fs.lstatSync(path);
    check(s.uid===0&&s.gid===0&&s.nlink===1&&s.isFile()&&(s.mode&0o7777)===0o444&&
      s.size>0&&s.size<=1048576,'FINAL_ADMIN_REQUIRED');
    noACL(path);
    for(let dir=dirname(path);!parents.has(dir);dir=dirname(dir)){
      protectedDirectory(dir);parents.add(dir);
      if(dir==='/')break;
    }
  }
  function raw(ref,max){
    check(ref&&valid(ref.sha256)&&Number.isSafeInteger(ref.bytes)&&ref.bytes>0&&ref.bytes<=max&&
      ref.uid===0&&ref.gid===0&&ref.mode===0o444,'FINAL_PROTECTED_PIN');
    const key=c.canonical(ref);
    if(!files.has(key)){
      administrative(ref.path);
      files.set(key,api.holdFile(ref,{max,publicOriginal:true}));
    }
    return files.get(key).bytes;
  }
  function read(ref,max){
    const bytes=raw(ref,max);
    const v=JSON.parse(bytes.toString('utf8'),(k,obj)=>{
      check(!['__proto__','prototype','constructor'].includes(k),'FINAL_UNSAFE_KEY');return obj;
    });
    const text=c.canonical(v);
    check(bytes.equals(Buffer.from(text)),'FINAL_PUBLIC_CANONICAL');
    return text;
  }
  const start=Date.now(),origin=performance.now();let last=start;
  return {read,raw,doc:(ref,max)=>JSON.parse(read(ref,max)),administrative,
    now(){
      for(const f of files.values())f.current();
      const wall=Date.now(),elapsed=performance.now()-origin;
      check(wall>=last&&elapsed>=0,'FINAL_CLOCK');last=wall;
      return Math.max(wall,Math.ceil(start+elapsed));
    },
    close(){
      let first;
      for(const f of [...files.values()].reverse())try{f.close();}catch(e){first??=e;}
      if(first)throw first;
    }};
}

export function purpose(c,decision,at){
  const d=decision;
  c.exact(d,['version','purpose','role','decision','sdkDigest','serviceDigest','firstRequest',
    'receipts','selection','custody','notBeforeMs','expiresAtMs']);
  check(d.version===releaseName&&d.decision==='approved'&&d.purpose===final&&
    ['root','profile'].includes(d.role)&&d.sdkDigest===c.inputs.stamp.digest&&
    d.serviceDigest===pins.release,'FINAL_RELEASE_SCOPE');
  checkWindow(d,at,day);
  return roleFor(d.role==='root'?481:482);
}

// Do not replace an existing operation by selecting a new approval digest.
// The directory is bound only to the original body, exactly as for Device.
export function original(role,bodyRaw,approvalDigest){
  check(['enrollment','profile'].includes(role)&&typeof bodyRaw==='string'&&bodyRaw.length>0&&
    valid(approvalDigest),'FINAL_ORIGINAL');
  const {base}=roleFor(role==='enrollment'?481:482);
  const bodySHA256=sha(bodyRaw);
  return {journalPath:join(base,'issuance',bodySHA256),bodySHA256,
    marker:sha(JSON.stringify({approvalDigest,bodySHA256,role}))};
}

// The first operation is historical. It never authorizes a use. Use the
// export/recover pair from isolated-operator/original.mjs, including the
// exact newline on the broker's stdout, not an abbreviated public summary.
export function originals(c,a,d){
  const request=a.doc(d.firstRequest,65536);
  const layout=validateRequest(request,request.notBeforeMs);
  c.exact(d.receipts,roles);
  const out={},identities=new Set(),sealed=new Set();
  for(const {uid,binding} of layout){
    const {base,role}=roleFor(uid);
    const r=d.receipts[role];c.exact(r,fields);
    check(r.approval.path===join(base,'first-approval.json'),'FINAL_FIRST_REFERENCE');
    const input=Object.fromEntries(fields.map(k=>[k,r[k].sha256]));
    const first=a.doc(r.approval,16384);
    const item=matchCold(uid,input,first,a.raw(r.answer,512),a.doc(r.proposal,16384),a.doc(r.status,4096));
    const {directory,...bound}=item.plan;
    check(same(c,bound,binding)&&first.notBeforeMs===request.notBeforeMs&&
      first.expiresAtMs===request.expiresAtMs,'FINAL_FIRST_OPERATION');
    const refs=Object.values(item.proposal.refs);
    for(const ref of [directory,...refs])identities.add(ref.device+'/'+ref.inode);
    for(const ref of refs)sealed.add(ref.sha256);
    out[role]=item;
  }
  check(identities.size===9&&sealed.size===6,'FINAL_CUSTODY_OVERLAP');
  const participants={subject:request.subject};
  for(const role of roles)participants[role]=out[role].proposal.participant;
  distinct(participants);
  return {participants,records:out};
}

async function derive(c,a,d){
  const {uid,base,role}=purpose(c,d,a.now());
  const {participants,records}=originals(c,a,d);
  const selected=records[role];
  const use=a.doc(d.custody,16384);
  c.exact(use,['version','plan','action','approved','notBeforeMs','expiresAtMs','proposalSHA256','emptyDirectoryCTimeNs']);
  check(d.custody.path===join(base,'use-approval.json')&&use.version===1&&
    use.action==='use-sealed-pair'&&use.approved===true&&use.emptyDirectoryCTimeNs===null&&
    same(c,use.plan,selected.plan)&&use.proposalSHA256===d.receipts[role].proposal.sha256,
    'FINAL_ROLE_USE_REQUIRED');
  checkWindow(use,a.now(),day);
  const s=a.doc(d.selection,1048576);
  c.exact(s,['version','sdkDigest','mode','request']);
  check(s.version===1&&s.sdkDigest===c.inputs.stamp.digest&&s.mode==='issuer'&&
    s.request?.action?.role===(role==='root'?'enrollment':'profile')&&
    s.request.policy?.signatureContract?.purpose===final&&valid(s.request.node?.spki)&&
    valid(s.request.policy.spki),'FINAL_SELECTION_SCOPE');
  const ctx={...c,read:a.read,finalChecks:[],assertAdministrativePath:a.administrative};
  const {issuer,review:statement}=await prepareSource(ctx,s.request,'issuer');
  const {plan}=issuer;
  const ids=original(plan.role,plan.bodyRaw,plan.approvalDigest);
  check(plan.journalPath===ids.journalPath&&same(c,issuer.roleKeys,selected.proposal.refs)&&
    plan.binding.owner===selected.plan.owner&&plan.binding.keyVersion===selected.plan.keyVersion&&
    plan.binding.networkId===selected.plan.networkId&&issuer.subjectOwner===participants.subject.owner,
    'FINAL_ORIGINAL_ROLE');
  const v=await registrations(c,Object.fromEntries(Object.entries(s.request.registrations)
    .map(([k,ref])=>[k,a.read(ref,393216)])));
  const {inspectPQAuthorizationView}=await c.load('src/pq-wallet-policy.js');
  for(const [k,p] of Object.entries(participants)){
    const active=inspectPQAuthorizationView(v[k]).activeRecord;
    check(v[k].owner===p.owner&&active.pkA===p.pkA&&active.pkB===p.pkB&&
      (k==='subject'||active.revision===records[k].plan.keyVersion),'FINAL_REGISTERED_ROLES');
  }
  for(const verify of ctx.finalChecks)verify();
  const at=a.now();
  checkWindow(s.request.registrationWindow,at,30000);
  checkWindow(d,at,day);checkWindow(use,at,day);
  const approval=a.doc(s.request.action.approval,393216);
  checkWindow({notBeforeMs:approval.issuedAtMs,expiresAtMs:approval.expiresAtMs},at,day);
  return {role,uid,issuer,ids,messageSHA256:statement.messageSHA256};
}

// Review both shipped payloads against first-operator's original pins.
// The 10427-leaf reader only checks data. The selected release always starts
// from the independently reviewed 10430-leaf sealed joint SDK.
export async function baseline(stage,joint,custody,runtime){
  const original=review(joint,custody,runtime);
  const release=join(joint,'release'),sdk=join(release,packageDir);
  check(original.sdk.count===10430&&original.sdk.digest===baseSDK&&
    inventory(sdk).digest===baseSDK,'FINAL_JOINT_SDK');
  const host=pin(join(custody,'check/expanded/Payload/host.mjs'),pins.host);
  const c=await verifiedWalletReview(stage);
  const raw=pin(join(sdk,source),'9f9538bc058a6031bd479ae981facd6b59d46f7eb0a1051e7766b6ba2bfd2ec6').toString();
  pin(join(sdk,'src/sealed-release.mjs'),'5255edd28b03eca88bf39a616c69e583c621a612a1caca6397755f92541057fb');
  check(raw.includes('export function requireSealedSourceSelection(role,purpose)')&&
    ['admittedSourceIssuance','admittedSourceServices'].every(t=>
      raw.split('const '+t+'=Object.freeze([]);').length===2)&&
    host.includes('source.requireSealedSourceSelection(')&&host.includes('scripts/ynx-auth-source-issue.mjs'),
    'FINAL_UNSELECTED_HOST');
  for(const name of ['src/pq-wallet-policy.js','native/original-auth-identity-source-v2-verifier.mjs',
    'native/original-auth-runtime-image-binding-v1.mjs','scripts/runtime-image-commissioning/protected-inputs.mjs'])
    await c.load(name);
  // Freeze the source of the guard before waiting for a live decision. A
  // null value is only a template slot, never emitted as an authority.
  const guard=approvalFence(c,{sdk},null)['src/sealed-release.mjs'];
  check(raw.includes('export function requireSealedSourceSelection(')&&
    guard.includes('ACTIVATION_WITHDRAWN')&&guard.split('holdFile(null,').length===2,'FINAL_GUARD_TEMPLATE');
  return {host,release,sdk,c,raw,guard};
}

function leavesFor(base,issuer,p){
  const {c,raw}=base;
  const text=one(raw,'const admittedSourceIssuance=Object.freeze([]);',
    'const admittedSourceIssuance=Object.freeze(JSON.parse('+JSON.stringify(c.canonical([issuer]))+'));');
  const fence=one(base.guard,'holdFile(null,','holdFile('+c.canonical(p)+',');
  const updates={[source]:text,'src/sealed-release.mjs':fence};
  return Object.fromEntries(Object.entries(updates).map(([k,v])=>[join(packageDir,k),v]));
}

const paths=[join(packageDir,source),join(packageDir,'src/sealed-release.mjs')];

// Do the two archive checks, SDK imports and full copy BEFORE the live 30s
// decision. Leave exactly two files absent. An interrupted directory has no
// selection, no executable role, and is never resumed or replaced.
function reserve(base,out){
  pinnedParent(dirname(out));
  check(resolve(out)===out&&!fs.existsSync(out),'FINAL_FRESH_OUTPUT');
  const rows=[],originals=Object.create(null);
  function visit(rel){
    const p=join(base.release,rel);
    if(fs.lstatSync(p).isDirectory()){
      for(const child of fs.readdirSync(p).sort())visit(join(rel,child));
    }else{
      const b=file(p);rows.push([rel,b.length,sha(b)]);
      if(paths.includes(rel))originals[rel]=b;
    }
  }
  visit('');
  check(sha(JSON.stringify(rows))===pins.release&&Object.keys(originals).length===2&&
    originals[paths[0]].equals(Buffer.from(base.raw)),'FINAL_ORIGINAL_GRAPH');
  fs.mkdirSync(out,{mode:0o700});
  const dst=join(out,'release');
  fs.cpSync(base.release,dst,{recursive:true,force:false,errorOnExist:true,mode:fs.constants.COPYFILE_FICLONE,
    filter:p=>!paths.includes(p.slice(base.release.length+1))});
  save(join(out,'host.mjs'),base.host);
  const copied=stamp(dst);
  check(copied.files===rows.length-2&&copied.sha256===sha(JSON.stringify(rows.filter(([k])=>!paths.includes(k)))),
    'FINAL_COPY_CHANGED');
  return {out,dst,rows,originals};
}
function finish(pending,leaves){
  const {out,dst,rows}=pending;
  check(Object.keys(leaves).length===2&&paths.every(k=>Object.hasOwn(leaves,k)),'FINAL_LEAVES');
  const expected=rows.map(row=>{
    if(!paths.includes(row[0]))return row;
    const b=Buffer.from(leaves[row[0]]);
    save(join(dst,row[0]),b);
    return [row[0],b.length,sha(b)];
  });
  const actual=stamp(dst);
  check(actual.files===expected.length&&actual.sha256===sha(JSON.stringify(expected))&&
    sha(file(join(out,'host.mjs')))===pins.host,'FINAL_GRAPH_CHANGED');
  return actual;
}
export async function input(stream){
  let text='';
  for await(const chunk of stream){
    check(Buffer.isBuffer(chunk)&&text.length+chunk.length<=65,'FINAL_DIGEST_FRAME');
    text+=chunk.toString('latin1');
  }
  check(text.length===65&&text.endsWith('\n')&&valid(text.slice(0,64)),'FINAL_DIGEST_FRAME');
  return text.slice(0,64);
}
async function compile(base,path,digest,pending){
  const {out}=pending;
  const {c}=base,api=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const a=heldPublic(c,api);
  try{
    check(valid(digest),'FINAL_NO_DECISION');
    a.administrative(path);
    const ref=api.ref(path);
    check(ref.sha256===digest,'FINAL_RELEASE_DIGEST');
    const d=a.doc(ref,65536);
    const result=await derive(c,a,d);
    const {issuer,role,uid,ids,messageSHA256}=result;
    const stillCurrent=async()=>{
      check(same(c,result,await derive(c,a,d)),'FINAL_CHANGED');a.now();
    };
    const leaves=leavesFor(base,issuer,ref);
    await stillCurrent();
    const release=finish(pending,leaves);
    check(release.sha256!==pins.release,'FINAL_NO_SELECTION');
    await stillCurrent();
    const config=c.canonical({version:1,action:'use-sealed-pair',approval:d.custody,role,
      serviceGid:uid,serviceUid:uid,releaseDigest:release.sha256});
    save(join(out,'selection.json'),config);
    check(file(join(out,'selection.json')).equals(Buffer.from(config)),'FINAL_CONFIG');
    await stillCurrent();
    return {version:1,stage:'uninstalled-final-issuer',role,serviceUid:uid,release,hostSHA256:pins.host,
      selectionSHA256:sha(config),decisionSHA256:digest,bodySHA256:ids.bodySHA256,
      marker:ids.marker,messageSHA256,operation:issuer.plan.role,...denied};
  }finally{a.close();}
}

export async function build(stage,joint,custody,runtime,out,path,digest){
  check(typeof out==='string'&&resolve(out)===out&&
    [stage,joint,custody,runtime].every(root=>resolve(root)===root&&out!==root&&!out.startsWith(root+'/')),
    'FINAL_NEW_DIRECTORY');
  check(!fs.existsSync(out),'FINAL_FRESH_OUTPUT');
  const base=await baseline(stage,joint,custody,runtime);
  const pending=reserve(base,out);
  let result;
  if(path===undefined&&digest===undefined){
    const release=finish(pending,pending.originals);
    check(release.sha256===pins.release,'FINAL_EMPTY_RELEASE');
    result={version:1,stage:'unselected',release,hostSHA256:pins.host,...denied};
  }else{
    if(digest===undefined){
      check(typeof path==='string'&&resolve(path)===path&&!process.stdin.isTTY,'FINAL_FILE_INPUT_ONLY');
      process.stderr.write('FINAL_AWAIT_INDEPENDENT_DIGEST_ONLY\n');
      digest=await input(process.stdin);
    }
    result=await compile(base,path,digest,pending);
  }
  save(join(out,'UNINSTALLED.json'),base.c.canonical(result));
  return result;
}
if(import.meta.main)try{
  const [mode,...args]=process.argv.slice(2);
  check((mode==='prestage'&&args.length===5)||(mode==='select'&&args.length===7)||(mode==='arm'&&args.length===6),'FINAL_ARGUMENTS');
  console.log(JSON.stringify(await build(...args)));
}catch(err){
  console.error(JSON.stringify({code:/^[A-Z][A-Z0-9_]+$/.test(err?.code)?err.code:'FINAL_UNAVAILABLE',...denied}));
  process.exitCode=1;
}
