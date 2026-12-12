import {AtomicMultiFile,exactObject,multiError} from './multichain-config.mjs';
import {validateJournal,maxPriorReceiptObservations,sameReceiptObservation} from './original-journal-validation.mjs';
export {validateJournal};
const unresolved=new Set(['prepared','signing-unknown','signed','unknown','submitted']);
// An RPC-observed CCTP revert is not independent finality or permission to
// abandon the original route. Ordinary EVM revert behavior is unchanged.
const unresolvedRecord=record=>unresolved.has(record.state)||Object.hasOwn(record,'cctp')&&record.state==='reverted';
export class MultiJournal{
  #uncertain=new Set();
  // A current UNKNOWN observation whose local write has not been confirmed.
  #observationUncertain=new Map();
  #publicObservation(record){const copy=structuredClone(record);if(this.#observationUncertain.has(record.id)){if(copy.receipt!==null)copy.retainedReceiptObservation=copy.receipt;copy.receipt=null;copy.state='unknown';copy.currentObservationStorage='unconfirmed';}return copy;}
  constructor({filePath,file}={}){this.file=file??new AtomicMultiFile({filePath,initial:{version:1,records:[]},validate:validateJournal,maxBytes:5_000_000})}
  async list(networkId,account){const value=await this.file.read();return value.records.filter(r=>r.network.id===networkId&&r.account===account).map(r=>this.#publicObservation(r))}
  async findOriginal(id){if(typeof id!=='string'||! /^[0-9a-f-]{36}$/.test(id))throw multiError('MULTICHAIN_INVALID_INPUT','Use the original operation ID.');const value=await this.file.read(),record=value.records.find(r=>r.id===id);return record?this.#publicObservation(record):null}
  async blocking(networkId,account){return (await this.list(networkId,account)).filter(r=>unresolvedRecord(r)||this.#uncertain.has(r.id))}
  async pendingNetwork(networkId){return (await this.file.read()).records.filter(r=>r.network.id===networkId&&(unresolvedRecord(r)||this.#uncertain.has(r.id)||this.#observationUncertain.has(r.id))).length}
  async reserve(record){
    await this.file.mutate(value=>{if(value.records.some(r=>r.network.id===record.network.id&&r.account===record.account&&(unresolvedRecord(r)||this.#uncertain.has(r.id)||this.#observationUncertain.has(r.id))))throw multiError('MULTICHAIN_RESOLUTION_REQUIRED','Resolve the recorded transaction before sending another.');value.records.push(structuredClone(record));return value});
    // This closure exists only for this new live reservation. It cannot be
    // reconstructed from a reopened record, an IPC boolean or a missing receipt.
    let open=true,submissionStarted=false,cancelling=false;
    const originalBinding=r=>JSON.stringify([r.network,r.account,r.nonce,r.asset,r.to,r.amount,r.transaction,...(Object.hasOwn(r,'cctp')?[r.cctp]:[])]);
    const binding=originalBinding(record);
    const assert=()=>{if(!open||submissionStarted||cancelling||this.#uncertain.has(record.id))throw multiError('MULTICHAIN_INTENT_CONFLICT','The original pre-submit attempt is no longer available.')};
    return Object.freeze({
      beginSubmit:()=>{assert();submissionStarted=true},
      retire:()=>{open=false},
      cancelSigned:async updatedAt=>{
        assert();cancelling=true;
        try{return await this.file.mutate(value=>{const r=value.records.find(r=>r.id===record.id);if(!open||submissionStarted||!r||r.state!=='signed'||originalBinding(r)!==binding||updatedAt<r.updatedAt)throw multiError('MULTICHAIN_INTENT_CONFLICT','Keep the original signed record.');r.state='local-cancelled-before-broadcast';r.updatedAt=updatedAt;return value})}
        catch(error){
          // A rejected write is never a successful cancellation receipt. Keep a
          // live hold and attempt a durable UNKNOWN quarantine with the same bytes.
          this.#uncertain.add(record.id);
          await this.file.mutate(value=>{const r=value.records.find(r=>r.id===record.id);if(r&&['signed','local-cancelled-before-broadcast'].includes(r.state)){r.state='unknown';r.updatedAt=Math.max(r.updatedAt,updatedAt)}return value}).catch(()=>{});
          throw error;
        }
      }
    });
  }
  async transition(id,next){let observationToken;const result=await this.file.mutate(value=>{const r=value.records.find(r=>r.id===id);if(!r)throw multiError('MULTICHAIN_UNKNOWN_INTENT','The transaction record was not found.');
    exactObject(next,['state','raw','hash','receipt','updatedAt']);
    const allowed={prepared:['signing-unknown','signed','cancelled'],'signing-unknown':['signed'],signed:['submitted','unknown','included','reverted'],unknown:['unknown','submitted','included','reverted'],submitted:['unknown','submitted','included','reverted'],included:['included','unknown'],reverted:['reverted','unknown'],cancelled:[],'local-cancelled-before-broadcast':['unknown']};
    if(!allowed[r.state].includes(next.state)||next.updatedAt<r.updatedAt||r.raw!==null&&next.raw!==undefined&&next.raw!==r.raw||r.hash!==null&&next.hash!==undefined&&next.hash!==r.hash)throw multiError('MULTICHAIN_INTENT_CONFLICT','Keep the original transaction record; it cannot be replaced.');
    // An UNKNOWN result stops being a current inclusion before persistence.
    // A failed or pending write keeps this same-id hold until a later confirmed write.
    observationToken=this.#observationUncertain.get(id);
    if(next.state==='unknown'&&Object.hasOwn(next,'receipt')&&next.receipt===null){observationToken=Symbol('original-unknown-observation');this.#observationUncertain.set(id,observationToken);}
    // Prior observations are historical evidence, not a current canonical
    // claim. Retain them before changing/clearing the current receipt.
    if(r.receipt!==null&&Object.hasOwn(next,'receipt')&&!sameReceiptObservation(r.receipt,next.receipt)){
      const prior=r.priorReceiptObservations??[];
      if(!prior.some(existing=>sameReceiptObservation(existing,r.receipt))){
        if(prior.length>=maxPriorReceiptObservations)throw multiError('MULTICHAIN_RECEIPT_HISTORY_FULL','Preserve the original receipt observations; no old evidence was removed.');
        r.priorReceiptObservations=[...prior,structuredClone(r.receipt)];
      }
    }
    Object.assign(r,next);return value});if(observationToken&&this.#observationUncertain.get(id)===observationToken)this.#observationUncertain.delete(id);if(['included','reverted'].includes(next.state))this.#uncertain.delete(id);return result}
}
