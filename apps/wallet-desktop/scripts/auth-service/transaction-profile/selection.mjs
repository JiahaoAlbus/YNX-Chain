// All inputs are public originals or sealed references, frozen in the
// independent review. Neither a launch argument nor a Wallet supplies them.
import {openSync,closeSync,readFileSync,lstatSync,fstatSync,realpathSync,constants as F} from 'node:fs';
import {join} from 'node:path';
import {canonicalJSON} from '../../../src/wallet-canonical.mjs';
import {registration,checkPeer,hex,A,N,REG,MAX} from './wire.mjs';
import {check,sha} from './ledger.mjs';
import {publicConsentKey} from './review.mjs';
export const root='/Library/Application Support/YNX Wallet/PQ-V2';
export const finalPurpose='product-session-device-registered-finalization-source-v4';
export const devicePurpose='product-session-device-source-v4';
export const currentURL='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current';
export const version='YNX-WALLET-PQ-DEPLOYMENT/v2';
export function exact(x,keys){
 check(x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===[...keys].sort().join('|')&&
    Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k)),'PQ_PROFILE_FIELDS');
}
const positive=s=>typeof s==='string'&&/^[1-9][0-9]{0,19}$/.test(s);
function original(x,max){
 check(typeof x==='string'&&Buffer.byteLength(x)<=max&&x===canonicalJSON(JSON.parse(x)),'PQ_PROFILE_ORIGINAL');
 return JSON.parse(x);
}
function source(v,purpose){
 exact(v,['node','policy','rootRaw','enrollmentRaw','profileRaw','headRaw']);
 exact(v.node,['origin','spki','nativeChainId']);
 const n=new URL(v.node.origin);
 check(n.protocol==='https:'&&n.origin===v.node.origin&&hex(v.node.spki)&&v.node.nativeChainId==='6423','PQ_PROFILE_NODE');
 const p=v.policy;
 exact(p,['applicationId','productId','rootDigest','enrollmentDigest','endpoint','spki','signatureContract']);
 exact(p.signatureContract,['purpose','enrollmentFrame','profileFrame','currentFrame']);
 check(p.signatureContract.purpose===purpose&&p.applicationId===A&&p.productId==='wallet'&&
   p.endpoint===currentURL&&hex(p.spki)&&sha(v.rootRaw)===p.rootDigest&&sha(v.enrollmentRaw)===p.enrollmentDigest,
   'PQ_PROFILE_PURPOSE');
 const r=original(v.rootRaw,16384);
 check(r.purpose===purpose&&r.version===2&&r.networkId===N&&r.algorithmVersion==='YNX-BATCH/v0.1','PQ_PROFILE_ROOT');
 for(const raw of [v.enrollmentRaw,v.profileRaw,v.headRaw])original(raw,262144);
 return r;
}
// Scope and pin comparisons only. They cannot authorize an operation.
export function inspectSelection(raw,r){
 check(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=MAX,'PQ_PROFILE_SIZE');
 const x=JSON.parse(raw.toString('utf8'));
 const fields=['version','realmId','uid','serviceUid','consentPoint','initialRegistration','registrationDigest',
   'priorRegistrations','database','binding','source','device'];
 exact(x,fields);
 check(Buffer.from(canonicalJSON(x)).equals(raw)&&x.version===version&&x.uid===r.uid&&x.serviceUid===r.serviceUid&&
    hex(x.realmId)&&hex(x.initialRegistration)&&x.registrationDigest===r.registrationDigest,'PQ_PROFILE_SELECTION');
 exact(x.database,['device','inode','birthtimeNs']);
 check(Object.values(x.database).every(positive),'PQ_PROFILE_FILE');
 const old=x.priorRegistrations;
 check(Array.isArray(old)&&old.length<=512&&old.every((v,i)=>hex(v)&&v!==r.registrationDigest&&(!i||old[i-1]<v))&&
   (x.initialRegistration===r.registrationDigest?old.length===0:old.includes(x.initialRegistration)),'PQ_PROFILE_UPGRADE');
 publicConsentKey(x.consentPoint);
 const first=source(x.source,finalPurpose),second=source(x.device,devicePurpose);
 check(first.rootOwner===second.rootOwner&&x.source.policy.spki===x.device.policy.spki&&
   canonicalJSON(x.source.node)===canonicalJSON(x.device.node)&&r.root===sha(x.source.rootRaw)&&
   r.enrollment===sha(x.source.enrollmentRaw)&&r.profile===sha(x.source.profileRaw)&&r.image===sha(canonicalJSON(x.binding)),
   'PQ_PROFILE_MIXED_INPUTS');
 return x;
}
function sync(id,s){
 return id.isFile()&&id.nlink===1&&id.uid===0&&id.gid===0&&(id.mode&0o7777)===0o444&&
   ['dev','ino','birthtimeMs','size','mtimeMs','ctimeMs','uid','gid','nlink','mode'].every(k=>id[k]===s[k]);
}
export function protectedOriginal(path,max){
 const fd=openSync(path,F.O_RDONLY|F.O_NONBLOCK|F.O_NOFOLLOW);
 try{
  const s=fstatSync(fd);
  check(s.size>0&&s.size<=max&&sync(s,lstatSync(path))&&realpathSync.native(path)===path,'PQ_PROFILE_METADATA');
  const bytes=readFileSync(fd);
  check(bytes.length===s.size&&sync(s,fstatSync(fd))&&sync(s,lstatSync(path)),'PQ_PROFILE_CHANGED');
  return bytes;
 }finally{closeSync(fd);}
}
export function approvalRecord(r,point){
 publicConsentKey(point);
 return Buffer.from(JSON.stringify(['YNX-DESKTOP-CONFIRMATION/v1',r.uid,A,r.cdHash,'active',point])+'\n');
}
export function readInstalled(peer){
 const dir=join(root,peer.uid);
 const raw=protectedOriginal(join(dir,'admission.json'),4096);
 const reg=registration(raw);
 checkPeer(reg,peer);
 check(String(process.getuid())===reg.serviceUid,'PQ_PROFILE_WRONG_UID');
 const chosen=protectedOriginal(join(dir,'selection.json'),MAX);
 const selection=inspectSelection(chosen,reg);
 const pin=approvalRecord(reg,selection.consentPoint);
 const registry=readFileSync(new URL('../product-session-registry.json',import.meta.resolve('@ynx-chain/wallet-auth')));
 check(sha(registry)==='5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6'&&
    sha(canonicalJSON(JSON.parse(registry)))===REG,'PQ_PROFILE_REGISTRY');
 const current=()=>{
   check(chosen.equals(protectedOriginal(join(dir,'selection.json'),MAX))&&raw.equals(protectedOriginal(join(dir,'admission.json'),4096))&&
     pin.equals(protectedOriginal(join(dir,'approval.json'),1024)),'PQ_PROFILE_REPLACED');
 };
 current();
 return {reg,selection,current,store:join(root,'service',reg.uid)};
}
