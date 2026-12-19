import { Transaction, formatEther } from "ethers";
import { types as nativeTypes } from 'node:util';
import { assertSameCapabilities, assertCompatibleIntentCapabilities, capabilityError } from "./rpc-capabilities.mjs";
import { parseDurabilityModel, parseDurabilityProof, validateDurableReceipt } from "./transaction-durability.mjs";
import { CANONICAL_RPC_URL } from "./rpc.mjs";
import {originalRetention,originalStorageCause} from "./transaction-intent-store.mjs";
import {parsePQReadResponse} from './wallet-pq-submission-evidence.mjs';
import {PQ_ORIGINAL_KINDS} from './wallet-pq-intent-record.mjs';
import {observePQTypedOriginalQuery} from './wallet-pq-typed-original.mjs';
import {parsePQTransferPreviewIntent} from './wallet-pq-transfer-preview.mjs';
import {parsePQEthereumValuePreparation,pqEthereumOriginalFacts} from './wallet-pq-ethereum-value-original.mjs';
import {parsePQTypedPreparation} from './wallet-pq-typed-preparation.mjs';

const HASH = /^0x[0-9a-f]{64}$/;
function originalRpcFailureData(error){
  if(!error||typeof error!=='object'||nativeTypes.isProxy(error))return null;
  const data=Object.getOwnPropertyDescriptor(error,'data');
  if(!data||!Object.hasOwn(data,'value')||!data.value||typeof data.value!=='object'||nativeTypes.isProxy(data.value))return null;
  const descriptors=Object.getOwnPropertyDescriptors(data.value),entries=[];
  for(const [key,descriptor] of Object.entries(descriptors)){
    if(!Object.hasOwn(descriptor,'value'))return null;
    if(descriptor.enumerable)entries.push([key,descriptor.value]);
  }
  return Object.fromEntries(entries);
}
const failure = (code, message, data = {}) => Object.assign(capabilityError(code, message), { data: { code, ...data } });
function unknownSigning(account,marker,heldLocally=false){
  const row={hash:null,account,status:'signing_unknown',canRetryExact:false,to:null,amount:null,signingUnknown:true};
  if(['pq-revocation','pq-migration','pq-account-initial'].includes(marker?.kind)&&marker.operationId)row.signingOperation=Object.freeze({kind:marker.kind,operationId:marker.operationId});
  if(marker&&(Object.hasOwn(marker,'pqMemberUnverified')||Object.hasOwn(marker,'pqRequestUnverified')||marker.pqMigrationParts&&Object.keys(marker.pqMigrationParts).length))row.unverifiedResultInMemory=true;
  if(marker?.kind==='pq-transfer'&&marker.intent){
    const intent=parsePQTransferPreviewIntent(marker.intent,account);
    if(marker.v2Original&&marker.operationId===intent.id){
      // readInterruptedTransfer refuses while this store holds the original.
      // Only an unresolved disk marker without a local owner is queryable.
      if(heldLocally)row.originalReadHeld=true;
      else row.originalQuery=Object.freeze({operationId:intent.id,queryOnly:true,hash:marker.originalReadHash??null});
    }
    // The saved pre-sign preview does not prove that signing failed or never
    // occurred. Expose only original intent DATA, never its old signed:false
    // flag as the outcome of a possibly-entered Native call.
    row.signingIntent=Object.freeze({operationId:intent.id,networkId:intent.networkId,nativeChainId:intent.nativeChainId,recipient:intent.recipient,amountAtoms:intent.amount,feeAtoms:intent.fee,nonce:intent.nonce});
  }
  if(marker?.kind==='pq-ethereum-value'&&marker.intent){
    const intent=parsePQEthereumValuePreparation(marker.intent,account),review=intent.review;
    const price=review.txType===2?review.maxFeePerGas:review.gasPrice;
    row.signingIntent=Object.freeze({operationId:intent.operationId,networkId:intent.networkId,nativeChainId:'6423',recipient:review.to,amountAtoms:review.value,feeAtoms:(BigInt(review.gasLimit)*BigInt(price)).toString(),nonce:intent.signingSnapshot.ledgerNonce});
  }
  if(marker?.kind==='pq-typed-action'&&marker.intent)row.typedSigningIntent=parsePQTypedPreparation(marker.intent,account);
  return Object.freeze(row);
}
function localPendingRow(account,local){
  if(PQ_ORIGINAL_KINDS.includes(local?.kind)&&!local.pq)return unknownSigning(account,local,true);
  if(PQ_ORIGINAL_KINDS.includes(local?.kind)&&local.pq)return {hash:local.pq.hash,account,kind:local.kind,operationId:local.pq.operationId,...(local.kind==='pq-ethereum-value'?{ethereumIntent:pqEthereumOriginalFacts(local.pq)}:{}),status:'pq-save-unconfirmed',canRetryExact:false};
  if(local?.kind==='native'&&local.native){const record=local.native;return {hash:record.hash,account,status:'signed_unpersisted',canRetryExact:false,to:record.transaction.to,amount:formatEther(record.transaction.value),localRetention:originalRetention(local)};}
  if(local?.kind==='native')return unknownSigning(account,null);
  return null;
}

