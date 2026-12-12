import {constants} from 'node:fs';
import {open,lstat,rename,unlink,link} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {CloudObjectClient,bindBytes} from './object-client.mjs';

const LIMIT=16384,MAX=8*1024*1024;
const privateFile=(s,links=1)=>s.isFile()&&(s.mode&0o077)===0&&s.nlink===links&&(!process.getuid||s.uid===process.getuid());
async function parent(path){const dir=dirname(resolve(path)),s=await lstat(dir);if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)!==0||process.getuid&&s.uid!==process.getuid())throw Error('Private original download directory required');return dir;}
async function sync(path){const f=await open(await parent(path),constants.O_RDONLY|constants.O_NOFOLLOW);try{await f.sync();}finally{await f.close();}}
async function readBytes(path,limit,links=1){
 await parent(path);const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=await f.stat();if(!privateFile(before,links)||before.size>limit)throw Error('Private original download file required');
  const b=Buffer.alloc(limit+1);let n=0;
  while(n<b.length){const r=await f.read(b,n,b.length-n,null);if(!r.bytesRead)break;n+=r.bytesRead;}
  const after=await f.stat(),named=await lstat(path);
  if(n>limit||!privateFile(named,links)||named.dev!==before.dev||named.ino!==before.ino||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw Error('Original download file changed during read');
  return b.subarray(0,n);
 }finally{await f.close();}
}
async function create(path,bytes,created){await parent(path);const f=await open(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);created?.();try{await f.writeFile(bytes);await f.sync();}finally{await f.close();}await sync(path);}
function validate(r){
 const b=r?.selection?.binding;
 if(r?.schema!== 'cloud-original-download/1'||r.product!=='cloud'||typeof r.account!=='string'||!r.account||!['SELECTED','VERIFIED'].includes(r.state)||typeof r.requestID!=='string'||!/^[-A-Za-z0-9_]{16,128}$/.test(r.requestID)||!/^[-A-Za-z0-9_]{1,160}$/.test(r.selection?.objectId??'')||!Number.isSafeInteger(r.selection.version)||r.selection.version<1||!b||!/^(0|[1-9][0-9]*)$/.test(b.bytes??'')||BigInt(b.bytes)>BigInt(MAX)||!/^[0-9a-f]{128}$/.test(b.sha3_512??'')||!/^[0-9a-f]{128}$/.test(b.sha512??'')||typeof r.endpoint!=='string'||typeof r.destination!=='string'||resolve(r.destination)!==r.destination)throw Error('Invalid original download receipt');
 return r;
}
async function read(path){return validate(JSON.parse((await readBytes(path,LIMIT)).toString('utf8')));}
const identity=r=>({schema:r.schema,endpoint:r.endpoint,account:r.account,product:r.product,selection:r.selection,destination:r.destination,requestID:r.requestID});
async function save(path,r){
 if(!isDeepStrictEqual(identity(await read(path)),identity(r)))throw Error('Original download receipt changed');
 const temporary=path+'.'+randomUUID()+'.tmp';let created=false;
 try{await create(temporary,JSON.stringify(r)+'\n',()=>{created=true;});await rename(temporary,path);await sync(path);}
 finally{if(created)await unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
async function verifyDestination(path,expected,links=1){
 const b=await readBytes(path,MAX,links);
 if(!isDeepStrictEqual(bindBytes(b),expected))throw Error('Original download destination differs; preserved without overwrite');
}
async function publish(path,bytes,expected,requestID){
 const temporary=path+'.'+requestID+'.download';let named;
 try{named=await lstat(path);}catch(e){if(e.code!=='ENOENT')throw e;}
 if(named){
  if(named.nlink===2){
   // Reconcile a crash after no-replace link but before staging unlink. Only
   // the same original inode and fully verified bytes may discharge this debt.
   const stage=await lstat(temporary);
   if(!privateFile(stage,2)||stage.dev!==named.dev||stage.ino!==named.ino)throw Error('Original download destination has unrelated hard links');
   await verifyDestination(path,expected,2);await unlink(temporary);await sync(path);
  }
  await verifyDestination(path,expected);return;
 }
 let created=false,adopted=false;
 try{
  try{await create(temporary,bytes,()=>{created=true;});}
  catch(e){if(e.code!=='EEXIST')throw e;await verifyDestination(temporary,expected);adopted=true;}
  // Atomic no-replace publication. A crash cannot expose a partially written
  // destination; recovery verifies an already published file independently.
  try{await link(temporary,path);}catch(e){if(e.code!=='EEXIST')throw e;}
 }finally{if(created||adopted)await unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
 await sync(path);await verifyDestination(path,expected);
}

export async function downloadOriginal(client,endpoint,objectId,destination,receiptPath,{version}={}){
 endpoint=new URL(endpoint).href.replace(/\/$/,'');destination=resolve(destination);receiptPath=resolve(receiptPath);
 if(!(client instanceof CloudObjectClient)||client.endpoint!==endpoint)throw Error('Original download client endpoint differs');
 if(destination===receiptPath)throw Error('Separate download destination and receipt required');
 if(version!==undefined&&(!Number.isSafeInteger(version)||version<1))throw Error('Invalid original download version');
 await parent(destination);await parent(receiptPath);
 const session=await client.currentSession();
 if(session.product!=='cloud'||!session.scopes.includes('files.read'))throw Error('Current original files.read scope required');
 let r;
 try{r=await read(receiptPath);}catch(e){
  if(e.code!=='ENOENT')throw e;
  const selection=await client.selectDownload(objectId,version);
  r={schema:'cloud-original-download/1',endpoint,account:session.account,product:session.product,selection,destination,requestID:randomUUID(),state:'SELECTED'};
  try{await create(receiptPath,JSON.stringify(r)+'\n');}catch(e){if(e.code!=='EEXIST')throw e;r=await read(receiptPath);}
 }
 if(r.endpoint!==endpoint||r.account!==session.account||r.product!==session.product||r.destination!==destination||r.selection.objectId!==objectId||version!==undefined&&r.selection.version!==version)throw Error('Receipt belongs to another original account, endpoint, version or destination');
 // Retry only the selected GET, even if the current object has advanced.
 // An existing local file never substitutes for current server authorization.
 let bytes;
 try{bytes=await client.downloadSelected(r.selection);}
 catch(cause){throw Object.assign(Error(cause instanceof Error?cause.message:'Original download read failed',{cause}),{outcome:'DOWNLOAD_PENDING',requestID:r.requestID,...(Number.isInteger(cause?.status)?{status:cause.status}:{})});}
 await publish(destination,bytes,r.selection.binding,r.requestID);
 await save(receiptPath,{...r,state:'VERIFIED'});
 return {outcome:'VERIFIED',requestID:r.requestID,objectId,version:r.selection.version,binding:r.selection.binding,destination};
}
