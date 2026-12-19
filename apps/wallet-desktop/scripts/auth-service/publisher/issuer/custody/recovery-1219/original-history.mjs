// Public checks shared by the fixed, read-only custodian and non-authorizing
// tests. A retained result is evidence for one operation, never a capability.
import {check,sha} from '../../../../commissioning/stage.mjs';
import {readDeviceOriginal} from '../../device.mjs';
import {validatePlan,status} from '../../original.mjs';
import {ledger} from '../../ledger.mjs';

export function requireWindow(ctx,window,operationDigest,policy,gid,now){
  ctx.exact(window,['version','purpose','operationDigest','operationId','reviewDigest',
    'socketGroup','startsAt','expiresAt']);
  check(window.version===1&&window.purpose==='ynx-wallet-publisher-original-lookup-only/v1'&&
    window.operationDigest===operationDigest&&window.operationId===policy.selection.operationId&&
    window.reviewDigest===policy.selection.reviewDigest&&window.socketGroup===gid&&
    Number.isSafeInteger(gid)&&gid>0,'HISTORY_SCOPE');
  check(Number.isSafeInteger(window.startsAt)&&Number.isSafeInteger(window.expiresAt)&&
    window.startsAt>0&&window.startsAt<=now&&now<window.expiresAt&&
    window.expiresAt-window.startsAt<=86400000,'HISTORY_WINDOW');
}

// No caller-selected DB creation or resumption. Both the primary and
// independent ledgers must still identify the same pre-bound operation.
export function inspectOriginal(ctx,path,policy,device,root,plan,current){
  current();
  const {selection}=policy,adminDigest=sha(ctx.canonical(policy));
  validatePlan(ctx,policy,root,plan,policy.ledger);
  ctx.exact(device,['version','purpose','adminDigest','ledger']);
  check(device.version===1&&device.purpose==='ynx-wallet-publisher-independent-custody/v1'&&
    device.adminDigest===adminDigest&&policy.ledger.path!==path&&device.ledger.path===path,'HISTORY_CUSTODY');
  const db=ledger(path,true);
  try{
    check(ctx.canonical(device.ledger)===ctx.canonical(db.id),'HISTORY_DEVICE_LEDGER');
    const op=db.read(selection.operationId);
    check(!op.withdrawn&&op.adminDigest===adminDigest&&
      ctx.canonical(op.review)===ctx.canonical(plan)&&ctx.canonical(op.selection)===ctx.canonical(selection)&&
      Number.isSafeInteger(op.plannedAt)&&Number.isSafeInteger(op.confirmedAt)&&
      op.plannedAt<=op.confirmedAt&&op.confirmedAt<plan.issuedAt,'HISTORY_PREBIND');
    check(op.receipt!==null||op.role===null,'HISTORY_ROLE_NEEDS_RECEIPT');
    for(const phase of ['receipt','role']){
      const claim=op[phase];
      if(claim===null)continue;
      check(claim&&Number.isSafeInteger(claim.claimedAt)&&claim.claimedAt>=op.confirmedAt&&
        /^[a-f0-9]{64}$/.test(claim.readbackDigest)&&
        (claim.original===null?claim.recordedAt===undefined:
          Number.isSafeInteger(claim.recordedAt)&&claim.recordedAt>=claim.claimedAt),
        'HISTORY_INTEGRITY');
      const result=readDeviceOriginal(ctx,db,policy,root,current,{
        operationId:selection.operationId,reviewDigest:selection.reviewDigest,adminDigest,
        phase,requestDigest:claim.requestDigest,action:'lookup-original',readback:null
      });
      check(ctx.canonical(result.original)===ctx.canonical(claim.original),'HISTORY_CHANGED');
    }
    const summary=status(ctx,op,root,selection.reviewDigest,Date.now());
    current();
    check(ctx.canonical(db.read(selection.operationId))===ctx.canonical(op),'HISTORY_CHANGED');
    current();
    return Object.freeze({state:summary.state,receiptClaimed:!!op.receipt,roleClaimed:!!op.role,
      receiptRetained:!!summary.receipt,roleRetained:!!summary.role,expired:summary.expired,
      outstanding:summary.outstanding,latestVerified:false,admitted:false,signingAvailable:false});
  }finally{db.close();}
}
