import {exactObject, multiError} from '../../original-network-fields.mjs';
import {ROUTE,encodeApprove} from './cctp-wire.mjs';

const fail=(code,message)=>{throw multiError('CCTP_RECOVERY_'+code,message)};
const id=value=>typeof value==='string'&&/^[0-9a-f-]{36}$/.test(value);
const hash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/.test(value);
const clone=value=>structuredClone(value);
const boundKeys=['routeId','account','recipient','amountUnits','maxFeeUnits','maxSourceGasFeeWei','maxDestinationGasFeeWei','sourceNetwork','destinationNetwork','quoteId'];
const view=record=>({id:record.id,state:record.state,account:record.binding.account,recipient:record.binding.recipient,
  routeId:record.binding.routeId,amountUnits:record.binding.amountUnits,quoteId:record.binding.quoteId,
  operations:record.operations.map(({id,step,state,hash})=>({id,step,state,hash})),
  nonce:record.proof?.nonce??null,sourceTxHash:record.proof?.sourceTxHash??null,
  destination:record.destination?clone(record.destination):null});

// Main-only adapter. Supply the original CctpStore, wallet context/assert and
// CctpReader. No signer, mutation, IPC, URL or user-supplied network is exposed.
// A persisted view is historical DATA, never proof of current chain state.
export class CctpReadonlyRecovery {
  #store;#wallet;#reader;#journal;
  constructor({store,wallet,reader,journal}){this.#store=store;this.#wallet=wallet;this.#reader=reader;this.#journal=journal}
  async history(){
    const context=clone(await this.#wallet.context());
    const records=await this.#store.list(context.account);await this.#wallet.assert(context);
    return {account:context.account,records:records.map(record=>({...view(record),storageUncertain:this.#store.isUncertain?.(record.id)===true?true:null})),scope:'stored-history',absenceIsProof:false,writes:false,canRetry:false};
  }
  async observe(input){
    exactObject(input,['id','operationId']);
    if(!id(input.id)||!id(input.operationId))fail('INVALID_INPUT','Use the existing original identifiers.');
    const {id:recordId,operationId}=input;
    const context=clone(await this.#wallet.context()),record=await this.#store.get(recordId);
    if(record.binding.account!==context.account)fail('ACCOUNT_CHANGED','Select the original account.');
    await this.#wallet.assert(context);
    const original=JSON.stringify(record),uncertain=this.#store.isUncertain?.(recordId)===true?true:null,operation=record.operations.find(item=>item.id===operationId);
    if(!operation)fail('ORIGINAL_NOT_QUERYABLE','The original operation is not available.');
    let originalJournal=null,transactionHash=operation.hash,journalChecked=false;
    const network=operation.step==='mint'?record.binding.destinationNetwork:record.binding.sourceNetwork;
    const readJournal=async(required)=>{
      if(!this.#journal){if(required)fail('ORIGINAL_NOT_QUERYABLE','The original wallet journal is not available.');return null;}
      let entries;try{if(typeof this.#journal.findOriginal==='function'){const original=await this.#journal.findOriginal(operation.id);if(original&&original.id!==operation.id)fail('ORIGINAL_MISMATCH','The original wallet operation identity is not verified.');entries=original?[original]:[]}else entries=await this.#journal.list(network.id,context.account)}catch(error){if(!required&&error?.code==='MULTICHAIN_STORE_MISSING')return null;throw error}
      const matches=entries.filter(item=>item.id===operation.id);
      if(matches.length===0&&!required)return null;
      if(matches.length!==1)fail('ORIGINAL_NOT_QUERYABLE','The original wallet operation is not available.');
      const item=matches[0];
      if(item.id!==operation.id||item.account!==context.account||JSON.stringify(item.network)!==JSON.stringify(network)||item.cctp?.version!==1||item.cctp.intentId!==record.id||item.cctp.step!==operation.step||!hash(item.hash))fail('ORIGINAL_MISMATCH','The original wallet operation identity is not verified.');
      if(hash(transactionHash)&&item.hash!==transactionHash)fail('ORIGINAL_MISMATCH','The original wallet hash differs from the retained operation.');
      if(!item.cctp.binding||boundKeys.some(key=>JSON.stringify(item.cctp.binding[key])!==JSON.stringify(record.binding[key]))||JSON.stringify(item.cctp.proof)!==JSON.stringify(operation.step==='mint'?record.proof:null))fail('ORIGINAL_MISMATCH','The original wallet operation binding is not verified.');
      return item;
    };
    if(this.#journal){journalChecked=true;originalJournal=await readJournal(!hash(transactionHash));await this.#wallet.assert(context);}
    if(!hash(transactionHash)){if(!originalJournal)fail('ORIGINAL_NOT_QUERYABLE','The original wallet journal is not available.');transactionHash=originalJournal.hash;}
    let observation;
    if(operation.step==='approve'){
      await this.#reader.network(record.binding.sourceNetwork,ROUTE.source);
      const receipt=await this.#reader.receipt(record.binding.sourceNetwork,transactionHash,record.binding.account,ROUTE.source.usdc,encodeApprove(record.binding.amountUnits).toLowerCase());
      observation=receipt?{state:'receipt-observed',receipt:{hash:transactionHash,blockHash:receipt.blockHash.toLowerCase(),blockNumber:BigInt(receipt.blockNumber).toString(),status:Number(BigInt(receipt.status)),confirmationScope:'rpc-block-inclusion'}}:{state:'pending'};
    }else if(operation.step==='burn'){
      const proof=await this.#reader.attestation({...record.binding,sourceTxHash:transactionHash});
      if(proof&&(proof.sourceTxHash!==transactionHash||record.proof&&proof.nonce!==record.proof.nonce))fail('ORIGINAL_MISMATCH','The observed proof does not match the original burn.');
      observation=proof?{state:'proof-observed',sourceTxHash:proof.sourceTxHash,nonce:proof.nonce}:{state:'pending'};
    }else if(operation.step==='mint'){
      if(!record.proof)fail('ORIGINAL_NOT_QUERYABLE','The original proof is not available.');
      observation=await this.#reader.destination({...record.binding,...record.proof,transactionHash});
    }else fail('ORIGINAL_NOT_QUERYABLE','Read-only chain observation is unavailable for this original step.');
    await this.#wallet.assert(context);
    const current=await this.#store.get(recordId);await this.#wallet.assert(context);
    if(JSON.stringify(current)!==original)fail('ORIGINAL_CHANGED','The original record changed during observation.');
    if((this.#store.isUncertain?.(recordId)===true?true:null)!==uncertain)fail('ORIGINAL_CHANGED','The original storage status changed during observation.');
    if(journalChecked&&JSON.stringify(await readJournal(false))!==JSON.stringify(originalJournal))fail('ORIGINAL_CHANGED','The original wallet record changed during observation.');
    await this.#wallet.assert(context);
    return {id:record.id,operationId:operation.id,step:operation.step,transactionHash,storageUncertain:uncertain,
      observation:clone(observation),journalBinding:originalJournal?'matched':'unavailable',scope:'rpc-observation',writes:false,canRetry:false,independentFinality:false};
  }
}
