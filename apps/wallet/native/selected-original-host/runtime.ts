import {
  initializePQNativeRuntime, assertPQNativeRuntimeCurrent, requestPQNativeAppRetire,
  readPQPublicStatus, selectOriginalQuery, reviewedPQTransferNetwork, selectOriginalTransfer, type PQIntent, type PQHeldOperation, type PQPublicOutcome,
} from '../../modules/ynx-pq-custody';

// Own only this application's runtime and SAME already-issued Native children.
// No account/reference/provider/slot constructor is supplied by this host.
type Child = {closed:boolean; lastOutcome?:PQPublicOutcome; firstCause?:unknown; failureCount:number};
const children=new Map<PQHeldOperation,Child>();
let bootAttempted=false,closing=false,bootFailed=false,bootError:unknown;
let bootFailureCount=0;
let shutdownFlight:Promise<ReturnType<typeof readPQNativeHostStatus>>|null=null;
let shutdownSettled=false;
let cleanupFlight:Promise<ReturnType<typeof readPQNativeHostStatus>>|null=null;
let appRetireEntered=false;
let appRetireRequested=false,appRetireFailed=false,appRetireError:unknown;

export function readPQNativeHostStatus(){
  return Object.freeze({native:readPQPublicStatus(),bootAttempted,closing,appRetireRequested,
    // App retire is a revocation request, never a completed cleanup receipt.
    cleanupConfirmed:false as const,
    retainedChildren:[...children.values()].filter(row=>!row.closed).length,
    historicalFailures:[...children.values()].reduce((n,row)=>n+row.failureCount,0),
    bootFailed,bootFailureCount,appRetireFailed});
}

export function initializePQNativeHost(){
  if(closing)throw Error('PQ_MAIN_APP_CLOSING');
  if(!bootAttempted){
    bootAttempted=true;
    try{initializePQNativeRuntime();}catch(error){bootFailed=true;bootError=error;bootFailureCount++;}
  }
  // Failed or uncertain initialization is not silently replayed by a rerender.
  return readPQNativeHostStatus();
}

/** Explicit initialization recovery only. The original Native installer/cache
 * still decides whether a prior failed install is safe to resume. */
export function retryPQNativeHostInitialization(){
  if(closing)throw Error('PQ_MAIN_APP_CLOSING');
  if([...children.values()].some(row=>!row.closed))throw Error('PQ_MAIN_CHILDREN_STILL_HELD');
  bootAttempted=true;
  try{initializePQNativeRuntime();bootFailed=false;}
  catch(error){if(bootFailureCount===0)bootError=error;bootFailed=true;bootFailureCount++;}
  return readPQNativeHostStatus();
}

export function assertPQNativeHostCurrent():void{
  if(!bootAttempted||bootFailed||closing)throw Error('PQ_MAIN_RUNTIME_UNAVAILABLE');
  assertPQNativeRuntimeCurrent();
}

// Called only by the future SAME Native receipt-to-slot caller after issuance.
// Tracking an object supplies no permission and never invokes prepare/sign/send.
export function retainIssuedPQOperation(operation:PQHeldOperation):void{
  assertPQNativeHostCurrent();
  if(children.has(operation))return;
  // Closed historical rows preserve metadata but no longer occupy debt slots.
  if([...children.values()].filter(row=>!row.closed).length+(selectionPending?1:0)>=64)throw Error('PQ_MAIN_RETAINED_CAPACITY');
  children.set(operation,{closed:false,failureCount:0});
}

function keep(row:Child,outcome:PQPublicOutcome){
  row.lastOutcome=outcome;
  // A later read failure cannot erase an earlier actual closed witness.
  row.closed=row.closed||outcome.closed===true;
}
function keepCause(row:Child,error:unknown){
  if(row.failureCount===0)row.firstCause=error;
  row.failureCount++;
}

export async function queryRetainedPQOriginal(operation:PQHeldOperation):Promise<PQPublicOutcome>{
  const row=children.get(operation);
  if(!row)throw Error('PQ_MAIN_ORIGINAL_NOT_HELD');
  // Explicit query of this exact child only, including after UNKNOWN cleanup.
  // No replacement reference, preparation, signature or submission is created.
  try{const outcome=await operation.queryOriginal();keep(row,outcome);return outcome;}
  catch(error){keepCause(row,error);throw error;}
}

