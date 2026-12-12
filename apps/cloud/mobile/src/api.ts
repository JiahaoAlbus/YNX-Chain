import {nativeBoundedRead,NativeJSONError,type NativeBoundedRead} from "./native-bounded-read.ts";
export type CloudObject={id:string;name:string;kind:"file"|"folder"|"doc";size:number;version:number;starred:boolean;trashedAt?:string;updatedAt:string;binding?:{bytes:string;sha3_512:string;sha512:string}};
export type DownloadVersion={number:number;createdAt:string;binding?:{bytes:string;sha3_512:string;sha512:string};unavailable?:"NO_BINDING"|"TOO_LARGE"};
export function verifiedVersions(object:CloudObject,versions:unknown):DownloadVersion[]{
  if(object.kind!=="file"||!/^[A-Za-z0-9_-]{1,160}$/.test(object.id)||!Array.isArray(versions))throw Error("Invalid version list");
  const seen=new Set<number>();return versions.map((v:any)=>{const b=v?.binding;if(v?.objectId!==object.id||!Number.isSafeInteger(v.number)||v.number<1||seen.has(v.number)||typeof v.createdAt!=="string"||!Number.isFinite(Date.parse(v.createdAt)))throw Error("Invalid version list");seen.add(v.number);const metadata={number:v.number,createdAt:v.createdAt};if(b===undefined||b===null)return {...metadata,unavailable:"NO_BINDING" as const};if(typeof b.bytes!=="string"||!/^(0|[1-9][0-9]*)$/.test(b.bytes)||typeof b.sha512!=="string"||!/^[0-9a-f]{128}$/.test(b.sha512)||typeof b.sha3_512!=="string"||!/^[0-9a-f]{128}$/.test(b.sha3_512))throw Error("Invalid version binding");if(Number(b.bytes)>8388608)return {...metadata,unavailable:"TOO_LARGE" as const};return {...metadata,binding:{bytes:b.bytes,sha3_512:b.sha3_512,sha512:b.sha512}}});
}
export type DataErasureReceipt={schemaVersion:1;id:string;ownerHash:string;product:"cloud";status:string;pendingBlobs:number;completedBlobs:number;requestedAt:string;updatedAt:string;deleted:Record<string,number>;retained:Record<string,string>;coverage:string};
export type QueueIdentity={endpoint:string;account:string;product:"cloud"};
export type OfflineUpload={schemaVersion:2;id:string;identity:QueueIdentity;name:string;mime:string;content:string;bytes:string;sha512:string;queuedAt:string};
export type QueuePorts={readMarker:(id:string)=>Promise<string|null>;writeMarker:(id:string,value:string)=>Promise<void>;readRecord:(id:string)=>Promise<OfflineUpload>;binding:(content:string)=>Promise<{bytes:string;sha512:string}>;isCurrent?:()=>boolean;signal?:AbortSignal;claimEntry?:(id:string,value:string)=>Promise<"CLAIMED"|"EXISTS"|"UNKNOWN">};
const requestID=/^[A-Za-z0-9_-]{16,128}$/;
let queueBusy=false;
// Diagnostic only: even a readable database is not proof of complete history.
export async function nativeClaimHistoryStatus(native:{historyStatus:()=>Promise<unknown>}|undefined):Promise<"PRESENT_UNVERIFIED"|"UNKNOWN">{
  if(!native||typeof native.historyStatus!=="function")return "UNKNOWN";
  try{return await native.historyStatus()==="PRESENT_UNVERIFIED"?"PRESENT_UNVERIFIED":"UNKNOWN"}catch{return "UNKNOWN"}
}
// A native CLAIMED is useful only after the original marker is durably read back.
// A failure after native commit stays UNKNOWN; never release or replace a claim.
export function makeNativeClaimPort(native:{claim:(id:string,digest:string)=>Promise<unknown>}|undefined,hash:(value:string)=>Promise<string>,write:(id:string,value:string)=>Promise<void>,read:(id:string)=>Promise<string|null>){
  return async(id:string,value:string):Promise<"CLAIMED"|"EXISTS"|"UNKNOWN">=>{
    if(!native||typeof native.claim!=="function"||!/^[0-9a-f]{32}$/.test(id))return "UNKNOWN";
    try{
      const digest=await hash(value);if(!/^[0-9a-f]{64}$/.test(digest))return "UNKNOWN";
      const result=await native.claim(id,digest);
      if(result==="EXISTS")return "EXISTS";
      if(result!=="CLAIMED")return "UNKNOWN";
      await write(id,value);
      return await read(id)===value?"CLAIMED":"UNKNOWN";
    }catch{return "UNKNOWN"}
  };
}
export function queueObservationMessage(observed:number,legacy:boolean,failure:boolean){
  if(!Number.isSafeInteger(observed)||observed<0)throw Error("Invalid observation count");
  return [observed?`Server observed COMMITTED for ${observed} original upload(s); local outcome remains UNKNOWN. Records are preserved.`:"",legacy?"Older offline uploads have UNKNOWN status and remain preserved; they were not sent.":"",failure?"A queue operation could not be verified; its status remains UNKNOWN and the record was preserved.":""].filter(Boolean).join("\n\n");
}
export function canonicalCloudEndpoint(base:string){
  const u=new URL(base);
  if(!["http:","https:"].includes(u.protocol)||u.username||u.password||u.search||u.hash||!u.hostname||!u.pathname.endsWith("/api/v1"))throw Error("Invalid Cloud endpoint");
  return u.href.replace(/\/$/,"");
}
// Read exactly the selected version and bind actual bytes to selected metadata.
export async function downloadPinned(base:string,token:string,object:CloudObject,hash:(algorithm:"SHA256"|"SHA512"|"SHA3-512",data:Uint8Array<ArrayBuffer>)=>Promise<string>,isCurrent:()=>boolean,signal?:AbortSignal,native?:NativeBoundedRead|null){
  const endpoint=canonicalCloudEndpoint(base),expected=object.binding;
  if(!/^[A-Za-z0-9_-]{1,160}$/.test(object.id)||!Number.isSafeInteger(object.version)||object.version<1||!expected||!/^(0|[1-9][0-9]*)$/.test(expected.bytes)||Number(expected.bytes)>8388608||!/^[0-9a-f]{128}$/.test(expected.sha512)||!/^[0-9a-f]{128}$/.test(expected.sha3_512))throw Error("Selected object version binding unavailable");
  const selected={id:object.id,version:object.version,bytes:expected.bytes,sha512:expected.sha512,sha3:expected.sha3_512};
  const verify=async(bytes:Uint8Array<ArrayBuffer>,sha256:string)=>{for(const [algorithm,expectedHash] of [["SHA256",sha256],["SHA512",selected.sha512],["SHA3-512",selected.sha3]] as const){if(!isCurrent()||signal?.aborted)throw Error("Cloud session changed or download cancelled");let cancel:()=>void=()=>{};const aborted=new Promise<never>((_,reject)=>{cancel=()=>reject(Error("Cloud session changed or download cancelled"))});signal?.addEventListener("abort",cancel,{once:true});try{if(signal?.aborted)throw Error("Cloud session changed or download cancelled");const work=Promise.resolve().then(()=>hash(algorithm,bytes));const actual=await(signal?Promise.race([work,aborted]):work);if(!isCurrent()||signal?.aborted||actual!==expectedHash)throw Error("Selected version data or session differs")}finally{signal?.removeEventListener("abort",cancel)}}};
  if(!isCurrent()||signal?.aborted)throw Error("Cloud session changed or download cancelled");
  if(native!==undefined){const result=await nativeBoundedRead(native,endpoint+"/objects/"+selected.id+"/content?version="+selected.version,token,true,signal);const bytes=result.bytes,headers=result.headers,sha256=headers["x-content-sha256"];if(!bytes||!isCurrent()||signal?.aborted||headers["x-object-version"]!==String(selected.version)||headers["x-object-bytes"]!==selected.bytes||headers["content-length"]!==selected.bytes||headers["x-content-sha512"]!==selected.sha512||headers["x-content-sha3-512"]!==selected.sha3||typeof sha256!=="string"||!/^[0-9a-f]{64}$/.test(sha256)||String(bytes.length)!==selected.bytes)throw Error("Selected version data or session differs");await verify(bytes,sha256);return bytes}
  const r=await fetch(endpoint+"/objects/"+selected.id+"/content?version="+selected.version,{headers:{Authorization:`Bearer ${token}`},redirect:"error",cache:"no-store",signal});
  const discard=()=>{try{void r.body?.cancel().catch(()=>{})}catch{}};
  if(!isCurrent()||signal?.aborted){discard();throw Error("Cloud session changed or download cancelled");}
  const sha256=r.headers.get("x-content-sha256"),length=r.headers.get("content-length");
  if(r.status!==200||r.headers.has("content-range")||r.headers.get("x-object-version")!==String(selected.version)||r.headers.get("x-object-bytes")!==selected.bytes||r.headers.get("x-content-sha512")!==selected.sha512||r.headers.get("x-content-sha3-512")!==selected.sha3||!sha256||!/^[0-9a-f]{64}$/.test(sha256)||length!==selected.bytes){discard();throw Error("Selected version response differs");}
  // Bound copies into this buffer; native and stream queues are not proven bounded.
  if(!r.body||typeof r.body.getReader!=="function"){discard();throw Error("Streaming download unavailable; download stopped")}
  const reader=r.body.getReader(),bytes=new Uint8Array(Number(selected.bytes));let offset=0;
  const cancelReader=()=>{try{void reader.cancel().catch(()=>{})}catch{}};
  signal?.addEventListener("abort",cancelReader,{once:true});if(signal?.aborted)cancelReader();
  try{for(;;){const part=await reader.read();if(!isCurrent()||signal?.aborted)throw Error("Cloud session changed or download cancelled");if(part.done)break;if(!(part.value instanceof Uint8Array)||offset+part.value.byteLength>bytes.length)throw Error("Download exceeds selected size");bytes.set(part.value,offset);offset+=part.value.byteLength;}}catch(e){cancelReader();throw e}finally{signal?.removeEventListener("abort",cancelReader);reader.releaseLock()}
  if(offset!==bytes.length)throw Error("Download shorter than selected size");
  if(!isCurrent()||signal?.aborted||String(bytes.length)!==selected.bytes)throw Error("Selected version data or session differs");await verify(bytes,sha256);
  return bytes;
}
// Observes link metadata only; it cannot reconcile an original cancellation.
export async function observeLinkState(base:string,token:string,objectId:string,linkId:string,isCurrent:()=>boolean,signal?:AbortSignal,native?:NativeBoundedRead|null):Promise<"REVOKED"|"NOT_REVOKED">{
  const endpoint=canonicalCloudEndpoint(base);
  if(!/^[A-Za-z0-9_-]+$/.test(objectId)||!/^[A-Za-z0-9_-]+$/.test(linkId)||!isCurrent())throw Error("Link observation unavailable");
  const get=async(path:string)=>{if(!isCurrent()||signal?.aborted)throw Error("Cloud session changed");const limit=path==="/session"?32768:1048576;if(native!==undefined){const result=await nativeBoundedRead(native,endpoint+path,token,false,signal,limit);if(result.status!==200||!isCurrent()||signal?.aborted)throw Error("Link observation unavailable");return result.value}const r=await fetch(endpoint+path,{headers:{Authorization:`Bearer ${token}`},redirect:"error",cache:"no-store",signal});if(!isCurrent()||signal?.aborted||r.status!==200||r.headers.has("content-range")||r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json"){try{void r.body?.cancel().catch(()=>{})}catch{}throw Error("Link observation unavailable")}const value=await readSharingJSON(r,signal,limit);if(!isCurrent()||signal?.aborted)throw Error("Cloud session changed");return value};
  const identity=async()=>{const s=await get("/session"),issued=Date.parse(s?.issuedAt),expires=Date.parse(s?.expiresAt),now=Date.now();if(s?.schemaVersion!==1||s.product!=="cloud"||typeof s.account!=="string"||!s.account||!Array.isArray(s.scopes)||s.scopes.some((scope:unknown)=>typeof scope!=="string")||!s.scopes.includes("permissions.manage")||typeof s.issuedAt!=="string"||typeof s.expiresAt!=="string"||!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now||expires<=now||expires<=issued)throw Error("Cloud session unavailable");return s.account};
  const account=await identity();if(!isCurrent()||signal?.aborted)throw Error("Cloud session changed");const links=await get(`/objects/${objectId}/links`);
  if(!Array.isArray(links))throw Error("Link observation unavailable");
  const matches=links.filter((link:any)=>link?.id===linkId);if(matches.length!==1||matches[0].objectId!==objectId||matches[0].role!=="viewer")throw Error("Link observation unavailable");
  const revoked=matches[0].revokedAt;if(revoked!==undefined&&(typeof revoked!=="string"||!Number.isFinite(Date.parse(revoked))))throw Error("Link observation unavailable");
  if(await identity()!==account||!isCurrent())throw Error("Cloud session changed");
  return revoked===undefined?"NOT_REVOKED":"REVOKED";
}
function validIdentity(identity:QueueIdentity){return identity&&identity.product==="cloud"&&typeof identity.account==="string"&&identity.account.length>0&&identity.endpoint===canonicalCloudEndpoint(identity.endpoint)}
function validQueue(record:OfflineUpload){
  return record?.schemaVersion===2&&requestID.test(record.id)&&validIdentity(record.identity)&&typeof record.name==="string"&&record.name.length>0&&typeof record.mime==="string"&&typeof record.content==="string"&&/^(0|[1-9][0-9]*)$/.test(record.bytes)&&/^[0-9a-f]{128}$/.test(record.sha512)&&typeof record.queuedAt==="string";
}
function markerValue(record:OfflineUpload){return JSON.stringify({schemaVersion:1,id:record.id,identity:record.identity,bytes:record.bytes,sha512:record.sha512,name:record.name,mime:record.mime});}
export async function prepareOfflineUpload(record:OfflineUpload,ports:QueuePorts){
  if(!validQueue(record))throw Error("Invalid queued upload");
  const binding=await ports.binding(record.content);
  if(binding.bytes!==record.bytes||binding.sha512!==record.sha512)throw Error("Queued upload content changed");
  if(await ports.readMarker(record.id+"p")!==null||await ports.readMarker(record.id)!==null)throw Error("Original upload identity already exists");
  const expected=markerValue(record);await ports.writeMarker(record.id+"p",expected);
  if(await ports.readMarker(record.id+"p")!==expected)throw Error("Original upload preparation could not be verified");
}
// The in-memory guard covers one JS runtime only. SecureStore read/write is not
// cross-runtime CAS: without an independently supplied atomic claim, an unentered
// original stays UNKNOWN and is never submitted. Existing markers are query-only.
export async function runOfflineUpload(record:OfflineUpload,api:API,ports:QueuePorts){
  if(queueBusy)throw Error("Cloud queue sync already running");
  queueBusy=true;
  try{
    const transport=Object.freeze(new API(canonicalCloudEndpoint(api.base),api.token,api.native));
    const ensureCurrent=()=>{if(ports.signal?.aborted||(ports.isCurrent&&!ports.isCurrent()))throw Error("Cloud session changed or queue check stopped; original upload UNKNOWN")};ensureCurrent();
    record=JSON.parse(JSON.stringify(record)) as OfflineUpload;
    if(!validQueue(record))throw Error("Legacy or invalid queued upload: UNKNOWN; preserved without sending");
    const binding=await ports.binding(record.content);
    if(binding.bytes!==record.bytes||binding.sha512!==record.sha512)throw Error("Queued upload content changed; preserved");
    ensureCurrent();const identity=await transport.originalIdentity(ports.signal);ensureCurrent();
    if(identity.endpoint!==record.identity.endpoint||identity.account!==record.identity.account||identity.product!==record.identity.product)throw Error("Queued upload belongs to another Cloud account or endpoint");
    const expected=markerValue(record);
    if(await ports.readMarker(record.id+"p")!==expected)throw Error("Original upload preparation unavailable; UNKNOWN");
    if(JSON.stringify(await ports.readRecord(record.id))!==JSON.stringify(record))throw Error("Original queue record changed; UNKNOWN");
    const existing=await ports.readMarker(record.id);
    if(existing!==null&&existing!==expected)throw Error("Original upload marker differs; UNKNOWN");
    let submitted:any;
    if(existing===null){
      if(!ports.claimEntry)throw Error("Atomic original upload claim unavailable; UNKNOWN; no upload sent");
      let claim:"CLAIMED"|"EXISTS"|"UNKNOWN";
      try{claim=await ports.claimEntry(record.id,expected);}catch{throw Error("Original upload claim UNKNOWN; no upload sent");}
      if(claim!=="CLAIMED")throw Error("Original upload claim not owned; UNKNOWN; query only");
      if(await ports.readMarker(record.id)!==expected)throw Error("Original upload entry could not be verified; UNKNOWN");
      ensureCurrent();
      try{submitted=await transport.createOriginal(record.id,{kind:"file",name:record.name,mime:record.mime,content:record.content,encryption:{clientSide:false}});}catch{throw Error("Original upload outcome UNKNOWN; query only");}
    }
    let observation:any;
    try{ensureCurrent();observation=await transport.originalOperation(record.id,ports.signal);ensureCurrent()}catch{throw Error("Original upload outcome UNKNOWN; query only");}
    if(observation?.outcome!=="COMMITTED"||observation.deleted||observation.selection!==undefined||observation.kind!=="file"||(observation.parentId===undefined?"":observation.parentId)!==""||observation.version!==1||typeof observation.objectId!=="string"||!/^[A-Za-z0-9_-]{1,160}$/.test(observation.objectId)||observation.binding?.bytes!==record.bytes||observation.binding?.sha512!==record.sha512||!/^[0-9a-f]{128}$/.test(observation.binding?.sha3_512??""))throw Error("Original upload outcome or binding UNKNOWN; preserved");
    if(submitted!==undefined&&(typeof submitted?.id!=="string"||submitted.id!==observation.objectId))throw Error("Original upload response differs; UNKNOWN; preserved");
    const fresh=await ports.readRecord(record.id),freshBinding=await ports.binding(fresh.content);
    if(JSON.stringify(fresh)!==JSON.stringify(record)||freshBinding.bytes!==record.bytes||freshBinding.sha512!==record.sha512||await ports.readMarker(record.id+"p")!==expected||await ports.readMarker(record.id)!==expected)throw Error("Original queue input or entry changed; UNKNOWN");
    ensureCurrent();const current=await transport.originalIdentity(ports.signal);ensureCurrent();
    if(current.endpoint!==identity.endpoint||current.account!==identity.account||current.product!==identity.product)throw Error("Original Cloud session changed; UNKNOWN");
    const finalRecord=await ports.readRecord(record.id),finalBinding=await ports.binding(finalRecord.content);
    if(JSON.stringify(finalRecord)!==JSON.stringify(record)||finalBinding.bytes!==record.bytes||finalBinding.sha512!==record.sha512||await ports.readMarker(record.id+"p")!==expected||await ports.readMarker(record.id)!==expected)throw Error("Original queue input or entry changed; UNKNOWN");
    ensureCurrent();if(existing!==null)return {outcome:"UNKNOWN" as const,originalObservation:"COMMITTED" as const,originalObjectId:observation.objectId as string};
    return {outcome:"COMMITTED" as const,objectId:observation.objectId};
  }finally{queueBusy=false;}
}
export class ListSnapshotConflict extends Error { readonly snapshotConflict=true; constructor(){super("File listing changed or snapshot unavailable; refresh the folder.")} }
export type ListSession={account:string;product:"cloud";snapshot:boolean};
async function readSharingJSON(r:Response,signal?:AbortSignal|null,limit=1048576){
  if(!r.body||typeof r.body.getReader!=="function")throw Error("Streaming sharing response unavailable");
  const reader=r.body.getReader(),bytes=new Uint8Array(limit);let offset=0;
  const cancel=()=>{try{void reader.cancel().catch(()=>{})}catch{}};signal?.addEventListener("abort",cancel,{once:true});if(signal?.aborted)cancel();
  try{for(;;){const part=await reader.read();if(signal?.aborted)throw Error("Sharing read cancelled");if(part.done)break;if(!(part.value instanceof Uint8Array)||offset+part.value.byteLength>bytes.length)throw Error("Sharing response exceeds 1 MiB limit");bytes.set(part.value,offset);offset+=part.value.byteLength}}catch(e){cancel();throw e}finally{signal?.removeEventListener("abort",cancel);reader.releaseLock()}
  if(signal?.aborted)throw Error("Sharing read cancelled");return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,offset)));
}
export class API{
  readonly base:string;readonly token:string;readonly native?:NativeBoundedRead|null;
  constructor(base:string,token:string,native?:NativeBoundedRead|null){this.base=base;this.token=token;this.native=native}
  async call(path:string,init:RequestInit={},requireComplete=false,preserveUnknown=false){const endpoint=requireComplete&&preserveUnknown?canonicalCloudEndpoint(this.base):this.base;if(requireComplete&&preserveUnknown&&this.native!==undefined){const result=await nativeBoundedRead(this.native,endpoint+path,this.token,false,init.signal);if(result.status===503){if(result.value?.outcome==="UNKNOWN")throw Error("Sharing status unavailable; original outcome UNKNOWN");throw Error("Complete JSON response unavailable")}return result.value}const r=await fetch(endpoint+path,{...init,headers:{"Content-Type":"application/json",Authorization:`Bearer ${this.token}`,...init.headers}});const type=r.headers.get("content-type")||"";if(requireComplete&&preserveUnknown&&r.status===503&&!r.headers.has("content-range")&&type.split(";")[0]?.trim().toLowerCase()==="application/json"){let b:any;try{b=await readSharingJSON(r,init.signal)}catch{}if(b?.outcome==="UNKNOWN")throw Error("Sharing status unavailable; original outcome UNKNOWN");throw Error("Complete JSON response unavailable")}if(requireComplete&&(r.status!==200||r.headers.has("content-range")||type.split(";")[0]?.trim().toLowerCase()!=="application/json")){try{void r.body?.cancel().catch(()=>{})}catch{}throw Error("Complete JSON response unavailable")}const b=r.status===204?null:type.includes("json")?(requireComplete&&preserveUnknown?await readSharingJSON(r,init.signal):await r.json()):await r.text();if(!r.ok)throw Error(b?.error||`HTTP ${r.status}`);return b}
  async listSession(signal?:AbortSignal):Promise<ListSession>{
    const endpoint=canonicalCloudEndpoint(this.base);let value:any,protocols:string|null|undefined;
    if(this.native!==undefined){const result=await nativeBoundedRead(this.native,endpoint+"/session",this.token,false,signal,32768);if(result.status!==200)throw Error("Current Cloud read session unavailable");value=result.value;protocols=result.headers["x-cloud-object-protocols"];if(protocols!=null&&(typeof protocols!=="string"||protocols.length>4096))throw Error("Current Cloud read session unavailable")}
    else {const r=await fetch(endpoint+"/session",{headers:{Authorization:`Bearer ${this.token}`},redirect:"error",cache:"no-store",signal});if(r.status!==200||r.headers.has("content-range")||r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")throw Error("Current Cloud read session unavailable");value=await readSharingJSON(r,signal,32768);protocols=r.headers.get("x-cloud-object-protocols")}
    if(signal?.aborted||value?.schemaVersion!==1||value.product!=="cloud"||typeof value.account!=="string"||!value.account||!Array.isArray(value.scopes)||!value.scopes.some((x:unknown)=>x==="files.read"||x==="documents.read")||!Number.isFinite(Date.parse(value.expiresAt))||Date.parse(value.expiresAt)<=Date.now())throw Error("Current Cloud read session unavailable");
    return {account:value.account,product:"cloud",snapshot:!!protocols?.split(/\s+/).includes("list-snapshot-v1")};
  }
  async listPage(view="files",cursor="",parentId="",query="",signal?:AbortSignal,snapshot=""):Promise<{items:CloudObject[];nextCursor:string;snapshot?:string}>{
    if(typeof query!=="string"||query.length>128||/[\x00-\x1f\x7f]/.test(query)||!["files","recent","starred","trash"].includes(view)||cursor&&!/^[A-Za-z0-9_-]{1,160}$/.test(cursor)||parentId&&(!/^[A-Za-z0-9_-]{1,160}$/.test(parentId)||view!=="files"))throw Error("Invalid file page request");
    const q=new URLSearchParams({limit:"200"});if(view!=="files")q.set("view",view);if(cursor)q.set("cursor",cursor);if(parentId)q.set("parentId",parentId);if(query.trim())q.set("q",query.trim());
    if(snapshot&&!(snapshot==="begin"&&!cursor||/^v1_[0-9a-f]{64}$/.test(snapshot)&&!!cursor))throw new ListSnapshotConflict();
    if(snapshot)q.set("snapshot",snapshot);
    let page:any;
    if(this.native!==undefined){let result;try{result=await nativeBoundedRead(this.native,canonicalCloudEndpoint(this.base)+`/objects?${q}`,this.token,false,signal,1048576,!!snapshot)}catch(e){if(snapshot&&e instanceof NativeJSONError&&e.status===200)throw new ListSnapshotConflict();throw e}if(result.status===409){if(result.value?.error==="file listing changed; refresh the folder")throw new ListSnapshotConflict();throw Error("File list request failed (HTTP 409)")}if(result.status!==200)throw Error("Complete JSON response unavailable");page=result.value;if(snapshot&&(typeof page?.snapshot!=="string"||!/^v1_[0-9a-f]{64}$/.test(page.snapshot)||(snapshot!=="begin"&&page.snapshot!==snapshot)))throw new ListSnapshotConflict()}
    else if(snapshot){const r=await fetch(canonicalCloudEndpoint(this.base)+`/objects?${q}`,{headers:{Authorization:`Bearer ${this.token}`},redirect:"error",cache:"no-store",signal});if(r.status===409){let body:any;try{body=await readSharingJSON(r,signal)}catch{}if(body?.error==="file listing changed; refresh the folder")throw new ListSnapshotConflict();throw Error("File list request failed (HTTP 409)")}if(r.status!==200||r.headers.has("content-range")||r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json"){try{void r.body?.cancel().catch(()=>{})}catch{}throw Error("Complete JSON response unavailable")}try{page=await readSharingJSON(r,signal)}catch{throw new ListSnapshotConflict()}if(typeof page?.snapshot!=="string"||!/^v1_[0-9a-f]{64}$/.test(page.snapshot)||(snapshot!=="begin"&&page.snapshot!==snapshot))throw new ListSnapshotConflict()}
    else page=await this.call(`/objects?${q}`,{redirect:"error",cache:"no-store",signal},true);
    if(!Array.isArray(page?.items)||page.items.length>200||page.items.some((o:any)=>!o||typeof o.id!=="string"||!/^[A-Za-z0-9_-]{1,160}$/.test(o.id)||(view==="files"&&(o.parentId===undefined?"":o.parentId)!==parentId)||typeof o.name!=="string"||!["file","folder","doc"].includes(o.kind)||!Number.isSafeInteger(o.size)||o.size<0||!Number.isSafeInteger(o.version)||o.version<0||typeof o.starred!=="boolean"||typeof o.updatedAt!=="string"||!Number.isFinite(Date.parse(o.updatedAt))||(o.trashedAt!==undefined&&(typeof o.trashedAt!=="string"||!Number.isFinite(Date.parse(o.trashedAt))))||(view==="trash"?o.trashedAt===undefined:o.trashedAt!==undefined)||(view==="starred"&&o.starred!==true))||new Set(page.items.map((o:CloudObject)=>o.id)).size!==page.items.length)throw snapshot?new ListSnapshotConflict():Error("Invalid file page");
    const next=page.nextCursor===undefined?"":page.nextCursor;
    if(typeof next!=="string"||next&&(!/^[A-Za-z0-9_-]{1,160}$/.test(next)||next===cursor||!page.items.length||next!==page.items[page.items.length-1].id))throw snapshot?new ListSnapshotConflict():Error("Invalid file page cursor");
    return {items:page.items,nextCursor:next,...(snapshot?{snapshot:page.snapshot}:{})};
  }
  async list(view="files"):Promise<CloudObject[]>{return (await this.listPage(view)).items}
  create(body:unknown){return this.call("/objects",{method:"POST",body:JSON.stringify(body)})}
  async originalIdentity(signal?:AbortSignal):Promise<QueueIdentity>{
    const endpoint=canonicalCloudEndpoint(this.base);let s:any,protocols:string|null|undefined;
    if(this.native!==undefined){const r=await nativeBoundedRead(this.native,endpoint+"/session",this.token,false,signal,32768);if(r.status!==200)throw Error("Original Cloud upload protocol unavailable");s=r.value;protocols=r.headers["x-cloud-object-protocols"]}
    else {const r=await fetch(endpoint+"/session",{headers:{Authorization:`Bearer ${this.token}`},redirect:"error",cache:"no-store",signal});if(r.status!==200||r.headers.has("content-range")||r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")throw Error("Original Cloud upload protocol unavailable");s=await readSharingJSON(r,signal,32768);protocols=r.headers.get("x-cloud-object-protocols")}
    if(typeof protocols!=="string"||protocols.length>4096||!protocols.split(/\s+/).includes("create-once-v1"))throw Error("Original Cloud upload protocol unavailable");
    if(signal?.aborted||s?.schemaVersion!==1||s.product!=="cloud"||typeof s.account!=="string"||!s.account||!Array.isArray(s.scopes)||!s.scopes.includes("files.write")||!Number.isFinite(Date.parse(s.expiresAt))||Date.parse(s.expiresAt)<=Date.now())throw Error("Current Cloud write session unavailable");
    return {endpoint,account:s.account,product:"cloud"};
  }
  createOriginal(id:string,body:unknown){if(!requestID.test(id))throw Error("Invalid original request");return this.call("/objects",{method:"POST",redirect:"error",headers:{"Idempotency-Key":id},body:JSON.stringify(body)})}
  async originalOperation(id:string,signal?:AbortSignal){if(!requestID.test(id))throw Error("Invalid original request");const endpoint=canonicalCloudEndpoint(this.base);if(this.native!==undefined){const r=await nativeBoundedRead(this.native,`${endpoint}/object-operations/${id}`,this.token,false,signal,32768);if(r.status!==200)throw Error("Original upload outcome UNKNOWN");return r.value}const r=await fetch(`${endpoint}/object-operations/${id}`,{headers:{Authorization:`Bearer ${this.token}`},redirect:"error",cache:"no-store",signal});if(r.status!==200||r.headers.has("content-range")||r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")throw Error("Original upload outcome UNKNOWN");return readSharingJSON(r,signal,32768)}
  mutate(id:string,action:string,body?:unknown){return this.call(`/objects/${id}/${action}`,{method:"POST",body:body?JSON.stringify(body):undefined})}
  async versions(id:string,signal?:AbortSignal){
    if(!/^[A-Za-z0-9_-]{1,160}$/.test(id))throw Error("Invalid object identity");
    if(signal?.aborted)throw Error("Version list cancelled");
    const endpoint=canonicalCloudEndpoint(this.base);if(this.native!==undefined){const result=await nativeBoundedRead(this.native,`${endpoint}/objects/${id}/versions`,this.token,false,signal);if(result.status!==200)throw Error("Version list response unavailable");return result.value}const r=await fetch(`${endpoint}/objects/${id}/versions`,{headers:{Authorization:`Bearer ${this.token}`},redirect:"error",cache:"no-store",signal});
    if(r.status!==200||r.headers.has("content-range")||r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json"||signal?.aborted){try{void r.body?.cancel().catch(()=>{})}catch{}throw Error("Version list response unavailable")}
    if(!r.body||typeof r.body.getReader!=="function")throw Error("Streaming version list unavailable");
    const reader=r.body.getReader(),bytes=new Uint8Array(1048576);let offset=0;
    const cancel=()=>{try{void reader.cancel().catch(()=>{})}catch{}};signal?.addEventListener("abort",cancel,{once:true});if(signal?.aborted)cancel();
    try{for(;;){const part=await reader.read();if(signal?.aborted)throw Error("Version list cancelled");if(part.done)break;if(!(part.value instanceof Uint8Array)||offset+part.value.byteLength>bytes.length)throw Error("Version list exceeds 1 MiB");bytes.set(part.value,offset);offset+=part.value.byteLength}}catch(e){cancel();throw e}finally{signal?.removeEventListener("abort",cancel);reader.releaseLock()}
    if(signal?.aborted)throw Error("Version list cancelled");return JSON.parse(new TextDecoder("utf-8").decode(bytes.subarray(0,offset)));
  }
  async quotaSession(signal?:AbortSignal):Promise<{account:string;product:"cloud"}>{
    const endpoint=canonicalCloudEndpoint(this.base);let status:number,body:any;
    if(this.native!==undefined){const r=await nativeBoundedRead(this.native,endpoint+"/session",this.token,false,signal,32768);status=r.status;body=r.value}
    else {const r=await fetch(endpoint+"/session",{headers:{Authorization:`Bearer ${this.token}`},redirect:"error",cache:"no-store",signal});if(r.headers.has("content-range")||r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json"||![200,503].includes(r.status))throw Error("Current Cloud session unavailable");status=r.status;body=await readSharingJSON(r,signal,32768)}
    if(status===503&&body?.outcome==="UNKNOWN")throw Object.assign(Error("Cloud session outcome UNKNOWN"),{quotaUnknown:true});
    if(status!==200||signal?.aborted||body?.schemaVersion!==1||body.product!=="cloud"||typeof body.account!=="string"||!body.account||!Array.isArray(body.scopes)||!Number.isFinite(Date.parse(body.expiresAt))||Date.parse(body.expiresAt)<=Date.now())throw Error("Current Cloud session unavailable");return {account:body.account,product:"cloud"};
  }
  async quota(signal?:AbortSignal):Promise<{kind:"KNOWN";usedBytes:number;limitBytes:number}|{kind:"UNKNOWN"|"DENIED"|"UNAVAILABLE"}>{
    try{const endpoint=canonicalCloudEndpoint(this.base);let status:number,body:any;
      if(this.native!==undefined){const r=await nativeBoundedRead(this.native,endpoint+"/quota",this.token,false,signal,32768,false,true);status=r.status;body=r.value}
      else {const r=await fetch(endpoint+"/quota",{headers:{Authorization:`Bearer ${this.token}`},redirect:"error",cache:"no-store",signal});if(r.status===401||r.status===403){try{void r.body?.cancel().catch(()=>{})}catch{}return {kind:"DENIED"}}const type=r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();if(r.headers.has("content-range")||type!=="application/json"||![200,503].includes(r.status))return {kind:"UNAVAILABLE"};status=r.status;body=await readSharingJSON(r,signal,32768)}
      if(signal?.aborted)return {kind:"UNAVAILABLE"};if(status===401||status===403)return {kind:"DENIED"};
      if(status===503)return body?.outcome==="UNKNOWN"?{kind:"UNKNOWN"}:{kind:"UNAVAILABLE"};
      if(body?.outcome!==undefined||!Number.isSafeInteger(body?.usedBytes)||body.usedBytes<0||!Number.isSafeInteger(body?.limitBytes)||body.limitBytes<=0)return {kind:"UNAVAILABLE"};
      return {kind:"KNOWN",usedBytes:body.usedBytes,limitBytes:body.limitBytes};
    }catch{return {kind:"UNAVAILABLE"}}
  }
  audit(){return this.call("/audit")}
  export(){return fetch(this.base+"/export",{headers:{Authorization:`Bearer ${this.token}`}})}
  erase():Promise<DataErasureReceipt>{return this.call("/account-data",{method:"DELETE",body:JSON.stringify({confirm:"DELETE CLOUD DATA"})})}
  erasureReceipts():Promise<DataErasureReceipt[]>{return this.call("/account-data/erasures")}
}
