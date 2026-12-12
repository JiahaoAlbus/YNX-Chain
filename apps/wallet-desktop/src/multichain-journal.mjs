import {AtomicMultiFile,exactObject,multiError,validateNetwork} from './multichain-config.mjs';
import {verifySignedRecord} from './multichain-evm.mjs';
import {validateCctpRecord,verifyCctpSignedRecord} from './features/cross-chain/cctp-record.mjs';

const states=new Set(['prepared','signing-unknown','signed','unknown','submitted','included','reverted','cancelled','local-cancelled-before-broadcast']);
const unresolved=new Set(['prepared','signing-unknown','signed','unknown','submitted']);
// An RPC-observed CCTP revert is not independent finality or permission to
// abandon the original route. Ordinary EVM revert behavior is unchanged.
const unresolvedRecord=record=>unresolved.has(record.state)||Object.hasOwn(record,'cctp')&&record.state==='reverted';
const hash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/.test(value);
const quantity=value=>typeof value==='string'&&/^(?:0|[1-9][0-9]*)$/.test(value)&&BigInt(value)<(1n<<256n);
const maxPriorReceiptObservations=32;
function validateReceiptObservation(receipt,transactionHash){
  exactObject(receipt,['hash','blockHash','blockNumber','status','confirmationScope']);
  if(!hash(receipt.hash)||receipt.hash!==transactionHash||!hash(receipt.blockHash)||!quantity(receipt.blockNumber)||![0,1].includes(receipt.status)||receipt.confirmationScope!=='rpc-block-inclusion')throw Error('Invalid receipt observation');
}
const sameReceiptObservation=(a,b)=>a?.hash===b?.hash&&a?.blockHash===b?.blockHash&&a?.blockNumber===b?.blockNumber&&a?.status===b?.status&&a?.confirmationScope===b?.confirmationScope;
export function validateJournal(value){
  exactObject(value,['version','records']);if(value.version!==1||!Array.isArray(value.records)||value.records.length>512)throw Error('Invalid journal');
  for(const r of value.records){
    const cctp=Object.hasOwn(r,'cctp'),hasPrior=Object.hasOwn(r,'priorReceiptObservations');
    exactObject(r,['id','network','account','nonce','asset','to','amount','transaction','state','raw','hash','createdAt','updatedAt','receipt',...(cctp?['cctp']:[]),...(hasPrior?['priorReceiptObservations']:[])]);
    const {id,family,...network}=r.network;const checked=validateNetwork(network);if(checked.id!==id||family!=='evm'||typeof r.id!=='string'||! /^[0-9a-f-]{36}$/.test(r.id)||! /^0x[0-9a-f]{40}$/.test(r.account)||! /^0x[0-9a-f]{40}$/.test(r.to)||!quantity(r.nonce)||!quantity(r.amount)||BigInt(r.amount)===0n||!(r.asset==='native'||/^0x[0-9a-f]{40}$/.test(r.asset))||!states.has(r.state)||!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.updatedAt)||r.createdAt<0||r.updatedAt<r.createdAt)throw Error('Invalid transaction record');
    if(cctp)validateCctpRecord(r);
    else {
    exactObject(r.transaction,['chainId','nonce','to','value','data','gasLimit','gasPrice','type']);
    const tx=r.transaction;if(tx.chainId!==checked.chainId||tx.nonce!==r.nonce||! /^0x[0-9a-f]{40}$/.test(tx.to)||![tx.value,tx.gasLimit,tx.gasPrice].every(quantity)||BigInt(tx.gasLimit)<21000n||BigInt(tx.gasPrice)===0n||tx.type!==0||typeof tx.data!=='string'||! /^0x(?:[0-9a-f]{2})*$/.test(tx.data)||tx.data.length>1000)throw Error('Invalid reviewed transaction');
    if((r.asset==='native'&&(tx.to!==r.to||tx.value!==r.amount||tx.data!=='0x'))||(r.asset!=='native'&&(tx.to!==r.asset||tx.value!=='0')))throw Error('Invalid asset transaction');
    }
    if(r.raw!==null&&(typeof r.raw!=='string'||! /^0x(?:[0-9a-f]{2})+$/.test(r.raw)||r.raw.length>32768)||r.hash!==null&&!hash(r.hash)||['prepared','signing-unknown','cancelled'].includes(r.state)&&(r.raw!==null||r.hash!==null)||!['prepared','signing-unknown','cancelled'].includes(r.state)&&(r.raw===null||r.hash===null))throw Error('Invalid signed intent');
    if(r.raw!==null)(cctp?verifyCctpSignedRecord:verifySignedRecord)(r.raw,r);
    if(r.receipt!==null)validateReceiptObservation(r.receipt,r.hash);
    if(hasPrior){
      if(!Array.isArray(r.priorReceiptObservations)||r.priorReceiptObservations.length<1||r.priorReceiptObservations.length>maxPriorReceiptObservations)throw Error('Invalid prior receipt observations');
      const unique=[];for(const prior of r.priorReceiptObservations){validateReceiptObservation(prior,r.hash);if(unique.some(existing=>sameReceiptObservation(existing,prior)))throw Error('Duplicate prior receipt observation');unique.push(prior);}
    }
    if(['included','reverted'].includes(r.state)&&!r.receipt)throw Error('Missing inclusion receipt');
    if(r.state==='included'&&r.receipt.status!==1||r.state==='reverted'&&r.receipt.status!==0)throw Error('Receipt outcome contradicts the recorded state');
    if(r.state==='local-cancelled-before-broadcast'&&r.receipt!==null)throw Error('Local cancellation is not an inclusion receipt');
    if(r.state==='signing-unknown'&&r.receipt!==null)throw Error('Unknown signing has no verified receipt');
  }
  if(new Set(value.records.map(r=>r.id)).size!==value.records.length)throw Error('Duplicate intent');
  return value;
}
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
