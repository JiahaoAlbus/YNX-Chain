import {decodeBase64} from "./base64.ts";
import {decodeTextPreview} from './text-preview.ts';
import type {QueueIdentity} from './api.ts';
type Ports={readRecord:(id:string)=>Promise<string>;readMarker:(id:string)=>Promise<string|null>;binding:(content:string)=>Promise<{bytes:string;sha512:string}>};
// A local preparation marker proves what was prepared, not whether it was sent.
async function readLocalOriginalBytes(id:string,identity:QueueIdentity,ports:Ports,isCurrent:()=>boolean,maxBytes:number):Promise<Uint8Array>{
 const current=()=>{if(!isCurrent())throw Error('Original preview cancelled or session changed')};current();
 if(!/^[0-9a-f]{32}$/.test(id))throw Error('Invalid original ID');
 const source=await ports.readRecord(id);current();if(source.length>131072)throw Error('Local original record exceeds preview limit');
 let r:any;try{r=JSON.parse(source)}catch{throw Error('Local original record unavailable')}
 if(r?.schemaVersion!==2||r.id!==id||r.identity?.endpoint!==identity.endpoint||r.identity?.account!==identity.account||r.identity?.product!==identity.product||typeof r.name!=='string'||typeof r.mime!=='string'||typeof r.bytes!=='string'||!/^(0|[1-9][0-9]*)$/.test(r.bytes)||Number(r.bytes)>maxBytes||typeof r.sha512!=='string'||!/^[0-9a-f]{128}$/.test(r.sha512)||typeof r.content!=='string'||r.content.length!==Math.ceil(Number(r.bytes)/3)*4||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(r.content))throw Error('Local original input unavailable');
 const expected=JSON.stringify({schemaVersion:1,id:r.id,identity:r.identity,bytes:r.bytes,sha512:r.sha512,name:r.name,mime:r.mime});
 if(await ports.readMarker(id+'p')!==expected)throw Error('Original preparation marker unavailable');current();
 const b=await ports.binding(r.content);current();if(b.bytes!==r.bytes||b.sha512!==r.sha512)throw Error('Local original content changed');
 let bytes:Uint8Array;try{bytes=decodeBase64(r.content,maxBytes)}catch{throw Error('Local original encoding invalid')};if(bytes.length!==Number(r.bytes))throw Error('Local original encoding invalid');
 if(await ports.readRecord(id)!==source)throw Error('Local original record changed');current();if(await ports.readMarker(id+'p')!==expected)throw Error('Original preparation marker changed');current();return bytes;
}
export async function readLocalOriginalText(id:string,identity:QueueIdentity,ports:Ports,isCurrent:()=>boolean):Promise<string>{const bytes=await readLocalOriginalBytes(id,identity,ports,isCurrent,65536);if(!isCurrent())throw Error('Original preview cancelled or session changed');return decodeTextPreview(bytes)}
export async function readLocalOriginalHex(id:string,identity:QueueIdentity,ports:Ports,isCurrent:()=>boolean):Promise<string>{const bytes=await readLocalOriginalBytes(id,identity,ports,isCurrent,4096);if(!isCurrent())throw Error('Original preview cancelled or session changed');const lines:string[]=[];for(let i=0;i<bytes.length;i+=16){const chunk=bytes.subarray(i,i+16),hex=Array.from(chunk,b=>b.toString(16).padStart(2,'0')).join(' '),ascii=Array.from(chunk,b=>b>=32&&b<=126?String.fromCharCode(b):'.').join('');lines.push(`${i.toString(16).padStart(4,'0')}  ${hex}  |${ascii}|`)}return lines.join('\n')}
