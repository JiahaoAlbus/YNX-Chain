import {
  initializePQNativeRuntime, assertPQNativeRuntimeCurrent, requestPQNativeAppRetire,
  readPQPublicStatus, selectOriginalQuery, type PQHeldOperation, type PQPublicOutcome,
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
    if(row.closed)break;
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
  retainedSignature:boolean; submissionEntered:boolean; localResponse:boolean;
  consensusFinality:false; canRetry:false;
}>;
let selectionPending=false;
let selectionFlight:Promise<OriginalObservation>|null=null;
const digest=(value:unknown):value is string=>typeof value==='string'&&/^0x[0-9a-f]{64}$/.test(value)&&!/^0x0+$/.test(value);
function inspectOriginal(out:PQPublicOutcome,account:string){
  if(out.version!==1||out.firstCause!==null||out.cleanupCause!==null||out.operationSucceeded!==true||
    out.closed!==false||out.cancelled!==false||out.signEntered!==true||out.restoreEntered!==false||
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
// A retained submission receipt may be checkpointed locally by Native.
export function querySelectedOriginal(account:string,assertCurrent:()=>void):Promise<OriginalObservation>{
  const check=()=>{assertCurrent();assertPQNativeHostCurrent()};
  check();
  if(!/^0x[0-9a-f]{40}$/.test(account)||selectionFlight||readPQNativeHostStatus().retainedChildren>=64)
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
    try{
      check();
      const first=await op.copyOriginalPublicOutcome();check();
      const prior=inspectOriginal(first,account);
      const out=await queryRetainedPQOriginal(op);check();
      const current=inspectOriginal(out,account);
      if(out.queryEntered!==true||current.networkId!==prior.networkId||current.requestDigest!==prior.requestDigest||
        (prior.transactionHash!==null&&current.transactionHash!==prior.transactionHash)||
        first.submitEntered!==out.submitEntered)throw Error('PQ_ORIGINAL_CHANGED');
      const retained=out.storageConfirmed===true&&out.memberRetained===true;
      if(!out.submitEntered&&(!retained||out.state!=='signed-unsubmitted'))throw Error('PQ_ORIGINAL_UNCONFIRMED');
      result=Object.freeze({...current,retainedSignature:retained,submissionEntered:out.submitEntered,
        localResponse:out.submitEntered&&out.queryObserved===true,consensusFinality:false,canRetry:false});
    }finally{
      await drain(op,row);
      if(row.closed&&!row.failureCount)children.delete(op);
    }
    check();
    if(!row.closed||row.failureCount||row.lastOutcome?.cleanupCause!==null)throw Error('PQ_ORIGINAL_CLOSE_UNCONFIRMED');
    return result;
  };
  selectionFlight=Promise.resolve().then(run).finally(()=>{selectionFlight=null;selectionPending=false});
  return selectionFlight;
}
