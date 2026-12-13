// Compare a new offline candidate against this source before privileged
// installation. Does not execute the supplied binaries or write approval.
import {lstatSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {inventory} from './inventory.mjs';
import {verifiedStage,sha,check} from '../../../commissioning/stage.mjs';
export async function compare(stage,root,node){
  const {inputs}=await verifiedStage(stage);
  const expected=inventory(join(root,'mac-keychain'),node);
  const index=JSON.parse(readFileSync(join(root,'BUILD-REVIEW.json'),'utf8'));
  check(JSON.stringify(expected)===JSON.stringify(index),'CUSTODY_BUILD_CHANGED');
  const path=join(root,'publisher/issuer');
  for(const [rel,digest] of [...expected.files,['custody/host.mjs',expected.launch[2]]]){
    const file=join(path,rel),s=lstatSync(file);
    check(s.isFile()&&s.nlink===1&&sha(readFileSync(file))===digest,'CUSTODY_STAGED_FILE');
  }
  return {stageDigest:inputs.stamp.digest,nodeDigest:expected.launch[1],launcherDigest:expected.launch[0],
    entryDigest:expected.launch[2],closure:expected.closure,installed:false,admitted:false,keychainAccessed:false};
}
if(import.meta.main)compare(...process.argv.slice(2)).then(value=>console.log(JSON.stringify(value,null,2))).catch(e=>{
  console.error(JSON.stringify({error:e.code??'CUSTODY_REVIEW_FAILED'}));process.exitCode=1;
});
