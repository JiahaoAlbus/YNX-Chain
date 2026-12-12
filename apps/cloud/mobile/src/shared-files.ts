import {API,type CloudObject} from './api.ts';
// The service's authenticated recent list contains currently visible objects,
// including grants. Never infer access from owner metadata alone.
type Cursor={account:string;nextCursor:string;snapshot:string;snapshotEnabled:boolean};
export type SharedFilesPage=Cursor&{items:CloudObject[]};
export async function readSharedFilesPage(api:API,previous:Cursor|null,current:()=>boolean,signal?:AbortSignal):Promise<SharedFilesPage>{
 const check=()=>{if(!current()||signal?.aborted)throw Error('Shared files unavailable')};check();
 const before=await api.listSession(signal);check();if(previous&&(before.account!==previous.account||before.snapshot!==previous.snapshotEnabled||!previous.nextCursor))throw Error('Shared files session changed');
 const snapshot=before.snapshot?(previous?previous.snapshot:'begin'):'';
 const page=await api.listPage('recent',previous?.nextCursor||'','','',signal,snapshot);check();
 if(before.snapshot&&(!page.snapshot||previous&&page.snapshot!==previous.snapshot))throw Error('Shared files list changed');
 if(page.items.some(item=>typeof (item as any).owner!=='string'||!(item as any).owner))throw Error('Shared files ownership unavailable');
 const after=await api.listSession(signal);check();if(after.account!==before.account||after.product!==before.product||after.snapshot!==before.snapshot)throw Error('Shared files session changed');
 return {account:before.account,items:page.items.filter(item=>item.kind==='file'&&(item as any).owner!==before.account),nextCursor:page.nextCursor,snapshot:page.snapshot||'',snapshotEnabled:before.snapshot};
}
