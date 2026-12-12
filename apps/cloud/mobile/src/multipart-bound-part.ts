import {inspectMultipartFile} from './multipart-inspection.ts';
import {matchLocalDraftSelection} from './multipart-draft-entry.ts';
import {validLocalDraft} from './multipart-local-draft.ts';
import type {QueueIdentity} from './api.ts';

// Re-reads the entire selected file; returns only a verified part, never sends.
// The caller must recheck its session, original claim and bytes before any send.
export async function readBoundMultipartPart(plan:unknown,identity:QueueIdentity,name:string,uri:string,pickerSize:number|undefined,number:number,port:Parameters<typeof inspectMultipartFile>[2],current:()=>boolean,createHash:Parameters<typeof inspectMultipartFile>[4]){
 if(!current()||!validLocalDraft(plan,identity))throw Error('Original local selection unavailable');
 const copy=JSON.parse(JSON.stringify(plan));if(!validLocalDraft(copy,identity)||!Number.isSafeInteger(number)||number<1||number>copy.parts.length)throw Error('Original local selection unavailable');
 const part=copy.parts[number-1],start=copy.parts.slice(0,number-1).reduce((n:number,p:{bytes:number})=>n+p.bytes,0),buffer=new Uint8Array(part.bytes);let copied=0;
 const wrapped={...port,open:(path:string)=>{const h=port.open(path);return {get offset(){return h.offset},get size(){return h.size},readBytes:(n:number)=>{const offset=h.offset,bytes=h.readBytes(n);if(typeof offset==='number'&&bytes instanceof Uint8Array){const first=Math.max(start,offset),last=Math.min(start+buffer.length,offset+bytes.length);if(last>first){buffer.set(bytes.subarray(first-offset,last-offset),first-start);copied+=last-first}}return bytes},close:()=>h.close()}}};
 const result=await inspectMultipartFile(uri,pickerSize,wrapped,current,createHash);
 if(!current()||copied!==buffer.length||!matchLocalDraftSelection(copy,identity,name,result))throw Error('Original file selection changed');
 const check=createHash();check.update(buffer);const digest=Array.from(check.digest(),b=>b.toString(16).padStart(2,'0')).join('');
 if(!current()||digest!==part.sha256)throw Error('Original file selection changed');
 return {requestID:part.requestID,number:part.number,sha256:part.sha256,bytes:buffer};
}
