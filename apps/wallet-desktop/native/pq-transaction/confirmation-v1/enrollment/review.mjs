// Independent, public material only. The inbox supplies the original request.
// The operator supplies independently reviewed references, never Wallet URLs.
import {verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {constants as F,lstatSync,realpathSync,fstatSync,openSync,readSync,closeSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {parsePQAccountAuthorization,inspectPQAuthorizationView} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {readIntakeOriginal} from '../../../../scripts/auth-service/client-intake/receive.mjs';
import {reconcileReview} from '../../../../src/wallet-client-review.mjs';
import {parseWalletApplication} from '../../../../src/wallet-client-application.mjs';
import {check,sha} from '../../../../scripts/auth-service/transaction-profile/ledger.mjs';
import {A,V,N,hex,registration,decode} from '../../../../scripts/auth-service/transaction-profile/wire.mjs';
import {publicConsentKey} from '../../../../scripts/auth-service/transaction-profile/review.mjs';
import {root,approvalRecord,exact,finalPurpose} from '../../../../scripts/auth-service/transaction-profile/selection.mjs';

const encode=fields=>Buffer.from(JSON.stringify(fields)+'\n');
const review='YNX-DESKTOP-CONFIRMATION-REVIEW/v1';
const proof='YNX-DESKTOP-CONFIRMATION-POSSESSION/v1';
const uidOK=x=>typeof x==='string'&&/^[1-9][0-9]{0,9}$/.test(x)&&BigInt(x)<=2147483647n;
const disabled={dataOnly:true,installed:false,enrolled:false,authorized:false,transactionApproved:false,issued:false};
const canon=bytes=>{
  const x=JSON.parse(bytes.toString('utf8'));
  check(Buffer.from(canonicalJSON(x)).equals(bytes),'ENROLL_ENCODING');
  return x;
};
function period(d){
  const {notBeforeMs:a,expiresAtMs:b}=d;
  check(Number.isSafeInteger(a)&&a>0&&Number.isSafeInteger(b)&&b>a&&b-a<=600000,'ENROLL_INTERVAL');
}
export function firstDATA(d,row){
  exact(d,['purpose','uid','client','cdHash','network','operationId','applicationDigest','notBeforeMs','expiresAtMs']);
  period(d);
  const r=parseWalletApplication(row.original,'installed-application');
  check(d.purpose===review&&uidOK(d.uid)&&d.client===A&&hex(d.cdHash,40)&&d.network===N&&
    hex(d.operationId)&&d.operationId===r.operationId&&d.applicationDigest===r.digest&&
    r.body.identity.applicationId===A&&r.body.identity.networkId===N,'ENROLL_FIRST');
  return encode(['YNX-DESKTOP-CONFIRMATION/v1',d.uid,A,d.cdHash,'enroll','first']);
}
// This binds to the EXACT approved registration and profile, including its
// device and subject keys. It cannot establish the provenance of those inputs.
export function matchSubjectDATA(row,r,profile,subject){
  check(sha(profile)===r.profile,'ENROLL_PROFILE_DIGEST');
  const envelope=canon(profile);
  check(envelope.version===2&&envelope.role==='profile'&&envelope.networkId===N&&
    envelope.algorithmVersion==='YNX-BATCH/v0.1','ENROLL_PROFILE');
  const body=canon(decode(envelope.body,65536)),selection=body.selection,id=row.body.identity;
  const target=selection.productSessionDeviceV4RegisteredFinalization.expected;
  check(body.version===2&&body.purpose===finalPurpose&&body.enrollmentDigest===r.enrollment&&
    body.subjectOwner===id.canonicalOwner&&sha(canonicalJSON(selection.runtimeImageBindingV1))===r.image&&
    Object.keys(id).length===12&&Object.keys(id).every(k=>id[k]===target[k])&&
    ['account','applicationId','deviceId','clientId','platform','productId'].every(k=>id[k]===selection.association[k]),
    'ENROLL_DEVICE');
  const snap=parsePQAccountAuthorization(canon(subject),{chainId:N,nativeChainId:'6423',owner:id.canonicalOwner});
  const v=inspectPQAuthorizationView(snap),keys=pqPublicBindingToRegistrationKeys(row.body.publicBinding);
  check(v.authorizationStatus==='active'&&v.pqSigningEnabled&&keys.pkA===v.activeRecord?.pkA&&
    keys.pkB===v.activeRecord?.pkB,'ENROLL_ACCOUNT_PAIR');
}
export function challengeDATA(d,first,row,packet,admission,profile,subject){
  exact(d,['purpose','firstDigest','registrationDigest','subjectDigest','packetDigest','pointDigest',
    'nonce','notBeforeMs','expiresAtMs']);
  period(d);
  const permit=firstDATA(first,row),r=registration(admission),held=parseWalletApplication(row.original,'installed-application');
  const match=reconcileReview(packet,held),point=canon(packet).confirmationPoint;
  check(d.purpose===review&&hex(d.nonce)&&d.firstDigest===sha(canonicalJSON(first))&&
    d.packetDigest===match.packetSHA256&&d.pointDigest===match.unverifiedConfirmationSHA256&&
    hex(d.pointDigest)&&r.uid===first.uid&&r.cdHash===first.cdHash&&
    d.registrationDigest===r.registrationDigest&&d.subjectDigest===sha(subject)&&
    d.notBeforeMs>=first.notBeforeMs,'ENROLL_SELECTION');
  matchSubjectDATA(held,r,profile,subject);
  const challenge=encode([V,'key-possession',r.uid,A,r.cdHash,N,sha(permit),held.operationId,
    sha(held.body.identity.canonicalOwner),sha(packet),point,r.registrationDigest,d.nonce,
    String(d.notBeforeMs),String(d.expiresAtMs)]);
  const message=encode([proof,A,r.uid,r.cdHash,held.operationId,sha(challenge),sha(packet),point]);
  return {challenge,message,point,permit,reg:r};
}
export function verifyProofDATA(message,point,signature){
  check(Buffer.isBuffer(signature)&&signature.length>=8&&signature.length<=72&&
    !(signature.buffer instanceof SharedArrayBuffer)&&Buffer.isBuffer(message)&&
    verify('sha256',message,publicConsentKey(point),signature),'ENROLL_SIGNATURE');
}
// Expired evidence is useful for historical comparison, never a new install.
export function compareDATA(inputs,current,action,at){
  const {decision:d,first,row,packet,admission,profile,subject,signature}=inputs;
  const {challenge,message,point,permit,reg}=challengeDATA(d,first,row,packet,admission,profile,subject);
  const report={...disabled,operationId:row.operationId,registrationDigest:reg.registrationDigest,
    challengeDigest:sha(challenge),pointDigest:d.pointDigest,proofVerified:false};
  const within=Number.isSafeInteger(at)&&d.notBeforeMs<=at&&at<d.expiresAtMs;
  const pending=permit.equals(current.permit)&&current.admission===null;
  if(action==='challenge'){
    check(within&&pending&&current.challenge===null&&current.selection===null,'ENROLL_NOT_INITIAL');
    return {...report,state:'challenge-review-only',challengeCandidate:challenge.toString()};
  }
  check(challenge.equals(current.challenge),'ENROLL_CHALLENGE');
  if(action==='recover'&&signature===null)return {...report,state:'UNKNOWN',queryOnly:true};
  verifyProofDATA(message,point,signature);
  const expected=approvalRecord(reg,point);
  const done=expected.equals(current.permit)&&admission.equals(current.admission);
  const receipt={...report,proofVerified:true,proofDigest:sha(signature),activeDigest:sha(expected)};
  if(action==='review'){
    check(within&&pending&&current.selection===null,'ENROLL_NOT_INITIAL');
    return {...receipt,state:'active-review-only',approvalCandidate:expected.toString()};
  }
  check(action==='recover','ENROLL_MODE');
  // Presence of a service selection only permits comparison of the original
  // registration, never a roll-forward, rollback or assertion of live status.
  if(current.selection!==null){
    const s=canon(current.selection);
    check(done&&s.uid===reg.uid&&s.serviceUid===reg.serviceUid&&s.consentPoint===point&&
      s.registrationDigest===reg.registrationDigest&&s.initialRegistration===reg.registrationDigest,'ENROLL_SELECTION_CHANGED');
  }
  return {...receipt,queryOnly:true,inWindow:within,
    state:done?'matched-original-files':pending?'proof-only':'UNKNOWN'};
}

const stat=path=>lstatSync(path,{bigint:true});
const same=(a,b)=>['dev','ino','uid','gid','mode','nlink','size','birthtimeNs','ctimeNs','mtimeNs'].every(k=>a[k]===b[k]);
function noACL(path){
  const listing=execFileSync('/bin/ls',['-ldne',path],{env:{LC_ALL:'C'},encoding:'utf8',timeout:2000});
  check(listing.endsWith('\n')&&!listing.slice(0,-1).includes('\n')&&!listing.split(/\s/)[0].endsWith('+'),'ENROLL_ACL');
}
function inputsAt(base){
  const observations=[],handles=[];
  function directory(p){
    const id=stat(p);
    check(id.isDirectory()&&id.uid===0n&&!(id.mode&0o022n)&&realpathSync.native(p)===p,'ENROLL_PARENT');
    noACL(p);
    observations.push(()=>check(same(stat(p),id)&&realpathSync.native(p)===p,'ENROLL_CHANGED'));
  }
  function file(path,max,{optional=false,external=false}={}){
    check(resolve(path)===path,'ENROLL_PATH');
    if(!external)check(dirname(path)===base||dirname(path)===join(base,'approval-review'),'ENROLL_PATH');
    let fd;
    try{fd=openSync(path,F.O_RDONLY|F.O_NONBLOCK|F.O_NOFOLLOW);}
    catch(e){
      if(!optional||e.code!=='ENOENT')throw e;
      const missing=()=>{
        try{stat(path);}catch(error){if(error.code==='ENOENT')return;throw error;}
        check(false,'ENROLL_CHANGED');
      };
      missing();observations.push(missing);return null;
    }
    handles.push(fd);
    const s=fstatSync(fd,{bigint:true});
    check(s.isFile()&&s.nlink===1n&&s.size>0n&&s.size<=BigInt(max)&&
      (external?!(s.mode&0o022n):s.uid===0n&&s.gid===0n&&(s.mode&0o7777n)===0o444n),'ENROLL_FILE');
    if(!external)noACL(path);
    const stable=()=>check(same(s,stat(path))&&same(s,fstatSync(fd,{bigint:true}))&&realpathSync.native(path)===path,
      'ENROLL_CHANGED');
    stable();observations.push(stable);
    const bytes=Buffer.alloc(Number(s.size)+1);
    let offset=0,n;
    while(offset<bytes.length&&(n=readSync(fd,bytes,offset,bytes.length-offset,offset)))offset+=n;
    check(offset===Number(s.size),'ENROLL_SHORT_READ');
    stable();return bytes.subarray(0,offset);
  }
  return {directory,file,recheck(){for(const check of observations)check();},
    close(){let fault;for(const fd of handles.reverse())try{closeSync(fd);}catch(e){fault??=e;}if(fault)throw fault;}};
}
export function inspectInstalled(args){
  const [action,uid,digest,reviewPath,proofPath]=args;
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&
    process.getuid()===process.geteuid()&&process.getgid()===process.getegid()&&uidOK(uid)&&
    uid!==String(process.getuid())&&hex(digest)&&
    ((action==='first'&&args.length===3)||(action==='challenge'&&args.length===4)||
      ((action==='review'||action==='recover')&&args.length===5)),'ENROLL_USAGE');
  const base=join(root,uid),data=join(base,'approval-review'),h=inputsAt(base);
  const time=Date.now(),start=performance.now();
  const now=()=>{
    const t=Date.now();
    check(t>=time&&Math.abs((t-time)-(performance.now()-start))<1000,'ENROLL_CLOCK');
    return t;
  };
  let originalFault;
  try{
    for(let p=data;;p=dirname(p)){h.directory(p);if(p==='/')break;}
    const file=(name,max)=>h.file(join(data,name),max);
    const original=file('first.json',2048);
    const request=action==='first'?original:file('decision.json',2048);
    check(sha(request)===digest,'ENROLL_INDEPENDENT_PIN');
    const first=canon(original);
    check(first.uid===uid&&hex(first.operationId),'ENROLL_UID');
    const inbox=()=>readIntakeOriginal('service',undefined,first.operationId);
    const row=inbox();
    check(row&&row.operationId===first.operationId,'ENROLL_MISSING_ORIGINAL');
    const permit=firstDATA(first,row);
    const optional=(name,max=4096)=>h.file(join(base,name),max,{optional:true});
    const current={permit:optional('approval.json'),challenge:optional('approval-challenge.json'),
      admission:optional('admission.json'),selection:optional('selection.json',8388608)};
    let run;
    if(action==='first'){
      check(Object.values(current).every(x=>x===null),'ENROLL_NOT_INITIAL');
      run=at=>{
        check(first.notBeforeMs<=at&&at<first.expiresAtMs,'ENROLL_INTERVAL');
        return {...disabled,state:'first-permit-review-only',operationId:row.operationId,
          permitCandidate:permit.toString(),permitDigest:sha(permit)};
      };
    }else{
      const inputs={row,first,decision:canon(request),admission:file('registration.json',4096),
        profile:file('profile.json',393216),subject:file('subject.json',393216),
        packet:h.file(reviewPath,32768,{external:true}),
        signature:proofPath===undefined||action==='recover'&&proofPath==='-'?null:h.file(proofPath,72,{external:true})};
      run=at=>compareDATA(inputs,current,action,at);
    }
    run(time);
    check(inbox()?.original===row.original,'ENROLL_CHANGED');
    h.recheck();
    return run(now());
  }catch(e){originalFault=e;throw e;}finally{
    try{h.close();}catch(e){if(!originalFault)throw e;}
  }
}
if(import.meta.main){
  try{process.stdout.write(JSON.stringify(inspectInstalled(process.argv.slice(2)))+'\n');}
  catch(error){
    const code=error?.code;
    console.error(JSON.stringify({...disabled,state:'UNKNOWN',error:/^[A-Z0-9_]{1,96}$/.test(code)?code:'ENROLL_UNVERIFIED'}));
    process.exitCode=1;
  }
}
