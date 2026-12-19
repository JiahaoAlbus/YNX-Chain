// Bundle exactly the unselected SDK, its independent executable, notices,
// graph receipts and offline reviewer. Exclude all probe state and ledgers.
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {bytes,exact,pinnedParent,node,h} from '../pins.mjs';
import {verifyRelease,linkedRelease,linkedSDK} from './standalone.mjs';
const [runtime,review,output]=process.argv.slice(2);
exact(process.argv.length===5&&resolve(output)===output,'USAGE');
for(const p of [runtime,review,dirname(output)])pinnedParent(p);
exact(!output.startsWith(runtime+'/')&&!output.startsWith(review+'/'),'ARCHIVE_PATH');
const publicRuntime={
  node,'NODE-LICENSE':'5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace',
  'OPENSSL-LICENSE':'7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a',
  'pins.mjs':'49582b37c2f0f3ee0c1e06d8fb863cd8a407463629bb200d209c48687d341d38',
  'probe.mjs':'1c38f3feeb6c3427c7130d1b2e03f807e4c56dcd13f34c27931cff55f438a048'
};
const offline={
  'UNADMITTED.json':'2969fb39ec7f48b8d3aeb5fbdf49a91e47926e0a684e872a43fc5350a3883e13',
  'joint-release.mjs':'6b404ea344c2b0b43b7334259a7b2a7d71e8a036d277d4790f7c299020887782',
  'pair-release.mjs':'be7742931ecc9bbc0afdd4b3fada64a7d627ffa70460e2f49b75a94a08aa0789',
  'management-release.mjs':'4d4041d968f6d5ff0bf9ebe36a1591da0374a540b57f5fa44150df75e98efd23',
  'stage.mjs':'21ee275dbcc2a66d8514510476c732be54d50e4838899b6f95d07cd015f448c0'
};
function verify(){
  verifyRelease(join(runtime,'release'));
  for(const [path,mapping] of [[runtime,publicRuntime],[review,offline]])
    for(const [name,pin] of Object.entries(mapping))bytes(join(path,name),pin);
}
verify();
const cmd=(args,options={})=>{
  const result=spawnSync('/usr/bin/tar',args,{env:{PATH:'/usr/bin:/bin',COPYFILE_DISABLE:'1',LC_ALL:'C'},
    maxBuffer:8*1024**2,timeout:120000,encoding:'utf8',...options});
  exact(!result.error&&result.status===0,'ARCHIVE_FAILURE');
  return result.stdout;
};
const fd=fs.openSync(output,'wx',0o400);
try{
  cmd(['--no-xattrs','-czf','-','-C',runtime,...Object.keys(publicRuntime),'release',
    '-C',review,...Object.keys(offline)],{stdio:['ignore',fd,'pipe']});
  fs.fsyncSync(fd);
}finally{fs.closeSync(fd);}
const entries=cmd(['-tzf',output]).trim().split('\n'),names=[...Object.keys(publicRuntime),...Object.keys(offline)];
exact(entries.length===new Set(entries).size&&names.every(name=>entries.includes(name))&&
  entries.every(p=>names.includes(p)||(p.startsWith('release/')&&!p.split('/').includes('..'))),'ARCHIVE_EXTRA');
verify();
const archive=bytes(output);
console.log(JSON.stringify({sha256:h(archive),length:archive.length,entries:entries.length,linkedSDK,
  linkedRelease,node,installed:false,admitted:false,managementEnabled:false,authorized:false}));
