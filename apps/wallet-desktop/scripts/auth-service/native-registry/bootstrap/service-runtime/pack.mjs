import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {h,exact,bytes,node,stamp,joint,pinnedParent} from './pins.mjs';
const [root,split,out]=process.argv.slice(2);
exact(process.argv.length===5&&process.getuid()>0,'USAGE');
for(const dir of [root,split,dirname(out)])pinnedParent(dir);
const report=bytes(join(split,'UNREGISTERED.json'),'a5336c17f51039311c4601c28afd95c1f6e1b371bdb000acdefa525d252ea2e0');
const rows=JSON.parse(report);
const app=JSON.parse(bytes(join(root,'UNREGISTERED.json'),'4c583a78cddb090931b1bae4e7b236205af0124b2820ba45717b3ea7ac42b158'));
const names=['node','NODE-LICENSE','OPENSSL-LICENSE','pins.mjs','probe.mjs','UNREGISTERED.json','release'];
function checkRuntime(){
  bytes(join(root,'node'),node);
  for(const [k,v]of Object.entries(app.scripts))bytes(join(root,k),v);
  bytes(join(root,'NODE-LICENSE'),'5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace');
  bytes(join(root,'OPENSSL-LICENSE'),'7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a');
  exact(stamp(join(root,'release')).sha256===joint,'ORIGINAL_JOINT');
}
checkRuntime();
const work=fs.mkdtempSync(join(dirname(out),'runtime-package-')),delta=join(work,'delta');
fs.mkdirSync(delta,{mode:0o700});
const write=(p,b)=>{fs.mkdirSync(dirname(p),{recursive:true,mode:0o700});fs.writeFileSync(p,b,{mode:0o400,flag:'wx'});};
write(join(delta,'UNREGISTERED.json'),report);
write(join(work,'expand.mjs'),bytes(join(import.meta.dirname,'expand.mjs')));
for(const role of ['final','device']){
  const src=join(split,role);
  exact(stamp(src).sha256===rows[role].tree.sha256,'PURPOSE_SOURCE');
  for(const rel of ['host.mjs',...(role==='device'?['current.c','profile.c']:[]),
    ...Object.keys(rows[role].overlay).map(name=>join('release/packages/wallet-auth/src',name))]){
    write(join(delta,role,rel),bytes(join(src,rel)));
  }
}
const opts={env:{PATH:'/usr/bin:/bin',COPYFILE_DISABLE:'1',LC_ALL:'C'},timeout:120000};
const fd=fs.openSync(out,'wx',0o400);
try{
  const child=spawnSync('/usr/bin/tar',['--no-xattrs','-czf','-','-C',root,...names,'-C',work,'delta','expand.mjs'],
    {...opts,stdio:['ignore',fd,'pipe']});
  exact(!child.error&&child.status===0,'ARCHIVE_FAILED');
  fs.fsyncSync(fd);
}finally{fs.closeSync(fd);}
const ls=spawnSync('/usr/bin/tar',['-tzf',out],{...opts,encoding:'utf8',maxBuffer:8*1024**2});
exact(!ls.error&&ls.status===0,'ARCHIVE_VERIFY');
const files=ls.stdout.trim().split('\n');
exact(files.every(k=>!k.split('/').includes('..')&&[...names,'delta','expand.mjs'].includes(k.split('/')[0])),'ARCHIVE_CONTENT');
checkRuntime();
const archive=bytes(out);
console.log(JSON.stringify({sha256:h(archive),length:archive.length,entries:files.length,delta:stamp(delta),
  issued:false,activated:false,installed:false}));
