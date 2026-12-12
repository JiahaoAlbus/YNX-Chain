// Offline maintenance entry for the operator's original Wallet files.
// This process has no signer, account key, write, quote or broadcast port.
import path from 'node:path';
import {lstat} from 'node:fs/promises';
import {CctpHistory} from '../src/features/cross-chain/cctp-history.mjs';
import {CctpReadonlyRecovery} from '../src/features/cross-chain/cctp-readonly-recovery.mjs';
import {CctpReader} from '../src/features/cross-chain/cctp-reader.mjs';
import {CctpReadonlyJournal} from '../src/features/cross-chain/cctp-readonly-journal.mjs';
import {EVMAdapter} from '../src/multichain-evm.mjs';

const args=process.argv.slice(2);
if(![3,5].includes(args.length))throw Error('Usage: cctp-original-recovery <absolute-history-file> <absolute-journal-file> <account> [original-intent-id original-operation-id]');
const [historyPath,journalPath,account,id,operationId]=args;
for(const file of [historyPath,journalPath]){
  if(!path.isAbsolute(file)||path.normalize(file)!==file||file.includes('\0'))throw Error('Original file paths must be absolute and normalized');
  const info=await lstat(file);if(!info.isFile()||info.isSymbolicLink())throw Error('An existing original regular file is required');
}
if(!/^0x[0-9a-f]{40}$/.test(account))throw Error('An original lowercase account is required');
const context=Object.freeze({account}),wallet={context:async()=>context,assert:async original=>{if(original.account!==account)throw Error('Original account changed')}};
const recovery=new CctpReadonlyRecovery({store:new CctpHistory({filePath:historyPath}),journal:new CctpReadonlyJournal({filePath:journalPath}),wallet,reader:new CctpReader({evm:new EVMAdapter()})});
const result=id===undefined?await recovery.history():await recovery.observe({id,operationId});
process.stdout.write(JSON.stringify({operatorSuppliedAccount:true,accountAuthenticated:false,...result})+'\n');
