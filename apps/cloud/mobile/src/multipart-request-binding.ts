import {validLocalDraft} from './multipart-local-draft.ts';
import type {QueueIdentity} from './api.ts';
import {stableMultipartName} from './multipart-local-plan.ts';

// Describes exact service selections only. It neither proves custody nor sends.
// uploadID must be supplied by a separately verified original initiation result.
export function bindMultipartInitiation(plan:unknown,identity:QueueIdentity){
 try{if(!validLocalDraft(plan,identity))return null;const p=JSON.parse(JSON.stringify(plan));if(!validLocalDraft(p,identity)||!stableMultipartName(p.selection.name))return null;return Object.freeze({requestID:p.initiationID,selection:Object.freeze({...p.selection,encryption:Object.freeze({...p.selection.encryption})})})}catch{return null}
}
export function bindMultipartRequests(plan:unknown,identity:QueueIdentity,uploadID:string){
 try{
  if(!validLocalDraft(plan,identity)||!/^upload_[0-9a-f]{24}$/.test(uploadID))return null;
  const p=JSON.parse(JSON.stringify(plan));
  if(!validLocalDraft(p,identity)||!stableMultipartName(p.selection.name))return null;
  const initiation=Object.freeze({requestID:p.initiationID,selection:Object.freeze({...p.selection,encryption:Object.freeze({...p.selection.encryption})})});
  const parts=Object.freeze(p.parts.map((part:{number:number;bytes:number;sha256:string;requestID:string})=>Object.freeze({uploadID,number:part.number,requestID:part.requestID,bytes:part.bytes,sha256:part.sha256})));
  const ordered=Object.freeze(parts.map((part:{number:number;requestID:string})=>Object.freeze({number:part.number,requestId:part.requestID})));
  const completion=Object.freeze({uploadID,requestID:p.completionID,parts:ordered,expectedSize:p.selection.expectedSize,expectedHash:p.selection.expectedHash,parentId:p.selection.parentId});
  return Object.freeze({initiation,parts,completion});
 }catch{return null}
}
