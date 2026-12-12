import {makeLocalMultipartPlan} from './multipart-local-plan.ts';
import {persistLocalDraft} from './multipart-local-draft.ts';
import type {QueueIdentity} from './api.ts';
import {bindMultipartInitiation} from './multipart-request-binding.ts';

type Inspection={size:number;sha256:string;parts:{number:number;bytes:number;sha256:string}[]};
type Store={create:(id:string,body:string,digest:string)=>Promise<unknown>;read:(id:string)=>Promise<unknown>};
// A previous inspection is descriptive only; bytes must be checked again before any future send.
export function matchLocalDraftSelection(plan:unknown,identity:QueueIdentity,name:string,inspection:Inspection):boolean{
 try{const init=bindMultipartInitiation(plan,identity),p=plan as any;if(!init||init.selection.name!==name||!inspection||inspection.size!==init.selection.expectedSize||inspection.sha256!==init.selection.expectedHash||!Array.isArray(inspection.parts)||inspection.parts.length!==p.parts.length)return false;return p.parts.every((x:any,i:number)=>{const y=inspection.parts[i];return !!y&&x.number===y.number&&x.bytes===y.bytes&&x.sha256===y.sha256})}catch{return false}
}
// A draft is non-authoritative and never permits sending or a claim.
export async function prepareExplicitLocalDraft(qualified:boolean,name:string,inspection:Inspection,ports:{identity:()=>Promise<QueueIdentity>;random:(n:number)=>Promise<Uint8Array>;hash:(s:string)=>Promise<string>;store:Store|null;current:()=>boolean;onIdentifier:(id:string)=>void}){
 if(!qualified||!ports.current()||!ports.store)return {outcome:'UNAVAILABLE' as const};
 let identifier:string|undefined;
 try{
  const snapshot={size:inspection.size,sha256:inspection.sha256,parts:inspection.parts.map(p=>({number:p.number,bytes:p.bytes,sha256:p.sha256}))};
  const identity=await ports.identity();if(!ports.current())return {outcome:'UNKNOWN' as const};
  const plan=await makeLocalMultipartPlan(identity,name,snapshot,ports.random,ports.current);if(!ports.current())return {outcome:'UNKNOWN' as const};
  identifier=plan.initiationID;ports.onIdentifier(identifier);if(!ports.current())return {outcome:'UNKNOWN' as const,identifier};
  const result=await persistLocalDraft(ports.store,plan,identity,ports.hash,ports.current);
  return {outcome:result,identifier};
 }catch{return {outcome:'UNKNOWN' as const,...(identifier?{identifier}:{})}}
}
