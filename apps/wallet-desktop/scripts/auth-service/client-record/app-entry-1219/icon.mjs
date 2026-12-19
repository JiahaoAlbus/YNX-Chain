// Finder needs a real icon family. Package the exact reviewed in-app mark,
// never the generic Electron resource or an independently fetched image.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstatSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

export const displayName='Yank',iconFile=displayName+'.icns';
const mark='5a6fb80c48a2047ad5632cf0b69f410ebaefd8aff0bb3da7dce28c1ce8c992c7';
const sizes=[['icp4',16],['icp5',32],['icp6',64],['ic07',128],['ic08',256],['ic09',512]];
const check=b=>{if(!b)throw Error('DEVICE_LAB_BRAND_ICON');};
const hash=b=>createHash('sha256').update(b).digest('hex');
function png(b,size){
 check(b.length>=33&&b.length<=1048576&&b.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&
  b.toString('ascii',12,16)==='IHDR'&&b.readUInt32BE(16)===size&&b.readUInt32BE(20)===size);
 return b;
}
function header(type,length){
 const h=Buffer.alloc(8);h.write(type);h.writeUInt32BE(length+8,4);return h;
}
export function verifyIcon(bytes,original){
 check(hash(original)===mark&&bytes.length>8&&bytes.length<6291456&&
   bytes.subarray(0,8).equals(header('icns',bytes.length-8)));
 let offset=8;
 for(const [type,n] of sizes){
  check(offset+8<bytes.length&&bytes.toString('latin1',offset,offset+4)===type);
  const end=offset+bytes.readUInt32BE(offset+4);
  check(end>offset+8&&end<=bytes.length);
  const image=png(bytes.subarray(offset+8,end),n);
  if(n===512)check(image.equals(original));
  offset=end;
 }
 check(offset===bytes.length);
 return hash(bytes);
}
export function packIcon(source,staging,dest){
 const info=lstatSync(source);
 check(info.isFile()&&info.size<1048576);
 const original=readFileSync(source);
 check(hash(original)===mark);
 const scratch=mkdtempSync(join(staging,'brand-'));
 const input=join(scratch,'source.png');
 writeFileSync(input,original,{flag:'wx',mode:0o600});
 const encoded=[];
 for(const [type,size] of sizes){
  let image=original;
  if(size!==512){
   const out=join(scratch,type+'.png');
   execFileSync('/usr/bin/sips',['-z',String(size),String(size),input,'--out',out],
    {timeout:5000,env:{LANG:'C',HOME:'/var/empty',PATH:'/usr/bin:/bin'},cwd:scratch});
   image=readFileSync(out);
  }
  encoded.push(header(type,image.length),png(image,size));
 }
 const body=Buffer.concat(encoded);
 const icon=Buffer.concat([header('icns',body.length),body]);
 const digest=verifyIcon(icon,original);
 writeFileSync(dest,icon,{flag:'wx',mode:0o644});
 return digest;
}
