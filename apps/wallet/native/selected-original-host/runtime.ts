import {
  initializePQNativeRuntime, assertPQNativeRuntimeCurrent, requestPQNativeAppRetire,
  readPQPublicStatus, type PQHeldOperation, type PQPublicOutcome,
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
  if([...children.values()].filter(row=>!row.closed).length>=64)throw Error('PQ_MAIN_RETAINED_CAPACITY');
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
