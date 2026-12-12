// Offline deployment preparation only. Never copy old Gateway state, key files,
// process directories, or activation receipts. Publish the inventory last.
import {copyFileSync,constants,lstatSync,mkdirSync,realpathSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {check,verifiedStage,file,sha,inventory} from '../commissioning/stage.mjs';
import {changes} from './dispatch.mjs';
import {inspectBinaries} from './macho.mjs';

const build7=join(import.meta.dirname,'../..');
const native='apps/wallet-desktop/native';
const packageRoot='packages/wallet-auth';
const plugin='original-auth-identity.node';
const loader='install-dev-native-component.mjs';
const pins='account-qa-native-v3.json';
const receipt='HOST-PREPARATION.json';
const copy=(from,to)=>copyFileSync(from,to,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);

function copySDK(from,to,replacements,rel=''){
  mkdirSync(join(to,rel),{mode:0o700});
  for(const name of readdirSync(join(from,rel))){
    const path=join(rel,name),source=join(from,path),target=join(to,path);
    const st=lstatSync(source);
    if(st.isDirectory()){copySDK(from,to,replacements,path);continue;}
    check(st.isFile()&&st.nlink===1,'SDK_NONREGULAR');
    if(replacements.has(path))writeFileSync(target,replacements.get(path),{mode:0o600,flag:'wx'});
    else copy(source,target);
  }
}
function sdkInventory(from,to,replacements){
  const rows=[];
  function walk(rel){
    for(const key of readdirSync(join(from,rel)).sort()){
      const name=join(rel,key),path=join(from,name);
      if(lstatSync(path).isDirectory()){walk(name);continue;}
      const raw=replacements.get(name)??file(path);
      rows.push([name,raw.length,sha(raw)]);
    }
  }
  walk('');
  const target=inventory(to);
  check(target.count===rows.length&&target.digest===sha(JSON.stringify(rows)),'SDK_OUTCOME');
  return target;
}
async function run(){
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.execArgv.includes('--no-addons'),'OFFLINE_HOST_REQUIRED');
  const [service6,inputs,target]=process.argv.slice(2);
  check(process.argv.length===5,'EXPECTED_SERVICE6_INPUTS_NEW_DIRECTORY');
  const parent=dirname(resolve(target)),stat=lstatSync(parent);
  check(resolve(target)===target&&realpathSync(parent)===parent&&stat.uid===process.getuid()&&
    !(stat.mode&0o077),'PRIVATE_PARENT_REQUIRED');
  const baseline=await verifiedStage(service6);
  check(sha(file(join(build7,loader)))==='5cddd6da9bd7e034010ff4c92ea684bd8b72d9779b7f7e3d0c393f9d71edaf67','INSTALLER_VERSION');
  check(sha(file(join(build7,pins)))==='24eb148d38ceb37c59b2cd5627566d79b8dcec7fa1730cbfa979547c797f2634','PINS_VERSION');
  const selected=JSON.parse(file(join(build7,pins)));
  const {installDevNativeComponent,verifyInstalledDevNative}=await import('../../install-dev-native-component.mjs');
  const checked=verifyInstalledDevNative(inputs);
  check(checked.files===9&&checked.image===selected[plugin]&&checked.admitted===false,'INPUT_COMPONENT');
  const replacements=changes(baseline.sdk);
  const destination=join(target,native),sdk=join(target,packageRoot);
  mkdirSync(target,{mode:0o700});
  mkdirSync(dirname(sdk),{mode:0o700});
  copySDK(baseline.sdk,sdk,replacements);
  const packageInventory=sdkInventory(baseline.sdk,sdk,replacements);
  mkdirSync(destination,{mode:0o700,recursive:true});
  for(const [kind,digest]of Object.entries(baseline.inputs.journals)){
    const name='original-source-'+kind+'-dirfd.node';
    copy(join(service6,native,name),join(destination,name));
    selected[name]=digest;
  }
  const installed=installDevNativeComponent(inputs,destination);
  check(installed.files===9&&installed.admitted===false&&installed.image===checked.image,'IMAGE_NOT_STAGED');
  const macho=inspectBinaries(target,selected);
  const probe=JSON.parse(execFileSync(process.execPath,['--no-addons',join(import.meta.dirname,'loader-trace.mjs'),target],
    {cwd:target,encoding:'utf8',timeout:25000,env:{PATH:'/usr/bin:/bin'}}));
  check(probe.total===0&&probe.onImport===0,'EARLY_NATIVE_LOAD');
  check(inventory(destination).count===Object.keys(selected).length,'NATIVE_COUNT');
  for(const [path,digest] of Object.entries(selected))check(sha(file(join(destination,path)))===digest,'NATIVE_CHANGED');
  check(inventory(sdk).digest===packageInventory.digest&&inventory(baseline.sdk).digest===baseline.inputs.stamp.digest,'SDK_CHANGED');
  const result={scope:'offline-service6-build7-compatibility-only',source:baseline.inputs,packageInventory,
    changes:[...replacements].map(([name,raw])=>({name,before:sha(file(join(baseline.sdk,name))),after:sha(raw)})),
    nativeFiles:selected,macho,probe,entry:'packages/wallet-auth/scripts/ynx-wallet-gatewayd.mjs',
    serviceStarted:false,credentialIssued:false,admitted:false,approvedDeployment:false,
    regenerateRuntimeInventories:true,independentRuntimeRegistrationRequired:true};
  const raw=JSON.stringify(result,null,2)+'\n';
  writeFileSync(join(target,receipt),raw,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({target,receiptDigest:sha(raw),packageInventory,probe,serviceStarted:false,admitted:false}));
}
await run();
