import {canonicalCloudEndpoint} from './api.ts';
import {readOriginal,unchanged} from './access-original-observation.ts';
import type {NativeBoundedRead} from './native-bounded-read.ts';
// Receipt DATA is historical; neither result is a current grant or authority.
export async function observeShareApprovalReceipt(receipt:unknown,context:{endpoint:string;token:string},current:()=>boolean,hash:(value:string)=>Promise<string>,signal?:AbortSignal,native?:NativeBoundedRead|null){
 const unknown={outcome:'UNKNOWN' as const};
 try{
  unchanged(current,signal);const endpoint=canonicalCloudEndpoint(context.endpoint),r=receipt as any,sel=r?.selection,request=r?.requestID,account=r?.account,kind=r?.kind;
  if(r?.schemaVersion!==1||!['share-access-request','access-decision'].includes(kind)||r.endpoint!==endpoint||r.product!=='cloud'||typeof account!=='string'||!account||typeof context.token!=='string'||!context.token||!/^[A-Za-z0-9_-]{16,128}$/.test(request??'')||!['PREPARED','UNKNOWN','COMMITTED'].includes(r.state)||!sel||typeof sel!=='object')return unknown;
  const objectId=sel.objectId;if(!/^[A-Za-z0-9_-]{1,160}$/.test(objectId??''))return unknown;
  let expected:string,accessId:string|undefined,decision:string|undefined,grantID:string|undefined;
  if(kind==='share-access-request'){
   if(Object.keys(sel).sort().join(',')!=='fingerprint,objectId'||!/^share\.request\/v1:[0-9a-f]{64}$/.test(sel.fingerprint??'')||(r.accessRequestID!==undefined&&!/^access_[0-9a-f]{24}$/.test(r.accessRequestID)))return unknown;
   expected=sel.fingerprint;accessId=r.accessRequestID;
  }else{
   if(Object.keys(sel).sort().join(',')!=='accessRequestId,decision,objectId'||!/^access_[0-9a-f]{24}$/.test(sel.accessRequestId??'')||!['approved','denied'].includes(sel.decision)||(r.grantID!==undefined&&!/^grant_[0-9a-f]{24}$/.test(r.grantID)))return unknown;
   accessId=sel.accessRequestId;decision=sel.decision;grantID=r.grantID;const digest=await hash(objectId+'\0'+accessId+'\0'+decision);unchanged(current,signal);if(!/^[0-9a-f]{64}$/.test(digest))return unknown;expected='access.decision/v1:'+digest;
  }
  const session=async()=>{const v=await readOriginal(endpoint,'/session',context.token,current,signal,native),s=v.value,issued=Date.parse(s?.issuedAt),expires=Date.parse(s?.expiresAt),now=Date.now(),protocol=kind==='share-access-request'?'share-request-once-v1':'access-decision-once-v1',scope=kind==='share-access-request'?'files.read':'permissions.manage';if(v.status!==200||typeof v.protocols!=='string'||!v.protocols.split(/\s+/).includes(protocol)||s?.schemaVersion!==1||s.account!==account||s.product!=='cloud'||!Array.isArray(s.scopes)||!s.scopes.includes(scope)||!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now||expires<=now||expires<=issued)throw Error('Original observation unavailable');unchanged(current,signal)};
  await session();const v=await readOriginal(endpoint,(kind==='share-access-request'?'/share-request-operations/':'/access-decision-operations/')+request,context.token,current,signal,native);await session();unchanged(current,signal);const o=v.value;if(v.status!==200||o?.outcome!=='COMMITTED'||o.objectId!==objectId||o.fingerprint!==expected||!/^access_[0-9a-f]{24}$/.test(o.accessRequestId??'')||(accessId!==undefined&&o.accessRequestId!==accessId))return unknown;
  if(kind==='share-access-request')return {outcome:'REQUEST_RECORDED' as const};
  if(o.decision!==decision||(decision==='approved'?!/^grant_[0-9a-f]{24}$/.test(o.grantId??''):o.grantId!==undefined)||(grantID!==undefined&&grantID!==o.grantId))return unknown;
  return {outcome:'DECISION_RECORDED' as const,decision:decision as 'approved'|'denied'};
 }catch{return unknown}
}
