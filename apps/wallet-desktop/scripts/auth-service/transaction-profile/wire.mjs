// The launch-only parent establishes both code identities from kernel audit
// tokens. A field in a client request can never select that parent or a UID.
import {check,sha} from './ledger.mjs';
export const V='YNX-DESKTOP-PQ-PROFILE/v2';
export const N='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
export const A='com.ynxweb4.wallet.macos';
export const S='com.ynxweb4.wallet.isolated.profile-v2';
export const REG='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68';
export const MAX=8388608;
export const hex=(v,n=64)=>typeof v==='string'&&v.length===n&&/^[0-9a-f]+$/.test(v)&&!/^0+$/.test(v);
const positive=(v,limit=2147483647n)=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v)&&BigInt(v)<=limit;
const validOp=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const wire=v=>Buffer.from(JSON.stringify(v)+'\n');
function parse(bytes,max){
 check(Buffer.isBuffer(bytes)&&bytes.length>1&&bytes.length<=max&&bytes.at(-1)===10,'PQ_PROFILE_SIZE');
 const v=JSON.parse(bytes.toString('utf8'));
 check(Array.isArray(v)&&v.length>=2&&v.length<=20&&v.every(s=>typeof s==='string'&&/^[A-Za-z0-9._/-]+$/.test(s))
   &&bytes.equals(wire(v)),'PQ_PROFILE_ENCODING');
 return v;
}
export function decode(v,max){
 check(typeof v==='string'&&v.length>0&&v.length<=Math.ceil(max*4/3)&&/^[A-Za-z0-9_-]+$/.test(v),'PQ_PROFILE_BASE64');
 const b=Buffer.from(v,'base64url');
 check(b.length>0&&b.length<=max&&b.toString('base64url')===v,'PQ_PROFILE_BASE64');
 return b;
}
export function registration(bytes){
 const f=parse(bytes,4096),[v,kind,uid,id,cdHash,role,daemonCD,serviceUid,root,enrollment,profile,image,registry,network,chain,device,inode]=f;
 check(f.length===17&&v===V&&kind==='registration'&&id===A&&role===S&&positive(uid)&&positive(serviceUid)&&uid!==serviceUid&&
   hex(cdHash,40)&&hex(daemonCD,40)&&cdHash!==daemonCD&&[root,enrollment,profile,image].every(h=>hex(h))&&
   registry===REG&&network===N&&chain==='6423'&&positive(device,0xffffffffffffffffn)&&positive(inode,0xffffffffffffffffn),
   'PQ_PROFILE_REGISTRATION');
 return Object.freeze({uid,serviceUid,cdHash,daemonCD,root,enrollment,profile,image,device,inode,registrationDigest:sha(bytes)});
}
export function request(bytes){
 const outer=parse(bytes,16*1024*1024),[uid,pid,cdHash,id,reg,payload]=outer;
 check(outer.length===6&&positive(uid)&&positive(pid)&&hex(cdHash,40)&&id===A&&hex(reg),'PQ_PROFILE_PEER');
 const f=parse(decode(payload,12*1024*1024),12*1024*1024);
 const [v,kind,a,b,c,d]=f;
 check(v===V&&f.length===6&&(kind==='publish'||bytes.length<=1024),'PQ_PROFILE_COMMAND');
 const peerKey=sha(wire(outer.slice(0,5)));
 const peer={uid,pid,cdHash,reg,peerKey};
 if(kind==='publish'){
  check(validOp(a)&&hex(b)&&reg===c,'PQ_PROFILE_PUBLISH');
  return {kind,peer,op:a,challenge:b,packet:decode(d,MAX)};
 }
 if(kind==='acquire'){
  check((a==='1'||a==='2')&&validOp(b)&&hex(c)&&d===reg,'PQ_PROFILE_ACQUIRE');
  return {kind,peer,mode:a,op:b,challenge:c};
 }
 check((kind==='current'||kind==='release')&&hex(a)&&hex(b)&&(c==='1'||c==='2'||(kind==='release'&&c==='3'))&&hex(d),
   'PQ_PROFILE_STEP');
 return {kind,peer,lease:a,challenge:b,sequence:c,digest:d};
}
export function checkPeer(r,p){
 check(r.uid===p.uid&&r.registrationDigest===p.reg&&r.cdHash===p.cdHash,'PQ_PROFILE_PEER_CHANGED');
}
export function acquired(q,reg,op,lease,deadline){
 checkPeer(reg,q.peer);
 const e=op.expected;
 check(q.kind==='acquire'&&op.operation_id.equals(Buffer.from(q.op))&&hex(lease)&&Number.isSafeInteger(deadline)&&deadline>0&&
   e.native_chain_id===6423n&&e.network_id.toString('hex')===N&&/^0x[0-9a-f]{40}$/.test(e.owner.toString('utf8'))&&
   e.pk_a.length===2592&&e.pk_b.length===64&&[e.key_version,e.execution_height].every(v=>positive(v.toString('utf8'),0xffffffffffffffffn)),
   'PQ_PROFILE_OPERANDS');
 const b=wire([V,'acquired',q.mode,q.op,q.challenge,q.peer.reg,lease,String(deadline),N,e.owner.toString('utf8'),'6423',
   e.key_version.toString('utf8'),e.execution_height.toString('utf8'),e.pk_a.toString('hex'),e.pk_b.toString('hex'),
   op.review_original.toString('base64url'),op.message_original.toString('base64url'),op.policy_original.toString('base64url'),
   reg.device,reg.inode]);
 check(b.length<=24*1024*1024,'PQ_PROFILE_REPLY_SIZE');
 return b;
}
export function step(q,held){
 check(q.peer.peerKey===held.peerKey&&q.lease===held.lease&&q.challenge===held.challenge&&q.sequence===String(held.next)&&
    q.digest===held.digest&&(q.kind==='current'||q.kind==='release'),'PQ_PROFILE_WRONG_LEASE');
 return wire([V,q.kind==='current'?'current-ok':'released',q.lease,q.challenge,q.sequence,q.digest]);
}
export const published=q=>wire([V,'published',q.op,q.challenge,q.peer.reg,sha(q.packet)]);
export const refused=()=>wire([V,'error','4605']);
