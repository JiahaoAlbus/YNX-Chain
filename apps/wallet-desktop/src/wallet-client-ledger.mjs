// Append-only public registration records. Nothing stored here authorizes a key.
// Callers use only the original identity, never a renderer-supplied path or ID.
import {constants as F,lstatSync,realpathSync,openSync,closeSync,fsyncSync,fstatSync,
  writeFileSync,readSync,mkdirSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
const cap=65536;
const fail=()=>{throw Object.assign(Error('Wallet request record unavailable'),{code:'WALLET_CLIENT_RECORD_UNAVAILABLE'});};
function privateDir(root){
  const d=lstatSync(root);
  if(!d.isDirectory()||d.uid!==process.getuid()||(d.mode&0o077)||realpathSync.native(root)!==root)fail();
}
function syncDir(path) {
  const fd=openSync(path,F.O_RDONLY|F.O_DIRECTORY|F.O_NOFOLLOW);
  try{fsyncSync(fd);}finally{closeSync(fd);}
}
function ensure(root) {
  if(resolve(root)!==root||dirname(root)===root||process.getuid()===0)fail();
  const parent=dirname(root),d=lstatSync(parent);
  if(!d.isDirectory()||d.uid!==process.getuid()||(d.mode&0o022)||realpathSync.native(parent)!==parent)fail();
  try{mkdirSync(root,{mode:0o700});syncDir(parent);}catch(e){if(e?.code!=='EEXIST')throw e;}
  privateDir(root);
}
function location(root,kind,key) {
  if(!/^[a-z-]{1,32}$/.test(kind)||!/^[0-9a-f]{64}$/.test(key))fail();
  return join(root,kind+'-'+key+'.json');
}
function boundedFile(file){
  let fd;
  try{fd=openSync(file,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);}
  catch(e){if(e?.code==='ENOENT')return null;throw e;}
  try{
    const st=fstatSync(fd);
    if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o777)!==0o600||
      st.size<1||st.size>cap)fail();
    const data=Buffer.alloc(st.size+1);
    let used=0,n;
    while(used<data.length&&(n=readSync(fd,data,used,data.length-used,used)))used+=n;
    const after=lstatSync(file);
    if(used!==st.size||['dev','ino','size','ctimeMs','nlink','uid','mode'].some(k=>after[k]!==st[k]))fail();
    const raw=data.subarray(0,used),value=raw.toString('utf8');
    if(!Buffer.from(value).equals(raw))fail();
    return value;
  }finally{closeSync(fd);}
}
export function readWalletJournalRecord(root,kind,key){
  privateDir(root);
  return boundedFile(location(root,kind,key));
}
export function originalJournal(root){
  ensure(root);
  function read(kind,key) {
    privateDir(root);
    return boundedFile(location(root,kind,key));
  }
  function claim(kind,key,original) {
    privateDir(root);
    if(typeof original!=='string'||!original.length||!original.isWellFormed()||Buffer.byteLength(original)>cap)fail();
    const file=location(root,kind,key);
    let fd;
    try{fd=openSync(file,F.O_CREAT|F.O_EXCL|F.O_WRONLY|F.O_NOFOLLOW,0o600);}
    catch(e){if(e.code==='EEXIST'&&read(kind,key)===original)return false;throw e;}
    // Preserve the entry on every error. A short/unknown write cannot be
    // interpreted as a fresh operation by the next process.
    try{writeFileSync(fd,original);fsyncSync(fd);}finally{closeSync(fd);}
    syncDir(root);
    if(read(kind,key)!==original)fail();
    return true;
  }
  return Object.freeze({read,claim});
}
export function localIntakeEndpoint(profilePath){
  if(!process.getuid()||resolve(profilePath)!==profilePath||realpathSync.native(profilePath)!==profilePath)fail();
  const label=createHash('sha256').update(profilePath).digest('hex').slice(0,32);
  // The directory is private even though the socket path is discoverable.
  return join('/private/tmp','ynx-wallet-'+process.getuid()+'-'+label,'receive.sock');
}
export const protectedIntakeEndpoint='/Library/Application Support/YNX Wallet QA/Client Intake/receive.sock';
export function intakePeer(path,isolated) {
  const dir=dirname(path);
  if(isolated)privateDir(dir);
  else{
    if(path!==protectedIntakeEndpoint)fail();
    for(let d=dir;;d=dirname(d)){
      const st=lstatSync(d);
      if(!st.isDirectory()||st.uid!==0||(st.mode&0o022))fail();
      if(d==='/')break;
    }
  }
  const peer=lstatSync(path);
  if(!peer.isSocket()||peer.nlink!==1||(peer.mode&0o007)||
    (isolated?peer.uid!==process.getuid()||!!(peer.mode&0o070):peer.uid===0||peer.uid===process.getuid()||
      !process.getgroups().includes(peer.gid)))fail();
  return [peer.dev,peer.ino,peer.uid,peer.gid,peer.mode,peer.ctimeMs].join('/');
}
