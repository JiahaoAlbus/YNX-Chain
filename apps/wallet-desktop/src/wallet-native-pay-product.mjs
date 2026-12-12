const fail=code=>{throw Object.assign(Error(code),{code});};
// The private client selects a bill operation by map key. Check the echoed
// native hash in its summary too, before making the original visible to IPC.
function assertOriginalRead(input,result){
  if(result?.ok===false||!['recover','recover-archive'].includes(input?.action))return;
  const archive=input.action==='recover-archive';
  const fields=archive?['productId','sourceOrder','merchant','invoiceId','nativeHash']:['merchant','invoiceId'];
  const original=archive?result?.archiveReceipt:result?.bill;
  if(result?.queryOnly!==true||result.canRetry!==false||result.approvalRequired!==false||result.walletRequest||
     !/^0x[0-9a-f]{64}$/.test(input.nativeHash??'')||result.reference?.nativeHash!==input.nativeHash||
     fields.some(field=>result.reference?.[field]!==input[field]||original?.[field]!==input[field])||
     (!archive&&(!Array.isArray(result.operations)||result.operations.filter(row=>row?.nativeHash===input.nativeHash).length!==1))){
    fail('NATIVE_PAY_MAIN_ORIGINAL_READ_CHANGED');
  }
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
