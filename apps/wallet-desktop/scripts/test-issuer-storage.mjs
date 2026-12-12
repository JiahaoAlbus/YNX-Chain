// Isolated server-only storage round trip. No role keys, approval or issuance.
import {build} from './build-issuer-storage.mjs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';

const [prefix,headers,targetDir]=process.argv.slice(2);
if(process.argv.length!==5)throw Error('Expected committed SDK prefix, headers and fresh output directory');
const report=build(prefix,headers,targetDir);
const root=realpathSync(targetDir);
const parent=mkdtempSync(join(realpathSync(homedir()),'.ynx-wallet-qa-issuer-'));
for(const role of ['current','root']){
  const target='original-source-'+role+'-dirfd.node';
  const addon=join(root,target);
  if(createHash('sha256').update(readFileSync(addon)).digest('hex')!==report.outputs[target])throw Error('Changed module');
  mkdirSync(join(parent,role),{mode:0o700});
  for(const action of ['enter','read','read-only','missing']){
    execFileSync(process.execPath,['--no-global-search-paths','--input-type=commonjs','-e',`
      const assert=require('node:assert/strict');
      const [addon,parent,role,action]=process.argv.slice(1);
      const io=require(addon),name='a'.repeat(64)+'.entered',contents='isolated storage check '+role;
      const owner=action==='enter'?io.openV2(parent,role):io.openV2Existing(parent,action==='missing'?role+'-missing':role);
      try{
        if(action==='missing'){
          assert.throws(()=>io.ready(owner));
          assert.equal(require('node:fs').existsSync(parent+'/'+role+'-missing'),false);
        }else{
          io.ready(owner);
          if(action==='enter')io.write(owner,name,contents);
          assert.deepEqual(io.list(owner),[name]);
          assert.equal(io.read(owner,name),contents);
          if(action==='read-only')assert.throws(()=>io.write(owner,'b'.repeat(64)+'.terminal',contents));
        }
      }finally{io.close(owner)}
    `,addon,parent,role,action],{env:{PATH:'/usr/bin:/bin'},timeout:15000,stdio:'inherit'});
    console.log(role,action,'ok');
  }
}
