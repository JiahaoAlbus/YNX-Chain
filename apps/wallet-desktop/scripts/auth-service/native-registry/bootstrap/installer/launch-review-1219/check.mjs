// Standalone readback for the existing Final installation authority. This
// program never loads the installed release, executes a custodian, accesses
// a keychain, reads a sealed file, installs a file or changes an identity.
import fs from 'node:fs';
import {join,dirname,resolve,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const top='/Library/Application Support/YNX Wallet QA/ServiceCustody';
const purpose='product-session-device-registered-finalization-source-v4';
const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const roles=['root','profile','current'];
// Fixed first-operator/plan.mjs pins. Do not import a caller-supplied plan
// or load JS from the app, the candidate release, or an operator's directory.
export const pins=Object.freeze({
  plan:'b9b6dba421fa8d85240d921dd1e857d9a78ba9c6694e628a33591857a52c8ce3',
  sdk:'9d50b939c79c448903c2389a700bf16b13020e9ca851d75a2944ca4297dc30a6',
  node:'af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd',
  host:'99607afdd199b522e62e449ea80a99970e8d40690a05295b1976500ffe62e729',
  exporter:'8c5fae6a21a22d2643de26d17fd804f40619f71af8ced396baf2451861c54909',
  release:'4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892',
  custodyReview:'f865f3781400b1743b5b213f0305b5e671b1e79c8509854d9fd6b75072dd4c71'
});
// Extracted from the original three hosts in the above pinned REVIEW.json.
export const brokers=Object.freeze({
  root:'8f063b983096201269dc346e5e91536b061aa33e615482505d7343405b07ebc0',
  profile:'d62cbcfb035b397e27de06d91c737d5fd6bcc431d2f040edbce7ec9c8e76bae5',
  current:'f04180fc79b3b2ab52495647a2290063eaa310f382a689ad89ea58204e709106'
});
const denied=Object.freeze({authorized:false,admitted:false,started:false,issued:false,
  registered:false,retryAllowed:false,operationResult:'UNKNOWN'});
const check=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const hash=b=>createHash('sha256').update(b).digest('hex');
const valid=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s)&&!/^0+$/.test(s);
function exact(v,fields){
  check(v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===fields.length&&
    fields.every(k=>Object.hasOwn(v,k)),'LAUNCH_FIELDS');
}
function canonical(v){
  if(v===null||typeof v==='string'||typeof v==='boolean'||Number.isSafeInteger(v))return JSON.stringify(v);
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
  check(v&&Object.getPrototypeOf(v)===Object.prototype&&!Object.hasOwn(v,'__proto__'),'LAUNCH_FORMAT');
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
}
function parse(bytes){
  let value;
  try{value=JSON.parse(bytes.toString('utf8'));}catch{check(false,'LAUNCH_FORMAT');}
  check(Buffer.from(canonical(value)).equals(bytes),'LAUNCH_CANONICAL');
  return value;
}
function location(role){
  check(roles.includes(role),'LAUNCH_ROLE');
  return {base:join(top,role),uid:481+roles.indexOf(role)};
}
export function checkLaunch(role,broker,node,host,lines){
  location(role);
  check(broker===brokers[role]&&node===pins.node&&host===pins.host,'LAUNCH_PROGRAM_CHANGED');
  check(lines.equals(Buffer.from([broker,node,host,''].join('\n'))),'LAUNCH_PIN_CHANGED');
}
export function checkMarker(mode,raw){
  if(mode==='N')check(raw===undefined,'LAUNCH_FIRST_ATTEMPT_UNKNOWN');
  else check(mode==='R'&&Buffer.isBuffer(raw)&&raw.equals(Buffer.from('N')),'LAUNCH_MISSING_ATTEMPT');
}
function selection(config,role,mode,release){
  const {uid,base}=location(role);
  exact(config,['version','role','serviceUid','serviceGid','releaseDigest','action','approval']);
  const ref=config.approval;
  exact(ref,['path','device','inode','mode','uid','gid','bytes','sha256']);
  check(config.version===1&&config.role===role&&config.serviceUid===uid&&config.serviceGid===uid&&
    config.action===(mode==='N'?'seal-first-pair':'use-sealed-pair')&&config.releaseDigest===release&&
    ref.path===join(base,mode==='N'?'first-approval.json':'use-approval.json')&&
    decimal(ref.device)&&decimal(ref.inode)&&Number.isSafeInteger(ref.bytes)&&ref.bytes>0&&ref.bytes<=16384&&
    ref.mode===0o444&&ref.uid===0&&ref.gid===0&&valid(ref.sha256),'LAUNCH_SELECTION');
}

