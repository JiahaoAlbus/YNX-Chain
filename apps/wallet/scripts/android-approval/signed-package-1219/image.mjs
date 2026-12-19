import {check,sha} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';

// Stripping changes the section table offset, count and shstrndx. Never
// normalize the program headers, build ID, machine code or dynamic data.
function loaded(image){
  check(image.length>=64&&image.toString('hex',0,7)==='7f454c46020101'&&
    image.readUInt16LE(16)===3&&image.readUInt16LE(18)===183&&
    image.readUInt16LE(52)===64&&image.readUInt16LE(54)===56,'CUSTODY_ELF');
  const start=Number(image.readBigUInt64LE(32)),count=image.readUInt16LE(56);
  check(start===64&&count>0&&count<=512&&start+56*count<=image.length,'PROGRAM_HEADER');
  const headers=Buffer.from(image.subarray(0,start+56*count));
  headers.fill(0,40,48);headers.fill(0,60,64);
  const chunks=[headers];
  let loads=0,previousEnd=0,executable=false;
  for(let i=0;i<count;i++){
    const at=start+i*56;
    if(headers.readUInt32LE(at)!==1)continue;
    const flags=headers.readUInt32LE(at+4);
    const from=Number(headers.readBigUInt64LE(at+8)),size=Number(headers.readBigUInt64LE(at+32));
    const end=from+size;
    check(from>=previousEnd&&end<=image.length&&BigInt(size)<=headers.readBigUInt64LE(at+40),'LOAD_BOUNDS');
    if(!loads)check(from===0&&end>=headers.length,'ELF_HEADER_NOT_MAPPED');
    chunks.push(image.subarray(Math.max(headers.length,from),end));
    loads++;previousEnd=end;
    executable||=Boolean(flags&1);
  }
  check(loads>0&&executable,'NO_EXECUTABLE_LOAD');
  return Buffer.concat(chunks);
}
export function compareImages(before,after){
  const original=loaded(before);
  check(original.equals(loaded(after)),'STRIPPED_LOAD_MISMATCH');
  return {unstrippedSHA256:sha(before),loadSHA256:sha(original)};
}
