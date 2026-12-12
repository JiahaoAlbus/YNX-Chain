type Handle={readonly size:number|null;readonly offset:number|null;readBytes:(length:number)=>Uint8Array;close:()=>void};
export function parseMultipartReceiptText(value:unknown):unknown{
 if(typeof value!=='string'||value.length<1||value.length>8192||new TextEncoder().encode(value).byteLength>8192)throw Error('Original receipt unavailable');
 try{return JSON.parse(value)}catch{throw Error('Original receipt unavailable')}
}
// Pasted JSON may contain arbitrary secrets; accept only fields generated for the
// original receipt types. Observers validate the full nested operation binding.
export function parsePastedMultipartReceipt(value:unknown):unknown{
 const r:any=parseMultipartReceiptText(value);if(!r||typeof r!=="object"||Array.isArray(r))throw Error('Original receipt unavailable');
 const common=['schemaVersion','kind','endpoint','account','product','selection','requestID','state'];
 const extra=r.kind==='multipart-initiate'?['uploadID']:r.kind==='multipart-part'?[]:r.kind==='multipart-completion'?['protocol','objectID']:r.kind==='share-access-request'?['accessRequestID']:r.kind==='access-decision'?['grantID']:r.kind==='grant-revoke'?[]:null;
 if(!extra||common.some(k=>!Object.hasOwn(r,k))||Object.keys(r).some(k=>!common.includes(k)&&!extra.includes(k)))throw Error('Original receipt unavailable');
 return r;
}
export async function readMultipartContentUri(native:{readReceipt:(uri:string)=>Promise<unknown>}|null,uri:string,signal:AbortSignal):Promise<unknown>{
 if(!native||typeof native.readReceipt!=='function'||!uri.startsWith('content://')||signal.aborted)throw Error('Original receipt unavailable');
 let cancel:()=>void=()=>{};const aborted=new Promise<never>((_,reject)=>{cancel=()=>reject(Error('Original receipt unavailable'))});signal.addEventListener('abort',cancel,{once:true});
 try{if(signal.aborted)throw Error('Original receipt unavailable');const value=await Promise.race([Promise.resolve().then(()=>{if(signal.aborted)throw Error('Original receipt unavailable');return native.readReceipt(uri)}),aborted]);if(signal.aborted)throw Error('Original receipt unavailable');return parseMultipartReceiptText(value)}finally{signal.removeEventListener('abort',cancel)}
}
export async function pickIOSMultipartReceipt(native:{pick:()=>Promise<unknown>;cancel:()=>void}|null,signal:AbortSignal):Promise<unknown>{
 if(!native||typeof native.pick!=='function'||typeof native.cancel!=='function'||signal.aborted)throw Error('Original receipt unavailable');
 let cancel:()=>void=()=>{};const aborted=new Promise<never>((_,reject)=>{cancel=()=>{try{native.cancel()}catch{}reject(Error('Original receipt unavailable'))}});signal.addEventListener('abort',cancel,{once:true});
 try{if(signal.aborted)throw Error('Original receipt unavailable');const value=await Promise.race([Promise.resolve().then(()=>{if(signal.aborted)throw Error('Original receipt unavailable');return native.pick()}),aborted]);if(signal.aborted)throw Error('Original receipt unavailable');return parseMultipartReceiptText(value)}finally{signal.removeEventListener('abort',cancel)}
}
// Only read the user-selected handle; never log or persist its contents.
export function readMultipartReceiptFile(open:()=>Handle,current:()=>boolean):unknown{
 if(!current())throw Error('Original receipt unavailable');const handle=open();
 try{
  const size=handle.size;if(!Number.isSafeInteger(size)||size===null||size<1||size>8192||handle.offset!==0)throw Error('Original receipt unavailable');
  const bytes=new Uint8Array(size);let offset=0;
  while(offset<size){if(!current()||handle.offset!==offset)throw Error('Original receipt unavailable');const part=handle.readBytes(size-offset);if(!(part instanceof Uint8Array)||!part.length||part.length>size-offset||handle.offset!==offset+part.length)throw Error('Original receipt unavailable');bytes.set(part,offset);offset+=part.length}
  if(!current()||handle.size!==size||handle.offset!==size||handle.readBytes(1).length!==0||!current())throw Error('Original receipt unavailable');
  let encoded='';for(const b of bytes)encoded+='%'+b.toString(16).padStart(2,'0');return parseMultipartReceiptText(decodeURIComponent(encoded));
 }catch{throw Error('Original receipt unavailable')}finally{handle.close()}
}
