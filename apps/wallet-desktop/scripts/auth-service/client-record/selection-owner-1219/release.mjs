// Build owner only. No auto-activation or caller-selected approval document.
// Staging, preloading and inventory checks happen before the 30s snapshot.
import fs from 'node:fs';
import {join} from 'node:path';
import {sha,file,check} from '../../commissioning/stage.mjs';
import {pinnedParent} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
import {input} from '../../native-registry/bootstrap/installer/final-issuer-1219/final.mjs';
import {original,shell,table,loader,helper,listing,tooling,directory,recipe,origin,denied,save,runOriginal} from './base.mjs';
import {heldInputs,consume} from './decision.mjs';

const same=(c,x,y)=>c.canonical(x)===c.canonical(y);
const prepared=new WeakMap();
const status='REVIEWED_SOURCE_CANDIDATE_NOT_APPROVED_OR_BUILT';
const leaf=(c,v,max)=>{
  const raw=file(v);
  check(raw.length>0&&raw.length<=max,'OWNER_OUTPUT_SIZE');
  const obj=JSON.parse(raw);
  check(raw.equals(Buffer.from(c.canonical(obj))),'OWNER_OUTPUT_BYTES');
  return obj;
};

export async function warm(stage,out){
  const layout=shell(out);
  pinnedParent(out);pinnedParent(layout.output);
  check(fs.readdirSync(out).sort().join('|')==='OWNER-INPUT.json|PREFIX-REVIEW.json|output|tools'&&
    fs.readdirSync(layout.output).length===0,'OWNER_NOT_CLEAN');
  const base=await original(stage);
  const {c,rows,files,api}=base;
  const expected=rows.filter(([path])=>path!==table);
  check(sha(JSON.stringify(listing(layout.tools)))===sha(JSON.stringify(expected)),'OWNER_STAGED_GRAPH');
  const prefix=Buffer.from(c.canonical({schema:'ynx-complete-normal-sdk-prefix/v1',...recipe,prefix:c.sdk,files}));
  check(file(layout.prefix).equals(prefix),'OWNER_PREFIX_CHANGED');
  const old=leaf(c,join(out,'OWNER-INPUT.json'),65536);
  check(old.stage==='OWNER_REVIEW_INPUT_ONLY'&&same(c,old.origin,origin)&&old.sourceRoot===c.sdk&&
    old.prefixInventorySHA256===sha(prefix)&&old.registryDigest===c.inputs.registryDigest&&
    old.operatorUid===process.getuid()&&old.outputParent===layout.output&&
    same(c,old.outputParentIdentity,api.identity(fs.lstatSync(layout.output)))&&old.selectionWritten===false,
    'OWNER_STAGING_IDENTITY');
  for(const rel of [join(directory,'original-sdk.mjs'),'src/pq-wallet-policy.js'])await c.load(rel);
  const token=Object.freeze({owner:out,files:files.length,sdkDigest:c.inputs.stamp.digest});
  prepared.set(token,{...base,layout,prefix});
  return token;
}
function toolGraph(base,tool){
  const {layout,rows}=base;
  const expected=rows.map(r=>r[0]===table?[table,tool.length,sha(tool)]:r);
  check(sha(JSON.stringify(listing(layout.tools)))===sha(JSON.stringify(expected)),'OWNER_STAGED_TOOL');
}
function closeOut(base,d,selected,reply,digest){
  const {layout,c,api,files}=base;
  const i=d.input,root=join(layout.output,i.candidateLeaf);
  check(reply.candidate===root&&reply.status===status&&reply.files===files.length&&
    reply.postBuildProfileRequired===true&&reply.RootAdmission===false&&reply.SourceAdmission===false,
    'OWNER_OUTPUT_UNEXPECTED');
  const complete=leaf(c,join(root,'COMPLETE.json'),1048576);
  const plan=leaf(c,join(root,'PREBUILD_SOURCE.json'),16*1024*1024);
  const row=path=>files.find(r=>r.path===path);
  const cas={path:loader,before:row(loader),after:{bytes:selected.source.length,sha256:sha(selected.source)}};
  const expected=files.map(r=>({...r,...(r.path===loader?cas.after:{}),path:'source-package/'+r.path}));
  const tools=tooling.map(p=>api.ref(join(layout.tools,directory,p)));
  check(same(c,reply,complete)&&sha(c.canonical(plan))===reply.prebuildPlanSHA256&&
    same(c,reply.cas,cas)&&same(c,plan.cas,cas)&&same(c,plan.files,expected)&&
    same(c,plan.unchangedFilesHelper,row(helper))&&same(c,plan.tooling,tools)&&
    plan.stage==='PREBUILD_SOURCE_ONLY'&&plan.sourceCommit===recipe.sourceCommit&&plan.sourceTree===recipe.sourceTree&&
    same(c,plan.registeredRoleOriginals,i.registrations)&&
    ['recordLocation','registrationWindow','reviewedSource','rootOriginal','enrollmentOriginal'].every(k=>same(c,plan[k],i[k]))&&
    plan.postBuild.profileOrImageHashInOwnSource===false&&plan.postBuild.recordCreatedByEmitter===false&&
    plan.postBuild.oldManifestsNotActivationEvidence===true&&
    same(c,plan.truth,{RootAdmission:false,SourceAdmission:false,NativeAdmission:false,approvedRelease:false,
      installed:false,published:false}),'OWNER_PREBUILD_MISMATCH');
  const supplied=listing(join(root,'source-package'));
  check(sha(JSON.stringify(supplied))===sha(JSON.stringify(expected.map(v=>
    [v.path.slice('source-package/'.length),v.bytes,v.sha256]))),'OWNER_OUTPUT_CHANGED');
  return {plan,receipt:complete,result:{stage:'OFFLINE_ORIGINAL_EMITTER_RETURN/v1',origin,decisionSHA256:digest,
    candidate:root,prefixInventorySHA256:sha(base.prefix),prebuildPlanSHA256:reply.prebuildPlanSHA256,
    completeSHA256:sha(c.canonical(complete)),toolSHA256:sha(selected.tool),sourceSHA256:sha(selected.source),
    ...denied}};
}
async function release(stage,out){
  const ctx=await warm(stage,out);
  check(!process.stdin.isTTY,'OWNER_INDEPENDENT_CHANNEL');
  process.stderr.write('OWNER_AWAIT_SEPARATE_DIGEST_ONLY\n');
  const digest=await input(process.stdin);
  const {result}=await withVerifiedSource(ctx,out,digest,()=>undefined);
  return result;
}
export async function withVerifiedSource(ctx,out,digest,callback){
  const base=prepared.get(ctx);
  check(base&&base.layout.root===out&&typeof callback==='function','OWNER_CONTEXT_REQUIRED');
  prepared.delete(ctx);
  const {c,api,layout}=base;
  const a=heldInputs(c,api);
  let result,value,inside=false;
  try{
    const d=a.decision(digest);
    const selected=await consume(base,a,d);
    // Only here can the private build operator select an immutable,
    // held input. Neither the original SDK nor source-package is patched.
    save(join(layout.tools,table),selected.tool);
    toolGraph(base,selected.tool);
    selected.verify();
    const reply=runOriginal(layout.script);
    selected.verify();
    const reviewed=closeOut(base,d,selected,reply,digest);
    result=reviewed.result;
    toolGraph(base,selected.tool);
    const {plan,receipt}=reviewed;
    const {rootRaw,enrollmentRaw}=selected.record;
    function current(){
      check(inside,'OWNER_SCOPE_CLOSED');
      selected.verify();
    }
    inside=true;
    try{
      current();
      value=await callback(Object.freeze({plan,receipt,reviewedSource:Buffer.from(selected.source),
        rootRaw,enrollmentRaw,current}));
      current();
    }finally{inside=false;}
    // A consumer may read these public bytes, never edit or substitute
    // any candidate leaf. Recheck the whole output after it returns.
    const after=closeOut(base,d,selected,reply,digest);
    check(same(c,after.result,result)&&sha(c.canonical(plan))===result.prebuildPlanSHA256&&
      sha(file(join(result.candidate,'PREBUILD_SOURCE.json')))===result.prebuildPlanSHA256&&
      sha(c.canonical(receipt))===result.completeSHA256&&
      sha(file(join(result.candidate,'COMPLETE.json')))===result.completeSHA256&&
      sha(file(join(result.candidate,'source-package',loader)))===result.sourceSHA256,
      'OWNER_CALLBACK_CHANGED');
    selected.verify();
  }finally{a.close();}
  save(join(out,'OWNER-RETURN.json'),c.canonical(result));
  return {result,value};
}
if(import.meta.main)try{
  check(process.argv.length===4,'OWNER_USAGE');
  const result=await release(...process.argv.slice(2));
  console.log(JSON.stringify({stage:result.stage,prebuildPlanSHA256:result.prebuildPlanSHA256,...denied}));
}catch(e){
  console.error(JSON.stringify({code:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'OWNER_NOT_COMPLETED',
    operatorReturn:false,...denied}));
  process.exitCode=1;
}
