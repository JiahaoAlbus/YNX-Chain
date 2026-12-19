// Standalone, operator-installed role utility. No imports from a live service,
// no Keychain API, no decryption, no IPC. Emits only the independently pinned
// original public proposal, or a digest-only historical report.
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';

export const sha=b=>createHash('sha256').update(b).digest('hex');
export const valid=(v,n=64)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v)&&!/^0+$/.test(v);
export const check=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
export function canonical(v){
  if(v===null||typeof v==='boolean'||typeof v==='string'||Number.isSafeInteger(v))return JSON.stringify(v);
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
  check(v&&Object.getPrototypeOf(v)===Object.prototype&&!Object.hasOwn(v,'__proto__'),'ROLE_PUBLIC_TYPE');
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
}
export function exact(v,keys){
  check(v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&
    keys.every(k=>Object.hasOwn(v,k)),'ROLE_PUBLIC_FIELDS');
}
export const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
export const device='product-session-device-source-v4',final='product-session-device-registered-finalization-source-v4';
const top='/Library/Application Support/YNX Wallet QA';
export function roleFor(uid){
  check(Number.isInteger(uid)&&uid>=481&&uid<=485,'ROLE_PUBLIC_UID');
  const role=['root','profile','current','profile','current'][uid-481];
  const base=join(top,uid<484?'ServiceCustody':'DeviceCustody',role);
  return {role,uid,base,purpose:uid<484?final:device};
}
const same=(a,b)=>['dev','ino','nlink','mode','size','uid','gid','birthtimeNs','ctimeNs','mtimeNs'].every(k=>a[k]===b[k]);
const stat=p=>fs.lstatSync(p,{bigint:true});
function pinned(){
  const checks=[],handles=[];
  function hold(path,uid,mode,directory=false){
    const s=stat(path);
    check((directory?s.isDirectory():s.isFile()&&s.nlink===1n)&&fs.realpathSync.native(path)===path&&
      s.uid===BigInt(uid)&&s.gid===BigInt(uid)&&(s.mode&0o7777n)===BigInt(mode),'ROLE_PUBLIC_METADATA');
    const acl=execFileSync('/bin/ls',['-ldne',path],{encoding:'utf8',timeout:2500,env:{LC_ALL:'C'}});
    check(acl.endsWith('\n')&&!acl.slice(0,-1).includes('\n')&&!acl.split(' ')[0].includes('+'),'ROLE_PUBLIC_ACL');
    const fixed=()=>check(same(stat(path),s)&&fs.realpathSync.native(path)===path,'ROLE_PUBLIC_CHANGED');
    fixed();checks.push(fixed);
    return s;
  }
  function read(path,uid,mode,max){
    const s=hold(path,uid,mode);
    check(s.size>0n&&s.size<=BigInt(max)&&s.ino<=9007199254740991n,'ROLE_PUBLIC_SIZE');
    const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    handles.push(fd);
    const fixed=()=>check(same(fs.fstatSync(fd,{bigint:true}),s),'ROLE_PUBLIC_CHANGED');
    fixed();checks.push(fixed);
    const bytes=Buffer.alloc(Number(s.size)+1);
    let used=0,n;
    while(used<bytes.length&&(n=fs.readSync(fd,bytes,used,bytes.length-used,used)))used+=n;
    fixed();check(used===Number(s.size),'ROLE_PUBLIC_TRUNCATED');
    const raw=bytes.subarray(0,used);
    return {raw,ref:{path,uid,gid:uid,mode,device:String(s.dev),inode:String(s.ino),bytes:used,sha256:sha(raw)}};
  }
  return {hold,read,check(){for(const action of checks)action();},close(){
    let fault;for(const fd of handles.reverse())try{fs.closeSync(fd);}catch(e){fault??=e;}if(fault)throw fault;
  }};
}
export function parse(raw,pin){
  check(Buffer.isBuffer(raw)&&valid(pin)&&sha(raw)===pin,'ROLE_PUBLIC_PIN');
  const d=JSON.parse(raw);
  check(Buffer.from(canonical(d)).equals(raw),'ROLE_PUBLIC_ORIGINAL');
  return d;
}
const decimal=v=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v)&&BigInt(v)<=18446744073709551615n;
export function matchProposal(uid,plan,original){
  const p=roleFor(uid),dir=join(p.base,'sealed');
  exact(plan,['schema','networkId','purpose','role','owner','keyVersion','operation','directory']);
  exact(plan.directory,['path','uid','gid','mode','device','inode']);
  check(plan.schema==='ynx-wallet-role/v1'&&plan.networkId===network&&plan.purpose===p.purpose&&
    plan.role===p.role&&decimal(plan.keyVersion)&&valid(plan.operation)&&typeof plan.owner==='string'&&
    plan.owner.startsWith('0x')&&valid(plan.owner.slice(2),40),'ROLE_PUBLIC_BINDING');
  const d=plan.directory;
  check(d.path===dir&&d.uid===uid&&d.gid===uid&&d.mode===0o700&&decimal(d.device)&&decimal(d.inode),'ROLE_PUBLIC_DIRECTORY');
  exact(original,['participant','refs','planSHA256']);exact(original.participant,['owner','pkA','pkB']);
  exact(original.refs,['A','B']);
  check(original.planSHA256===sha(canonical(plan))&&original.participant.owner===plan.owner&&
    valid(original.participant.pkA,5184)&&valid(original.participant.pkB,128),'ROLE_PUBLIC_PARTICIPANT');
  for(const key of ['A','B']){
    const r=original.refs[key];
    exact(r,['path','device','inode','uid','gid','mode','bytes','sha256']);
    check(r.path===join(dir,key+'.sealed')&&r.uid===uid&&r.gid===uid&&r.mode==='0600'&&
      decimal(r.inode)&&r.device===d.device&&r.bytes===(key==='A'?82:178)&&valid(r.sha256),'ROLE_PUBLIC_REF');
  }
  check(new Set([d.inode,original.refs.A.inode,original.refs.B.inode]).size===3&&
    original.refs.A.sha256!==original.refs.B.sha256,'ROLE_PUBLIC_ALIAS');
}
function scope(){
  const uid=process.getuid(),p=roleFor(uid);
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.versions.node==='26.7.0'&&
    process.versions.openssl==='3.6.4'&&process.geteuid()===uid&&process.getgid()===uid&&process.getegid()===uid&&
    process.getgroups().every(g=>g===uid)&&!process.stdout.isTTY&&
    process.execArgv.join('|')==='--no-addons|--no-global-search-paths|--disable-sigusr1'&&
    process.execPath===join(p.base,'node')&&process.cwd()===p.base&&
    import.meta.url===pathToFileURL(join(p.base,'original.mjs')).href,'ROLE_PUBLIC_RUNTIME');
  return p;
}
function inspect([mode,reviewPin,reportPin]){
  const {uid,base}=scope();
  check(process.argv.length===5&&['export','recover'].includes(mode)&&valid(reviewPin)&&valid(reportPin)&&
    reportPin!==reviewPin,'ROLE_PUBLIC_INPUT');
  const h=pinned();
  let fault;
  try{
    for(let p=base;;p=dirname(p)){
      const s=stat(p);
      check(s.isDirectory()&&s.uid===0n&&!(s.mode&0o7022n)&&fs.realpathSync.native(p)===p,'ROLE_PUBLIC_PARENT');
      const acl=execFileSync('/bin/ls',['-ldne',p],{encoding:'utf8',timeout:2500,env:{LC_ALL:'C'}});
      check(!acl.trimEnd().includes('\n')&&!acl.split(' ')[0].includes('+'),'ROLE_PUBLIC_PARENT_ACL');
      if(p==='/')break;
    }
    h.hold(process.execPath,0,0o555);h.hold(process.argv[1],0,0o444);
    check(h.hold(join(base,'FIRST-USE'),0,0o400).size===1n,'ROLE_PUBLIC_NO_ATTEMPT');
    const approval=parse(h.read(join(base,'first-approval.json'),0,0o444,16384).raw,reviewPin);
    exact(approval,['version','action','approved','plan','proposalSHA256','emptyDirectoryCTimeNs','notBeforeMs','expiresAtMs']);
    const {plan,notBeforeMs:a,expiresAtMs:b}=approval;
    check(approval.version===1&&approval.action==='seal-first-pair'&&approval.approved===true&&
      approval.proposalSHA256===null&&decimal(approval.emptyDirectoryCTimeNs)&&
      Number.isSafeInteger(a)&&a>0&&Number.isSafeInteger(b)&&b>a&&b-a<=86400000,'ROLE_PUBLIC_DECISION');
    const start=Date.now();
    check(start>=a&&(mode==='recover'||start<b),'ROLE_PUBLIC_EXPIRED');
    const dir=join(base,'sealed'),d=h.hold(dir,uid,0o700,true);
    check(plan.directory.device===String(d.dev)&&plan.directory.inode===String(d.ino),'ROLE_PUBLIC_DIRECTORY_CHANGED');
    const intent=Buffer.from(canonical({operation:plan.operation,planSHA256:sha(canonical(plan))}));
    check(h.read(join(dir,'intent.json'),uid,0o600,512).raw.equals(intent),'ROLE_PUBLIC_INTENT');
    const proposal=h.read(join(dir,'proposal.json'),uid,0o600,16384).raw;
    const original=parse(proposal,reportPin);
    matchProposal(uid,plan,original);
    // No decrypted bytes are requested. A and B file bodies are never emitted.
    for(const key of ['A','B']){
      const r=original.refs[key],sealed=h.read(r.path,uid,0o600,r.bytes);
      sealed.raw.fill(0);
      check(canonical({...sealed.ref,mode:'0600'})===canonical(r),'ROLE_PUBLIC_SEALED_CHANGED');
    }
    h.check();
    const end=Date.now();
    check(end>=start&&(mode==='recover'||end<b),'ROLE_PUBLIC_EXPIRED');
    if(mode==='export')return proposal;
    return canonical({uid,role:plan.role,firstReviewSHA256:reviewPin,operationSHA256:sha(plan.operation),
      proposalSHA256:reportPin,originalMatched:true,inWindow:end<b,issued:false,authorized:false,
      signingVerified:false,retryAllowed:false});
  }catch(e){fault=e;throw e;}finally{try{h.close();}catch(e){if(!fault)throw e;}}
}
if(import.meta.main)try{process.stdout.write(inspect(process.argv.slice(2)));}
catch(e){
  console.error(JSON.stringify({code:/^ROLE_PUBLIC_[A-Z_]+$/.test(e.code)?e.code:'ROLE_PUBLIC_UNAVAILABLE',
    result:'UNKNOWN',retryAllowed:false,authorized:false}));process.exitCode=1;
}
