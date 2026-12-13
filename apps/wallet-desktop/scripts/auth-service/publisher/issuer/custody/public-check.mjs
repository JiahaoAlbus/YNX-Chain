// No real signing material or authorization. Tests the published RFC 8032
// vector 1 with the empty message and rejects any other public key.
import {spawnSync} from 'node:child_process';
import {createPublicKey,webcrypto} from 'node:crypto';
import assert from 'node:assert/strict';
import {restoreHandle} from './sealed.mjs';
import {issuerPublicKey} from '../device.mjs';
if(process.getuid()===0)throw Error('PUBLIC_ONLY');
const handle=await restoreHandle(input=>{
  const p=spawnSync(process.argv[2],[],{input,env:{},timeout:3000});
  assert.equal(p.status,0);
  return p.stdout;
});
const key=await issuerPublicKey(handle);
assert.equal(createPublicKey(key).export({type:'spki',format:'der'}).subarray(-32).toString('hex'),
  'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
const result=await webcrypto.subtle.sign('Ed25519',handle,Buffer.alloc(0));
assert.equal(Buffer.from(result).toString('hex'),
  'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155'+
  '5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b');
await assert.rejects(webcrypto.subtle.exportKey('pkcs8',handle),{name:'InvalidAccessError'});
console.log('RFC8032_PUBLIC_VECTOR_PASS');
