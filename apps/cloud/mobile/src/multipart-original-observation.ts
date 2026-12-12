import {canonicalCloudEndpoint} from './api.ts';
import {readOriginal,unchanged} from './access-original-observation.ts';
import type {NativeBoundedRead} from './native-bounded-read.ts';

// Receipt data identifies a historical initiation; it is never custody or permission to send.
export async function observeMultipartInitiation(receipt:unknown,context:{endpoint:string;token:string},current:()=>boolean,signal?:AbortSignal,native?:NativeBoundedRead|null,hash?:(value:string)=>string){
 const unknown={outcome:'UNKNOWN' as const};
 try{
  unchanged(current,signal);const endpoint=canonicalCloudEndpoint(context.endpoint),r=receipt as any,s=r?.selection;
  if(r?.schemaVersion!==1||r.kind!=='multipart-initiate'||r.endpoint!==endpoint||r.product!=='cloud'||typeof r.account!=='string'||!r.account||typeof context.token!=='string'||!context.token||!/^[A-Za-z0-9_-]{16,128}$/.test(r.requestID??'')||!['PREPARED','UNKNOWN','COMMITTED','RETIRED'].includes(r.state)||!s||Object.keys(s).sort().join(',')!=='encryption,expectedHash,expectedSize,mime,name,parentId'||typeof s.name!=='string'||!s.name||s.name!==s.name.trim()||new TextEncoder().encode(s.name).length>180||/[\x00/\\]/.test(s.name)||typeof s.parentId!=='string'||(s.parentId&&!/^[A-Za-z0-9_-]{1,160}$/.test(s.parentId))||s.mime!=='application/octet-stream'||!s.encryption||Object.keys(s.encryption).join(',')!=='clientSide'||s.encryption.clientSide!==false||!Number.isSafeInteger(s.expectedSize)||s.expectedSize<1||s.expectedSize>67108864||!/^[0-9a-f]{64}$/.test(s.expectedHash??'')||(r.uploadID!==undefined&&!/^upload_[0-9a-f]{24}$/.test(r.uploadID))||(r.state==='RETIRED'&&r.uploadID===undefined))return unknown;
  const expected={name:s.name,parentId:s.parentId,mime:s.mime,expectedSize:s.expectedSize,expectedHash:s.expectedHash},account=r.account,id=r.requestID,uploadID=r.uploadID,state=r.state;
  const checkSession=async()=>{const a=await readOriginal(endpoint,'/session',context.token,current,signal,native),v=a.value,issued=Date.parse(v?.issuedAt),expiry=Date.parse(v?.expiresAt),now=Date.now();if(a.status!==200||v?.schemaVersion!==1||v.product!=='cloud'||v.account!==account||!Array.isArray(v.scopes)||!v.scopes.includes('files.write')||!Number.isFinite(issued)||!Number.isFinite(expiry)||issued>now||expiry<=now||expiry<=issued)throw Error('Original observation unavailable');unchanged(current,signal)};
  await checkSession();const result=await readOriginal(endpoint,'/multipart-operations/'+id,context.token,current,signal,native);await checkSession();unchanged(current,signal);const o=result.value,u=o?.upload;
  if(result.status===200&&o?.outcome==='UNAVAILABLE'){
   if(typeof hash!=='function'||!/^upload_[0-9a-f]{24}$/.test(o.uploadId??'')||(uploadID!==undefined&&uploadID!==o.uploadId))return unknown;
   const raw=JSON.stringify({Request:{parentId:expected.parentId,kind:'file',name:expected.name,mime:expected.mime,content:null,encryption:{clientSide:false}},ExpectedSize:expected.expectedSize,ExpectedHash:expected.expectedHash}).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
   const sum=hash(raw);unchanged(current,signal);if(!/^[0-9a-f]{64}$/.test(sum)||o.selectionFingerprint!=='multipart.initiate/v1:'+sum)return unknown;
   return {outcome:'INITIATION_OBSERVED' as const,status:'UNAVAILABLE' as const};
  }
  if(state==='RETIRED')return unknown;
  if(result.status!==200||o?.outcome!=='COMMITTED'||!/^upload_[0-9a-f]{24}$/.test(o.uploadId??'')||!u||u.id!==o.uploadId||(uploadID!==undefined&&uploadID!==u.id)||u.product!=='cloud'||u.name!==expected.name||(u.parentId===undefined?'':u.parentId)!==expected.parentId||u.mime!==expected.mime||u.expectedSize!==expected.expectedSize||u.expectedHash!==expected.expectedHash||!u.encryption||Object.keys(u.encryption).join(',')!=='clientSide'||u.encryption.clientSide!==false||u.artifact!==undefined||!['active','completing','completed'].includes(u.status))return unknown;
  return {outcome:'INITIATION_OBSERVED' as const,status:u.status as 'active'|'completing'|'completed'};
 }catch{return unknown}
}
