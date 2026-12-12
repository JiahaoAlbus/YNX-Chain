import {canonicalCloudEndpoint} from "./api.ts";
import {nativeBoundedRead,type NativeBoundedRead} from "./native-bounded-read.ts";

const requestPattern=/^[A-Za-z0-9_-]{16,128}$/;
const objectPattern=/^[A-Za-z0-9_-]{1,160}$/;
const digestPattern=/^[0-9a-f]{64}$/;
const bindingPattern=/^[0-9a-f]{128}$/;
const unknown=()=>({outcome:"UNKNOWN" as const,currentAccess:"NOT_ASSERTED" as const});
export const unchanged=(current:()=>boolean,signal?:AbortSignal)=>{if(!current()||signal?.aborted)throw Error("Original observation unavailable; outcome UNKNOWN.")};
export function validBinding(b:any){return b&&typeof b==="object"&&Object.keys(b).sort().join(",")==="bytes,sha3_512,sha512"&&typeof b.bytes==="string"&&/^(0|[1-9][0-9]*)$/.test(b.bytes)&&bindingPattern.test(b.sha3_512)&&bindingPattern.test(b.sha512)}
function sameBinding(a:any,b:any){if(a===undefined&&b===undefined)return true;return validBinding(a)&&validBinding(b)&&a.bytes===b.bytes&&a.sha3_512===b.sha3_512&&a.sha512===b.sha512}
export async function readJSON(response:Response,current:()=>boolean,signal?:AbortSignal){
  if(!response.body||typeof response.body.getReader!=="function")throw Error("Original observation unavailable; outcome UNKNOWN.");
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let total=0;
  const cancel=()=>{try{void reader.cancel().catch(()=>{})}catch{}};signal?.addEventListener("abort",cancel,{once:true});if(signal?.aborted)cancel();
  try{for(;;){const part=await reader.read();unchanged(current,signal);if(part.done)break;if(!(part.value instanceof Uint8Array)||(total+=part.value.byteLength)>32768)throw Error("Original observation unavailable; outcome UNKNOWN.");chunks.push(part.value)}}catch(e){cancel();throw e}finally{signal?.removeEventListener("abort",cancel);reader.releaseLock()}
  const all=new Uint8Array(total);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.byteLength}return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(all));
}
export async function readOriginal(endpoint:string,path:string,token:string,current:()=>boolean,signal?:AbortSignal,native?:NativeBoundedRead|null){
  unchanged(current,signal);const url=endpoint+path;
  if(native!==undefined){try{const result=await nativeBoundedRead(native,url,token,false,signal,32768);unchanged(current,signal);return {status:result.status,value:result.value,protocols:result.headers["x-cloud-object-protocols"]}}catch(e){unchanged(current,signal);if(path.startsWith("/object-operations/")&&native) return {status:503,value:undefined,protocols:undefined};throw e}}
  const r=await fetch(url,{headers:{Authorization:`Bearer ${token}`},cache:"no-store",redirect:"error",signal});unchanged(current,signal);if(r.url!==url||r.headers.has("content-range")||r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json"||![200,401,403,404,503].includes(r.status))throw Error("Original observation unavailable; outcome UNKNOWN.");const value=r.status===200?await readJSON(r,current,signal):undefined;return {status:r.status,value,protocols:r.headers.get("x-cloud-object-protocols")};
}
// User-supplied original receipt DATA; only authenticated GETs, no mutation or claim.
export async function observeOriginalAccessReceipt(receipt:any,context:{endpoint:string;token:string;objectID:string},current:()=>boolean,signal?:AbortSignal,native?:NativeBoundedRead|null){
  unchanged(current,signal);const endpoint=canonicalCloudEndpoint(context.endpoint),{token,objectID}=context,account=receipt?.account;
  if(typeof token!=="string"||!token||typeof account!=="string"||!account||receipt?.schemaVersion!==1||receipt.kind!=="object-access-mutation"||receipt.endpoint!==endpoint||receipt.product!=="cloud"||!["PREPARED","UNKNOWN","COMMITTED"].includes(receipt.state)||!requestPattern.test(receipt.requestID??"")||!objectPattern.test(objectID??"")||!Number.isSafeInteger(receipt.resultVersion)||receipt.resultVersion<0)throw Error("Original receipt does not match this Cloud selection.");
  const sel=receipt.selection;if(!sel||Object.keys(sel).sort().join(",")!=="action,allow,expectedRevision,objectId,targetSHA256"||sel.action!=="access"||sel.objectId!==objectID||typeof sel.allow!=="boolean"||!digestPattern.test(sel.targetSHA256??"")||typeof sel.expectedRevision!=="string"||!/^[1-9][0-9]*$/.test(sel.expectedRevision)||BigInt(sel.expectedRevision)>=18446744073709551615n||(receipt.resultBinding!==undefined&&!validBinding(receipt.resultBinding)))throw Error("Original receipt does not match this Cloud selection.");
  const expected={action:sel.action,objectId:sel.objectId,expectedRevision:sel.expectedRevision,targetSHA256:sel.targetSHA256,allow:sel.allow},requestID=receipt.requestID,resultVersion=receipt.resultVersion,resultBinding=receipt.resultBinding===undefined?undefined:{...receipt.resultBinding};
  const session=async()=>{const r=await readOriginal(endpoint,"/session",token,current,signal,native);if(r.status!==200||typeof r.protocols!=="string"||r.protocols.length>4096||!r.protocols.trim().split(/\s+/).includes("access-once-v1"))throw Error("Original observation unavailable; outcome UNKNOWN.");const s=r.value,issued=Date.parse(s?.issuedAt),expires=Date.parse(s?.expiresAt),now=Date.now();if(s?.schemaVersion!==1||s.product!=="cloud"||s.account!==account||!Array.isArray(s.scopes)||!s.scopes.includes("permissions.manage")||!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now||expires<=now||expires<=issued)throw Error("Original observation unavailable; outcome UNKNOWN.");unchanged(current,signal)};
  await session();const r=await readOriginal(endpoint,"/object-operations/"+encodeURIComponent(requestID),token,current,signal,native),observed=r.value;
  await session();unchanged(current,signal);if(r.status!==200||observed?.outcome==="UNKNOWN")return unknown();const selection=observed?.selection;
  if(observed?.outcome!=="COMMITTED"||observed.deleted||observed.objectId!==objectID||!selection||Object.keys(selection).sort().join(",")!=="action,allow,expectedRevision,objectId,targetSHA256"||Object.keys(expected).some(k=>selection[k]!==expected[k as keyof typeof expected])||observed.revision!==(BigInt(expected.expectedRevision)+1n).toString()||(observed.version===undefined?0:observed.version)!==resultVersion||!sameBinding(observed.binding,resultBinding))return unknown();return {outcome:"COMMITTED" as const,currentAccess:"NOT_ASSERTED" as const};
}
