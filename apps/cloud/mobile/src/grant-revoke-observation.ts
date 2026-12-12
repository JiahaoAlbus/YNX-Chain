import {canonicalCloudEndpoint} from './api.ts';
import {readOriginal,unchanged} from './access-original-observation.ts';
import type {NativeBoundedRead} from './native-bounded-read.ts';
// A historical revocation is not a statement about other grants or current access.
export async function observeGrantRevokeReceipt(receipt:unknown,context:{endpoint:string;token:string;objectID:string},current:()=>boolean,hash:(value:string)=>Promise<string>,signal?:AbortSignal,native?:NativeBoundedRead|null){
 const unknown={outcome:'UNKNOWN' as const};
 try{unchanged(current,signal);const endpoint=canonicalCloudEndpoint(context.endpoint),r=receipt as any,sel=r?.selection,account=r?.account,request=r?.requestID;
  if(r?.schemaVersion!==1||r.kind!=='grant-revoke'||r.endpoint!==endpoint||r.product!=='cloud'||typeof account!=='string'||!account||typeof context.token!=='string'||!context.token||!/^[A-Za-z0-9_-]{16,128}$/.test(request??'')||!['PREPARED','UNKNOWN','COMMITTED'].includes(r.state)||!sel||Object.keys(sel).sort().join(',')!=='grantId,objectId'||sel.objectId!==context.objectID||!/^[A-Za-z0-9_-]{1,160}$/.test(sel.objectId??'')||!/^grant_[0-9a-f]{24}$/.test(sel.grantId??''))return unknown;
  const objectId=sel.objectId as string,grantId=sel.grantId as string,digest=await hash(objectId+'\0'+grantId);unchanged(current,signal);if(!/^[0-9a-f]{64}$/.test(digest))return unknown;
  const session=async()=>{const v=await readOriginal(endpoint,'/session',context.token,current,signal,native),s=v.value,issued=Date.parse(s?.issuedAt),expires=Date.parse(s?.expiresAt),now=Date.now();if(v.status!==200||typeof v.protocols!=='string'||!v.protocols.split(/\s+/).includes('grant-revoke-once-v1')||s?.schemaVersion!==1||s.account!==account||s.product!=='cloud'||!Array.isArray(s.scopes)||!s.scopes.includes('permissions.manage')||!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now||expires<=now||expires<=issued)throw Error('Original revocation unavailable');unchanged(current,signal)};
  await session();const v=await readOriginal(endpoint,'/grant-revoke-operations/'+request,context.token,current,signal,native);await session();unchanged(current,signal);if(v.status!==200||v.value?.outcome!=='COMMITTED'||v.value.objectId!==objectId||v.value.grantId!==grantId||v.value.fingerprint!=='grant.revoke/v1:'+digest)return unknown;return {outcome:'REVOKED_HISTORICALLY' as const,grantId};
 }catch{return unknown}
}