async function drain(operation:PQHeldOperation,row:Child){
  if(row.closed)return;
  for(const action of ['copyOriginalPublicOutcome','cancel','retire','join','close','copyOriginalPublicOutcome'] as const){
    try{keep(row,await operation[action]());}catch(error){keepCause(row,error);}
    if(row.closed)return action==='close'?row.lastOutcome:undefined;
  }
}

function requestAppRetireAfterChildren(){
  if([...children.values()].some(row=>!row.closed)||appRetireEntered||!bootAttempted)return;
  appRetireEntered=true;
  try{requestPQNativeAppRetire();appRetireRequested=true;}
  catch(error){appRetireFailed=true;appRetireError=error;}
}

/** Actual APP shutdown only. Never call for a project/dialog close, blur,
 * background, or an ordinary React effect cleanup. No sign/send/retry here. */
export function retirePQNativeHostForAppShutdown(){
  if(shutdownFlight)return shutdownSettled?retryPQNativeHostShutdownCleanup():shutdownFlight;
  closing=true;
  // Install the single-flight before executing any child callback, including
  // synchronous throws. Every sibling gets its own complete drain attempt.
  shutdownFlight=Promise.resolve().then(async()=>{
    abortTransfer?.();abortSelection?.();
    if(transferFlight)await transferFlight.catch(()=>{});
    if(selectionFlight)await selectionFlight.catch(()=>{});
    await Promise.all([...children].map(([operation,row])=>drain(operation,row)));
    requestAppRetireAfterChildren();
    return readPQNativeHostStatus();
  }).finally(()=>{shutdownSettled=true;});
  return shutdownFlight;
}

/** Explicit recovery of THIS shutdown's SAME children after unconfirmed
 * cleanup. No new capture, cancellation, signature, submission or reference.
 * Calling during a drain only joins that existing flight. */
export function retryPQNativeHostShutdownCleanup(){
  if(!closing)throw Error('PQ_MAIN_APP_NOT_CLOSING');
  if(!shutdownSettled)return shutdownFlight!;
  if(cleanupFlight)return cleanupFlight;
  cleanupFlight=Promise.resolve().then(async()=>{
    await Promise.all([...children].map(async([operation,row])=>{
      if(row.closed)return;
      for(const action of ['close','copyOriginalPublicOutcome'] as const){
        try{keep(row,await operation[action]());}catch(error){keepCause(row,error);}
        if(row.closed)break;
      }
    }));
    requestAppRetireAfterChildren();
    return readPQNativeHostStatus();
  }).finally(()=>{cleanupFlight=null;});
  return cleanupFlight;
}


export type OriginalObservation=Readonly<{
  networkId:string; requestDigest:string; transactionHash:string|null;
  operationDigest?:string;
  retainedSignature:boolean; submissionEntered:boolean; localResponse:boolean;
  gateway?:'matched'|'unknown';
  gatewayFailure?:'PQ_NATIVE_OPERATION_RETAINED';
  consensusFinality:false; canRetry:false;
}>;
let selectionPending=false;
let abortSelection:(()=>void)|null=null;
let selectionFlight:Promise<OriginalObservation>|null=null;
const digest=(value:unknown):value is string=>typeof value==='string'&&/^0x[0-9a-f]{64}$/.test(value)&&!/^0x0+$/.test(value);
function inspectOriginal(out:PQPublicOutcome,account:string,afterClose=false){
  if(out.version!==1||out.firstCause!==null||out.cleanupCause!==null||out.operationSucceeded!==true||
    out.closed!==afterClose||out.cancelled!==afterClose||out.signEntered!==true||out.restoreEntered!==false||
    out.account!==account||!digest(out.networkId)||!digest(out.requestDigest)||
    (out.transactionHash!==null&&!digest(out.transactionHash))||out.canRetry!==false||
    out.consensusFinality!==false||out.clearsOriginal!==false||
    (out.submitEntered===true?out.state!=='submission-unknown':
      out.submitEntered!==false||!['signing-unknown','signed-unsubmitted'].includes(out.state)))
    throw Error('PQ_ORIGINAL_UNCONFIRMED');
  return {networkId:out.networkId,requestDigest:out.requestDigest,transactionHash:out.transactionHash};
}

