import {canonicalCloudEndpoint} from './api.ts';
import {readOriginal,unchanged} from './access-original-observation.ts';
import type {NativeBoundedRead} from './native-bounded-read.ts';

const request=/^[A-Za-z0-9_-]{16,128}$/,upload=/^upload_[0-9a-f]{24}$/,digest=/^[0-9a-f]{64}$/;
function partSelection(p:any){return p&&Object.keys(p).sort().join(',')==='action,expectedRevision,historicalVersion,objectId,targetSHA256'&&p.action==='multipart-part'&&upload.test(p.objectId??'')&&typeof p.expectedRevision==='string'&&/^[1-9][0-9]*$/.test(p.expectedRevision)&&Number(p.expectedRevision)<=256&&Number.isSafeInteger(p.historicalVersion)&&p.historicalVersion>=1&&p.historicalVersion<=8388608&&digest.test(p.targetSHA256??'')}
function samePart(a:any,b:any){return partSelection(a)&&partSelection(b)&&a.action===b.action&&a.objectId===b.objectId&&a.expectedRevision===b.expectedRevision&&a.historicalVersion===b.historicalVersion&&a.targetSHA256===b.targetSHA256}
// Observes a supplied original CLI receipt only. It does not create IDs or claims.
export async function observeMultipartFollowup(receipt:unknown,context:{endpoint:string;token:string},current:()=>boolean,hash:(s:string)=>Promise<string>,signal?:AbortSignal,native?:NativeBoundedRead|null){
 const unknown={outcome:'UNKNOWN' as const};
 try{
  unchanged(current,signal);const endpoint=canonicalCloudEndpoint(context.endpoint),r=receipt as any,sel=r?.selection;
  if(r?.schemaVersion!==1||!['multipart-part','multipart-completion'].includes(r.kind)||r.endpoint!==endpoint||r.product!=='cloud'||typeof r.account!=='string'||!r.account||!request.test(r.requestID??'')||!['PREPARED','UNKNOWN','COMMITTED'].includes(r.state)||typeof context.token!=='string'||!context.token)return unknown;
  const account=r.account,id=r.requestID;let path='',expected:any;
  if(r.kind==='multipart-part'){
   if(!partSelection(sel))return unknown;expected={...sel};path='/multipart-part-operations/'+id;
  }else{
   if(r.protocol!=='multipart-complete-bound-v1'||!sel||Object.keys(sel).sort().join(',')!=='expectedHash,expectedSize,parentId,parts,uploadID'||!upload.test(sel.uploadID??'')||typeof sel.parentId!=='string'||(sel.parentId&&!/^[A-Za-z0-9_-]{1,160}$/.test(sel.parentId))||!Number.isSafeInteger(sel.expectedSize)||sel.expectedSize<1||sel.expectedSize>67108864||!digest.test(sel.expectedHash??'')||!Array.isArray(sel.parts)||sel.parts.length<1||sel.parts.length>256||(r.objectID!==undefined&&!/^obj_[0-9a-f]{24}$/.test(r.objectID)))return unknown;
   let total=0,last=0;const seen=new Set<string>(),parts:{number:number;requestId:string}[]=[];
   for(const p of sel.parts){if(!p||Object.keys(p).sort().join(',')!=='number,requestID,selection'||!Number.isSafeInteger(p.number)||p.number<=last||p.number>256||!request.test(p.requestID??'')||seen.has(p.requestID)||!partSelection(p.selection)||p.selection.objectId!==sel.uploadID||p.selection.expectedRevision!==String(p.number))return unknown;last=p.number;seen.add(p.requestID);total+=p.selection.historicalVersion;parts.push({number:p.number,requestId:p.requestID})}
   if(total!==sel.expectedSize)return unknown;const order=await hash(JSON.stringify(parts));unchanged(current,signal);if(!digest.test(order))return unknown;
   expected={action:'multipart-complete',objectId:sel.uploadID,expectedRevision:String(sel.expectedSize),targetSHA256:sel.expectedHash,tokenSHA256:order,role:id,parentId:sel.parentId,objectID:r.objectID};path='/multipart/'+sel.uploadID+'/completion';
  }
  const session=async()=>{const v=await readOriginal(endpoint,'/session',context.token,current,signal,native),s=v.value,issued=Date.parse(s?.issuedAt),expires=Date.parse(s?.expiresAt),now=Date.now();if(v.status!==200||s?.schemaVersion!==1||s.account!==account||s.product!=='cloud'||!Array.isArray(s.scopes)||!s.scopes.includes('files.write')||!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now||expires<=now||expires<=issued)throw Error('Original observation unavailable');unchanged(current,signal)};
  await session();const observed=await readOriginal(endpoint,path,context.token,current,signal,native);await session();unchanged(current,signal);const v=observed.value;
  if(observed.status!==200)return unknown;
  if(r.kind==='multipart-part'){if(v?.outcome==='UNKNOWN'&&v.cloudRecord==='INTENT_RECORDED'&&samePart(v.selection,expected))return {outcome:'PART_INTENT_RECORDED' as const};return v?.outcome==='COMMITTED'&&samePart(v.selection,expected)?{outcome:'PART_OBSERVED' as const}:unknown}
  const s=v?.selection;if(v?.outcome!=='COMMITTED'||v.deleted||!/^obj_[0-9a-f]{24}$/.test(v.objectId??'')||(expected.objectID!==undefined&&v.objectId!==expected.objectID)||(v.parentId===undefined?'':v.parentId)!==expected.parentId||!s||Object.keys(s).sort().join(',')!=='action,expectedRevision,objectId,role,targetSHA256,tokenSHA256'||s.action!==expected.action||s.objectId!==expected.objectId||s.expectedRevision!==expected.expectedRevision||s.targetSHA256!==expected.targetSHA256||s.tokenSHA256!==expected.tokenSHA256||s.role!==expected.role)return unknown;
  return {outcome:'COMPLETION_OBSERVED' as const,objectId:v.objectId as string,account};
 }catch{return unknown}
}
