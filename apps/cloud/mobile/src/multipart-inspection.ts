type FileInfo={exists:boolean;isDirectory?:boolean;size?:number;modificationTime?:number};
type FileHandle={readonly offset:number|null;readonly size:number|null;readBytes:(length:number)=>Uint8Array;close:()=>void};
type Port={stat:(uri:string)=>Promise<FileInfo>;open:(uri:string)=>FileHandle;yield?:()=>Promise<void>};
type Hasher={update:(bytes:Uint8Array)=>unknown;digest:()=>Uint8Array};
const max=64*1024*1024,partSize=8*1024*1024,chunk=65536;
const hex=(bytes:Uint8Array)=>Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
// Local, ephemeral inspection only: no request ID, holder, upload or durable receipt.
export async function inspectMultipartFile(uri:string,pickerSize:number|undefined,port:Port,isCurrent:()=>boolean,createHash:()=>Hasher){
 if(typeof uri!=='string'||!uri.startsWith('file://')||/[\r\n\0]/.test(uri)||!isCurrent())throw Error('Local file unavailable');
 const before=await port.stat(uri);if(!isCurrent())throw Error('Inspection stopped');const size=before.size;
 if(!before.exists||before.isDirectory!==false||!Number.isSafeInteger(size)||size===undefined||size<=partSize||size>max||typeof before.modificationTime!=='number'||!Number.isFinite(before.modificationTime)||(pickerSize!==undefined&&(!Number.isSafeInteger(pickerSize)||pickerSize!==size)))throw Error('Inspection requires a stable file larger than 8 MiB and at most 64 MiB');
 const whole=createHash();let part=createHash();const handle=port.open(uri);let offset=0,partBytes=0;const parts:{number:number;bytes:number;sha256:string}[]=[];
 try{if(!isCurrent()||handle.offset!==0||handle.size!==size||handle.offset!==0)throw Error('Local file handle unavailable');
  while(offset<size){if(!isCurrent()||handle.offset!==offset)throw Error('Inspection stopped or file changed');const wanted=Math.min(chunk,size-offset,partSize-partBytes),bytes=handle.readBytes(wanted);if(!(bytes instanceof Uint8Array)||bytes.length===0||bytes.length>wanted||handle.offset!==offset+bytes.length)throw Error('Local file read incomplete');whole.update(bytes);part.update(bytes);offset+=bytes.length;partBytes+=bytes.length;
   if(partBytes===partSize||offset===size){parts.push({number:parts.length+1,bytes:partBytes,sha256:hex(part.digest())});partBytes=0;if(offset<size)part=createHash()}
   if(offset<size){if(port.yield)await port.yield();else await new Promise<void>(r=>setTimeout(r,0))}
  }
  if(!isCurrent()||handle.offset!==size||handle.size!==size||handle.offset!==size)throw Error('Inspection stopped or file changed');
 }finally{handle.close()}
 const after=await port.stat(uri);if(!isCurrent()||!after.exists||after.isDirectory!==false||after.size!==size||after.modificationTime!==before.modificationTime)throw Error('Inspection stopped or file changed');return {size,sha256:hex(whole.digest()),parts};
}