// The native picker validates the original network and device registration.
// Never merge this local evidence into a selected network's balance or finality.
// Android cold mode reads the retained submission receipt without writing a query record.
export function querySelectedOriginal(account:string,assertCurrent:()=>void,
    remote?:{prior:OriginalObservation;signal:AbortSignal}):Promise<OriginalObservation>{
  // Snapshot the display constraints before opening a new native selection.
  // They can veto the selection but can never choose a URL, operation or hash.
  const expected=remote&&{...remote.prior},signal=remote?.signal;
  const check=()=>{
    assertCurrent();assertPQNativeHostCurrent();
    if(signal?.aborted||closing)throw Error('PQ_ORIGINAL_STALE');
  };
  if(expected&&(!signal||expected.retainedSignature!==true||expected.submissionEntered!==true||
      !digest(expected.operationDigest)||!digest(expected.transactionHash)||!digest(expected.networkId)||!digest(expected.requestDigest)||
      expected.consensusFinality!==false||expected.canRetry!==false))throw Error('PQ_ORIGINAL_CHANGED');
  check();
  if(!/^0x[0-9a-f]{40}$/.test(account)||transferFlight||selectionFlight||readPQNativeHostStatus().retainedChildren>=64)
    throw Error('PQ_ORIGINAL_SELECTION_UNAVAILABLE');
  selectionPending=true;
  const run=async():Promise<OriginalObservation>=>{
    check();
    const op=await selectOriginalQuery();
    // Even failed preparation returns a real child. Adopt it before observing
    // a lock, shutdown or account change. Shutdown joins this flight first.
    selectionPending=false;
    if(children.has(op))throw Error('PQ_ORIGINAL_ALREADY_HELD');
    const row:Child={closed:false,failureCount:0};
    children.set(op,row);
    let result:OriginalObservation;
    let gatewayFailure:OriginalObservation['gatewayFailure'];
    let verifyClose:((last:PQPublicOutcome)=>void)|undefined;
    let closed:PQPublicOutcome|undefined;
    let cancellation:Promise<void>|undefined,stopped=false;
    const stop=()=>{
      if(stopped)return;
      stopped=true;
      try{cancellation=op.cancel().then(out=>keep(row,out),error=>keepCause(row,error))}
      catch(error){keepCause(row,error)}
    };
    try{
      check();
      const first=await op.copyOriginalPublicOutcome();check();
      const prior=inspectOriginal(first,account);
      if(expected&&(first.submitEntered!==true||prior.networkId!==expected.networkId||
        prior.transactionHash!==expected.transactionHash||prior.requestDigest!==expected.requestDigest))
        throw Error('PQ_ORIGINAL_CHANGED');
      const out=await queryRetainedPQOriginal(op);check();
      const current=inspectOriginal(out,account);
      if(out.queryEntered!==true||current.networkId!==prior.networkId||current.requestDigest!==prior.requestDigest||
        (prior.transactionHash!==null&&current.transactionHash!==prior.transactionHash)||
        first.submitEntered!==out.submitEntered)throw Error('PQ_ORIGINAL_CHANGED');
      const retained=out.storageConfirmed===true&&out.memberRetained===true;
      if(!out.submitEntered&&(!retained||out.state!=='signed-unsubmitted'))throw Error('PQ_ORIGINAL_UNCONFIRMED');
      // When the original submission response is absent, the native journal
      // must independently supply the same original Member hash at both reads.
      if(out.submitEntered&&out.queryObserved!==true&&
        (out.queryObserved!==false||!prior.transactionHash||out.storageConfirmed!==true))
        throw Error('PQ_ORIGINAL_UNCONFIRMED');
      // Only a successful native V2 read can supply an original-operation
      // digest. Older local records remain readable without remote access.
      const operationDigest=retained&&digest(out.operationDigest)?out.operationDigest:undefined;
      // A late receipt may appear. Losing one already observed on this
      // operation makes the re-selection inconsistent. Keep the prior view
      // and stop before any network lookup.
      if(expected&&(operationDigest!==expected.operationDigest||
        (expected.localResponse&&out.queryObserved!==true)))throw Error('PQ_ORIGINAL_CHANGED');
      let gateway:'matched'|'unknown'|undefined;
      if(expected&&signal){
        if(!retained||!out.submitEntered||typeof op.checkSubmittedNetwork!=='function')
          throw Error('PQ_ORIGINAL_UNCONFIRMED');
        abortSelection=stop;signal.addEventListener('abort',stop);
        check();
        const verify=(last:PQPublicOutcome,afterClose=false)=>{
          const after=inspectOriginal(last,account,afterClose);
          if(last.queryEntered!==true||last.submitEntered!==true||last.storageConfirmed!==true||last.memberRetained!==true||
            last.operationDigest!==operationDigest||last.queryObserved!==out.queryObserved||after.transactionHash!==current.transactionHash||
            after.requestDigest!==current.requestDigest||after.networkId!==current.networkId||
            (gatewayFailure&&(last.primitiveStatus!==0||last.primitiveCleanup!==2)))
            throw Error('PQ_ORIGINAL_CHANGED');
        };
        // A synchronous bridge failure gives no evidence of worker delivery.
        const pending=op.checkSubmittedNetwork();
        let observed=false;
        try{observed=await pending}
        catch(error){
          // JSI reports an interrupted worker call, not its cause or closure.
          // Keep only a newly found local ACK, never a network observation.
          if(error!=='PQ_NATIVE_OPERATION_RETAINED'||expected.localResponse!==false||
              out.queryObserved!==true||out.primitiveStatus!==0||out.primitiveCleanup!==2)throw error;
          gatewayFailure='PQ_NATIVE_OPERATION_RETAINED';
          check();
          // On this exact child queryEntered is already true. CustodySession
          // rechecks current, then returns cached querySucceeded_ without a
          // second journal read, selection or gateway request.
          const cached=await queryRetainedPQOriginal(op);check();verify(cached);
          verifyClose=last=>verify(last,true);
        }
        check();
        const last=await op.copyOriginalPublicOutcome();check();verify(last);
        gateway=observed===true?'matched':'unknown';
      }
      result=Object.freeze({...current,...(operationDigest?{operationDigest}:{}),...(gateway?{gateway}:{}),...(gatewayFailure?{gatewayFailure}:{}),retainedSignature:retained,submissionEntered:out.submitEntered,
        localResponse:out.submitEntered&&out.queryObserved===true,consensusFinality:false,canRetry:false});
    }catch(error){throw gatewayFailure??error}
    finally{
      signal?.removeEventListener('abort',stop);abortSelection=null;
      if(cancellation)await cancellation;
      closed=await drain(op,row);
      if(row.closed&&!row.failureCount&&!row.lastOutcome?.cleanupCause)children.delete(op);
    }
    try{
      check();
      if(!row.closed||row.failureCount||row.lastOutcome?.cleanupCause!==null)throw Error('PQ_ORIGINAL_CLOSE_UNCONFIRMED');
      if(gatewayFailure){
        if(!closed||!verifyClose)throw gatewayFailure;
        verifyClose(closed);
      }
    }catch(error){throw gatewayFailure??error}
    return result;
  };
  selectionFlight=Promise.resolve().then(run).finally(()=>{selectionFlight=null;selectionPending=false});
  return selectionFlight;
}

