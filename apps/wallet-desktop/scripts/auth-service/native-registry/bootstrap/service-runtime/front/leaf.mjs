import {createHash,X509Certificate} from 'node:crypto';
import {checkServerIdentity} from 'node:tls';
export const authority='wallet-auth.ynxweb4.com';
export function verifyLeaf(der,pin){
  try{
    if(!Buffer.isBuffer(der)||der.length>65536||!/^([0-9a-f]{64})$/.test(pin))return false;
    const x=new X509Certificate(der),now=Date.now();
    if(!x.raw.equals(der)||x.ca||!x.subjectAltName||checkServerIdentity(authority,x.toLegacyObject())||
       (x.keyUsage&&!x.keyUsage.includes('1.3.6.1.5.5.7.3.1'))||
       !(now>=x.validFromDate.getTime()&&now<x.validToDate.getTime()))return false;
    return createHash('sha256').update(x.publicKey.export({format:'der',type:'spki'})).digest('hex')===pin;
  }catch{return false;}
}
