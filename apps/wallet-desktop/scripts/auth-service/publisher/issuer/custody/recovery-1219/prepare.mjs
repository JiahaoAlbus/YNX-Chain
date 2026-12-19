// Compare a protected-service source input without installing it. The
// program only emits two additional source files and public measurements.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {inventory} from '../inventory.mjs';
import {verifiedStage,check,file,sha} from '../../../../commissioning/stage.mjs';

const [stage,reviewed,out,...extra]=process.argv.slice(2);
check(process.getuid()>0&&out&&resolve(out)===out&&fs.realpathSync(dirname(out))===dirname(out)&&
  !extra.length&&[stage,reviewed].every(p=>p===fs.realpathSync(p)&&!out.startsWith(p+'/')),'HISTORY_REVIEW_INPUTS');
const dir=fs.lstatSync(dirname(out));
check(dir.isDirectory()&&dir.uid===process.getuid()&&(dir.mode&0o7777)===0o700,'HISTORY_OUTPUT');
const {inputs}=await verifiedStage(stage);
const info=inventory(join(reviewed,'mac-keychain'),process.execPath);
check(info.closure==='2c73703ad9ae4fd27f4e282593be8c96df6fcae5d411954b2e0fa343144e7422'&&
  info.launch[1]==='af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd','HISTORY_REVIEW_GRAPH');
const previous=JSON.parse(file(join(reviewed,'BUILD-REVIEW.json')));
check(previous.closure===info.closure&&previous.launch[0]===info.launch[0]&&
  previous.launch[2]===info.launch[2]&&JSON.stringify(previous.files)===JSON.stringify(info.files),'HISTORY_REVIEW_CHANGED');
for(const [name,digest] of [...info.files,['custody/host.mjs',info.launch[2]]])
  check(sha(file(join(reviewed,'publisher/issuer',name)))===digest,'HISTORY_STAGED_SOURCE');
const dest=join(out,'publisher/issuer/custody/recovery-1219');
fs.mkdirSync(out,{mode:0o700});
fs.mkdirSync(dest,{recursive:true,mode:0o700});
const sources=['history.mjs','original-history.mjs'].map(rel=>{
  const b=file(join(import.meta.dirname,rel)),p=join(dest,rel);
  fs.writeFileSync(p,b,{flag:'wx',mode:0o400});
  check(file(p).equals(b),'HISTORY_COPY');
  return [rel,sha(b)];
});
const result={version:'ynx-wallet-custody-history-review/v1',sdk:inputs.stamp,closure:info.closure,
  dependencies:info.launch,previousNodeSHA256:previous.launch[1],requiresFreshLaunchReview:true,
  sources,programSHA256:sha(JSON.stringify(sources)),installed:false,approved:false,admitted:false};
fs.writeFileSync(join(out,'INDEPENDENT-REVIEW-REQUIRED.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o400});
console.log(JSON.stringify(result));