// Input is the existing UNINSTALLED.json, byte-for-byte. N requires the
// *second* inspect after all three selectors were installed. R uses the
// selected Final issuer output, never a Device/current or empty release.
export function checkReport(mode,raw,reportPin,independentPin){
  check(['N','R'].includes(mode)&&valid(reportPin)&&valid(independentPin)&&
    raw.length>0&&raw.length<=65536&&hash(raw)===reportPin,'LAUNCH_REPORT_PIN');
  const r=parse(raw);
  if(mode==='N'){
    exact(r,['review','planSHA256','started','independentPasswordAndGroupReviewRequired',
      'rootOnlyBytesVerified','administratorActionRequired','approvedByTool','admitted']);
    check(independentPin===pins.plan&&r.planSHA256===independentPin&&r.started===false&&r.independentPasswordAndGroupReviewRequired===true&&
      r.rootOnlyBytesVerified===false&&r.administratorActionRequired===true&&r.approvedByTool===false&&
      r.admitted===false,'LAUNCH_INSPECTION');
    exact(r.review,roles);
    const approvals=new Set();
    for(const role of roles){
      const item=r.review[role];
      exact(item,['files','selectionExists','selectionSHA256','reviewBytes']);
      check(item.selectionExists===true&&typeof item.reviewBytes==='string'&&
        hash(item.reviewBytes)===item.selectionSHA256,'LAUNCH_POST_INSTALL_REQUIRED');
      const config=parse(Buffer.from(item.reviewBytes));
      selection(config,role,'N',pins.release);
      approvals.add(config.approval.sha256);
      const names=['mac-keychain','node','host.mjs','launch.sha256','export-original.mjs'];
      const files=names.map(name=>{
        const privateFile=name==='mac-keychain'||name==='launch.sha256';
        return {path:join(top,role,name),hashVerified:!privateFile,administratorMustReadHash:privateFile};
      });
      check(canonical(files)===canonical(item.files),'LAUNCH_INSPECTION_FILES');
    }
    check(approvals.size===3,'LAUNCH_APPROVAL_REUSED');
  }else{
    exact(r,['version','stage','role','serviceUid','release','hostSHA256','selectionSHA256','decisionSHA256',
      'bodySHA256','messageSHA256','operation','marker','installed','issued','authorized','admitted','started']);
    exact(r.release,['sha256','files']);
    check(r.version===1&&r.stage==='uninstalled-final-issuer'&&['root','profile'].includes(r.role)&&
      r.serviceUid===location(r.role).uid&&r.operation===(r.role==='root'?'enrollment':'profile')&&
      r.release.files===10433&&valid(r.release.sha256)&&r.release.sha256!==pins.release&&
      r.hostSHA256===pins.host&&r.decisionSHA256===independentPin&&
      [r.marker,r.messageSHA256,r.selectionSHA256,r.bodySHA256].every(valid)&&
      [r.installed,r.issued,r.authorized,r.admitted,r.started].every(x=>x===false),'LAUNCH_FINAL_SELECTION');
  }
  return r;
}

export function matchSelection(mode,role,report,bytes,approvalRef){
  const entry=mode==='N'?report.review[role]:report;
  check(entry&&hash(bytes)===entry.selectionSHA256&&(mode==='N'?Buffer.from(entry.reviewBytes).equals(bytes):
    mode==='R'&&role===report.role),'LAUNCH_SELECTION_CHANGED');
  const config=parse(bytes);
  selection(config,role,mode,mode==='N'?pins.release:report.release.sha256);
  check(canonical(config.approval)===canonical(approvalRef),'LAUNCH_APPROVAL_REPLACED');
  return config;
}

