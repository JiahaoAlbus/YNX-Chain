// One pre-provisioned, immutable session directory per review. Only the
// designated station writes its side. No trusted decision comes from the FS.
import {openSync,closeSync,constants as F,fstatSync,lstatSync,fsyncSync,readFileSync,
  writeFileSync,fchmodSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {canonicalJSON as encode,exactFields as exact} from '../../../packages/wallet-auth/src/canonical.js';
import {digestOf,scheduledReview} from './publisher-window.mjs';
const root='/Library/Application Support/YNX Wallet QA/Exchange';
const uid=()=>process.getuid();
const required=ok=>{if(!ok)throw Error('PUBLISHER_EXCHANGE_INVALID');};
const stamp=s=>[s.dev,s.ino,s.nlink,s.uid,s.gid,s.mode,s.ctimeMs,s.mtimeMs,s.size].join('/');
export function openExchange(plan,selection,side){
  exact(selection,['version','reviewDigest','operatorDigest','publisher','issuer','group','keyId','roleExpiresAt']);
  const {reviewDigest,publisher,issuer,group,roleExpiresAt,keyId}=selection;
  required(process.platform==='darwin'&&selection.version===1&&['publisher','issuer'].includes(side)&&
    [issuer,publisher,group].every(n=>Number.isSafeInteger(n)&&n>0)&&issuer!==publisher&&
    uid()===selection[side]&&process.getgroups().includes(group)&&digestOf(plan)===selection.operatorDigest&&
    digestOf(scheduledReview(plan))===reviewDigest&&typeof keyId==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(keyId)&&
    Number.isSafeInteger(roleExpiresAt)&&roleExpiresAt>plan.expiresAt&&roleExpiresAt-plan.issuedAt<=86400000);
  const directory=join(root,reviewDigest);
  const names={pending:publisher,recorded:publisher,receipt:issuer,role:issuer};
  const dirFor=who=>join(directory,who===publisher?'publisher':'issuer');
  for(let dir=directory;;dir=dirname(dir)){
    const st=lstatSync(dir);
    required(st.uid===0&&st.isDirectory()&&!(st.mode&0o022));
    if(dir==='/')break;
  }
  const folders=[publisher,issuer].map(id=>{
    const st=lstatSync(dirFor(id));
    required(st.isDirectory()&&st.uid===id&&st.gid===group&&(st.mode&0o7777)===0o750);
    return [id,st.dev,st.ino];
  });
  const current=()=>{
    for(const [id,dev,ino] of folders){
      const st=lstatSync(dirFor(id));
      required(st.isDirectory()&&st.uid===id&&st.gid===group&&(st.mode&0o7777)===0o750&&st.dev===dev&&st.ino===ino);
    }
  };
  function file(name){
    required(Object.hasOwn(names,name));current();
    return join(dirFor(names[name]),name+'.json');
  }
  function read(name){
    const path=file(name),pre=lstatSync(path,{throwIfNoEntry:false});
    if(!pre)return null;
    required(pre.isFile()&&pre.uid===names[name]&&pre.nlink===1);
    if((pre.mode&0o7777)===0o600)return null; // publisher not finished yet
    required(pre.gid===group&&(pre.mode&0o7777)===0o440&&pre.size>0&&pre.size<=16384);
    const fd=openSync(path,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);
    try{
      required(stamp(fstatSync(fd))===stamp(pre));
      const bytes=readFileSync(fd);
      const data=JSON.parse(bytes.toString('utf8'));
      required(Buffer.from(encode(data)).equals(bytes)&&stamp(fstatSync(fd))===stamp(pre)&&stamp(lstatSync(path))===stamp(pre));
      current();return data;
    }finally{closeSync(fd);}
  }
  function publish(name,data){
    const path=file(name),bytes=Buffer.from(encode(data));
    required(names[name]===uid()&&bytes.length<=16384);
    const fd=openSync(path,F.O_CREAT|F.O_EXCL|F.O_WRONLY|F.O_NOFOLLOW,0o600);
    try{
      required(fstatSync(fd).gid===group);
      writeFileSync(fd,bytes);fsyncSync(fd);current();
      fchmodSync(fd,0o440);fsyncSync(fd);
    }finally{closeSync(fd);}
    const dir=openSync(dirname(path),F.O_DIRECTORY|F.O_RDONLY|F.O_NOFOLLOW);
    try{fsyncSync(dir);}finally{closeSync(dir);}
    required(encode(read(name))===bytes.toString());
  }
  return Object.freeze({read,publish,current});
}
export async function until(untilMs,current,read){
  const start=performance.now(),budget=untilMs-Date.now();
  let last=Date.now();
  for(;;){
    current();
    const now=Date.now();
    if(now<last||now>=untilMs||performance.now()-start>=budget)throw Error('PUBLISHER_WINDOW_ENDED');
    last=now;
    const result=read(now);
    if(result!==null){current();return result;}
    await pause(80);
  }
}
