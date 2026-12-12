export const PRIVATE_FILE_MAX_BYTES=1_048_576;
// The journal must retain a complete 2 MiB Pay response as base64, the signed
// original and existing history. Vault/backup readers keep their old 1 MiB cap.
export const TRANSACTION_JOURNAL_MAX_BYTES=8_388_608;
export class PrivateFileReadTooLarge extends Error{
  constructor(){super('Private Wallet file exceeds its read budget');this.code='PRIVATE_FILE_READ_TOO_LARGE'}
}
/** Read from an already-open private regular file. Keep the byte allocation
 * bounded even if another process grows that same inode after its stat check.
 * Never truncate, replace, unlink, parse, or log the encrypted/journal bytes.
 */
export async function readBoundedPrivateFile(handle,maxBytes=PRIVATE_FILE_MAX_BYTES){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>PRIVATE_FILE_MAX_BYTES)throw Error('Invalid private file read budget');
  return (await readBounded(handle,maxBytes)).toString('utf8');
}
/** Byte-exact counterpart for callers that compare or restore original data. */
export async function readBoundedPrivateBytes(handle,maxBytes=PRIVATE_FILE_MAX_BYTES){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>PRIVATE_FILE_MAX_BYTES)throw Error('Invalid private file read budget');
  const bytes=await readBounded(handle,maxBytes);return new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.length);
}
export async function readBoundedTransactionJournal(handle){
  return (await readBounded(handle,TRANSACTION_JOURNAL_MAX_BYTES)).toString('utf8');
}
async function readBounded(handle,maxBytes){
  const buffer=Buffer.alloc(maxBytes+1);let used=0;
  while(used<buffer.length){
    const length=Math.min(65_536,buffer.length-used);
    const result=await handle.read({buffer,offset:used,length,position:used});
    if(!Number.isSafeInteger(result?.bytesRead)||result.bytesRead<0||result.bytesRead>length)throw Error('Invalid private file read result');
    if(result.bytesRead===0)return buffer.subarray(0,used);
    used+=result.bytesRead;if(used>maxBytes)throw new PrivateFileReadTooLarge();
  }
  throw new PrivateFileReadTooLarge();
}
