// Explicit opt-in service build. The reviewed service6 stage remains immutable.
// Keep both the admission loader and the original issuance checks unchanged.
import {mkdirSync,cpSync,lstatSync,realpathSync,writeFileSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {check,file,sha,inventory,verifiedStage,retainedDigest} from '../commissioning/stage.mjs';
export const issuance='src/original-auth-source-issuance-v2.js';
export function withOriginal(bytes){
  check(sha(bytes)==='2c33ca887c18e31681b9f5891f15d342029dab368c8471da4f40711ec7d46d97','RETENTION_SOURCE');
  const from='const terminal=canonical({version:1,originalSHA256:sha(raw)});';
  const to='const terminal=canonical({version:2,marker,originalSHA256:sha(raw),original:raw});';
  const parts=bytes.toString('utf8').split(from);
  check(parts.length===2,'RETENTION_SOURCE');
  return Buffer.from(parts.join(to));
}
export function native(root,name){
  return join(root,'apps/wallet-desktop/native','original-source-'+name+'-dirfd.node');
}
async function stage(input,out){
  const base=await verifiedStage(input);
  const parent=dirname(out),st=lstatSync(parent);
  check(process.getuid()>0&&resolve(out)===out&&realpathSync(parent)===parent&&st.uid===process.getuid()&&
    (st.mode&0o7777)===0o700&&!out.startsWith(resolve(input)+'/'),'RETENTION_DESTINATION');
  mkdirSync(out,{mode:0o700});
  const target=join(out,'packages/wallet-auth');
  const updated=withOriginal(file(join(base.sdk,issuance)));
  cpSync(base.sdk,target,{recursive:true,errorOnExist:true,force:false,filter:p=>p!==join(base.sdk,issuance)});
  writeFileSync(join(target,issuance),updated,{flag:'wx',mode:0o600});
  mkdirSync(dirname(native(out,'root')),{recursive:true,mode:0o700});
  for(const [key,digest] of Object.entries(base.inputs.journals)){
    const b=file(native(input,key));check(sha(b)===digest,'RETENTION_NATIVE');
    writeFileSync(native(out,key),b,{flag:'wx',mode:0o600});
  }
  const stamp=inventory(target);
  check(stamp.count===base.inputs.stamp.count&&stamp.digest===retainedDigest,'RETENTION_GRAPH');
  const result={purpose:'isolated-issuer-review',admitted:false,installed:false,
    source:base.inputs.stamp,stamp,output:sha(updated),native:base.inputs.journals};
  writeFileSync(join(out,'review.json'),JSON.stringify(result)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify(result));
}
if(import.meta.main)await stage(...process.argv.slice(2));
