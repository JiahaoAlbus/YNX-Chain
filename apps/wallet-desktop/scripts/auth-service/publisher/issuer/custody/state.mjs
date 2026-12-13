import {lstatSync,openSync,writeFileSync,closeSync,fsyncSync,constants,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
const sha=b=>createHash('sha256').update(b).digest('hex');
const check=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function raw(dir,leaf){
  const path=join(dir,leaf),st=lstatSync(path,{throwIfNoEntry:false});
  if(!st)return null;
  check(st.isFile()&&st.uid===process.getuid()&&st.nlink===1&&(st.mode&0o7777)===0o600&&st.size<=8192,
    'CUSTODY_PRIVATE_RECORD');
  return readFileSync(path);
}
function save(dir,leaf,data){
  const f=openSync(join(dir,leaf),constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600);
  try{writeFileSync(f,data);fsyncSync(f);}finally{closeSync(f);}
  const d=openSync(dir,constants.O_DIRECTORY|constants.O_RDONLY|constants.O_NOFOLLOW);
  try{fsyncSync(d);}finally{closeSync(d);}
}
export function checkPolicy(spec,id,now){
  const fields=['version','purpose','action','state','rootId','rootKeyId','startsAt','expiresAt',
    'firstDigest','rootDigest','adminDigest','deviceDigest','planDigest'];
  const token=v=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
  const hash=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)&&!/^0+$/.test(v);
  check(Object.keys(spec).sort().join(',')===fields.sort().join(',')&&spec.version===1&&
    spec.purpose==='ynx-isolated-publisher-custody/v1'&&token(spec.rootId)&&token(spec.rootKeyId)&&
    ['create','recover-public','serve','resume'].includes(spec.action)&&
    spec.state.device===id.device&&spec.state.inode===id.inode,'CUSTODY_POLICY');
  check(Number.isSafeInteger(spec.startsAt)&&Number.isSafeInteger(spec.expiresAt)&&
    spec.startsAt<=now&&now<spec.expiresAt&&spec.expiresAt-spec.startsAt<=86400000,'CUSTODY_WINDOW');
  check(spec.action==='create'?spec.firstDigest===null:hash(spec.firstDigest),'CUSTODY_FIRST_PIN');
  const live=['serve','resume'].includes(spec.action);
  check(['rootDigest','adminDigest','deviceDigest','planDigest'].every(k=>live?hash(spec[k]):spec[k]===null),
    'CUSTODY_ORIGINAL_PINS');
}
export function directoryIdentity(dir){
  const s=lstatSync(dir,{bigint:true});
  check(s.isDirectory()&&s.uid===BigInt(process.getuid())&&(s.mode&0o7777n)===0o700n,'CUSTODY_STATE');
  return {device:String(s.dev),inode:String(s.ino)};
}
export function notWithdrawn(dir){
  check(!lstatSync(join(dir,'WITHDRAWN'),{throwIfNoEntry:false}),'CUSTODY_WITHDRAWN');
}
export function select(dir,spec,approval){
  notWithdrawn(dir);
  const initial=raw(dir,'first.json'),candidate=raw(dir,'candidate.json');
  if(spec.action==='create'){
    check(initial===null&&candidate===null,'CUSTODY_ALREADY_STARTED');
    // A second, independent one-use witness outside the journal directory.
    save(dirname(dir),'spent.sha256',sha(approval));
    save(dir,'first.json',approval);
    check(raw(dir,'first.json').equals(approval),'CUSTODY_UNKNOWN');
    return 'N';
  }
  check(initial&&sha(initial)===spec.firstDigest&&raw(dirname(dir),'spent.sha256')?.toString()===spec.firstDigest,'CUSTODY_ORIGINAL_MISSING');
  const old=JSON.parse(initial);
  check(old.action==='create'&&old.rootId===spec.rootId&&old.rootKeyId===spec.rootKeyId&&
    old.state.device===spec.state.device&&old.state.inode===spec.state.inode,'CUSTODY_ORIGINAL_CHANGED');
  if(spec.action!=='recover-public')check(candidate&&sha(candidate)===spec.rootDigest,'CUSTODY_ROOT_MISSING');
  return 'R';
}
export function retainPublic(dir,bytes){
  notWithdrawn(dir);
  const old=raw(dir,'candidate.json');
  if(!old)save(dir,'candidate.json',bytes);
  check(raw(dir,'candidate.json').equals(bytes),'CUSTODY_ROOT_CHANGED');
  return sha(bytes);
}
