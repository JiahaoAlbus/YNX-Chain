import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {privateFileObservation} from '../../private-file-observation.mjs';
import {exactObject,multiError} from '../../original-network-fields.mjs';
import {decodeAndValidateMessage} from './cctp-wire.mjs';
import {validateCctpBinding} from './cctp-binding.mjs';
import {parseOriginalHistoryJSON} from './cctp-original-json.mjs';
const fail=(code,message)=>{throw multiError('CCTP_'+code,message)};
const uint=v=>typeof v==='string'&&/^(?:0|[1-9][0-9]*)$/.test(v)&&BigInt(v)<(1n<<256n);
const identifier=v=>typeof v==='string'&&/^[0-9a-f-]{36}$/.test(v);
const hash=v=>typeof v==='string'&&/^0x[0-9a-f]{64}$/.test(v);
const states=new Set(['ready','approval-pending','burn-ready','burn-pending','attestation-pending','mint-ready','mint-pending','completed','failed','cancelled']);
const terminal=new Set(['completed','failed','cancelled']);
const steps=['approve','burn','mint'],maxOperations=32;
const activeStep=(r,step)=>r.operations.find(op=>op.state!=='cancelled'&&op.step===step);
const unresolved=r=>!terminal.has(r.state)||r.state==='failed'&&r.operations.some(o=>o.state==='reverted'||o.step==='burn'&&o.state==='included')||r.state==='completed'&&r.operations.some(o=>o.step==='mint'&&o.state!=='cancelled'&&o.state!=='included');

export async function readOriginalFile(filePath,maxBytes=4_000_000){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>5_000_000)throw Error('Invalid original-history byte budget');
  if(!['darwin','linux'].includes(process.platform)||constants.O_NOFOLLOW===undefined||constants.O_NONBLOCK===undefined)fail('STORE_READ_UNSUPPORTED','Safe original-history reading is unavailable on this platform.');
  const handle=await open(filePath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);let first;
  try{
    const stat=await handle.stat();if(!stat.isFile())fail('STORE_INVALID','The original cross-chain history is not a regular file.');
    const bytes=Buffer.alloc(maxBytes+1);let used=0;
    while(used<bytes.length){const {bytesRead}=await handle.read(bytes,used,Math.min(65536,bytes.length-used),used);if(!bytesRead)break;used+=bytesRead;}
    if(used>maxBytes)throw multiError('MULTICHAIN_STORE_INVALID','The network data file is too large. Keep the original file.');
    try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,used))}
    catch{fail('STORE_INVALID','The original cross-chain history contains invalid UTF-8. Preserve the original file.')}
  }catch(error){first=error;throw error}
  finally{try{await handle.close()}catch(cleanup){if(first&&typeof first==='object'){try{Object.defineProperty(first,'cleanupCause',{value:cleanup,configurable:true})}catch{}}else if(!first)throw cleanup}}
}

