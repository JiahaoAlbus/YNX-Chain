// Main and public review only. This proves possession of the macOS confirmation
// key for one application. It can never be a transaction or identity credential.
import {createPublicKey,verify} from 'node:crypto';
import {clientNetwork,sha256} from './wallet-client-application.mjs';
import {inspectPublicConfirmation,reviewPacket} from './wallet-client-review.mjs';
const fail=code=>{throw Object.assign(Error(code),{code,data:{code}});};
const check=ok=>{if(!ok)fail('WALLET_CONFIRMATION_CHANGED');};
const product='com.ynxweb4.wallet.macos';
const line=a=>Buffer.from(JSON.stringify(a)+'\n');
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)&&!/^0+$/.test(x);
const decimal=x=>typeof x==='string'&&/^[1-9][0-9]{0,15}$/.test(x)&&Number.isSafeInteger(Number(x));
const bytes=(b,low,high)=>Buffer.isBuffer(b)&&!(b.buffer instanceof SharedArrayBuffer)&&b.length>=low&&b.length<=high;
export function verifyDeviceChallenge(raw,row,packet,point){
  check(bytes(raw,1,4096)&&bytes(packet,1,32768));
  let f;
  try{f=JSON.parse(raw.toString('utf8'));}catch{fail('WALLET_CONFIRMATION_CHANGED');}
  check(Array.isArray(f)&&f.length===15&&f.every(s=>typeof s==='string')&&raw.equals(line(f)));
  const [version,action,uid,app,code,net,permit,operation,who,review,key,registration,nonce,start,end]=f;
  const id=row.body.identity;
  check(row.body.profile==='installed-application'&&id.applicationId===product&&id.networkId===clientNetwork&&
    version==='YNX-DESKTOP-PQ-PROFILE/v2'&&action==='key-possession'&&uid===String(process.getuid())&&
    decimal(uid)&&app===product&&/^[0-9a-f]{40}$/.test(code)&&!/^0+$/.test(code)&&net===clientNetwork&&
    permit===sha256(line(['YNX-DESKTOP-CONFIRMATION/v1',uid,app,code,'enroll','first']))&&
    operation===row.operationId&&who===sha256(id.canonicalOwner)&&review===sha256(packet)&&point===key&&
    digest(registration)&&digest(nonce)&&decimal(start)&&decimal(end)&&Number(end)>Number(start)&&
    Number(end)-Number(start)<=600000);
  inspectPublicConfirmation(point);
  const hash=sha256(raw);
  const message=line(['YNX-DESKTOP-CONFIRMATION-POSSESSION/v1',app,uid,code,operation,hash,review,point]);
  return {message,hash,start:Number(start),end:Number(end)};
}
export function verifyDeviceProof(input,point,der){
  check(bytes(der,8,72));
  const pub=Buffer.from(point,'hex');
  const key=createPublicKey({format:'jwk',key:{kty:'EC',crv:'P-256',x:pub.subarray(1,33).toString('base64url'),
    y:pub.subarray(33).toString('base64url')}});
  check(key.asymmetricKeyDetails?.namedCurve==='prime256v1'&&verify('sha256',input.message,key,der));
  return sha256(der);
}
export function deviceProofRecord({record,row,ack,point}){
  const attempted=record('confirmation-proof-attempt'),saved=record('confirmation-proof');
  if(attempted===null&&saved===null)return {attempted:null,saved:null,fingerprint:null};
  check(!!point&&!!attempted&&!!ack);
  const original=verifyDeviceChallenge(Buffer.from(attempted),row,reviewPacket(row,ack,point),point);
  let fingerprint=null;
  if(saved!==null){
    const der=Buffer.from(saved,'base64url');
    check(der.toString('base64url')===saved);
    fingerprint=verifyDeviceProof(original,point,der);
  }
  return {attempted,saved,fingerprint};
}
export async function handleDeviceProof({action,row,ack,point,guard,stillHere,record,journal,confirmationProof,chooseProofFile,storage}){
  const op=row.operationId;
  if(!point||!ack||!confirmationProof)fail('WALLET_CLIENT_CONFIRMATION_UNAVAILABLE');
  const original=deviceProofRecord({record,row,ack,point});
  const create=action==='proof-create',save=action==='proof-export';
  if(create?original.attempted!==null:!original.attempted)fail('WALLET_CLIENT_QUERY_ONLY');
  let pinned=original.attempted;
  const checkRecord=()=>{
    guard.assert();
    check(record('request')===row.original&&record('receipt')===ack&&record('confirmation-point')===point&&
      record('confirmation-proof-attempt')===pinned&&record('confirmation-proof')===original.saved);
  };
  const live=async()=>{await stillHere();checkRecord();};
  const packet=reviewPacket(row,ack,point);
  await live();
  if(save){
    if(!original.saved||!chooseProofFile)fail('WALLET_CLIENT_ORIGINAL_REQUIRED');
    const file=await chooseProofFile(op);
    await live();
    if(file===null)return null;
    if(typeof file!=='string'||!file.endsWith('.der'))fail('WALLET_CLIENT_EXPORT_EXTENSION');
    const data=Buffer.from(original.saved,'base64url');
    await storage.write(file,data,guard);
    await live();
    const saved=Buffer.from(await storage.read(file,guard));
    await live();
    if(!saved.equals(data))fail('WALLET_CLIENT_EXPORT_UNCERTAIN');
    return original.fingerprint;
  }
  const proof=await confirmationProof({create,operationId:op,address:row.body.identity.account,
    packet:Buffer.from(packet),guard,stillHere:live,
    inspect:raw=>verifyDeviceChallenge(raw,row,packet,point),
    claim(raw){
      checkRecord();
      const input=verifyDeviceChallenge(raw,row,packet,point);
      check(create&&pinned===null);
      if(Date.now()<input.start||Date.now()>=input.end)fail('WALLET_CONFIRMATION_EXPIRED');
      const text=raw.toString('utf8');
      if(!journal.claim('confirmation-proof-attempt',op,text))fail('WALLET_CLIENT_QUERY_ONLY');
      pinned=text;checkRecord();
    }});
  await live();
  if(proof===null&&create&&pinned===null)return null; // cancelled before claim
  check(!!pinned);
  const input=verifyDeviceChallenge(Buffer.from(pinned),row,packet,point);
  verifyDeviceProof(input,point,proof);
  const encoded=proof.toString('base64url');
  check(original.saved===null||encoded===original.saved);
  checkRecord();
  journal.claim('confirmation-proof',op,encoded);
  guard.assert();
  return null;
}