// A network pin is only a prerequisite for review. It conveys no approval.
export function selectedTransferNetwork(){
  try{assertPQNativeHostCurrent();return reviewedPQTransferNetwork()}catch{return null}
}
export type SignedTransferView=Readonly<{requestDigest:string;transactionHash:string|null;networkId:string}>;
type TransferOutcome=SignedTransferView&Readonly<{state:'submission-unknown';consensusFinality:false;canRetry:false}>;
let transferFlight:Promise<TransferOutcome>|null=null;
let abortTransfer:(()=>void)|null=null;
function exactTransfer(out:PQPublicOutcome,intent:PQIntent,stage:'prepared'|'signed-unsubmitted'|'submission-unknown',prior?:SignedTransferView):SignedTransferView{
  const signed=stage!=='prepared';
  if(out.version!==1||out.firstCause!==null||out.cleanupCause!==null||out.cancelled!==false||
    out.closed!==false||out.operationSucceeded!==true||out.restoreEntered!==false||out.queryEntered!==false||
    out.account!==intent.from||out.networkId!==intent.network||out.state!==stage||
    out.reviewAvailable!==true||out.signEntered!==signed||out.submitEntered!==(stage==='submission-unknown')||
    out.canRetry!==false||out.consensusFinality!==false||out.clearsOriginal!==false||!digest(out.requestDigest)||
    (out.transactionHash!==null&&!digest(out.transactionHash))||
    (prior&&(out.requestDigest!==prior.requestDigest||(prior.transactionHash!==null&&prior.transactionHash!==out.transactionHash)))||
    (signed&&(out.storageConfirmed!==true||out.memberRetained!==true||out.primitiveStatus!==0||out.primitiveCleanup!==2)))
      throw Error('PQ_ORIGINAL_TRANSFER_UNCONFIRMED');
  return Object.freeze({requestDigest:out.requestDigest,transactionHash:out.transactionHash,networkId:out.networkId});
}

