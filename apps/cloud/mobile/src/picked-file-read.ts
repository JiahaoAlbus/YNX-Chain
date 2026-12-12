import {encodeBase64} from "./base64.ts";
type FileInfo={exists:boolean;isDirectory?:boolean;size?:number;modificationTime?:number};
type FileHandle={readonly offset:number|null;readonly size:number|null;readBytes:(length:number)=>Uint8Array;close:()=>void};
type PickedFilePort={stat:(uri:string)=>Promise<FileInfo>;open:(uri:string)=>FileHandle;yield?:()=>Promise<void>};
const limit=8388608,chunkLimit=65536;

// One read-only handle avoids the legacy implementation's unchecked seek/skip.
// The picker copy and same-size in-place changes are not authenticated here.
export async function readPickedFile(uri:string,pickerSize:number|undefined,port:PickedFilePort,isCurrent:()=>boolean,maxBytes:number=limit){
  if(typeof uri!=="string"||!uri.startsWith("file://")||/[\r\n\0]/.test(uri)||!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>limit||!isCurrent())throw Error("Selected file unavailable");
  const before=await port.stat(uri);if(!isCurrent())throw Error("Cloud folder or session changed; no upload sent");
  const size=before.size;if(!before.exists||before.isDirectory!==false||!Number.isSafeInteger(size)||size===undefined||size<0||size>maxBytes||typeof before.modificationTime!=="number"||!Number.isFinite(before.modificationTime)||(pickerSize!==undefined&&(!Number.isSafeInteger(pickerSize)||pickerSize!==size)))throw Error("Selected file size unavailable or exceeds limit");
  const bytes=new Uint8Array(size),handle=port.open(uri);let offset=0;
  try{
    if(!isCurrent()||handle.offset!==0||handle.size!==size||handle.offset!==0)throw Error("Selected file handle unavailable");
    while(offset<size){
      if(!isCurrent()||handle.offset!==offset)throw Error("Selected file or session changed; no upload sent");
      const wanted=Math.min(chunkLimit,size-offset),part=handle.readBytes(wanted);
      if(!(part instanceof Uint8Array)||part.length===0||part.length>wanted||handle.offset!==offset+part.length)throw Error("Selected file read incomplete");
      bytes.set(part,offset);offset+=part.length;
      if(offset<size){if(port.yield)await port.yield();else await new Promise<void>(resolve=>setTimeout(resolve,0))}
    }
    if(!isCurrent()||handle.offset!==size||handle.size!==size||handle.offset!==size)throw Error("Selected file or session changed; no upload sent");
  }finally{handle.close()}
  const after=await port.stat(uri);if(!isCurrent()||!after.exists||after.isDirectory!==false||after.size!==size||after.modificationTime!==before.modificationTime)throw Error("Selected file or session changed; no upload sent");
  if(!isCurrent())throw Error("Cloud folder or session changed; no upload sent");return encodeBase64(bytes);
}
