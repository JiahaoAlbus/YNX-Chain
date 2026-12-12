import {canonicalCloudEndpoint,type QueueIdentity} from './api.ts';

type Store={create:(id:string,body:string,digest:string)=>Promise<unknown>;read:(id:string)=>Promise<unknown>};
type Hasher=(text:string)=>Promise<string>;
const hex=/^[0-9a-f]{64}$/,id=/^[0-9a-f]{32}$/;
// A checksum detects corruption; it is not an authenticity proof or authority.
export function validLocalDraft(p:any,identity:QueueIdentity):boolean{
 try{
  if(!p||Object.keys(p).sort().join(',')!=='completionID,identity,initiationID,kind,parts,schemaVersion,selection,state'||p.schemaVersion!==1||p.kind!=='multipart-local-plan'||p.state!=='UNSUBMITTED_LOCAL_ONLY'||!p.identity||Object.keys(p.identity).sort().join(',')!=='account,endpoint,product'||p.identity.endpoint!==canonicalCloudEndpoint(identity.endpoint)||p.identity.endpoint!==identity.endpoint||p.identity.account!==identity.account||typeof identity.account!=='string'||!identity.account||p.identity.product!=='cloud'||identity.product!=='cloud'||!id.test(p.initiationID)||!id.test(p.completionID)||!Array.isArray(p.parts)||p.parts.length<2||p.parts.length>8)return false;
  const s=p.selection;if(!s||Object.keys(s).sort().join(',')!=='encryption,expectedHash,expectedSize,mime,name,parentId'||typeof s.name!=='string'||!s.name||s.name!==s.name.trim()||new TextEncoder().encode(s.name).length>180||/[\x00/\\]/.test(s.name)||s.parentId!==''||s.mime!=='application/octet-stream'||!s.encryption||Object.keys(s.encryption).join(',')!=='clientSide'||s.encryption.clientSide!==false||!Number.isSafeInteger(s.expectedSize)||s.expectedSize<=8388608||s.expectedSize>67108864||!hex.test(s.expectedHash))return false;
  const seen=new Set([p.initiationID,p.completionID]);if(seen.size!==2)return false;let total=0;
  for(let i=0;i<p.parts.length;i++){const part=p.parts[i];if(!part||Object.keys(part).sort().join(',')!=='bytes,number,requestID,sha256'||part.number!==i+1||!Number.isSafeInteger(part.bytes)||part.bytes<1||part.bytes>8388608||(i<p.parts.length-1&&part.bytes!==8388608)||!hex.test(part.sha256)||!id.test(part.requestID)||seen.has(part.requestID))return false;seen.add(part.requestID);total+=part.bytes}
  return total===s.expectedSize;
 }catch{return false}
}
export async function readLocalDraft(store:Store|null,identifier:string,identity:QueueIdentity,hash:Hasher,current:()=>boolean){
 try{if(!store||typeof store.read!=='function'||!id.test(identifier)||!current())return null;const raw:any=await store.read(identifier);if(!current()||!raw||typeof raw.body!=='string'||raw.body.length>8192||new TextEncoder().encode(raw.body).length>8192||!hex.test(raw.digest??''))return null;const body=raw.body,checksum=raw.digest;if(await hash(body)!==checksum||!current()||raw.body!==body||raw.digest!==checksum)return null;const plan=JSON.parse(body);if(!validLocalDraft(plan,identity)||plan.initiationID!==identifier)return null;Object.freeze(plan.identity);Object.freeze(plan.selection.encryption);Object.freeze(plan.selection);for(const part of plan.parts)Object.freeze(part);Object.freeze(plan.parts);return Object.freeze(plan)}catch{return null}
}
export async function persistLocalDraft(store:Store|null,plan:unknown,identity:QueueIdentity,hash:Hasher,current:()=>boolean){
 try{if(!store||typeof store.create!=='function'||typeof store.read!=='function'||!current()||!validLocalDraft(plan,identity))return 'UNKNOWN' as const;const body=JSON.stringify(plan),identifier=(plan as any).initiationID;if(new TextEncoder().encode(body).length>8192)return 'UNKNOWN' as const;const checksum=await hash(body);if(!current()||!hex.test(checksum)||JSON.stringify(plan)!==body)return 'UNKNOWN' as const;if(await store.create(identifier,body,checksum)!=='STORED'||!current())return 'UNKNOWN' as const;const read=await readLocalDraft(store,identifier,identity,hash,current);return current()&&read&&JSON.stringify(read)===body?'STORED_LOCAL_ONLY' as const:'UNKNOWN' as const}catch{return 'UNKNOWN' as const}
}
// Bounded live scan, not a snapshot: newly inserted earlier IDs require refresh.
export async function listLocalDrafts(store:(Store&{list:(after:string)=>Promise<unknown>})|null,identity:QueueIdentity,after:string,hash:Hasher,current:()=>boolean){
 try{
  if(!store||typeof store.list!=='function'||typeof store.read!=='function'||typeof after!=='string'||(after!==''&&!id.test(after))||!current())return null;
  const page:any=await store.list(after);if(!current()||!page||!Array.isArray(page.ids)||page.ids.length>32||typeof page.next!=='string')return null;
  const ids=page.ids.slice(),next=page.next;
  let last=after;for(const item of ids){if(typeof item!=='string'||!id.test(item)||item<=last)return null;last=item}
  if(next!==''&&(ids.length!==32||next!==last))return null;
  const items:{id:string;name:string;size:number;parts:number}[]= [];let unavailable=false;
  for(const identifier of ids){if(!current())return null;const plan=await readLocalDraft(store,identifier,identity,hash,current);if(!current())return null;if(!plan){unavailable=true;continue}items.push({id:identifier,name:plan.selection.name.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'�'),size:plan.selection.expectedSize,parts:plan.parts.length})}
  return {items,next,unavailable};
 }catch{return null}
}
