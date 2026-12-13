import {recoverWrappingHandle} from './host.mjs';
import {spawnSync} from 'node:child_process';
import {webcrypto} from 'node:crypto';
import assert from 'node:assert/strict';
import {render} from './broker.mjs';
assert(process.getuid()>0&&process.argv.length===3);
for(const role of ['root','profile','current']){
  const c=render(role,'891','891');
  assert(c.includes('role-'+role+'-aes'));
  assert(c.includes('ServiceCustody/'+role));
}
assert.throws(()=>render('subject','891','891'));
assert.throws(()=>render('root','0','0'));
for(const first of [true,false]){
  const key=await recoverWrappingHandle(first,pub=>{
    const r=spawnSync(process.argv[2],[],{input:pub,timeout:5000,env:{}});
    assert.equal(r.status,0);return r.stdout;
  });
  assert.equal(key.algorithm.length,256);
  assert.equal(key.algorithm.name,'AES-GCM');
  assert.deepEqual(key.usages,[first?'encrypt':'decrypt']);
  await assert.rejects(webcrypto.subtle.exportKey('raw',key),{name:'InvalidAccessError'});
}
await assert.rejects(recoverWrappingHandle(false,()=>Buffer.alloc(384)));
console.log('PUBLIC_ROLE_TRANSPORT_CONTROL_PASS');
