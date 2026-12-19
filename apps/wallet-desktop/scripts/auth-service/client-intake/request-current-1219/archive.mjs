// Copy a closed set of public Gateway inputs. Exclude any ledger, probe state,
// sealed issuer selection and per-operator review material outside release/.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {bytes,exact,h,node,pinnedParent} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
import {verifyOutput,outputSDK,outputRelease} from './build.mjs';
const [base,output]=process.argv.slice(2);
exact(process.argv.length===4&&resolve(output)===output&&resolve(base)===base&&
  !output.startsWith(base+'/')&&!fs.existsSync(output),'ARCHIVE_DESTINATION');
pinnedParent(base);pinnedParent(dirname(output));bytes(process.execPath,node);
const inputs={
  node,'NODE-LICENSE':'5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace',
  'OPENSSL-LICENSE':'7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a',
  'UNADMITTED.json':'4e1d4866cd3252d46c2823951cf8505a83e288c70025006c9f5da28ae2f0e3f4',
  'pins.mjs':'aa149e2800f97db603e4b6cce0741bb9dc257106b6cab8983892fa9fe0ac42b4',
  'probe.mjs':'1c38f3feeb6c3427c7130d1b2e03f807e4c56dcd13f34c27931cff55f438a048'
};
function check(){
  verifyOutput(join(base,'release'));
  for(const [key,pin] of Object.entries(inputs))bytes(join(base,key),pin);
}
function tar(args,stdio){
  const cmd=spawnSync('/usr/bin/tar',args,{env:{PATH:'/usr/bin:/bin',COPYFILE_DISABLE:'1',LC_ALL:'C'},
    maxBuffer:8*1024**2,timeout:120000,encoding:'utf8',stdio});
  exact(!cmd.error&&cmd.status===0,'WALLET_COMPLETION_ARCHIVE');
  return cmd.stdout;
}
check();
const fd=fs.openSync(output,'wx',0o400);
try{
  tar(['--no-xattrs','-czf','-','-C',base,...Object.keys(inputs),'release'],['ignore',fd,'pipe']);
  fs.fsyncSync(fd);
}finally{fs.closeSync(fd);}
const names=tar(['-tzf',output]).trimEnd().split('\n');
exact(new Set(names).size===names.length&&Object.keys(inputs).every(n=>names.includes(n))&&
  names.every(n=>Object.hasOwn(inputs,n)||n.startsWith('release/')&&!n.split('/').includes('..')),
  'WALLET_COMPLETION_ARCHIVE_FILES');
check();
const data=bytes(output);
console.log(JSON.stringify({archive:h(data),bytes:data.length,entries:names.length,
  node,outputSDK,outputRelease,admitted:false,authorized:false}));
