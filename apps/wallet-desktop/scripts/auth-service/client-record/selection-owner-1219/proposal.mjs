// An unpublished text candidate for independent inspection. Never place this
// file in the SDK. The final build requires another, protected selection.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {input} from '../../native-registry/bootstrap/installer/final-issuer-1219/final.mjs';
import {pinnedParent} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
import {sha,check} from '../../commissioning/stage.mjs';
import {original,save,denied} from './base.mjs';
import {proposal,heldInputs} from './decision.mjs';
if(import.meta.main)try{
  const [stage,path]=process.argv.slice(2);
  check(process.argv.length===4&&resolve(path)===path&&resolve(stage)===stage&&
    !path.startsWith(stage+'/')&&!fs.existsSync(path)&&!process.stdin.isTTY,'OWNER_PROPOSAL_USAGE');
  pinnedParent(dirname(path));
  const base=await original(stage);
  process.stderr.write('OWNER_AWAIT_REVIEW_REQUEST_DIGEST_ONLY\n');
  const digest=await input(process.stdin);
  const a=heldInputs(base.c,base.api);
  let report;
  try{
    const request=a.decision(digest);
    const {source,verify}=await proposal(base,a,request);
    verify();
    fs.mkdirSync(path,{mode:0o700});
    save(join(path,'REVIEW-ONLY.txt'),source);
    verify();
    report={stage:'INDEPENDENT_SOURCE_REVIEW_REQUIRED',bytes:source.length,sourceSHA256:sha(source),
      requestSHA256:digest,approved:false,...denied};
  }finally{a.close();}
  save(join(path,'REVIEW-ONLY.json'),base.c.canonical(report));
  console.log(JSON.stringify(report));
}catch(e){
  console.error(JSON.stringify({code:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'OWNER_PROPOSAL_FAILED',...denied}));
  process.exitCode=1;
}