// V2 stores exact signed bytes in the private local journal before any POST.
// Neither public UI rows nor errors expose those replayable bytes.
export class TransactionSubmissions {
  #records = new Map();
  #busy = new Set();
  #archiveReads = new Set();
  #coldReads = new Set();
  #listRequests = new Map();
  #savedOnly = new Map();
  #heldReceipts = new Map();
  #heldRejections = new Map();
  assertSafeToClose(){if(this.#busy.size)throw failure("TRANSACTION_OPERATION_PENDING","Wait for the original transaction operation to finish.");if(this.#heldRejections.size){const held=this.#heldRejections.values().next().value,error=failure('TRANSACTION_REJECTION_SAVE_UNCONFIRMED','Keep the original rejection and local journal until recovery completes.');Object.defineProperties(error,{cause:{value:held.first},cleanupCause:{value:held.cleanup}});throw error;}if(this.#heldReceipts.size){const error=failure("TRANSACTION_RECEIPT_SAVE_UNCONFIRMED","Keep the original receipt until local recovery completes."),held=this.#heldReceipts.values().next().value;if(held.firstPresent)Object.defineProperty(error,"cause",{value:held.firstCause});throw error;}}
  constructor({ provider, capabilities, verifyChain, intentStore, pqReadOriginal = null, pqReadTypedOriginal = null }) { this.provider = provider; this.capabilities = capabilities; this.verifyChain = verifyChain; this.intentStore = intentStore; this.pqReadOriginal = pqReadOriginal; this.pqReadTypedOriginal = pqReadTypedOriginal; }
  // Main-owned fixed producer transport only. This is a read observation,
  // never a broadcast, retry capability or journal-resolution operation.
  async checkPQ(hash, account, guard) {
    if (!HASH.test(hash ?? '') || !/^0x[0-9a-f]{40}$/.test(account ?? '') || guard?.account !== account || typeof guard?.assert !== 'function') throw failure('PQ_READ_BINDING_REQUIRED', 'Unlock the original account before checking this PQ original.');
    guard.assert();
    return this.#exclusive(account, async () => {
      guard.assert();
      const typed=await this.intentStore?.inspectPQTypedOriginal?.(account,hash,()=>guard.assert());
      guard.assert();if(typed){
        if(typeof this.pqReadTypedOriginal!=='function'||typeof this.intentStore?.readPQOriginals!=='function'||typeof this.intentStore?.withPQReadObservation!=='function')throw failure('PQ_READ_SOURCE_UNAVAILABLE','The original typed read channel is unavailable. Keep the original.');
        return this.intentStore.withPQReadObservation(account,hash,()=>guard.assert(),async()=>{
        const prior=await this.intentStore.readPQProgress(account,hash,()=>guard.assert());guard.assert();
        if(['finalized-succeeded','finalized-rejected'].includes(prior.status))throw failure('PQ_READ_ALREADY_FINALIZED','The original is already retained in terminal history; do not start a replacement observation.');
        const originals=await this.intentStore.readPQOriginals(account,()=>guard.assert());guard.assert();
        const saved=originals.find(row=>row.account===account&&row.hash===hash&&row.kind==='pq-typed-action');
        if(!saved)throw failure('TRANSACTION_INTENT_REQUIRED','The retained original typed record is required.');
        const read=async(...args)=>{let captured=false;const response=await this.pqReadTypedOriginal(...args,async response=>{if(captured)throw failure('PQ_READ_CAPTURE_DUPLICATE','Keep the original typed response.');captured=true;await this.intentStore.savePQTypedReadResult(account,hash,response);});if(!captured)throw failure('PQ_READ_CAPTURE_REQUIRED','The original typed response must be retained before observation.');return response;};
        const result=await observePQTypedOriginalQuery(saved,read,()=>guard.assert());guard.assert();
        const progress=await this.intentStore.readPQProgress(account,hash,()=>guard.assert());guard.assert();
        const known={'inclusion-observed':'typed-commit-observed','rejection-observed':'typed-rejection-observed'}[progress.status];
        return Object.freeze({...result,outcome:known??result.outcome,status:'pq-'+progress.status});
        });
      }
      if (typeof this.intentStore?.readPQOriginals !== 'function' || typeof this.pqReadOriginal !== 'function') throw failure('PQ_READ_SOURCE_UNAVAILABLE', 'The fixed PQ producer read channel is not available. Preserve the original.');
      const originals = await this.intentStore.readPQOriginals(account, () => guard.assert());
      guard.assert();
      const original = originals.find(row => row.hash === hash && row.account === account);
      if (!original) throw failure('TRANSACTION_INTENT_REQUIRED', 'A matching retained PQ original is required.');
      // Only the hash leaves custody. Replayable wire bytes stay in main.
      const response = await this.pqReadOriginal(hash);
      guard.assert();
      const observation = parsePQReadResponse(original, response?.status, response?.text);
      guard.assert();
      return observation;
    });
  }
  async #intents() {
    if (!this.intentStore) throw failure("TRANSACTION_JOURNAL_UNAVAILABLE", "A durable transaction journal is required before signing or broadcasting.");
    return this.intentStore.snapshot();
  }
  async #boundedOriginalRead(action,reads=this.#archiveReads,{recheck=false}={}){
    // An optional archive can stall beyond its deadline. Its slots must
    // not hide a readable cold marker. Charge each recheck to exactly one
    // existing pool and keep the two-recheck limit across both pools.
    if(recheck&&reads.size>=2)reads=this.#coldReads;
    if(reads.size>=2||recheck&&[...this.#archiveReads,...this.#coldReads].filter(token=>token.recheck).length>=2)
      return {complete:false,error:failure('TRANSACTION_PENDING_READ_BUSY','Earlier original journal reads are still running. Preserve the original records.')};
    const token={recheck};reads.add(token);
    try{
      let physical;
      try{physical=Promise.resolve(action());}catch(error){reads.delete(token);throw error;}
      physical.then(()=>reads.delete(token),()=>reads.delete(token));
      let timer;const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(failure('TRANSACTION_PENDING_READ_TIMEOUT','Original journal read timed out. Preserve the original records.')),2000);timer?.unref?.();});
      try{return {complete:true,value:await Promise.race([physical,deadline])};}finally{clearTimeout(timer);}
    }catch(error){return {complete:false,error};}
  }
  async #withArchivedPQ(account,row,local,preparation=null,revision){
    let archived=[];
    // A held original must remain visible even if a separate history read is
    // unavailable or hangs. A UI deadline cannot cancel physical I/O: retain
    // at most two read slots until their underlying promises settle.
    if(typeof this.intentStore?.pqSummaries==='function'){
      const result=await this.#boundedOriginalRead(()=>this.intentStore.pqSummaries(account)),summaries=result.value;
      try{if(result.complete&&Array.isArray(summaries))archived=summaries.filter(item=>item.account===account&&item.hash!==row.hash&&['pq-finalized-succeeded','pq-finalized-rejected'].includes(item.status)&&item.resultStorageConfirmed===true&&item.resultHeldInMemory===false&&item.consensusFinality===true&&item.nativeGrant===false&&item.canRetryExact===false);}catch{/* Keep the original when archive data cannot be projected. */}
    }
    const assertLocal=()=>{if(this.intentStore?.originalOwnerRevision?.(account)!==revision||this.intentStore?.localOriginal?.(account)!==local||preparation===null&&local&&JSON.stringify(localPendingRow(account,local))!==JSON.stringify(row))throw failure('TRANSACTION_PENDING_SNAPSHOT_CHANGED','Refresh the original transaction records.');};
    assertLocal();
    if(preparation!==null){
      const recheck=await this.#boundedOriginalRead(()=>this.intentStore.unresolvedPreparation(account),this.#archiveReads,{recheck:true});
      assertLocal();
      // If the cold marker cannot be rechecked, retain only generic UNKNOWN.
      // Neither an old intent nor separately read history can be trusted as a
      // current snapshot, and no unfinished physical read has been cancelled.
      if(!recheck.complete)return [unknownSigning(account,null)];
      if(JSON.stringify(recheck.value)!==JSON.stringify(preparation))throw failure('TRANSACTION_PENDING_SNAPSHOT_CHANGED','Refresh the original transaction records.');
    }
    return [row,...archived];
  }
  list(account) {
    const local=this.intentStore?.localOriginal(account),revision=this.intentStore?.originalOwnerRevision?.(account),previous=this.#listRequests.get(account);
    if(previous&&previous.local===local&&previous.revision===revision)return previous.promise;
    const promise=this.#list(account),entry={local,revision,promise};this.#listRequests.set(account,entry);
    const retire=()=>{if(this.#listRequests.get(account)===entry)this.#listRequests.delete(account);};promise.then(retire,retire);return promise;
  }
  async #list(account) {
    const local=this.intentStore?.localOriginal(account);
    const revision=this.intentStore?.originalOwnerRevision?.(account);
    const row=localPendingRow(account,local);if(row)return this.#withArchivedPQ(account,row,local,null,revision);
    // Each following journal read can yield while the same owner enters a
    // new original. Never publish a snapshot that predates that owner.
    const assertLocal=()=>{if(this.intentStore?.originalOwnerRevision?.(account)!==revision||this.intentStore?.localOriginal?.(account)!==local)throw failure('TRANSACTION_PENDING_SNAPSHOT_CHANGED','Refresh the original transaction records.');};
    const preparationRead=await this.#boundedOriginalRead(()=>this.intentStore?.unresolvedPreparation?.(account),this.#coldReads);
    assertLocal();if(!preparationRead.complete)throw preparationRead.error;const preparation=preparationRead.value;
    if(preparation)return this.#withArchivedPQ(account,unknownSigning(account,preparation),local,preparation,revision);
    let pq=null;if(typeof account==='string'&&/^0x[0-9a-f]{40}$/.test(account)){const read=await this.#boundedOriginalRead(()=>this.intentStore?.pqSummaries?.(account),this.#coldReads);assertLocal();if(!read.complete)throw read.error;pq=read.value;}
    const nativeRead=await this.#boundedOriginalRead(()=>this.#intents(),this.#coldReads);assertLocal();if(!nativeRead.complete)throw nativeRead.error;
    const nativeRecords=nativeRead.value.filter(record => record.account === account);
    const native=nativeRecords.map(record => ({ hash: record.hash, account, status: this.#records.get(record.hash)?.status ?? "uncertain", canRetryExact: false, to: record.to, amount: formatEther(record.value) }));
    const held=this.#heldRejections.get(account);if(held&&!native.some(row=>row.hash===held.record.hash))native.push({hash:held.record.hash,account,status:'uncertain',canRetryExact:false,to:held.record.transaction.to,amount:formatEther(held.record.transaction.value)});
    // Archived PQ history does not replace a later unresolved native original.
    return [...native,...(pq??[])];
  }
  async reserveOriginal(transaction){
    if(this.#heldRejections.has(transaction.from))throw failure('TRANSACTION_REJECTION_SAVE_UNCONFIRMED','Preserve the original rejection and journal; no replacement can start.');
    if(typeof this.intentStore?.reserveOriginal!=="function")throw failure("TRANSACTION_JOURNAL_UNAVAILABLE","A durable pre-sign preparation barrier is required.");
    return this.intentStore.reserveOriginal(transaction.from,"native");
  }
  retainOriginal(raw,transaction,capabilities){const decoded=Transaction.from(raw);if(!decoded.isSigned()||decoded.from?.toLowerCase()!==transaction.from)throw failure("TRANSACTION_SNAPSHOT_MISMATCH","The original signature is invalid");this.intentStore.captureOriginal(transaction.from,{hash:decoded.hash,raw,transaction,capabilities},"native")}
  originalFailed(account,error){this.intentStore?.originalFailed(account,error)}
  async saveOriginal(hash,account,guard){
    if(!HASH.test(hash??"")||guard?.account!==account||typeof guard?.assert!=="function")throw failure("ORIGINAL_SAVE_BINDING_MISMATCH","Select and unlock the original account before saving.");
    guard.assert();
    return this.#exclusive(account,async()=>{
      guard.assert();const local=this.intentStore.localOriginal(account);
      if(local&&local.kind!=="native")throw failure("ORIGINAL_SAVE_BINDING_MISMATCH","Save this original through its original Pay owner.");
      // A save request never supplies a same-process retry capability.
      const saved=await this.intentStore.saveOriginal(account,hash,()=>guard.assert());this.#savedOnly.set(account,hash);guard.assert();return saved;
    });
  }
  async recoverPQOriginal(hash,account,guard,{readOnly=false}={}){
    if(!HASH.test(hash??'')||guard?.account!==account||typeof guard?.assert!=='function'||typeof readOnly!=='boolean')throw failure('PQ_ORIGINAL_RECOVERY_BINDING','Unlock the original account before recovering this PQ original.');
    guard.assert();
    return this.#exclusive(account,async()=>{
      guard.assert();const local=this.intentStore?.localOriginal(account);
      if(local&&(!PQ_ORIGINAL_KINDS.includes(local.kind)||local.pq?.account!==account||local.pq?.hash!==hash))throw failure('PQ_ORIGINAL_RECOVERY_BINDING','Only the retained original PQ result can be recovered.');
      if(!local){const originals=await this.intentStore.readPQOriginals(account,()=>guard.assert());guard.assert();if(!originals.some(row=>row.hash===hash))throw failure('PQ_ORIGINAL_RECOVERY_BINDING','The original PQ result is unavailable; preserve UNKNOWN without another signature.');}
      const result=readOnly?await this.intentStore.reconcilePQOriginal(account,hash,()=>guard.assert()):await this.intentStore.saveOriginal(account,hash,()=>guard.assert());
      guard.assert();return result;
    });
  }
  async history(account, cursor = null, limit = 20) {
    if (!/^0x[0-9a-f]{40}$/.test(account ?? "") || cursor !== null && !HASH.test(cursor) || !Number.isInteger(limit) || limit < 1 || limit > 50) throw failure("INVALID_HISTORY_PAGE", "Select an account and a valid transaction history page.");
    if (typeof this.intentStore?.resolutions !== "function") throw failure("TRANSACTION_JOURNAL_UNAVAILABLE", "The saved transaction history is unavailable. Preserve the original journal.");
    // Read the original private journal and revalidate its bound proof. Return
    // only public display fields; never send raw signed bytes to the renderer.
    const entries = (await this.intentStore.resolutions()).filter(entry => entry.intent.account === account).reverse();
    const offset = cursor === null ? 0 : entries.findIndex(entry => entry.intent.hash === cursor);
    if (offset < 0) throw failure("INVALID_HISTORY_PAGE", "The saved history page no longer matches this account. Refresh its history.");
    const page = entries.slice(offset, offset + limit).map(entry => {
      const receipt = validateDurableReceipt(entry.intent, entry.receipt, entry.capabilities);
      return Object.freeze({ hash: entry.intent.hash, account, to: entry.intent.to, amount: formatEther(entry.intent.value), actualFee: formatEther(receipt.ynxFeeWei), blockNumber: receipt.blockNumber, origin: entry.intent.origin, successful: receipt.status === "0x1", confirmed: true, confirmationScope: "local-snapshot", consensusFinality: false });
    });
    return Object.freeze({ records: Object.freeze(page), nextCursor: entries[offset + limit]?.intent.hash ?? null });
  }
  async assertResolved(account) {
    if(this.#heldRejections.has(account))throw failure('TRANSACTION_REJECTION_SAVE_UNCONFIRMED','Preserve the original rejection and journal; no replacement can start.');
    await this.intentStore?.assertNoSignedPayment?.(account);
    const record = (await this.#intents()).find(item => item.account === account);
    if (record) throw failure("TRANSACTION_RESOLUTION_REQUIRED", "A previous transaction's outcome is unconfirmed. Check its original hash; do not create or resend a transaction while its outcome is unknown.", { outcomeUnknown: true, transactionHash: record.hash });
  }
  async submit(raw, transaction, capabilities, guard) {
    const hash = Transaction.from(raw).hash;
    const record = { hash, raw, transaction, account: transaction.from, capabilities, status: "broadcasting" };
    return this.#exclusive(record.account, () => this.#broadcast(record, guard, false));
  }
  async #exclusive(account, action) {
    if (this.#busy.has(account)) throw failure("TRANSACTION_CHECK_IN_PROGRESS", "This account already has a transaction submission or receipt check in progress.");
    this.#busy.add(account);
    try { return await action(); } finally { this.#busy.delete(account); }
  }
  async #broadcast(record, guard, retry) {
    if(this.#heldRejections.has(record.account))throw failure('TRANSACTION_REJECTION_SAVE_UNCONFIRMED','Preserve the original rejection and journal; no replacement can start.');
    const intent = { account: record.account, chainId: record.transaction.chainId, nonce: record.transaction.nonce, hash: record.hash, to: record.transaction.to, value: record.transaction.value, capabilities: record.capabilities, raw: record.raw, origin: CANONICAL_RPC_URL };
    // Persist intent before entering the outward-effect boundary. A crash or
    // lock after this write still leaves a conservative unresolved marker.
    try{await this.intentStore.add(intent, { retry })}catch(error){this.intentStore.originalFailed?.(record.account,originalStorageCause(error),{storage:true});throw error}
    this.#records.set(record.hash, record);
    this.intentStore.originalSaved?.(record.account);
    await this.verifyChain();
    assertSameCapabilities(record.capabilities, await this.capabilities());
    await this.verifyChain();
    let started = false;
    const send = async () => {
      started = true;
      record.status = "broadcasting";
      const hash = await this.provider.send("eth_sendRawTransaction", [record.raw]);
      if (typeof hash !== "string" || hash.toLowerCase() !== record.hash) throw failure("TRANSACTION_HASH_MISMATCH", "The network returned a hash different from the signed transaction.");
      if (!["confirmed", "failed"].includes(record.status)) record.status = "submitted";
      return record.hash;
    };
    try { return guard?.submit ? await guard.submit(send) : await send(); }
    catch (error) {
      if (!started) { record.status = "uncertain"; throw error; }
      if (["confirmed", "failed"].includes(record.status)) return record.hash;
      const data=originalRpcFailureData(error);
      if (!retry && data?.rpcCode === -32003 && data.rpcResponse === true && data.rpcHttpSuccess === true && data.rpcDefiniteRejection === true) {
        record.status='uncertain';this.#heldRejections.set(record.account,{record,first:error,intent,proof:data});
        try{await this.intentStore.reject(record.hash, record.account, data);}catch(cleanupCause){this.#heldRejections.get(record.account).cleanup=cleanupCause;const unknown=failure('EXTERNAL_OUTCOME_UNKNOWN','The original rejection could not be saved with confirmed acknowledgement. Keep Wallet open and preserve the original transaction.',{outcomeUnknown:true,transactionHash:record.hash});Object.defineProperties(unknown,{cause:{value:error},cleanupCause:{value:cleanupCause}});throw unknown;}
        this.#heldRejections.delete(record.account);
        this.#records.delete(record.hash);
        throw error;
      }
      record.status = "uncertain";
      const rpc = data?.rpcResponse ? data : {};
      const uncertain=Object.assign(failure(rpc.code === "TRANSACTION_DURABILITY_UNCERTAIN" ? rpc.code : "EXTERNAL_OUTCOME_UNKNOWN", "Transaction submission is unconfirmed. Check this original hash; do not resend or create a new transaction while its outcome is unknown.", { ...rpc, code: rpc.code === "TRANSACTION_DURABILITY_UNCERTAIN" ? rpc.code : "EXTERNAL_OUTCOME_UNKNOWN", outcomeUnknown: true, transactionHash: record.hash, ...(rpc.transactionHash && rpc.transactionHash !== record.hash ? { reportedTransactionHash: rpc.transactionHash } : {}) }), { code: -32002 });
      Object.defineProperty(uncertain,'cause',{value:error});throw uncertain;
    }
  }
  async check(hash, account, current) {
    const hasCurrent=typeof current==='function';if(current===undefined)current=()=>{};
    if(typeof current!=="function")throw failure("ACCOUNT_CHANGED","The original account context is unavailable.");
    current();return this.#exclusive(account, () => this.#check(hash, account, current,hasCurrent));
  }
  async #check(hash, account, current,hasCurrent) {
    current();
    const rejection=this.#heldRejections.get(account);
    if(rejection){
      if(!hasCurrent||rejection.record.hash!==hash||typeof this.intentStore.confirmOriginalRejection!=='function')throw failure('TRANSACTION_REJECTION_SAVE_UNCONFIRMED','Preserve the original rejection and journal; its local save remains unconfirmed.');
      current();const matched=await this.intentStore.confirmOriginalRejection(rejection.intent,rejection.proof,current);current();
      if(!matched||this.#heldRejections.get(account)!==rejection)throw failure('TRANSACTION_REJECTION_SAVE_UNCONFIRMED','Preserve the original rejection and journal; its local save remains unconfirmed.');
      this.#heldRejections.delete(account);this.#records.delete(hash);
      return {hash,account,status:'local-rejection-saved',confirmed:false,consensusFinality:false,canRetryExact:false};
    }
    if(this.intentStore?.localOriginal(account))throw failure("TRANSACTION_SIGNING_RESULT_UNKNOWN","The original is retained locally but publication is unresolved. Keep Wallet running; do not retry.");
    if (!HASH.test(hash) || typeof account !== "string") throw failure("INVALID_TRANSACTION_HASH", "Enter a valid transaction hash.");
    const intent = (await this.#intents()).find(record => record.hash === hash);current();
    const historical = !intent && this.intentStore.resolutions ? (await this.intentStore.resolutions()).find(entry => entry.intent.hash === hash) : null;current();
    const boundIntent = intent ?? historical?.intent, record = this.#records.get(hash),key=account+':'+hash;
    if ((intent && intent.account !== account) || (record && record.account !== account)) throw failure("ACCOUNT_CHANGED", "Select the account that submitted this transaction.");
    if (!boundIntent || boundIntent.account !== account) throw failure("TRANSACTION_INTENT_REQUIRED", "A matching local signed intent is required to verify this transaction's amount, fee and nonce.");
    let held=this.#heldReceipts.get(key);
    if(held&&JSON.stringify(held.intent)!==JSON.stringify(boundIntent))throw failure("TRANSACTION_RECEIPT_ORIGINAL_CHANGED","Preserve the original receipt and transaction.");
    try{
    if(historical){
      // The private journal already parsed this original resolution. Revalidate
      // its saved intent, capabilities and receipt without consulting a later
      // node; this is historical local-snapshot evidence, never current BFT.
      const capabilities=historical.capabilities;
      parseDurabilityModel(capabilities?.durability);assertCompatibleIntentCapabilities(boundIntent.capabilities,capabilities);
      const evidence=validateDurableReceipt(boundIntent,historical.receipt,capabilities);
      if(held&&JSON.stringify(held.receipt)!==JSON.stringify(evidence))throw failure('TRANSACTION_RECEIPT_ORIGINAL_CHANGED','Preserve the original receipt and transaction.');
      current();this.#heldReceipts.delete(key);
      if(record){record.status='confirmed';record.raw=null;}
      return {hash,account,status:'confirmed',confirmed:true,successful:true,actualFee:formatEther(BigInt(evidence.ynxFeeWei)),blockNumber:evidence.blockNumber,confirmationScope:'local-snapshot',consensusFinality:false,canRetryExact:false};
    }
    await this.verifyChain();current();
    const capabilities = await this.capabilities();current();
    parseDurabilityModel(capabilities.durability);
    assertCompatibleIntentCapabilities(boundIntent.capabilities, capabilities);
    let receipt, state;
    if(held){receipt=held.receipt;assertSameCapabilities(held.capabilities,capabilities);}
    else{
      if(this.#heldReceipts.size>=64)throw failure("TRANSACTION_RECEIPT_CAPACITY","Save retained original receipts before checking another transaction.");
      try { receipt = await this.provider.send("eth_getTransactionReceipt", [hash]); }
      catch (error) {
        try{current();}catch{throw error;}const proof = error?.data?.ynxDurability;
        if (!proof || error.data.transactionHash !== hash || !["uncertain", "memory_only"].includes(proof.status)) throw error;
        state = parseDurabilityProof(proof, hash);
      }
      // Adopt the exact verified result before a late account/lock fence. No
      // replacement transaction or second network receipt is created.
      if(receipt!==null&&receipt!==undefined){const evidence=validateDurableReceipt(boundIntent,receipt,capabilities);held={intent:boundIntent,receipt:evidence,capabilities,firstPresent:false,firstCause:undefined};this.#heldReceipts.set(key,held);receipt=evidence;}
      current();
      if (receipt === null) {state = parseDurabilityProof(await this.provider.send("ynx_getTransactionDurability", [hash]), hash);current();}
    }
    assertSameCapabilities(capabilities, await this.capabilities());current();
    await this.verifyChain();current();
    if (state) return { hash, account, status: state.status === "pending_durable" ? "pending_durable" : "uncertain", durabilityStatus: state.status, confirmed: false, consensusFinality: false, canRetryExact: false };
    const evidence = validateDurableReceipt(boundIntent, receipt, capabilities), fee = BigInt(evidence.ynxFeeWei);current();
    if (intent) {await this.intentStore.resolve(hash, account, evidence, capabilities,current);current();}
    else if(held&&JSON.stringify(historical?.receipt)!==JSON.stringify(evidence))throw failure("TRANSACTION_RECEIPT_ORIGINAL_CHANGED","Preserve the original receipt and transaction.");
    this.#heldReceipts.delete(key);
    if (record) { record.status = receipt.status === "0x1" ? "confirmed" : "failed"; record.raw = null; }
    return { hash, account, status: receipt.status === "0x1" ? "confirmed" : "failed", confirmed: true, successful: receipt.status === "0x1", actualFee: formatEther(fee), blockNumber: receipt.blockNumber, confirmationScope: "local-snapshot", consensusFinality: false, canRetryExact: false };
    }catch(cause){if(held&&!held.firstPresent){held.firstPresent=true;held.firstCause=cause;}throw cause;}
  }
  async retry(hash, account, guard) {
    return this.#exclusive(account, () => this.#retry(hash, account, guard));
  }
  async #retry(hash, account, guard) {
    if(this.#savedOnly.get(account)===hash)throw failure("ORIGINAL_SAVE_NOT_SEND_AUTHORIZATION","Saving locally did not authorize broadcasting this original.");
    if(this.intentStore?.localOriginal(account))throw failure("TRANSACTION_SIGNING_RESULT_UNKNOWN","Original persistence is unresolved; no retry is permitted.");
    guard.assert();
    if (guard.account !== account) throw failure("ACCOUNT_CHANGED", "Unlock the account that signed these exact bytes.");
    // Submission entry records only local custody and intent, never whether
    // the remote effect occurred. Query the original but never resend UNKNOWN.
    const status = await this.#check(hash, account,()=>guard.assert());
    guard.assert();
    if (status.confirmed) return status;
    throw failure("EXACT_RETRY_UNAVAILABLE","The original outcome is unknown. Check the original hash; do not resend.");
  }
}
