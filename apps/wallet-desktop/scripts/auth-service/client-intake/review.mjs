// Run under the original receiving account. The ID must be taken from the
// receiving journal, never from the applicant's file. Read-only and offline.
import {openSync,readSync,closeSync,fstatSync,lstatSync,realpathSync,constants as F} from 'node:fs';
import {resolve} from 'node:path';
import {readIntakeOriginal} from './receive.mjs';
import {reconcileReview} from '../../../src/wallet-client-review.mjs';
const check=ok=>{if(!ok)throw Error('WALLET_RECEIPT_NOT_VERIFIED');};
function fixedRead(file){
  check(file===resolve(file)&&realpathSync.native(file)===file);
  const fd=openSync(file,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);
  try{
    const before=fstatSync(fd);
    check(before.isFile()&&before.size>0&&before.size<=32768&&before.nlink===1&&(before.mode&0o022)===0);
    const b=Buffer.alloc(before.size+1);
    let used=0;
    while(used<b.length){
      const size=readSync(fd,b,used,b.length-used,null);if(size===0)break;
      used+=size;
    }
    check(used===before.size);
    for(const s of [fstatSync(fd),lstatSync(file)])check(['uid','mode','dev','ino','nlink','size','ctimeMs','birthtimeMs'].every(k=>s[k]===before[k]));
    check(realpathSync.native(file)===file);
    return b.subarray(0,used);
  }finally{closeSync(fd);}
}
export function compareDeviceRequest(mode,profile,id,file){
  const receipt=readIntakeOriginal(mode,profile,id);check(receipt?.operationId===id);
  const out=reconcileReview(fixedRead(file),receipt);
  check(readIntakeOriginal(mode,profile,id)?.original===receipt.original);
  return out;
}
if(import.meta.main){
  try{
    const [mode,...args]=process.argv.slice(2);
    check(['isolated','service'].includes(mode)&&args.length===2+Number(mode==='isolated'));
    const profile=mode==='isolated'?args.shift():undefined;
    console.log(JSON.stringify(compareDeviceRequest(mode,profile,...args)));
  }catch{
    console.error('WALLET_RECEIPT_NOT_VERIFIED');
    process.exitCode=1;
  }
}