export function decision(raw,role,mode,sealed,at){
  check(mode==='N'||mode==='R','LAUNCH_MODE');
  const value=parse(raw);
  exact(value,['version','plan','action','approved','notBeforeMs','expiresAtMs','proposalSHA256','emptyDirectoryCTimeNs']);
  const p=value.plan,{uid,base}=location(role);
  exact(p,['schema','networkId','purpose','role','owner','keyVersion','operation','directory']);
  check(value.version===1&&value.approved===true&&value.action===(mode==='N'?'seal-first-pair':'use-sealed-pair')&&
    p.schema==='ynx-wallet-role/v1'&&p.networkId===network&&p.purpose===purpose&&p.role===role&&
    valid(p.operation)&&typeof p.owner==='string'&&/^0x[0-9a-f]{40}$/.test(p.owner)&&!/^0x0+$/.test(p.owner)&&
    typeof p.keyVersion==='string'&&/^[1-9][0-9]{0,19}$/.test(p.keyVersion)&&BigInt(p.keyVersion)<=0xffffffffffffffffn,
    'LAUNCH_APPROVAL_SCOPE');
  const directory={device:String(sealed.dev),inode:String(sealed.ino),path:join(base,'sealed'),uid,gid:uid,mode:0o700};
  check(canonical(p.directory)===canonical(directory)&&
    (mode==='N'?value.proposalSHA256===null&&value.emptyDirectoryCTimeNs===String(sealed.ctimeNs):
      valid(value.proposalSHA256)&&value.emptyDirectoryCTimeNs===null),'LAUNCH_APPROVAL_DIRECTORY');
  const {notBeforeMs:start,expiresAtMs:end}=value;
  check(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>0&&start<=at&&at<end&&
    end-start<=86400000,'LAUNCH_APPROVAL_TIME');
  return value;
}

const decimal=v=>typeof v==='string'&&/^[1-9][0-9]{0,15}$/.test(v)&&Number.isSafeInteger(Number(v));
const stat=p=>fs.lstatSync(p,{bigint:true});
const meta=(s)=>[s.dev,s.ino,s.mode,s.nlink,s.uid,s.gid,s.size,s.ctimeNs,s.mtimeNs,s.birthtimeNs].join('/');
const tuple=(s,p)=>({path:p,device:String(s.dev),inode:String(s.ino),mode:Number(s.mode&0o7777n),
  uid:Number(s.uid),gid:Number(s.gid),bytes:Number(s.size)});
