// Cold recovery for one independently approved service issuance. No key load,
// new operation, current grant, signer, writable journal or network access.
import {resolve} from 'node:path';
import {verifiedWalletReview,sha,check} from '../../commissioning/stage.mjs';
import {openReader,readExisting} from '../../retention/read.mjs';
import {holdApprovals,protectedPin,checkReleaseDecision} from './commission-service.mjs';
import {deriveDeviceSelection} from './issuer-input.mjs';
import {registrations,DEVICE} from './scope.mjs';

const limits=Object.freeze({admitted:false,authorized:false,current:false,maySign:false,
  deviceRegistered:false,transactionAuthorized:false});
const unknown=()=>({state:'UNKNOWN',...limits});
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)&&!/^0+$/.test(x);

// Reconstruct the overlap of sealed historical evidence only. Never substitute
// this value for a live clock or use it to prepare or activate a new decision.
export function historicalPoint(d,packet,approval,custody,at){
 const starts=[d.notBeforeMs,packet.registrationWindow.notBeforeMs,packet.terms.issuedAtMs,
   approval.issuedAtMs,custody.notBeforeMs];
 const ends=[d.expiresAtMs,packet.registrationWindow.expiresAtMs,packet.terms.expiresAtMs,
   approval.expiresAtMs,custody.expiresAtMs];
 const t=Math.max(...starts);
 check([at,...starts,...ends].every(v=>Number.isSafeInteger(v)&&v>0)&&t<=at&&
   t<Math.min(...ends),'DEVICE_READ_NO_OVERLAP');
 return t;
}

export async function verifyRetainedDATA(c,packet,selection,retained,point){
 if(retained.state==='UNKNOWN')return unknown();
 const {marker,entry:{plan}}=selection;
 const {role,bodyRaw,approvalDigest,binding}=plan;
 check(digest(marker)&&selection.table==='admittedSourceIssuance'&&
   ['enrollment','profile'].includes(role)&&role===packet.mode&&
   plan.rootRaw===packet.rootRaw&&packet.policy.signatureContract.purpose===DEVICE&&
   marker===sha(c.canonical({role,approvalDigest,bodySHA256:sha(bodyRaw)}))&&
   retained.state==='RETAINED_DATA'&&retained.marker===marker&&typeof retained.original==='string'&&
   retained.originalSHA256===sha(retained.original),'DEVICE_READ_ORIGINAL');
 const envelope=JSON.parse(retained.original);
 check(c.canonical(envelope)===retained.original&&envelope.role===role&&
   envelope.body===Buffer.from(bodyRaw,'utf8').toString('base64url')&&
   ['owner','networkId','keyVersion','executionHeight'].every(k=>binding[k]===envelope[k]),
   'DEVICE_READ_BINDING');
 const api=await c.load('native/original-auth-identity-source-v2-verifier.mjs');
 const views=await registrations(c,packet.registrations);
 const first=role==='enrollment';
 const v=first?
   api.verifyOriginalAuthSourceEnrollmentV2(packet.rootRaw,retained.original,
     {...packet.policy,enrollmentDigest:retained.originalSHA256},views,point):
   api.verifyOriginalAuthSourceProfileV2(packet.rootRaw,packet.enrollmentRaw,
     retained.original,packet.policy,views,point);
 check(v.dataOnly===true&&v.nativeAdmission===false&&
     c.canonical(first?v.enrollment:v.profile)===bodyRaw,'DEVICE_READ_VERIFY');
 // Only an operation-local caller may take the original envelope. The CLI
 // reports its digest. Never publish the historical packet as live evidence.
 return {state:'HISTORICAL_SIGNATURE_VERIFIED',marker,originalSHA256:retained.originalSHA256,
   original:retained.original,role,signatureVerified:true,...limits};
}

export async function readIssuer(stage,decision,digestPin,marker){
 check(digest(marker)&&digest(digestPin)&&resolve(stage)===stage,'DEVICE_READ_ARGUMENTS');
 const c=await verifiedWalletReview(stage);
 const api=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
 const held=holdApprovals(c,api);
 let failure,reported;
 try{
   const pin=protectedPin(api,decision,digestPin);
   const d=held.read(pin,65536);
   checkReleaseDecision(c,d);
   const packet=held.read(d.packet,4194304);
   check(['enrollment','profile'].includes(packet.mode),'DEVICE_READ_ROLE');
   const inputs=new Map();
   function read(ref,cap){
     if(!inputs.has(ref))inputs.set(ref,held.read(ref,cap));
     return inputs.get(ref);
   }
   const point=historicalPoint(d,packet,read(d.inputs.approval,393216),read(d.inputs.custody,16384),Date.now());
   const selection=await deriveDeviceSelection(c,packet,d.inputs,read,point);
   check(marker===selection.marker&&process.getuid()===selection.uid&&process.getgid()===selection.uid&&
     process.geteuid()===selection.uid&&process.getegid()===selection.uid,'DEVICE_READ_CONTEXT');
   held.assert();
   const io=openReader(stage),{journalPath}=selection.entry.plan;
   const a=readExisting(io,journalPath,marker);
   reported=await verifyRetainedDATA(c,packet,selection,a,point);
   if(reported.state!=='UNKNOWN'){
     const b=readExisting(io,journalPath,marker);
     check(b.state==='RETAINED_DATA'&&b.marker===marker&&b.original===a.original&&
       b.originalSHA256===a.originalSHA256,'DEVICE_READ_CHANGED');
   }
   held.assert();
 }catch(error){failure=error;}
 try{held.close();}catch(error){failure??=error;}
 if(failure)throw failure;
 return reported;
}

if(import.meta.main){
 try{
   check(process.platform==='darwin'&&process.arch==='arm64'&&process.argv.length===6&&
     process.getuid()>0,'DEVICE_READ_ARGUMENTS');
   const {original,...summary}=await readIssuer(...process.argv.slice(2));
   console.log(JSON.stringify(summary));
   if(summary.state==='UNKNOWN')process.exitCode=2;
 }catch(e){
   const code=/^[A-Z][A-Z_0-9]+$/.test(e?.code)?e.code:'DEVICE_READ_FAILED';
   console.error(JSON.stringify({...unknown(),code}));process.exitCode=2;
 }
}
