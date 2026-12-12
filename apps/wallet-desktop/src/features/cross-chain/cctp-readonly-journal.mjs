import {multiError} from '../../original-network-fields.mjs';
import {validateJournal} from '../../original-journal-validation.mjs';
import {readOriginalFile} from './cctp-history.mjs';
import {parseOriginalHistoryJSON} from './cctp-original-json.mjs';

// Original transaction journal evidence only; no mutation or submission port.
export class CctpReadonlyJournal {
  constructor({filePath}){this.filePath=filePath}
  async #read(){
    let text;try{text=await readOriginalFile(this.filePath,5_000_000)}catch(error){if(error?.code==='ENOENT')throw multiError('MULTICHAIN_STORE_MISSING','The original transaction journal is missing. Preserve and restore it.');throw error}
    let value;try{value=validateJournal(parseOriginalHistoryJSON(text))}catch{throw multiError('MULTICHAIN_STORE_INVALID','The original transaction journal could not be verified. Keep the original file.')}
    return value;
  }
  async list(networkId,account){
    const value=await this.#read();
    return value.records.filter(record=>record.network.id===networkId&&record.account===account).map(record=>structuredClone(record));
  }
  async findOriginal(id){
    if(typeof id!=='string'||! /^[0-9a-f-]{36}$/.test(id))throw multiError('MULTICHAIN_INVALID_INPUT','Use the original operation ID.');
    const value=await this.#read(),record=value.records.find(item=>item.id===id);
    return record?structuredClone(record):null;
  }
}
