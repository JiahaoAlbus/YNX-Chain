// Intake UID only. These files remain outside the issuer's protected input
// class. This path never makes a file admissible or creates a missing ledger.
import fs from 'node:fs';
import {dirname,resolve} from 'node:path';
import {check,sha} from '../../commissioning/stage.mjs';
import {holdPacketDATA,limits,maxBytes,pin,version} from './data.mjs';

function parents(path){
  const uid=process.getuid();
  check(uid>0&&uid===process.geteuid()&&path===resolve(path)&&
    fs.realpathSync.native(dirname(path))===dirname(path),'TRANSFER_PATH');
  for(let p=dirname(path);;p=dirname(p)){
    const s=fs.lstatSync(p);
    check(s.isDirectory()&&(s.uid===0||s.uid===uid)&&!(s.mode&0o022),'TRANSFER_PRIVATE_PARENT');
    if(p==='/')break;
  }
}
function privateOutput(path){
  parents(path);
  const s=fs.lstatSync(dirname(path),{bigint:true});
  check(s.uid===BigInt(process.getuid())&&(s.mode&0o7777n)===0o700n,'TRANSFER_OUTPUT');
  return [s.dev,s.ino,s.birthtimeNs].join('/');
}
export function holdPersonal(files,path,max,expectedSHA256){
  parents(path);
  const s=fs.lstatSync(path);
  check(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&(s.mode&0o7777)===0o600&&
    s.size>0&&s.size<=max&&pin(expectedSHA256),'TRANSFER_PRIVATE_FILE');
  const input=files.ref(path);
  check(input.uid===process.getuid()&&input.mode===0o600&&input.sha256===expectedSHA256,
    'TRANSFER_PRIVATE_CHANGED');
  return files.holdFile(input,{max});
}
export function inspectCandidateDATA({files,codec},path,transferSHA256,expected,finish=()=>{}){
  const stamp=privateOutput(path);
  const held=holdPacketDATA(holdPersonal(files,path,maxBytes,transferSHA256),()=>{
    check(privateOutput(path)===stamp,'TRANSFER_DIRECTORY_CHANGED');
  },codec,expected);
  try{
    finish();
    held.current();
    return Object.freeze({...limits,version,transferSHA256,queryOnly:true,installed:false});
  }finally{held.close();}
}
const fileStamp=s=>[s.dev,s.ino,s.birthtimeNs,s.ctimeNs,s.size,s.nlink,s.mode,s.uid,s.gid].join('/');
export function writeCandidateDATA(runtime,path,bytes,expected,assertOriginal,finish=assertOriginal){
  const stamp=privateOutput(path),digest=sha(bytes);
  runtime.codec.decode(bytes,expected);
  let written;
  const verify=()=>{
    check(privateOutput(path)===stamp,'TRANSFER_DIRECTORY_CHANGED');
    if(written)check(fileStamp(fs.lstatSync(path,{bigint:true}))===written,'TRANSFER_OUTPUT_CHANGED');
  };
  assertOriginal();verify();
  const f=fs.constants;
  const fd=fs.openSync(path,f.O_WRONLY|f.O_CREAT|f.O_EXCL|f.O_NOFOLLOW,0o600);
  // A failed or interrupted write stays in place for investigation.
  try{
    fs.writeFileSync(fd,bytes);
    fs.fsyncSync(fd);
    written=fileStamp(fs.fstatSync(fd,{bigint:true}));
  }finally{fs.closeSync(fd);}
  assertOriginal();verify();
  const dir=fs.openSync(dirname(path),f.O_RDONLY|f.O_DIRECTORY|f.O_NOFOLLOW);
  try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
  const result=inspectCandidateDATA(runtime,path,digest,expected,()=>{finish();verify();});
  return Object.freeze({...result,queryOnly:false});
}
