// Unprivileged build only. No install, access changes, approval or signing.
import {mkdirSync,copyFileSync,constants,writeFileSync,lstatSync,realpathSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {dirname,join} from 'node:path';
import {inventory} from './inventory.mjs';
const [out,node,...other]=process.argv.slice(2);
if(process.platform!=='darwin'||process.getuid()===0||other.length||!out||!node||
   realpathSync(node)!==node||!lstatSync(node).isFile()||realpathSync(dirname(out))!==dirname(out))
  throw Error('UNPRIVILEGED_BUILD_REQUIRES_NEW_ABSOLUTE_OUTPUT_AND_NODE');
mkdirSync(out,{mode:0o700});
const exe=join(out,'mac-keychain');
const c=spawnSync('/usr/bin/xcrun',['clang','-std=c17','-O2','-Wall','-Wextra','-Werror',
  '-framework','Security','-framework','CoreFoundation',join(import.meta.dirname,'mac-keychain.c'),'-o',exe],{stdio:'inherit'});
if(c.status!==0)throw Error('CUSTODY_BUILD_FAILED');
const pins=inventory(exe,node);
const target=join(out,'publisher','issuer');
for(const name of ['custody/host.mjs',...pins.files.map(row=>row[0])]){
  const dest=join(target,name);
  mkdirSync(dirname(dest),{recursive:true,mode:0o700});
  copyFileSync(join(dirname(import.meta.dirname),name),dest,constants.COPYFILE_EXCL);
}
writeFileSync(join(out,'BUILD-REVIEW.json'),JSON.stringify(pins,null,2)+'\n',{mode:0o600,flag:'wx'});
console.log(JSON.stringify({out,host: pins.launch[0],closure:pins.closure,installed:false,approved:false}));
