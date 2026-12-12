// Read-only operator aid: only the schema number is observed. This does not
// authenticate a profile, validate the journal, grant a rollback or retry, or
// fence replacement of an ancestor directory. No bytes are written or logged.
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const MAX_BYTES=8_388_608,MAX_KNOWN_SCHEMA=14;
const fail=code=>{throw Object.assign(Error(code),{code});};
export async function inspectJournalSchema(filePath){
 if(typeof filePath!=='string'||!path.isAbsolute(filePath)||path.normalize(filePath)!==filePath||filePath.includes('\0'))fail('JOURNAL_PATH_INVALID');
 if(!['darwin','linux'].includes(process.platform)||constants.O_NOFOLLOW===undefined||constants.O_NONBLOCK===undefined)fail('JOURNAL_READ_UNSUPPORTED');
 let handle,first;
 try{
  handle=await open(filePath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const before=await handle.stat({bigint:true});if(!before.isFile())fail('JOURNAL_NOT_REGULAR');if(before.size>BigInt(MAX_BYTES))fail('JOURNAL_TOO_LARGE');
  const buffer=Buffer.alloc(MAX_BYTES+1);let used=0;
  while(used<buffer.length){const {bytesRead}=await handle.read(buffer,used,Math.min(65536,buffer.length-used),used);if(!bytesRead)break;used+=bytesRead;}
  if(used>MAX_BYTES)fail('JOURNAL_TOO_LARGE');
  const after=await handle.stat({bigint:true});if(!after.isFile()||['dev','ino','size','mtimeNs','ctimeNs'].some(k=>after[k]!==before[k]))fail('JOURNAL_CHANGED');
  let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,used)))}catch{fail('JOURNAL_SCHEMA_UNREADABLE')}
  if(!value||Array.isArray(value)||typeof value!=='object'||!Object.hasOwn(value,'schemaVersion')||!Number.isSafeInteger(value.schemaVersion)||value.schemaVersion<1)fail('JOURNAL_SCHEMA_UNREADABLE');
  return Object.freeze({schemaVersion:value.schemaVersion,maxKnownSchema:MAX_KNOWN_SCHEMA,versionRange:value.schemaVersion<=MAX_KNOWN_SCHEMA?'within-known-numbers':'newer-than-known',journalValidated:false,profileAuthenticated:false,ancestorIdentityFenced:false,rollbackAuthorized:false,retryAuthorized:false,writes:false});
 }catch(error){first=error;throw error}
 finally{if(handle)try{await handle.close()}catch(error){if(first)Object.defineProperty(first,'cleanupCause',{value:error});else throw error}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 try{if(process.argv.length!==3)fail('JOURNAL_PATH_REQUIRED');process.stdout.write(JSON.stringify(await inspectJournalSchema(process.argv[2]))+'\n');}
 catch(error){const known=typeof error?.code==='string'&&/^JOURNAL_[A-Z_]+$/.test(error.code)?error.code:'JOURNAL_READ_FAILED';process.stderr.write(known+'\n');process.exitCode=1;}
}
