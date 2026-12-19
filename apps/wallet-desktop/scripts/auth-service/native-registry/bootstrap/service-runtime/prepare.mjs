import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {bytes,exact,h,joint,node,pinnedParent,stamp} from './pins.mjs';
const [release,payload,out]=process.argv.slice(2);
exact(process.argv.length===5&&process.platform==='darwin'&&process.arch==='arm64','ARGS');
pinnedParent(dirname(out));
exact(!out.startsWith(release+'/')&&!out.startsWith(payload+'/')&&stamp(release).sha256===joint,'JOINT_SOURCE');
fs.mkdirSync(out,{mode:0o700});
const write=(name,b,mode=0o400)=>fs.writeFileSync(join(out,name),b,{flag:'wx',mode});
for(const [name,pin] of Object.entries({
  'NODE-LICENSE':'5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace',
  'OPENSSL-LICENSE':'7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a'
}))write(name,bytes(join(payload,name),pin));
write('node',bytes(join(payload,'node.arm64'),node),0o500);
const scripts={};
for(const entry of ['pins.mjs','probe.mjs']){
  const b=bytes(join(import.meta.dirname,entry));scripts[entry]=h(b);write(entry,b);
}
fs.cpSync(release,join(out,'release'),{recursive:true,force:false,errorOnExist:true});
exact(stamp(join(out,'release')).sha256===joint,'COPY_CHANGED');
const receipt={joint,node,scripts,issued:false,admitted:false,activated:false};
write('UNREGISTERED.json',JSON.stringify(receipt));
console.log(JSON.stringify(receipt));
