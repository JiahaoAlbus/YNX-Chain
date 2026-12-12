import {spawn} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

let input='';for await (const chunk of process.stdin) input+=chunk;
const {base,writeToken,readToken,root,stage}=JSON.parse(input);
const cli=fileURLToPath(new URL('./cloud.mjs',import.meta.url));
const hash='2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881';
const run=(token,args)=>new Promise(resolve=>{
  const child=spawn(process.execPath,[cli,...args],{env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,YNX_CLOUD_API:base,YNX_CLOUD_TOKEN:token,YNX_CLOUD_LOCAL_HTTP:'1'}});
  let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
  child.on('close',code=>{try{resolve({code,value:JSON.parse((code?err:out).trim())});}catch{resolve({code,error:err.replaceAll(token,'[redacted]').slice(0,1000)});}});
});
const path=join(root,stage==='concurrent'?'concurrent.json':'original.json');
const create=['multipart-original','PUBLIC.bin','1',hash,path];
let result;
if(stage==='lost'||stage==='missing'){
  result=await run(writeToken,stage==='lost'?create:['multipart-observe',path]);
  if(result.code===0||result.value?.outcome!=='UNKNOWN')throw Error('Expected original UNKNOWN: '+JSON.stringify(result));
} else if(stage==='normal-init'){
  result=await run(writeToken,create);
  if(result.code!==0||result.value?.outcome!=='COMMITTED')throw Error('Original initiation failed: '+JSON.stringify(result));
} else if(stage==='part-provider-fail'){
  const file=join(root,'part.bin');await writeFile(file,'x',{mode:0o600});
  result=await run(writeToken,['multipart-part-original',path,'1',file,join(root,'part.json')]);
  if(result.code===0||result.value?.outcome!=='UNKNOWN')throw Error('Provider failure did not remain UNKNOWN: '+JSON.stringify(result));
} else if(stage==='part-intent-observe'){
  const receipt=join(root,'part.json'),before=await readFile(receipt);
  result=await run(writeToken,['multipart-part-observe',receipt]);
  if(result.code===0||result.value?.outcome!=='UNKNOWN'||result.value?.cloudRecord!=='INTENT_RECORDED'||!before.equals(await readFile(receipt)))throw Error('Original intent observation differs: '+JSON.stringify(result));
} else if(stage==='cold'){
  result=await run(writeToken,['multipart-observe',path]);
  if(result.code!==0||result.value?.outcome!=='COMMITTED'||!/^upload_[0-9a-f]{24}$/.test(result.value.uploadID))throw Error('Original cold observation failed');
} else if(stage==='part-lost'){
  const file=join(root,'part.bin');await writeFile(file,'x',{mode:0o600});
  result=await run(writeToken,['multipart-part-original',path,'1',file,join(root,'part.json')]);
  if(result.code===0||result.value?.outcome!=='UNKNOWN')throw Error('Expected original part UNKNOWN: '+JSON.stringify(result));
} else if(stage==='part-cold'){
  result=await run(writeToken,['multipart-part-observe',join(root,'part.json')]);
  if(result.code!==0||result.value?.outcome!=='COMMITTED')throw Error('Original part cold observation failed: '+JSON.stringify(result));
} else if(stage==='completion-unsupported-bound'){
  const path=join(root,'complete.json');result=await run(writeToken,['multipart-complete-original',join(root,'original.json'),path,join(root,'part.json')]);
  if(result.code===0)throw Error('Unadvertised bound completion was accepted');
  try{await readFile(path);throw Error('Unadvertised bound completion created a receipt')}catch(e){if(e.code!=='ENOENT')throw e;}
} else if(stage==='completion-lost'){
  result=await run(writeToken,['multipart-complete-original',path,join(root,'complete.json'),join(root,'part.json')]);
  if(result.code===0||result.value?.outcome!=='UNKNOWN')throw Error('Expected original completion UNKNOWN: '+JSON.stringify(result));
} else if(stage==='completion-cold'){
  result=await run(writeToken,['multipart-completion-observe',join(root,'complete.json')]);
  if(result.code!==0||result.value?.outcome!=='COMMITTED'||!/^obj_[0-9a-f]{24}$/.test(result.value.objectID))throw Error('Original completion cold observation failed: '+JSON.stringify(result));
} else if(stage==='completion-other'){
  const original=JSON.parse(await readFile(join(root,'complete.json'),'utf8')),changed=join(root,'completion-other.json');
  await writeFile(changed,JSON.stringify({...original,requestID:'PUBLIC_OTHER_COMPLETION_123456'}),{mode:0o600,flag:'wx'});
  result=await run(writeToken,['multipart-completion-observe',changed]);
  if(result.code===0||result.value?.outcome!=='UNKNOWN')throw Error('Another original completion was confirmed: '+JSON.stringify(result));
} else if(stage==='concurrent'){
  await Promise.all([run(writeToken,create),run(writeToken,create)]);
  result=await run(writeToken,['multipart-observe',path]);
  if(result.code!==0||result.value?.outcome!=='COMMITTED')throw Error('Concurrent original did not converge');
} else if(stage==='denied'){
  const denied=join(root,'denied.json');
  result=await run(readToken,['multipart-original','PUBLIC.bin','1',hash,denied]);
  if(result.code===0)throw Error('Read-only session created an upload');
  try{await readFile(denied);throw Error('Denied session created receipt');}catch(e){if(e.code!=='ENOENT')throw e;}
} else if(stage==='unsupported'){
  const unsupported=join(root,'unsupported.json');
  result=await run(writeToken,['multipart-original','PUBLIC.bin','1',hash,unsupported]);
  if(result.code===0)throw Error('Unadvertised protocol accepted');
  try{await readFile(unsupported);throw Error('Unadvertised protocol created receipt');}catch(e){if(e.code!=='ENOENT')throw e;}
} else if(stage==='multi'){
  const init=join(root,'multi-init.json'),complete=join(root,'multi-complete.json'),p1=join(root,'multi-p1.json'),p2=join(root,'multi-p2.json'),f1=join(root,'multi-x.bin'),f2=join(root,'multi-y.bin');
  await writeFile(f1,'x',{mode:0o600});await writeFile(f2,'y',{mode:0o600});
  const digest=createHash('sha256').update('xy').digest('hex');
  for(const args of [['multipart-original','MULTI<&\u2028.bin','2',digest,init],['multipart-part-original',init,'1',f1,p1],['multipart-part-original',init,'2',f2,p2],['multipart-complete-original',init,complete,p1,p2]]){
    result=await run(writeToken,args);if(result.code!==0||result.value?.outcome!=='COMMITTED')throw Error('Multi-part original failed: '+JSON.stringify(result));
  }
} else if(stage==='replace-init-parts'){
  const init=join(root,'replace-init.json'),p1=join(root,'replace-part-1.json'),p2=join(root,'replace-part-2.json'),f1=join(root,'replace-ab.bin'),f2=join(root,'replace-cd.bin');
  await writeFile(f1,'AB',{mode:0o600});await writeFile(f2,'CD',{mode:0o600});const digest=createHash('sha256').update('ABCD').digest('hex');
  for(const args of [['multipart-original','REPLACED.bin','4',digest,init],['multipart-part-original',init,'1',f1,p1],['multipart-part-original',init,'2',f2,p2]]){result=await run(writeToken,args);if(result.code!==0||result.value?.outcome!=='COMMITTED')throw Error('Replacement fixture preparation failed');}
} else if(stage==='replace-complete'){
  const path=join(root,'replace-complete.json'),args=['multipart-complete-original',join(root,'replace-init.json'),path,join(root,'replace-part-1.json'),join(root,'replace-part-2.json')];
  result=await run(writeToken,args);if(result.code===0||result.value?.outcome!=='UNKNOWN')throw Error('Replaced original was confirmed');
  const before=await readFile(path);const repeated=await run(writeToken,args);if(repeated.code===0||repeated.value?.outcome!=='UNKNOWN'||!before.equals(await readFile(path)))throw Error('Replaced original was resent or altered');
} else if(stage==='legacy-init-part'){
  const init=join(root,'legacy-init.json'),part=join(root,'legacy-part.json'),file=join(root,'legacy-part.bin');await writeFile(file,'x',{mode:0o600});
  for(const args of [['multipart-original','LEGACY.bin','1',hash,init],['multipart-part-original',init,'1',file,part]]){result=await run(writeToken,args);if(result.code!==0||result.value?.outcome!=='COMMITTED')throw Error('Legacy fixture preparation failed');}
} else if(stage==='legacy-prepared-hold'){
  const source=JSON.parse(await readFile(join(root,'legacy-complete.json'),'utf8')),part=JSON.parse(await readFile(join(root,'legacy-part.json'),'utf8')),path=join(root,'legacy-prepared.json');
  const prior=source.selection,selection={uploadID:prior.uploadID,parentId:prior.parentId,expectedSize:prior.expectedSize,expectedHash:prior.expectedHash,parts:[{number:1,requestID:part.requestID,selection:part.selection}]};
  await writeFile(path,JSON.stringify({...source,selection,state:'PREPARED'}),{mode:0o600,flag:'wx'});const before=await readFile(path);
  result=await run(writeToken,['multipart-complete-original',join(root,'legacy-init.json'),path,join(root,'legacy-part.json')]);
  if(result.code===0||result.value?.outcome!=='UNKNOWN'||!before.equals(await readFile(path)))throw Error('Old PREPARED original was entered or altered');
} else if(stage==='legacy-observe'){
  result=await run(writeToken,['multipart-completion-observe',join(root,'legacy-complete.json')]);
  if(result.code!==0||result.value?.outcome!=='COMMITTED')throw Error('Historical v1 completion not observed');
} else if(stage==='cancel-init'){
  result=await run(writeToken,['multipart-original','CANCEL.bin','1',hash,join(root,'cancel-init.json')]);
  if(result.code!==0||result.value?.outcome!=='COMMITTED')throw Error('Cancel fixture initiation failed');
} else if(stage==='cancel-observe'){
  const init=join(root,'cancel-init.json');result=await run(writeToken,['multipart-observe',init]);
  if(result.code!==0||result.value?.outcome!=='COMMITTED'||result.value?.status!=='UNAVAILABLE')throw Error('Canceled original not safely observed');
  if(JSON.parse(await readFile(init,'utf8')).state!=='RETIRED')throw Error('Canceled original not retired');
} else if(stage==='multi-no-fingerprint'){
  const init=join(root,'multi-init.json'),before=await readFile(init);result=await run(writeToken,['multipart-observe',init]);
  if(result.code===0||result.value?.outcome!=='UNKNOWN'||!before.equals(await readFile(init)))throw Error('Missing historical binding did not stay UNKNOWN');
} else if(stage==='multi-retired'){
  const init=join(root,'multi-init.json');result=await run(writeToken,['multipart-observe',init]);
  if(result.code!==0||result.value?.outcome!=='COMMITTED'||result.value?.status!=='UNAVAILABLE')throw Error('Retired initiation was not safely observed: '+JSON.stringify(result));
  const receipt=JSON.parse(await readFile(init,'utf8'));if(receipt.state!=='RETIRED')throw Error('Retired original was left writable');
  const altered=join(root,'multi-altered.json');await writeFile(altered,JSON.stringify({...receipt,selection:{...receipt.selection,name:'OTHER.bin'}}),{mode:0o600,flag:'wx'});const before=await readFile(altered);
  const mismatch=await run(writeToken,['multipart-observe',altered]);if(mismatch.code===0||mismatch.value?.outcome!=='UNKNOWN'||!before.equals(await readFile(altered)))throw Error('Different selection was confirmed');
  const wrongID=join(root,'multi-altered-id.json');await writeFile(wrongID,JSON.stringify({...receipt,uploadID:'upload_'+'0'.repeat(24)}),{mode:0o600,flag:'wx'});const idBefore=await readFile(wrongID);
  const mismatchID=await run(writeToken,['multipart-observe',wrongID]);if(mismatchID.code===0||mismatchID.value?.outcome!=='UNKNOWN'||!idBefore.equals(await readFile(wrongID)))throw Error('Different upload ID was confirmed');
  // Simulate a late writer replacing receipt JSON after durable retirement.
  // The immutable original-path marker must still prevent a new part.
  await writeFile(init,JSON.stringify({...receipt,state:'COMMITTED'}),{mode:0o600});
  const partReceipt=join(root,'retired-part.json');const attempted=await run(writeToken,['multipart-part-original',init,'1',join(root,'multi-x.bin'),partReceipt]);
  if(attempted.code===0)throw Error('Retired upload accepted a new part');
  try{await readFile(partReceipt);throw Error('Retired upload created a new part receipt')}catch(e){if(e.code!=='ENOENT')throw e;}
} else throw Error('unknown stage');
process.stdout.write(JSON.stringify({stage,outcome:result.value?.outcome??'DENIED'})+'\n');