// No signed bytes leave Native. The second gesture is delivered only while
// holding this exact child. Closing a view never creates a new submission.
export function reviewSelectedTransfer(input:PQIntent,assertCurrent:()=>void,signal:AbortSignal,
    onSigned:(evidence:SignedTransferView,requestSend:()=>void)=>void):Promise<TransferOutcome>{
  if(transferFlight||selectionFlight||readPQNativeHostStatus().retainedChildren>=64)
    throw Error('PQ_TRANSFER_BUSY');
  const intent=Object.freeze({...input});
  let cancelled=false,child:PQHeldOperation|undefined,release:((send:boolean)=>void)|undefined;
  // Android runs the account picker and protected confirmation before
  // delivering the held child. This hook revokes just that pending selection.
  // Its return (or failure on an older bridge) never acknowledges closure.
  let pendingSelection:(Promise<PQHeldOperation>&{cancelPendingSelection?:()=>void})|undefined;
  const stopSelecting=()=>{
    try{pendingSelection?.cancelPendingSelection?.()}catch{/* still adopt and drain the original */}
  };
  let cancellation:Promise<void>|undefined;
  const stop=()=>{
    if(cancelled)return;
    cancelled=true;
    release?.(false);
    stopSelecting();
    if(child){
      const op=child;
      const row=children.get(op)!;
      try{cancellation=op.cancel().then(out=>keep(row,out),error=>keepCause(row,error))}
      catch(error){keepCause(row,error)}
    }
  };
  const check=()=>{
    assertCurrent();
    if(cancelled||signal.aborted||closing||!intent.network||intent.network!==selectedTransferNetwork())
      throw Error('PQ_TRANSFER_STALE');
  };
  check();selectionPending=true;abortTransfer=stop;
  signal.addEventListener('abort',stop);
  const run=async():Promise<TransferOutcome>=>{
    check();
    const selection=selectOriginalTransfer(intent);
    pendingSelection=selection;
    if(cancelled)stopSelecting(); // reentrant abort during native preparation
    let op:PQHeldOperation;
    try{op=await selection}finally{pendingSelection=undefined}
    selectionPending=false;
    if(children.has(op))throw Error('PQ_ORIGINAL_ALREADY_HELD');
    const row:Child={closed:false,failureCount:0};children.set(op,row);child=op;
    let result:TransferOutcome;
    try{
      check();
      const first=await op.captureOriginalReview();check();
      const reviewed=exactTransfer(first,intent,'prepared');
      const outcome=await op.signOnce();check();
      const signed=exactTransfer(outcome,intent,'signed-unsubmitted',reviewed);
      const send=await new Promise<boolean>(resolve=>{
        release=resolve;
        onSigned(signed,()=>{if(!cancelled&&!signal.aborted)resolve(true)});
      });
      release=undefined;check();
      if(!send)throw Error('PQ_TRANSFER_CLOSED');
      const submitted=await op.submitSignedOnce();check();
      const observed=exactTransfer(submitted,intent,'submission-unknown',signed);
      result=Object.freeze({...observed,state:'submission-unknown',canRetry:false,consensusFinality:false});
    }finally{
      child=undefined;release=undefined;
      if(cancellation)await cancellation;
      await drain(op,row);
      if(row.closed&&!row.failureCount&&!row.lastOutcome?.cleanupCause)children.delete(op);
    }
    check();
    if(!row.closed||row.failureCount||row.lastOutcome?.cleanupCause!==null)throw Error('PQ_ORIGINAL_CLOSE_UNCONFIRMED');
    return result;
  };
  transferFlight=Promise.resolve().then(run).finally(()=>{
    signal.removeEventListener('abort',stop);selectionPending=false;abortTransfer=null;transferFlight=null;
  });
  return transferFlight;
}
