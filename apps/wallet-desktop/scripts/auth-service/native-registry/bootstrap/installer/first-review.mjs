// Validate a three-role request as PUBLIC DATA. This tool accepts neither
// role secrets nor an approval command. No ID or principal is allocated here.
import {dirname,resolve,join} from 'node:path';
import fs from 'node:fs';
import {check,file,inventory,sha} from '../../../commissioning/stage.mjs';
import {principals,preflight,root} from './preflight.mjs';
import {pathToFileURL} from 'node:url';

const roles=principals.map(r=>r.role);
const scope='product-session-device-registered-finalization-source-v4';
const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const receipt='160fccf5eb14cd1a16060375c620ceda0371ec9e8e9f4128ee81013df7fb674b';
const runtimeDir=role=>join(root,'ServiceCustody',role);
const hex=(s,len=64)=>typeof s==='string'&&s.length===len&&/^[0-9a-f]+$/.test(s)&&!/^(0)+$/.test(s);
function fields(obj,keys){
  check(obj&&Object.getPrototypeOf(obj)===Object.prototype&&
    Object.keys(obj).sort().join('|')===[...keys].sort().join('|')&&
    Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k)),'FIRST_REVIEW_FIELDS');
}
export function validateRequest(request,now){
  fields(request,['version','networkId','purpose','jointReviewSHA256','roles','subject','notBeforeMs','expiresAtMs']);
  const {version,networkId,purpose,jointReviewSHA256,subject,notBeforeMs,expiresAtMs}=request;
  check(version===1&&networkId===network&&purpose===scope&&jointReviewSHA256===receipt,'FIRST_REVIEW_SCOPE');
  check(Number.isSafeInteger(notBeforeMs)&&Number.isSafeInteger(expiresAtMs)&&notBeforeMs<=now&&now<expiresAtMs&&
    expiresAtMs-notBeforeMs<=86400000,'FIRST_REVIEW_WINDOW');
  fields(request.roles,roles);
  fields(subject,['owner','pkA','pkB']);
  check(hex(subject.pkA,5184)&&hex(subject.pkB,128),'FIRST_REVIEW_DEVICE');
  for(const k of roles){
    const row=request.roles[k];
    fields(row,['owner','operation','keyVersion']);
    check(hex(row.operation)&&typeof row.keyVersion==='string'&&/^[1-9][0-9]{0,19}$/.test(row.keyVersion)&&
      BigInt(row.keyVersion)<=0xffffffffffffffffn,'FIRST_REVIEW_ORIGINAL');
  }
  const owners=[subject.owner,...roles.map(k=>request.roles[k].owner)];
  check(owners.every(v=>typeof v==='string'&&v.startsWith('0x')&&hex(v.slice(2),40))&&new Set(owners).size===4,
    'FIRST_REVIEW_ROLE_SEPARATION');
  check(new Set(roles.map(k=>request.roles[k].operation)).size===roles.length,'FIRST_REVIEW_OPERATION_REUSE');
  return principals.map(({role,name,uid,gid})=>({name,uid,gid,path:join(runtimeDir(role),'sealed'),
    binding:{schema:'ynx-wallet-role/v1',role,networkId,purpose,...request.roles[role]}}));
}
function adminPath(path){
  check(path===resolve(path)&&path===fs.realpathSync(path),'FIRST_REVIEW_PATH');
  for(let p=dirname(path);;p=dirname(p)){
    const parent=fs.lstatSync(p);
    check(parent.isDirectory()&&parent.uid===0&&!(parent.mode&0o022),'FIRST_REVIEW_ROOT_REQUIRED');
    if(p==='/')break;
  }
}
function beforeCreation(item){
  adminPath(item.path);
  const prior=fs.lstatSync(join(dirname(item.path),'FIRST-USE'),{throwIfNoEntry:false});
  check(prior===undefined,'FIRST_REVIEW_PRIOR_OR_UNKNOWN');
  const st=fs.lstatSync(item.path,{bigint:true});
  check(st.isDirectory()&&(st.mode&0o7777n)===0o700n&&st.uid===BigInt(item.uid)&&st.gid===BigInt(item.gid),
    'FIRST_REVIEW_OWNER');
  check(Number.isSafeInteger(Number(st.dev))&&Number.isSafeInteger(Number(st.ino)),'FIRST_REVIEW_UNREPRESENTABLE_DIRECTORY');
  return {path:item.path,uid:item.uid,gid:item.gid,mode:0o700,device:String(st.dev),inode:String(st.ino),
    ctimeNs:String(st.ctimeNs)};
}
function selected(request,reason,canonical){
  const layout=validateRequest(request,Date.now());
  if(reason==='layout')return {layout};
  const services=preflight().services;
  check(services.length===3&&services.every(s=>s.state==='LOCAL_ATTRIBUTES_MATCH'),'FIRST_REVIEW_ACCOUNTS_UNAVAILABLE');
  const dirs=layout.map(beforeCreation);
  check(new Set(dirs.map(d=>d.device+'/'+d.inode)).size===3,'FIRST_REVIEW_SHARED_DIRECTORY');
  const drafts={};
  for(const [i,{binding}] of layout.entries()){
    const {ctimeNs,...directory}=dirs[i];
    drafts[binding.role]=canonical({version:1,action:'seal-first-pair',approved:false,
      plan:{...binding,directory},notBeforeMs:request.notBeforeMs,expiresAtMs:request.expiresAtMs,
      proposalSHA256:null,emptyDirectoryCTimeNs:ctimeNs});
  }
  return {layout,drafts};
}
async function run(mode,joint,input,pin,out){
  check(process.argv.length===7&&['layout','draft','compare'].includes(mode)&&process.getuid()>0&&
    process.execArgv.includes('--no-addons')&&[joint,input].every(p=>resolve(p)===p&&fs.realpathSync(p)===p),
    'FIRST_REVIEW_USAGE');
  const release=join(joint,'release');
  const bytes=file(join(joint,'UNADMITTED.json'));
  check(sha(bytes)===receipt&&inventory(release).digest===JSON.parse(bytes).releaseDigest,'FIRST_REVIEW_BUILD');
  const {canonical,ref,holdFile}=await import(pathToFileURL(join(release,'packages/wallet-auth/scripts/runtime-image-commissioning/protected-inputs.mjs')));
  check(fs.lstatSync(input).size<=16384&&hex(pin),'FIRST_REVIEW_PIN');
  const wire=file(input);
  check(sha(wire)===pin,'FIRST_REVIEW_PIN');
  const request=JSON.parse(wire);
  check(Buffer.from(canonical(request)).equals(wire),'FIRST_REVIEW_CANONICAL');
  const {layout,drafts}=selected(request,mode,canonical);
  const held=[];
  const result={version:1,jointReviewSHA256:receipt,requestSHA256:pin,subjectSHA256:sha(canonical(request.subject)),
    layout,roleDecisions:{},approvedByTool:false,cryptographicRoleSignatureVerified:false,issued:false,admitted:false};
  try{
    for(const item of layout){
      const role=item.binding.role;
      if(drafts)result.roleDecisions[role]={draftSHA256:sha(drafts[role]),
        planSHA256:sha(canonical(JSON.parse(drafts[role]).plan))};
      if(mode==='compare'){
        const path=join(runtimeDir(role),'first-approval.json');
        adminPath(path);
        const h=holdFile(ref(path),{publicOriginal:true,max:16384});
        held.push(h);
        check((fs.lstatSync(path).mode&0o7777)===0o444,'FIRST_REVIEW_HOST_UNREADABLE');
        const evidence=h.bytes,review=JSON.parse(evidence);
        check(review.approved===true&&Buffer.from(canonical(review)).equals(evidence)&&
          canonical({...review,approved:false})===drafts[role],'FIRST_REVIEW_DECISION_MISMATCH');
        result.roleDecisions[role].adminOriginalSHA256=sha(evidence);
      }
    }
    const parent=dirname(out),s=fs.lstatSync(parent);
    check(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o7777)===0o700&&out===resolve(out)&&
      parent===fs.realpathSync(parent)&&!out.startsWith(joint+'/')&&!out.startsWith(root+'/'),'FIRST_REVIEW_OUTPUT');
    fs.mkdirSync(out,{mode:0o700});
    const write=(name,data)=>fs.writeFileSync(join(out,name),data,{mode:0o600,flag:'wx'});
    if(drafts&&mode==='draft')for(const role of roles)write(role+'.unsigned.json',drafts[role]);
    check(sha(file(input))===pin&&canonical(selected(request,mode,canonical))===
      canonical(drafts?{layout,drafts}:{layout}),'FIRST_REVIEW_CHANGED');
    for(const h of held)h.current();
    const summary=canonical(result);
    write('REVIEW.json',summary);
    for(const h of held)h.current();
    console.log(JSON.stringify({mode,reviewSHA256:sha(summary),issued:false,admitted:false}));
  }finally{for(const h of held.reverse())h.close();}
}
if(import.meta.main)try{await run(...process.argv.slice(2));}catch(e){
  console.error(JSON.stringify({code:/^[A-Z_0-9]+$/.test(e.code)?e.code:'FIRST_REVIEW_FAILED',issued:false}));
  process.exitCode=1;
}
