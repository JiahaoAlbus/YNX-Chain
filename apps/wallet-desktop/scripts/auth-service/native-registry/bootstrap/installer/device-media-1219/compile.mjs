// Build only the Device-specific service programs from the reviewed split.
// These are service binaries, not a client plugin. Never launch them here.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {audit} from '../isolated-operator/directory.mjs';
import {sourcePlan} from '../isolated-operator/device.mjs';
import {check,sha,file} from '../../../../commissioning/stage.mjs';
import {run,protectedVolumes,pins} from './media.mjs';
import {inspectRuntime} from '../preflight.mjs';

const env={PATH:'/usr/bin:/bin',LC_ALL:'C',HOME:'/var/empty'};
const roles=['profile','current'];
const runTool=(name,args,cwd)=>execFileSync('/usr/bin/'+name,args,{
 cwd,timeout:20000,env,encoding:'utf8',stdio:['ignore','pipe','pipe']
}).trim();
function exclusive(folder){
 const d=fs.lstatSync(folder);
 check(folder===resolve(folder)&&fs.realpathSync.native(folder)===folder&&
   d.isDirectory()&&d.uid===process.getuid()&&(d.mode&0o7777)===0o700&&
   !folder.startsWith('/Library/')&&!folder.startsWith('/Applications/'),'DEVICE_COMPILE_DIRECTORY');
}
function absent(){
 const s=audit();
 check(s.localOnly&&[...s.final,...s.device].every(x=>x.state==='UNASSIGNED')&&
   s.topology.every(t=>t.missing),'DEVICE_EXISTING_REVIEW_REQUIRED');
}
const commands=['clang','-arch','arm64','-std=c17','-Wall','-Wextra','-Werror','-O2',
 '-framework','Security','-framework','CoreFoundation'];
export function checkProgram(role,bytes){
 check(roles.includes(role),'DEVICE_BINARY_ROLE');
 const has=x=>bytes.includes(Buffer.from(x+'\0'));
 check(bytes.length>32&&bytes.readUInt32LE(0)===0xfeedfacf&&bytes.readUInt32LE(4)===0x0100000c&&
   bytes.readUInt32LE(12)===2&&has('/Library/Application Support/YNX Wallet QA/DeviceCustody/'+role)&&
   has('device-'+role+'-aes')&&has('com.ynxweb4.wallet.qa.pq-device-role.v1')&&
   !bytes.includes(Buffer.from('/ServiceCustody/'))&&!has('com.ynxweb4.wallet.qa.pq-role.v1')&&
   !has('device-'+(role==='current'?'profile':'current')+'-aes'),'DEVICE_CUSTODY_ROLE_MISMATCH');
}
export async function inspect(base,restored,out){
 await run(['readback',base,restored]);
 protectedVolumes([out]);exclusive(out);
 const plan=await sourcePlan(restored);
 check(fs.readdirSync(out).sort().join('|')==='custodian-current|custodian-profile','DEVICE_BINARY_INVENTORY');
 const records={};
 for(const role of roles){
  const p=join(out,'custodian-'+role);
  const s=fs.lstatSync(p);
  check(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&(s.mode&0o7777)===0o400&&s.size<1048576,
    'DEVICE_BINARY_ACCESS');
  const bytes=file(p);
  checkProgram(role,bytes);
  const info=inspectRuntime(p);
  check(!info.nonSystemDependencies&&info.sha256===sha(bytes)&&file(p).equals(bytes),'DEVICE_BINARY_DEPENDENCIES');
  records[role]={sourceSHA256:plan.brokerSourceSHA256[role],binarySHA256:info.sha256};
 }
 check(records.profile.binarySHA256!==records.current.binarySHA256,'DEVICE_BINARY_REUSED');
 return {format:'YNX-WALLET-DEVICE-BROKER-REVIEW/1',media:pins.media,supplement:pins.supplement,
   release:plan.release,host:plan.host,node:plan.node,exporter:plan.exporterSHA256,
   programs:records,installed:false,publisherSigned:false,independentlyApproved:false,
   keychainUsed:false,deviceRegistered:false,authority:false};
}
export async function build(base,restored,out){
 await run(['readback',base,restored]);
 const plan=await sourcePlan(restored);
 absent();
 const parent=dirname(out);
 protectedVolumes([parent]);exclusive(parent);
 check(resolve(out)===out&&[base,restored].every(p=>out!==p&&!out.startsWith(p+'/')),'DEVICE_BINARY_OUTPUT');
 fs.mkdirSync(out,{mode:0o700});
 const binaries=join(out,'programs');
 fs.mkdirSync(binaries,{mode:0o700});
 const compiler=runTool('xcrun',['clang','--version'],out).split('\n')[0];
 const sdk=runTool('xcrun',['--sdk','macosx','--show-sdk-version'],out);
 for(const role of roles){
  const source=file(join(restored,'device',role+'.c'));
  check(sha(source)===plan.brokerSourceSHA256[role],'DEVICE_SOURCE_CHANGED');
  const local=join(out,role+'.c'),dest=join(binaries,'custodian-'+role);
  fs.writeFileSync(local,source,{flag:'wx',mode:0o400});
  runTool('xcrun',[...commands,local,'-o',dest],out);
  fs.chmodSync(dest,0o400);
  check(file(local).equals(source),'DEVICE_BUILD_SOURCE_CHANGED');
 }
 const report=await inspect(base,restored,binaries);
 absent();
 const receipt=JSON.stringify({compiler,sdk,commands,...report});
 fs.writeFileSync(join(out,'BUILD.json'),receipt,{flag:'wx',mode:0o400,flush:true});
 return {buildSHA256:sha(receipt),...report};
}
if(import.meta.main)try{
 const [verb,...args]=process.argv.slice(2);
 check(args.length===3&&(verb==='inspect'||verb==='build'),'DEVICE_BROKER_USAGE');
 console.log(JSON.stringify(await (verb==='build'?build:inspect)(...args)));
}catch(e){
 console.error(JSON.stringify({code:e.code||'DEVICE_BROKER_FAILURE',started:false,issued:false,
    ...(e.status?{toolExit:e.status}:{})}));process.exitCode=1;
}
