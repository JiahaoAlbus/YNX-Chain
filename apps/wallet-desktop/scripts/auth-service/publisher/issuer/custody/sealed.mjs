import {webcrypto,createPublicKey} from 'node:crypto';
const {subtle}=webcrypto;

// The caller cannot inject a recipient key. The ephemeral RSA key is discarded
// after a single use. Only the public DER and sealed PKCS#8 cross the boundary.
export async function restoreHandle(exchange){
  const pair=await subtle.generateKey({name:'RSA-OAEP',modulusLength:3072,
    publicExponent:Uint8Array.of(1,0,1),hash:'SHA-256'},false,['unwrapKey']);
  const der=Buffer.from(await subtle.exportKey('spki',pair.publicKey));
  const pub=createPublicKey({key:der,type:'spki',format:'der'}).export({type:'pkcs1',format:'der'});
  if(pub.length!==398)throw Error('CUSTODY_TRANSPORT_UNAVAILABLE');
  const sealed=exchange(pub);
  if(!Buffer.isBuffer(sealed)||sealed.length!==384)throw Error('CUSTODY_RESPONSE_MISSING');
  try{
    const handle=await subtle.unwrapKey('pkcs8',sealed,pair.privateKey,'RSA-OAEP','Ed25519',false,['sign']);
    if(handle.type!=='private'||handle.extractable||handle.algorithm.name!=='Ed25519'||
      handle.usages.join(',')!=='sign')throw Error('CUSTODY_HANDLE');
    return handle;
  }finally{sealed.fill(0);}
}
