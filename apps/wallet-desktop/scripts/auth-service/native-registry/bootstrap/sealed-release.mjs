// Privileged inputs arrive only from a separately reviewed, dedicated service
// launcher before any SDK loaders run. No fallback to an app-provided plan,
// predictable wrapping key, raw private-key file or "first run" flag.
import {lstatSync} from 'node:fs';
import {dirname} from 'node:path';
import {canonical,digest,exact,holdFile,fail} from '../scripts/runtime-image-commissioning/protected-inputs.mjs';
import {inspectOriginal,sealFirstPair,validatePlan,importPair} from './sealed-material.mjs';

const ok=(v,code)=>{if(!v)fail('ROLE_CUSTODY_'+code);};
let selected,attempted=false;
function review(pin,action) {
  // A non-root operator must not be able to replace a decision, or to pick its
  // directory. This holds the original file through the entire service window.
  const held=holdFile(pin,{publicOriginal:true,max:16384});
  try{
    for(let p=dirname(pin.path);;p=dirname(p)){
      ok(lstatSync(p).uid===0,'ADMIN_PARENT');
      if(p==='/')break;
    }
    const raw=held.bytes,d=JSON.parse(raw.toString());
    ok(Buffer.from(canonical(d)).equals(raw),'REVIEW_FORMAT');
    exact(d,['version','plan','action','approved','notBeforeMs','expiresAtMs','proposalSHA256','emptyDirectoryCTimeNs']);
    ok(d.version===1&&d.action===action&&d.approved===true&&Number.isSafeInteger(d.notBeforeMs)&&
      Number.isSafeInteger(d.expiresAtMs)&&d.expiresAtMs>d.notBeforeMs&&d.expiresAtMs-d.notBeforeMs<=86400000,
      'REVIEW');
    const plan=d.plan;
    validatePlan(plan);
    const init=action==='seal-first-pair';
    // The pre-approved *empty* directory must still be the exact original
    // before writing. A previous attempt, even if files disappeared, retires
    // this permit. Recovery never invokes provisioning.
    if(init){
      ok(d.proposalSHA256===null&&d.emptyDirectoryCTimeNs===String(lstatSync(plan.directory.path,{bigint:true}).ctimeNs),'FIRST_USE');
    }else ok(d.emptyDirectoryCTimeNs===null&&typeof d.proposalSHA256==='string'&&/^[a-f0-9]{64}$/.test(d.proposalSHA256),'PROPOSAL');
    let floor=d.notBeforeMs;
    const current=()=>{
      held.current();
      validatePlan(plan);
      const now=Date.now();
      ok(Number.isSafeInteger(now)&&now>=floor&&now<d.expiresAtMs,'EXPIRED');
      floor=now;
    };
    current();
    return {plan,current,close:()=>held.close(),proposalSHA256:d.proposalSHA256};
  }catch(e){held.close();throw e;}
}
function unique(){
  ok(!attempted,'ALREADY_SELECTED');
  attempted=true;
}
export function commissionSealedRole(creationApprovalRef,encryptOnly) {
  unique();
  const holder=review(creationApprovalRef,'seal-first-pair');
  try{
    const result=sealFirstPair(holder.plan,encryptOnly);
    holder.current();
    return {proposal:result,proposalSHA256:digest(canonical(result)),issued:false,admitted:false};
  }finally{holder.close();}
}
export function bindSealedRole(releaseApprovalRef,decryptOnly) {
  unique();
  const holder=review(releaseApprovalRef,'use-sealed-pair');
  try{
    const proposal=inspectOriginal(holder.plan);
    ok(digest(canonical(proposal))===holder.proposalSHA256,'PROPOSAL');
    holder.current();
    selected={holder,proposal,decryptOnly};
    return Object.freeze({close(){
      if(selected){selected=undefined;holder.close();}
    }});
  }catch(e){holder.close();throw e;}
}
export function assertRoleCurrent(){
  ok(selected,'NOT_BOUND');
  selected.holder.current();
}
export function openSealedRole(role,purpose,owner,networkId,record,refs,a,b){
  assertRoleCurrent();
  const {holder:{plan},proposal,decryptOnly}=selected;
  ok(role===plan.role&&purpose===plan.purpose&&owner===plan.owner&&networkId===plan.networkId&&
    record.revision===plan.keyVersion&&record.pkA===proposal.participant.pkA&&record.pkB===proposal.participant.pkB&&
    canonical(refs)===canonical(proposal.refs),'SELECTION');
  const left=a.raw,right=b.raw;
  ok(digest(left)===refs.A.sha256&&digest(right)===refs.B.sha256,'SEALED_CHANGED');
  assertRoleCurrent();
  return importPair(plan,decryptOnly,proposal.participant,left,right);
}
// Called by the fixed broker child *before* any request to the system keychain.
// Commissioning and actual use both re-open the exact same decision after IPC.
export function preflightCustody(pin,role,action){
  ok(['seal-first-pair','use-sealed-pair'].includes(action),'ACTION');
  const holder=review(pin,action);
  try{
    ok(holder.plan.role===role,'ROLE');
    if(action==='use-sealed-pair')
      ok(digest(canonical(inspectOriginal(holder.plan)))===holder.proposalSHA256,'PROPOSAL');
    holder.current();
  }finally{holder.close();}
}
