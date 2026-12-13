const fail=code=>{throw Object.assign(Error(code),{code});};
// Bind the exact read result before exposing it through IPC. The whole
// archive GET has no hash. It is scoped to the same order AND invoice.
function assertOriginalRead(input,result){
  if(!['recover','recover-archive','reconcile-archive'].includes(input?.action))return;
  const changed=()=>fail('NATIVE_PAY_MAIN_ORIGINAL_READ_CHANGED');
  if(result?.walletRequest||result?.approvalRequired===true)changed();
  if(result?.ok===false)return;
  const aggregate=input.action==='reconcile-archive',bill=input.action==='recover';
  const fields=bill?['merchant','invoiceId']:['productId','sourceOrder','merchant','invoiceId'];
  const original=bill?result?.bill:aggregate?result?.reconciliation:result?.archiveReceipt;
  if(result?.queryOnly!==true||result.canRetry!==false||result.approvalRequired!==false||
     fields.some(field=>result.reference?.[field]!==input[field]||original?.[field]!==input[field]))changed();
  if(aggregate){
    if(result.reference?.nativeHash!==undefined||original?.version!=='ynx.pay.native.archive-reconciliation/v1'||
       original.queryOnly!==true||original.canRetry!==false||original.dataOnly!==true||
       original.SourceAdmission!==false||original.nativeGrant!==false||
       !Array.isArray(original.receipts)||original.receipts.some(row=>fields.some(key=>row?.[key]!==input[key]))||
       !Array.isArray(original.pendingOriginals)||original.completeKnownOriginals!==(original.pendingOriginals.length===0)||
       (!original.completeKnownOriginals&&(result.outcomeUnknown!==true||result.recoveryOnly!==true)))changed();
    return;
  }
  if(!/^0x[0-9a-f]{64}$/.test(input.nativeHash??'')||result.reference?.nativeHash!==input.nativeHash||
     (bill?(!Array.isArray(result.operations)||result.operations.filter(row=>row?.nativeHash===input.nativeHash).length!==1)
          :original?.nativeHash!==input.nativeHash))changed();
}
// P06 owns orchestration. Main only publishes its SAME pending request into
// the existing approval UI; summary DATA never becomes an approval packet.
export function createWalletNativePayProduct({entry,getMain,getGuard,publishReview}){
  let closing=false;const active=new Set();
  async function invoke(input,original){
    if(closing)fail('NATIVE_PAY_MAIN_CLOSING');
    const guard=getGuard(),main=getMain();
    const current=()=>{guard.assert();if(original&&original.assertHostCurrent()!==undefined)fail('NATIVE_PAY_MAIN_HOST_CURRENT_RESULT');};
    current();let pending;const ticket={};active.add(ticket);
    try{
      const result=await (original?entry.invokeOriginalOrderResult(input,original.operation,current):entry.invoke(input));
      if(!original){guard.assert();assertOriginalRead(input,result);}
      if(result?.walletRequest){
        const id=result.walletRequest.id;
        const candidate=main.pendingRequests().find(request=>request.id===id);
        if(!candidate||candidate.review?.account!==guard.account||!['ynx_signPQNativeAction','ynx_broadcastPQNativeAction'].includes(candidate.method)||result.walletRequest.method!==candidate.method)fail('NATIVE_PAY_MAIN_REVIEW_CHANGED');
        pending=candidate;current();publishReview(candidate);
      }
      current();return result;
    }catch(cause){
      if(pending)try{main.expire(pending.id);}catch{/* original failure wins; existing Main retains any cleanup debt */}
      throw cause;
    }finally{active.delete(ticket);}
  }
  return Object.freeze({
    status:()=>entry.status(),
    cancel:()=>entry.cancel(),
    assertSafeToClose(){closing=true;if(active.size)fail('NATIVE_PAY_MAIN_OPERATION_PENDING');entry.assertSafeToClose?.();},
    invoke(input){return invoke(input);},
    invokeOriginalOrderResult(input,operation,assertHostCurrent){
      if(arguments.length!==3||typeof operation!=='string'||!/^npi_[0-9a-f]{48}$/.test(operation)||typeof assertHostCurrent!=='function')fail('NATIVE_PAY_MAIN_ORIGINAL_ORDER_REQUIRED');
      return invoke(input,{operation,assertHostCurrent});
    },
  });
}
export function installWalletNativePayProductIPC({handleWalletIPC,safeIPC,sensitiveIPC,service}){
  handleWalletIPC('wallet:native-pay-status',()=>safeIPC(()=>service.status()));
  handleWalletIPC('wallet:native-pay-invoke',(_event,input)=>sensitiveIPC(()=>service.invoke(input)));
  handleWalletIPC('wallet:native-pay-cancel',()=>safeIPC(()=>service.cancel()));
}
