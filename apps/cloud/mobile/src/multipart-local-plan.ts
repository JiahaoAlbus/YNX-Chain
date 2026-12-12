import {canonicalCloudEndpoint,type QueueIdentity} from './api.ts';
type Inspection={size:number;sha256:string;parts:{number:number;bytes:number;sha256:string}[]};
const digest=/^[0-9a-f]{64}$/;
// Go trims U+0085, while JS trim does not; JSON replaces unpaired surrogates.
// Reject inputs whose exact name cannot survive the service wire contract.
export function stableMultipartName(name:unknown):name is string{
 if(typeof name!=='string'||!name||name!==name.trim()||name.startsWith('\u0085')||name.endsWith('\u0085')||new TextEncoder().encode(name).length>180||/[\x00/\\]/.test(name))return false;
 for(let i=0;i<name.length;i++){const c=name.charCodeAt(i);if(c>=0xd800&&c<=0xdbff){if(++i>=name.length)return false;const d=name.charCodeAt(i);if(d<0xdc00||d>0xdfff)return false}else if(c>=0xdc00&&c<=0xdfff)return false}
 return true;
}
// An ephemeral, non-authoritative draft. This function never stores or sends it.
// A separate qualified durable custody implementation is required before entry.
export async function makeLocalMultipartPlan(identity:QueueIdentity,name:string,input:Inspection,random:(n:number)=>Promise<Uint8Array>,current:()=>boolean){
 const fail=()=>{throw Error('Local multipart preparation unavailable')};
 if(!current()||identity?.product!=='cloud'||typeof identity.account!=='string'||!identity.account||canonicalCloudEndpoint(identity.endpoint)!==identity.endpoint||!stableMultipartName(name)||!input||!Number.isSafeInteger(input.size)||input.size<=8388608||input.size>67108864||!digest.test(input.sha256)||!Array.isArray(input.parts)||input.parts.length<2||input.parts.length>8)fail();
 const boundIdentity=Object.freeze({endpoint:identity.endpoint,account:identity.account,product:'cloud' as const});
 const selection=Object.freeze({name,parentId:'',mime:'application/octet-stream',encryption:Object.freeze({clientSide:false}),expectedSize:input.size,expectedHash:input.sha256});
 let total=0;const parts=input.parts.map((p,i)=>{if(!p||p.number!==i+1||!Number.isSafeInteger(p.bytes)||p.bytes<1||p.bytes>8388608||(i<input.parts.length-1&&p.bytes!==8388608)||!digest.test(p.sha256))return fail();total+=p.bytes;return Object.freeze({number:p.number,bytes:p.bytes,sha256:p.sha256})});if(total!==selection.expectedSize)fail();
 const ids:string[]=[],seen=new Set<string>();for(let i=0;i<parts.length+2;i++){if(!current())fail();const bytes=await random(16);if(!current()||!(bytes instanceof Uint8Array)||bytes.length!==16)fail();const id=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');if(seen.has(id))fail();seen.add(id);ids.push(id)}
 return Object.freeze({schemaVersion:1,kind:'multipart-local-plan',state:'UNSUBMITTED_LOCAL_ONLY',identity:boundIdentity,selection,initiationID:ids[0]!,parts:Object.freeze(parts.map((p,i)=>Object.freeze({...p,requestID:ids[i+1]!}))),completionID:ids[ids.length-1]!});
}
