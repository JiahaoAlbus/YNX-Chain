// Fixed verification-only original ESM primitive. No key/sign/provider switch,
// Source grant or alternative mathematical implementation is introduced.
import{decodeMember,createVerifier,VERSION}from'@ynx/batch-v01-candidate/browser';
import{WalletAuthError}from'./canonical.js';
import{pqHexBytes,publicBytesEqual}from'./pq-public-bytes.js';
const fail=code=>{throw new WalletAuthError(code,code);};
const ta=Object.getPrototypeOf(Uint8Array.prototype),tag=Object.getOwnPropertyDescriptor(ta,Symbol.toStringTag).get,len=Object.getOwnPropertyDescriptor(ta,'byteLength').get,buf=Object.getOwnPropertyDescriptor(ta,'buffer').get,abl=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'byteLength').get,set=Uint8Array.prototype.set;
export function copyOriginalV4MemberBytes(v,max=98304){let n,b;try{if(tag.call(v)!=='Uint8Array')fail('PQ_SESSION_MEMBER_INVALID');n=len.call(v);b=buf.call(v);abl.call(b);}catch{fail('PQ_SESSION_MEMBER_INVALID');}if(!n||n>max)fail('PQ_SESSION_MEMBER_INVALID');const out=new Uint8Array(n);try{set.call(out,v);}catch{fail('PQ_SESSION_MEMBER_INVALID');}return out;}
export function verifyOriginalV4MemberDATA(wire,networkId,owner,purpose,message,pkA,pkB){
 const b=copyOriginalV4MemberBytes(wire),m=decodeMember(b),c=m.certificate,network=pqHexBytes(networkId,32),a=pqHexBytes(pkA,2592),z=pqHexBytes(pkB,64);
 if(c.N!==1||m.index!==0||m.pathA.length||m.pathB.length||c.owner!==owner||c.purpose!==purpose||!publicBytesEqual(c.chainId,network)||!publicBytesEqual(c.pkA,a)||!publicBytesEqual(c.pkB,z)||!publicBytesEqual(m.message,message))fail('PQ_SESSION_MEMBER_BINDING_MISMATCH');
 const verifier=createVerifier({chainId:network,purpose,cacheEntries:0,resolveTrustedOwner:()=>({algorithmVersion:VERSION,enabled:true,chainId:network,owner,pkA:a,pkB:z,purpose,policyRevision:'v4-math-only',activeFrom:0,revokedAt:null})});try{if(!verifier.verifyOne(b,{height:0}))fail('PQ_SESSION_MEMBER_SIGNATURE_INVALID');}finally{verifier.clear();}
}