export function validateCctpStore(value){
  exactObject(value,['version','records']);
  if(value.version!==1||!Array.isArray(value.records)||value.records.length>256)fail('STORE_INVALID','Preserve the original cross-chain history.');
  const ids=new Set();
  for(const r of value.records){
    exactObject(r,['id','revision','binding','state','operations','proof','destination','firstError','createdAt','updatedAt']);
    validateCctpBinding(r.binding);
    if(!identifier(r.id)||ids.has(r.id)||!Number.isSafeInteger(r.revision)||r.revision<0||!states.has(r.state)||!Array.isArray(r.operations)||r.operations.length>maxOperations||!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.updatedAt)||r.updatedAt<r.createdAt)fail('STORE_INVALID','Invalid cross-chain record.');
    ids.add(r.id);
    const seen=new Set(),operationIds=new Set();
    for(const op of r.operations){
      exactObject(op,['step','id','state','hash']);
      if(!steps.includes(op.step)||op.state!=='cancelled'&&seen.has(op.step)||!identifier(op.id)||operationIds.has(op.id)||!['review','dispatching','unknown','submitted','included','reverted','cancelled'].includes(op.state)||op.hash!==null&&(!hash(op.hash)||['review','cancelled'].includes(op.state))||['included','submitted','reverted'].includes(op.state)&&!hash(op.hash))fail('STORE_INVALID','Invalid original operation reference.');
      operationIds.add(op.id);if(op.state!=='cancelled')seen.add(op.step);
    }
    if(r.proof!==null){
      exactObject(r.proof,['message','attestation','nonce','sourceTxHash','feeExecuted','amountReceived']);
      const burn=activeStep(r,'burn');
      if(!hash(r.proof.nonce)||!burn||burn.hash!==r.proof.sourceTxHash||!/^0x(?:[0-9a-f]{130}){1,20}$/i.test(r.proof.attestation))fail('STORE_INVALID','Invalid recorded attestation.');
      const decoded=decodeAndValidateMessage(r.proof.message,{...r.binding,destinationBlockNumber:'0'});
      if(decoded.nonce!==r.proof.nonce||decoded.feeExecuted!==r.proof.feeExecuted||decoded.amountReceived!==r.proof.amountReceived)fail('STORE_INVALID','Recorded message fields differ from the original burn.');
    }
    if(r.state==='completed'){
      const mint=activeStep(r,'mint'),receipt=r.destination?.receipt;
      if(r.destination?.state!=='finalized'||!r.proof||!mint||!hash(mint.hash)||receipt?.hash!==mint.hash||receipt.status!==1||receipt.confirmationScope!=='rpc-finalized-block'||!hash(receipt.blockHash)||!hash(receipt.finalizedBlockHash)||!uint(receipt.blockNumber)||!uint(receipt.finalizedBlockNumber)||BigInt(receipt.finalizedBlockNumber)<BigInt(receipt.blockNumber))fail('STORE_INVALID','Completion requires the original finalized destination receipt.');
    }
  }
  return value;
}


// Read-only original history. No quote, signing, submission, reconciliation
// write, cleanup or replacement operation is available from this class.
export class CctpHistory {
  #observation;#mutations=new Set();
  constructor({filePath}){this.filePath=filePath;try{this.#observation=privateFileObservation(filePath)}catch{fail('STORE_INVALID','The original cross-chain history cannot be located.')}}
  async read({requireExisting=false}={}){let text;try{text=await readOriginalFile(this.filePath)}catch(error){if(error?.code==='ENOENT'){if(requireExisting||this.#observation.required())fail('STORE_MISSING','The original cross-chain history is missing. Preserve and restore it.');return validateCctpStore({version:1,records:[]})}throw error}
    this.#observation.observe();if(Buffer.byteLength(text)>4_000_000)throw multiError('MULTICHAIN_STORE_INVALID','The network data file is too large. Keep the original file.');
    try{return validateCctpStore(parseOriginalHistoryJSON(text))}catch{throw multiError('MULTICHAIN_STORE_INVALID','The network data could not be verified. Keep the original file.')}
  }
  async list(account){return (await this.read()).records.filter(r=>r.binding.account===account).map(r=>structuredClone(r))}
  async get(id){const record=(await this.read()).records.find(r=>r.id===id);if(!record)fail('NOT_FOUND','Original cross-chain transfer was not found.');return structuredClone(record)}
  // Cold absence is not evidence that an old route never existed. Network
  // mutations remain fenced until the original history is available.
  async pendingNetwork(id){return (await this.read({requireExisting:true})).records.filter(r=>unresolved(r)&&[r.binding.sourceNetwork.id,r.binding.destinationNetwork.id].includes(id)).length}
  async withNetworkMutation(id,action){if(this.#mutations.has(id))fail('NETWORK_BUSY','Wait for the original network change to finish.');this.#mutations.add(id);try{return await action()}finally{this.#mutations.delete(id)}}
}
