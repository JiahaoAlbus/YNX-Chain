import {API,canonicalCloudEndpoint,type CloudObject} from './api.ts';
import {nativeBoundedRead} from './native-bounded-read.ts';
// Historical receipts identify a past operation only; this fetch rechecks access.
export async function readCurrentOriginalObject(api:API,account:string,id:string,signal?:AbortSignal):Promise<CloudObject>{
 if(typeof account!=='string'||!account||!/^[A-Za-z0-9_-]{1,160}$/.test(id)||signal?.aborted)throw Error('Current file unavailable');
 const before=await api.listSession(signal);if(signal?.aborted||before.account!==account||before.product!=='cloud')throw Error('Current file unavailable');
 const response=await nativeBoundedRead(api.native??null,canonicalCloudEndpoint(api.base)+'/objects/'+id,api.token,false,signal);const o=response.value;
 if(signal?.aborted||response.status!==200||!o||o.id!==id||o.product!=='cloud'||o.kind!=='file'||typeof o.name!=='string'||!Number.isSafeInteger(o.size)||o.size<0||!Number.isSafeInteger(o.version)||o.version<1||typeof o.starred!=='boolean'||typeof o.updatedAt!=='string'||!Number.isFinite(Date.parse(o.updatedAt))||o.trashedAt!==undefined)throw Error('Current file unavailable');
 const after=await api.listSession(signal);if(signal?.aborted||after.account!==before.account||after.product!==before.product)throw Error('Current file unavailable');return o as CloudObject;
}
