// Standalone, read-only. No selector compilation, issuance, native signing,
// credential access, journal creation, environment or module-path override.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const top='/Library/Application Support/YNX Wallet QA';
export const nodePin='af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd';
export const noGrant=Object.freeze({authorized:false,current:false,maySign:false,admitted:false,
  deviceRegistered:false,transactionAuthorized:false});
export const digest=b=>createHash('sha256').update(b).digest('hex');
const valid=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)&&!/^0+$/.test(x);
export function requireOK(ok,code){if(!ok)throw Object.assign(Error(code),{code});}
const check=requireOK;
export function roleInfo(uid){
  check(uid===481||uid===484,'READER_UID');
  const root=uid===481;
  const path=join(top,root?'ServiceCustody/root':'DeviceCustody/profile');
  return {role:root?'root':'profile',issuer:root?'enrollment':'profile',uid,gid:uid,path,
    journalParent:join(path,'issuance'),node:join(path,'node')};
}
export function destination(pin){
  check(valid(pin),'READER_DIGEST');
  return join(top,'IssuerReaders',pin);
}
const stat=p=>fs.lstatSync(p,{bigint:true});
const same=(a,b)=>['dev','ino','uid','gid','mode','nlink','size','ctimeNs','mtimeNs'].every(k=>a[k]===b[k]);
const metadata=(p,s)=>check(fs.realpathSync.native(p)===p&&same(s,stat(p)),'READER_CHANGED');
function acl(paths){
  for(let i=0;i<paths.length;i+=96){
    const batch=paths.slice(i,i+96);
    const result=execFileSync('/bin/ls',['-ldne',...batch],{encoding:'utf8',timeout:5000,env:{LC_ALL:'C'}}).trimEnd().split('\n');
    check(result.length===batch.length&&result.every(s=>/^[d-][rwx-]{9}[@]?\s/.test(s)),'READER_ACL');
  }
}
function ancestors(p){
  const dirs=[];
  for(let path=p;;path=dirname(path)){
    const s=stat(path);
    check(s.isDirectory()&&s.uid===0n&&!(s.mode&0o022n)&&
      (!path.startsWith(top)||s.gid===0n),'READER_PARENT');
    metadata(path,s);dirs.push(path);
    if(path==='/')break;
  }
  acl(dirs);
}
export function checkedFile(p,installed=false,mode=0o444n){
  const s=stat(p);
  check(s.isFile()&&s.nlink===1n&&s.size<=150000000n&&
    (!installed||(s.uid===0n&&s.gid===0n&&(s.mode&0o7777n)===mode)),'READER_FILE');
  metadata(p,s);
  const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    check(same(s,fs.fstatSync(fd,{bigint:true})),'READER_OPEN');
    const b=fs.readFileSync(fd);
    check(BigInt(b.length)===s.size&&same(s,fs.fstatSync(fd,{bigint:true})),'READER_READ');
    metadata(p,s);return b;
  }finally{fs.closeSync(fd);}
}
// Include directories as well as files, even empty package-resolution paths.
export function inventory(root,installed=false){
  const files=[],paths=[];
  function visit(rel){
    const p=join(root,rel),s=stat(p);
    check(!/[\r\n\x00]/.test(p),'READER_PATH');
    paths.push(p);
    if(s.isDirectory()){
      metadata(p,s);
      if(installed)check(s.uid===0n&&s.gid===0n&&[0o555n,0o755n].includes(s.mode&0o7777n),'READER_DIRECTORY');
      files.push([rel,'d']);
      for(const leaf of fs.readdirSync(p).sort())visit(join(rel,leaf));
      metadata(p,s);
    }else{
      const data=checkedFile(p,installed);
      files.push([rel,data.length,digest(data)]);
    }
  }
  visit('');
  if(installed)acl(paths);
  return {files:files.filter(row=>row.length===3).length,sha256:digest(JSON.stringify(files))};
}
export function journalIdentity(role,s){
  check(s.isDirectory()&&s.uid===BigInt(role.uid)&&s.gid===BigInt(role.gid)&&
    (s.mode&0o7777n)===0o700n&&s.dev>0n&&s.ino>0n,'READER_JOURNAL_PARENT');
  // Never bind mutable ctime or contents. A valid journal acquires entries.
  return digest(JSON.stringify({path:role.journalParent,uid:role.uid,gid:role.gid,mode:448,
    device:String(s.dev),inode:String(s.ino),birthtimeNs:String(s.birthtimeNs)}));
}
function installed(role,pin){
  const folder=destination(pin);
  check(import.meta.url===pathToFileURL(join(folder,'reader.mjs')).href&&
    process.execPath===role.node,'READER_NOT_INSTALLED');
  ancestors(dirname(folder));ancestors(role.path);
  check(digest(checkedFile(role.node,true,0o555n))===nodePin,'READER_NODE');
  const image=inventory(folder,true);
  check(image.files===10440&&image.sha256===pin,'READER_IMAGE');
  const s=stat(role.journalParent);
  metadata(role.journalParent,s);acl([role.journalParent,role.node]);
  const journalParentSHA256=journalIdentity(role,s);
  return {folder,journalParentSHA256};
}
export function runtime(read){
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.versions.node==='26.7.0'&&
    process.versions.openssl==='3.6.4'&&process.getuid()>0&&process.geteuid()===process.getuid()&&
    process.getgid()===process.getegid()&&Object.keys(process.env).every(k=>['HOME','PATH','__CF_USER_TEXT_ENCODING'].includes(k))&&
    (!Object.hasOwn(process.env,'__CF_USER_TEXT_ENCODING')||
     (/^0x[0-9A-Fa-f]+:0x[0-9A-Fa-f]+:0x[0-9A-Fa-f]+$/.test(process.env.__CF_USER_TEXT_ENCODING)&&
      Number(process.env.__CF_USER_TEXT_ENCODING.split(':')[0])===process.getuid()))&&
    process.env.HOME==='/var/empty'&&process.env.PATH==='/usr/bin:/bin'&&
    JSON.stringify(process.execArgv)===JSON.stringify([...(read?[]:['--no-addons']),'--no-global-search-paths','--disable-sigusr1']),
    'READER_PROCESS');
  check(digest(checkedFile(process.execPath))===nodePin,'READER_NODE');
}
async function run([mode,pin,journalPin,decision,decisionPin,marker]){
  runtime(mode==='read');
  const role=roleInfo(process.getuid());
  check(process.getgid()===role.gid&&process.getgroups().every(id=>id===role.gid)&&
    ((mode==='inspect'&&process.argv.length===4)||(mode==='read'&&process.argv.length===8&&
      valid(journalPin)&&valid(decisionPin)&&valid(marker)&&typeof decision==='string'&&resolve(decision)===decision)),
    'READER_CONTEXT');
  const {folder,journalParentSHA256}=installed(role,pin);
  if(mode==='inspect')return {state:'METADATA_ONLY',role:role.role,pin,journalParentSHA256,...noGrant};
  check(journalParentSHA256===journalPin,'READER_JOURNAL_CHANGED');
  const {readIssuer}=await import(pathToFileURL(join(folder,'auth-service/delta/current-device/read-issuer.mjs')));
  const {original,...summary}=await readIssuer(join(folder,'stage'),decision,decisionPin,marker);
  check(installed(role,pin).journalParentSHA256===journalPin,'READER_JOURNAL_CHANGED');
  if(summary.state==='UNKNOWN')return {state:'UNKNOWN',...noGrant};
  check(summary.state==='HISTORICAL_SIGNATURE_VERIFIED'&&summary.marker===marker&&
    summary.role===role.issuer&&summary.signatureVerified===true&&typeof original==='string'&&
    digest(original)===summary.originalSHA256,'READER_ORIGINAL');
  return {state:summary.state,role:role.issuer,marker,originalSHA256:summary.originalSHA256,
    signatureVerified:true,...noGrant};
}
if(import.meta.main)try{
  const data=await run(process.argv.slice(2));
  console.log(JSON.stringify(data));
  if(data.state==='UNKNOWN')process.exitCode=2;
}catch(e){
  const code=/^[A-Z_0-9]+$/.test(e?.code)?e.code:'READER_UNAVAILABLE';
  console.error(JSON.stringify({state:'UNKNOWN',code,...noGrant}));process.exitCode=2;
}