const equal=(x,y)=>canonical(x)===canonical(y);
function publicRef(r,limit){
  exact(r,['path','device','inode','mode','uid','gid','bytes','sha256']);
  check(typeof r.path==='string'&&resolve(r.path)===r.path&&
    !r.path.split('/').some(v=>['sealed','Keychains'].includes(v))&&decimal(r.device)&&decimal(r.inode)&&
    r.uid===0&&r.gid===0&&r.mode===0o444&&Number.isSafeInteger(r.bytes)&&r.bytes>0&&r.bytes<=limit&&
    valid(r.sha256),'LAUNCH_PUBLIC_REF');
}
export function checkMetadata(s,uid,modes,directory){
  check((directory?s.isDirectory():s.isFile()&&s.nlink===1n)&&s.uid===BigInt(uid)&&s.gid===BigInt(uid)&&
    modes.includes(Number(s.mode&0o7777n))&&decimal(String(s.dev))&&decimal(String(s.ino)),'LAUNCH_METADATA');
}
function acl(paths){
  for(let i=0;i<paths.length;i+=100){
    const batch=paths.slice(i,i+100);
    const p=spawnSync('/bin/ls',['-ldne',...batch],{encoding:'utf8',timeout:10000,
      env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',LC_ALL:'C'}});
    const rows=p.stdout?.trimEnd().split('\n')??[];
    check(p.status===0&&!p.error&&!p.stderr&&rows.length===batch.length&&
      rows.every(line=>/^[d-]/.test(line)&&!line.split(' ')[0].includes('+')),'LAUNCH_ACL');
  }
}

// An open descriptor alone is insufficient if the original name is
// unlinked or reused. Keep comparing both identities through final review.
export function checkOriginal(path,fd,initial){
  const before=meta(initial);
  check(before===meta(fs.fstatSync(fd,{bigint:true}))&&before===meta(stat(path))&&
    fs.realpathSync.native(path)===path,'LAUNCH_CHANGED');
}

// Hold critical public originals by file descriptor. Release leaves are
// streamed and re-statted after the ACL pass without retaining 31k handles.
function snapshot(){
  const seen=new Map(),fds=new Map(),absent=new Set(),parents=new Set();
  const same=(path,s)=>check(meta(s)===seen.get(path),'LAUNCH_CHANGED');
  function observe(path){
    check(path===resolve(path)&&!/[\x00-\x1f\x7f]/.test(path)&&!absent.has(path)&&
      fs.realpathSync.native(path)===path,'LAUNCH_PATH');
    const s=stat(path);
    if(seen.has(path))same(path,s);
    else seen.set(path,meta(s));
    return s;
  }
  function protect(p){
    for(let d=dirname(p);!parents.has(d);d=dirname(d)){
      const s=observe(d);
      check(s.isDirectory()&&s.uid===0n&&!(s.mode&0o7022n),'LAUNCH_PARENT');
      parents.add(d);
      if(d==='/')break;
    }
  }
  function entry(path,uid,modes,dir=false){
    const s=observe(path);
    checkMetadata(s,uid,modes,dir);
    return s;
  }
  function missing(p){
    // Only ENOENT proves absence at this instant. No conclusion about any
    // earlier attempt can be drawn from a missing or unreadable file.
    try{stat(p);}catch(e){if(e.code==='ENOENT'){absent.add(p);return;}throw e;}
    check(false,p.endsWith('/FIRST-USE')?'LAUNCH_FIRST_ATTEMPT_UNKNOWN':'LAUNCH_ISSUANCE_UNKNOWN');
  }
  function read(p,modes,max,keep=true,collect=true){
    const s=entry(p,0,modes);
    check(s.size>=0n&&s.size<=BigInt(max)&&(!keep||s.size>0n),'LAUNCH_SIZE');
    const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    let held=false,failure;
    try{
      checkOriginal(p,fd,s);
      const size=Number(s.size),digest=createHash('sha256');
      const buf=Buffer.alloc(collect?size+1:Math.min(65536,size+1));
      let used=0;
      while(used<=size){
        const start=collect?used:0;
        const n=fs.readSync(fd,buf,start,Math.min(buf.length-start,size+1-used),used);
        if(!n)break;
        digest.update(buf.subarray(start,start+n));
        used+=n;
      }
      check(used===size,'LAUNCH_CHANGED');
      checkOriginal(p,fd,s);
      if(keep){fds.set(fd,{p,s});held=true;}
      return {bytes:collect?buf.subarray(0,size):undefined,ref:{...tuple(s,p),sha256:digest.digest('hex')}};
    }catch(e){failure=e;throw e;}
    finally{if(!held)try{fs.closeSync(fd);}catch(e){if(!failure)throw e;}}
  }
  function original(ref,max){
    publicRef(ref,max);
    protect(ref.path);
    const f=read(ref.path,[0o444],max);
    check(equal(f.ref,ref),'LAUNCH_ORIGINAL_CHANGED');
    return f.bytes;
  }
  function finish(){
    acl([...seen.keys()]);
    for(const [path] of seen)same(path,stat(path));
    for(const [fd,{p,s}] of fds)checkOriginal(p,fd,s);
    for(const path of absent)missing(path);
  }
  function close(){
    let failure;
    for(const fd of fds.keys())try{fs.closeSync(fd);}catch(e){failure??=e;}
    if(failure)throw failure;
  }
  return {protect,entry,missing,read,original,finish,close};
}

const source='packages/wallet-auth/src/original-auth-identity-source-current.js';
const guard='packages/wallet-auth/src/sealed-release.mjs';
const lines=(text,prefix,suffix)=>{
  const found=text.split('\n').filter(s=>s.startsWith(prefix));
  check(found.length===1&&found[0].endsWith(suffix),'LAUNCH_RELEASE_TEMPLATE');
  return [found[0],found[0].slice(prefix.length,-suffix.length)];
};
function once(text,from,to){
  const parts=text.split(from);
  check(parts.length===2,'LAUNCH_RELEASE_TEMPLATE');
  return parts.join(to);
}

// Invert precisely the two public edits made by final.mjs. Never import,
// evaluate or pass any expression found in the selected release to a VM.
export function recoverTemplate(file,b){
  const text=b.toString('utf8');
  check(Buffer.from(text).equals(b),'LAUNCH_RELEASE_ENCODING');
  let raw,selected;
  if(file===source){
    const [row,literal]=lines(text,'const admittedSourceIssuance=Object.freeze(JSON.parse(','));');
    const message=parse(Buffer.from(literal));
    check(typeof message==='string','LAUNCH_ISSUER_LITERAL');
    const values=parse(Buffer.from(message));
    check(Array.isArray(values)&&values.length===1,'LAUNCH_ISSUER_COUNT');
    selected=values[0];
    raw=once(text,row,'const admittedSourceIssuance=Object.freeze([]);');
    check(hash(raw)==='9f9538bc058a6031bd479ae981facd6b59d46f7eb0a1051e7766b6ba2bfd2ec6','LAUNCH_ISSUER_SOURCE');
  }else{
    check(file===guard,'LAUNCH_RELEASE_PATH');
    const [row,literal]=lines(text,'    const activation=holdFile(',',{publicOriginal:true,max:65536});');
    selected=parse(Buffer.from(literal));publicRef(selected,65536);
    raw=once(text,row+'\n    let floor=d.notBeforeMs;\n    const launchDecision=JSON.parse(activation.bytes);\n    const start=Date.now(),mono=performance.now();',
      '    let floor=d.notBeforeMs;');
    raw=once(raw,'    try{current();}catch(error){activation.close();throw error;}\n    return {plan,',
      '    current();\n    return {plan,');
    raw=once(raw,`      held.current();activation.current();
      const when=Date.now(),duration=performance.now()-mono;
      ok(when>=start&&duration>=0&&when>=launchDecision.notBeforeMs&&
        Math.max(when,start+duration)<launchDecision.expiresAtMs,'ACTIVATION_WITHDRAWN');`,'      held.current();');
    raw=once(raw,'close:()=>{try{activation.close();}finally{held.close();}},proposalSHA256:',
      'close:()=>held.close(),proposalSHA256:');
    check(hash(raw)==='5255edd28b03eca88bf39a616c69e583c621a612a1caca6397755f92541057fb','LAUNCH_GUARD_SOURCE');
  }
  return {size:Buffer.byteLength(raw),digest:hash(raw),selected};
}

function releaseTree(h,base,config,mode){
  const root=join(base,'release'),actual=[],restored=[],selected=new Map();
  let dirs=0;
  function visit(rel){
    const path=join(root,rel);
    if(stat(path).isDirectory()){
      check(++dirs<=20000,'LAUNCH_GRAPH_LIMIT');
      h.entry(path,0,[0o755,0o555],true);
      for(const child of fs.readdirSync(path).sort())visit(join(rel,child));
      return;
    }
    check(actual.length<10433,'LAUNCH_GRAPH_LIMIT');
    const edited=mode==='R'&&(rel===source||rel===guard);
    const f=h.read(path,[0o444,0o555],edited?2097152:134217728,false,edited);
    const row=[rel,f.ref.bytes,f.ref.sha256];
    actual.push(row);
    if(edited){
      const prev=recoverTemplate(rel,f.bytes);
      selected.set(rel,prev.selected);
      restored.push([rel,prev.size,prev.digest]);
    }else restored.push(row);
  }
  visit('');
  check(actual.length===10433&&hash(JSON.stringify(actual))===config.releaseDigest&&
    hash(JSON.stringify(restored))===pins.release&&selected.size===(mode==='R'?2:0),'LAUNCH_RELEASE_GRAPH');
  return {issuer:selected.get(source),activation:selected.get(guard)};
}

export function checkSealedFiles(mode,names){
  const wanted=mode==='N'?[]:['A.sealed','B.sealed','intent.json','proposal.json'];
  check((mode==='N'||mode==='R')&&equal([...names].sort(),wanted),'LAUNCH_SEALED_CONTENTS');
}
export function checkFirstGroup(items){
  check(items.length===3&&items.every((v,i)=>v.plan.role===roles[i]&&v.action==='seal-first-pair'&&
    v.notBeforeMs===items[0].notBeforeMs&&v.expiresAtMs===items[0].expiresAtMs)&&
    ['owner','operation'].every(k=>new Set(items.map(v=>v.plan[k])).size===3)&&
    new Set(items.map(({plan:{directory:d}})=>d.device+':'+d.inode)).size===3,'LAUNCH_FIRST_GROUP');
}
function atWindow(start,end,at,max=86400000){
  check(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&start<=at&&at<end&&
    end-start<=max,'LAUNCH_EXPIRED');
}
export function checkOperation(r,issuer,decisionRef){
  const {base}=location(r.role);
  exact(issuer,['plan','roleKeys','subjectOwner','node','approval']);
  const p=issuer.plan;
  exact(p,['role','rootRaw','enrollmentRaw','bodyRaw','policy','binding','approvalDigest','journalPath']);
  check(decisionRef.sha256===r.decisionSHA256&&p.role===r.operation&&
    p.role===(r.role==='root'?'enrollment':'profile')&&typeof p.bodyRaw==='string'&&hash(p.bodyRaw)===r.bodySHA256&&
    valid(p.approvalDigest)&&p.approvalDigest===issuer.approval.sha256&&
    p.journalPath===join(base,'issuance',r.bodySHA256)&&
    hash(canonical({approvalDigest:p.approvalDigest,bodySHA256:r.bodySHA256,role:p.role}))===r.marker,
    'LAUNCH_ISSUANCE_BINDING');
  check(p.policy?.productId==='wallet'&&p.policy.applicationId==='com.ynxweb4.wallet.macos'&&
    p.policy.signatureContract?.purpose===purpose&&p.binding?.networkId===network&&
    p.policy.endpoint==='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current'&&
    issuer.node?.nativeChainId==='6423'&&valid(issuer.node.spki)&&valid(p.policy.spki),'LAUNCH_CLIENT_SCOPE');
}

function checkCold(h,r,custody,config,{activation,issuer}){
  checkOperation(r,issuer,activation);
  const {base,uid}=location(r.role),p=issuer.plan;
  const doc=(ref,n)=>parse(h.original(ref,n));
  const d=doc(activation,65536);
  exact(d,['version','purpose','role','decision','sdkDigest','serviceDigest','firstRequest',
    'receipts','selection','custody','notBeforeMs','expiresAtMs']);
  check(d.version==='YNX-WALLET-FINAL-ISSUER-RELEASE/v1'&&d.purpose===purpose&&d.role===r.role&&
    d.decision==='approved'&&d.sdkDigest===pins.sdk&&d.serviceDigest===pins.release&&
    equal(d.custody,config.approval),'LAUNCH_ACTIVATION');
  exact(d.receipts,roles);
  // The original compiler verified the four participants and exact
  // response digests. Re-open the same protected PUBLIC artifacts. An
  // expired historical first decision is not a current-use decision.
  const first=doc(d.firstRequest,65536);
  check(first.networkId===network&&first.purpose===purpose,'LAUNCH_ORIGINAL_SCOPE');
  for(const k of roles){
    const records=d.receipts[k];
    exact(records,['approval','answer','proposal','status']);
    check(records.approval.path===join(top,k,'first-approval.json'),'LAUNCH_ORIGINAL_PATH');
    const prior=doc(records.approval,16384);
    check(prior.plan?.role===k&&prior.action==='seal-first-pair'&&prior.approved===true&&
      (k!==r.role||equal(prior.plan,custody.plan)),'LAUNCH_FIRST_RECORD');
    h.original(records.answer,512);
    h.original(records.status,4096);
    if(k!==r.role)h.original(records.proposal,16384);
  }
  const receipt=d.receipts[r.role];
  const proposal=doc(receipt.proposal,16384);
  check(receipt.proposal.sha256===custody.proposalSHA256&&proposal.planSHA256===hash(canonical(custody.plan))&&
    proposal.participant?.owner===custody.plan.owner&&p.binding.owner===custody.plan.owner&&
    p.binding.keyVersion===custody.plan.keyVersion&&equal(proposal.refs,issuer.roleKeys),'LAUNCH_PROPOSAL');
  exact(proposal.refs,['A','B']);
  // Metadata only. The custodian, not this tool, independently checks
  // ciphertext contents and the original pair when binding its own role.
  const sealed=join(base,'sealed');
  for(const [name,max] of [['intent.json',512],['proposal.json',receipt.proposal.bytes]]){
    const s=h.entry(join(sealed,name),uid,[0o600]);
    check(s.size>0n&&s.size<=BigInt(max)&&(name!=='proposal.json'||s.size===BigInt(max)),'LAUNCH_SEALED_SIZE');
  }
  for(const key of ['A','B']){
    const ref=proposal.refs[key],path=join(sealed,key+'.sealed');
    const metadata=tuple(h.entry(path,uid,[0o600]),path);
    check(metadata.bytes===(key==='A'?82:178)&&valid(ref.sha256)&&
      equal(ref,{...metadata,mode:'0600',sha256:ref.sha256}),'LAUNCH_SEALED_METADATA');
  }
  const s=doc(d.selection,1048576),q=s.request,a=q?.action;
  exact(s,['version','sdkDigest','mode','request']);
  exact(a,['role','enrollment','body','approval','roleKeys','journalPath']);
  check(s.version===1&&s.sdkDigest===pins.sdk&&s.mode==='issuer'&&a.role===p.role&&
    a.journalPath===p.journalPath&&equal(a.roleKeys,issuer.roleKeys)&&equal(q.policy,p.policy)&&
    equal(q.node,issuer.node)&&equal(a.approval,{uid:0,...issuer.approval})&&
    h.original(a.body,65536).equals(Buffer.from(p.bodyRaw))&&
    h.original(q.root,16384).equals(Buffer.from(p.rootRaw))&&
    (p.role==='enrollment'?a.enrollment===null&&p.enrollmentRaw===null:
      h.original(a.enrollment,393216).equals(Buffer.from(p.enrollmentRaw))),'LAUNCH_ISSUANCE_SELECTION');
  exact(q.registrations,[...roles,'subject']);
  for(const record of Object.values(q.registrations))h.original(record,393216);
  const approval=doc(a.approval,393216);
  check(equal(approval,{version:'YNX-ORIGINAL-SOURCE-ISSUANCE-APPROVAL/v1',role:p.role,
    purpose:p.role==='enrollment'?'AUTH-SOURCE-ENROLLMENT':'AUTH-SOURCE-PROFILE',networkId:network,
    owner:p.binding.owner,keyVersion:p.binding.keyVersion,bodySHA256:r.bodySHA256,messageSHA256:r.messageSHA256,
    decision:'approved',issuedAtMs:approval.issuedAtMs,expiresAtMs:approval.expiresAtMs}),'LAUNCH_ISSUANCE_APPROVAL');
  h.entry(join(base,'issuance'),uid,[0o700],true);
  h.missing(p.journalPath);
  const body=parse(Buffer.from(p.bodyRaw));
  return at=>{
    atWindow(d.notBeforeMs,d.expiresAtMs,at);
    atWindow(q.registrationWindow.notBeforeMs,q.registrationWindow.expiresAtMs,at,30000);
    for(const w of [approval,body])atWindow(w.issuedAtMs,w.expiresAtMs,at);
  };
}

function checkInstalled(h,mode,report,role,now){
  const {uid,base}=location(role);
  h.entry(base,0,[0o755],true);
  const read=(name,mode,size,collect=true)=>h.read(join(base,name),[mode],size,true,collect);
  const marker=join(base,'FIRST-USE');
  if(mode==='N')h.missing(marker);
  else checkMarker(mode,read('FIRST-USE',0o400,1).bytes);
  const sealed=join(base,'sealed'),directory=h.entry(sealed,uid,[0o700],true);
  checkSealedFiles(mode,fs.readdirSync(sealed));
  const configFile=read('selection.json',0o444,16384);
  const approval=read(mode==='N'?'first-approval.json':'use-approval.json',0o444,16384);
  const config=matchSelection(mode,role,report,configFile.bytes,approval.ref);
  const original=at=>decision(approval.bytes,role,mode,directory,at);
  const custody=original(now());
  checkLaunch(role,read('mac-keychain',0o500,1048576,false).ref.sha256,
    read('node',0o555,256*1024*1024,false).ref.sha256,read('host.mjs',0o444,65536,false).ref.sha256,
    read('launch.sha256',0o400,195).bytes);
  check(read('export-original.mjs',0o444,1048576,false).ref.sha256===pins.exporter,'LAUNCH_EXPORTER_CHANGED');
  const leaves=releaseTree(h,base,config,mode);
  const current=mode==='R'?checkCold(h,report,custody,config,leaves):null;
  if(current)current(now());
  return {custody,final:at=>{original(at);if(current)current(at);}};
}

function environment(){
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()===0&&process.geteuid()===0&&
    process.getgid()===0&&process.getegid()===0,'LAUNCH_ADMIN_REQUIRED');
  check(process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&
    process.execArgv.join('|')==='--no-addons|--no-global-search-paths|--disable-sigusr1'&&
    process.env.PATH==='/usr/bin:/bin'&&process.env.HOME==='/var/empty'&&
    Object.keys(process.env).every(k=>k==='PATH'||k==='HOME'),'LAUNCH_RUNTIME');
}

function run([mode,path,pin,independent]){
  check(process.argv.length===6&&['N','R'].includes(mode)&&valid(pin)&&valid(independent)&&
    path===resolve(path)&&basename(path)==='UNINSTALLED.json','LAUNCH_USAGE');
  environment();
  const h=snapshot(),start=Date.now(),mono=performance.now();
  let wall=start;
  function now(){
    const t=Date.now(),delta=performance.now()-mono;
    check(t>=wall&&delta>=0,'LAUNCH_CLOCK');wall=t;
    return Math.max(t,start+Math.ceil(delta));
  }
  let failure;
  try{
    for(const p of [process.execPath,import.meta.filename,path,top])h.protect(p);
    check(h.read(process.execPath,[0o500,0o555],256*1024*1024,true,false).ref.sha256===pins.node,
      'LAUNCH_REVIEW_RUNTIME');
    h.entry(import.meta.filename,0,[0o400,0o444]);
    h.entry(top,0,[0o755,0o555],true);
    const r=checkReport(mode,h.read(path,[0o400,0o444],65536).bytes,pin,independent);
    const selected=mode==='N'?roles:[r.role];
    const reviews=selected.map(role=>checkInstalled(h,mode,r,role,now));
    if(mode==='N')checkFirstGroup(reviews.map(row=>row.custody));
    h.finish();
    for(const row of reviews)row.final(now());
    return {code:'LAUNCH_FILES_MATCH',mode,roles:selected,rootOnlyBytesVerified:true,
      identityAndPolicyReviewRequired:true,sealedContentsVerified:false,liveRegistrationVerified:false,...denied};
  }catch(e){failure=e;throw e;}
  finally{try{h.close();}catch(e){if(!failure)throw e;}}
}

if(import.meta.main){
  try{console.log(JSON.stringify(run(process.argv.slice(2))));}
  catch(e){
    const known=typeof e?.code==='string'&&/^LAUNCH_[A-Z_]+$/.test(e.code);
    console.error(JSON.stringify({code:known?e.code:'LAUNCH_UNVERIFIED',...denied}));
    process.exitCode=1;
  }
}
