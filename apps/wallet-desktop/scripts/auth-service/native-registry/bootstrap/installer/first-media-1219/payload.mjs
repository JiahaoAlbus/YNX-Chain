// Expand the reviewed issuers into the five actual deployment trees, without
// creating principals, launch files, claims or keys. Never take a target path
// from the input JSON. Nothing in a transport tree is executable.
import fs from 'node:fs';
import {join,resolve,dirname,basename} from 'node:path';
import {check,file,sha} from '../../../../commissioning/stage.mjs';
import {principals,root} from '../preflight.mjs';
import {service} from '../first-operator/audit.mjs';
import {extra,base as deviceService} from '../isolated-operator/directory.mjs';
import {inspect} from '../device-media-1219/compile.mjs';
import {protectedVolumes,pins} from '../device-media-1219/media.mjs';
import {verify,planPin,transferGraph,hosts,checkedDirectory} from './media.mjs';

// The device programs are the reviewed arm64 build only. A toolchain update
// requires a new source/binary review, not a hash from a runtime option.
const compilation='70700d2c531ed8b2be8b9e85e75cbab27a368c5eb1492a63c9e4f9704ffd8edd';
const deviceHosts=Object.freeze({
 profile:'b13619c45838037ee8fe53c0db9426afb7ada890e650be81df24169156beec20',
 current:'4e4ff24fcc244f5f35159509840b83abaf2382d029a6a41234a123860b9d8775'
});
const denied=Object.freeze({installed:false,reviewedByOperator:false,approved:false,
 keychainUsed:false,roleCreated:false,registered:false,serviceRunning:false,transactionAuthority:false});
const runtime=()=>{
 check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&
   process.getuid()===process.geteuid()&&process.getgid()===process.getegid()&&
   process.umask()===0o077&&process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&
   process.execArgv.join(' ')==='--no-addons --no-global-search-paths --disable-sigusr1'&&
   sha(file(process.execPath))===pins.node,'ROLE_MEDIA_RUNTIME');
};
function roleInfo(p,device){
 const folder=device?deviceService:service,role=p.role,program=(device?deviceHosts:hosts)[role];
 const host=device?pins.deviceHost:pins.host;
 const reader=device?'original.mjs':'export-original.mjs';
 const target=join(folder,role);
 check(folder===join(root,device?'DeviceCustody':'ServiceCustody')&&(!device||p.path===target),'ROLE_MEDIA_TARGET');
 const launchSHA256=sha([program,pins.node,host,''].join('\n'));
 const payload=(name,mode,sha256)=>({name,mode,sha256,uid:0,gid:0});
 return {role,systemName:p.name,uid:p.uid,gid:p.gid,
  purpose:device?'Device':'Final',target,subpath:join(basename(folder),role),
  directory:{mode:'0755',uid:0,gid:0},sealedDirectoryRequired:{mode:'0700',uid:p.uid,gid:p.gid},
  files:[payload('mac-keychain','0500',program),payload('node','0555',pins.node),
   payload('host.mjs','0444',host),payload(reader,'0444',device?pins.original:pins.exporter)],
  release:{count:device?10435:10433,sha256:device?pins.device:pins.release},
  launchSHA256,launchFileIncluded:false,approvalIncluded:false,emptySealedDirectoryIncluded:false};
}
export function plan(){
 const roles=[...principals.map(p=>roleInfo(p,false)),...extra.map(p=>roleInfo(p,true))];
 check(roles.map(r=>r.uid).join(',')==='481,482,483,484,485'&&roles.every(r=>r.uid===r.gid)&&
   ['subpath','target','systemName','launchSHA256'].every(k=>new Set(roles.map(r=>r[k])).size===5)&&
   new Set(roles.map(r=>r.files[0].sha256)).size===5,'ROLE_MEDIA_ALIAS');
 return {format:'YNX-ISOLATED-WALLET-ROLE-PAYLOAD/1',os:'macos-arm64',serviceMedia:pins.media,
  deviceMedia:pins.supplement,finalPlan:planPin,deviceBuild:compilation,roles,...denied};
}
const descriptor=()=>Buffer.from(JSON.stringify(plan()));
const stat=p=>fs.lstatSync(p,{bigint:true});
const meta=s=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.ctimeNs,s.mtimeNs].join('/');
function keepFolder(p,names){
 const old=meta(checkedDirectory(p,true));
 check(JSON.stringify(fs.readdirSync(p).sort())===JSON.stringify([...names].sort()),'ROLE_MEDIA_INVENTORY');
 return ()=>check(old===meta(checkedDirectory(p,true)),'ROLE_MEDIA_CHANGED');
}
function leaf(p,digest){
 const s=stat(p);
 check(s.isFile()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&s.size>0n&&s.size<268435456n&&
  (s.mode&0o7777n)===0o400n,'ROLE_MEDIA_ACCESS');
 const bytes=file(p);
 check(sha(bytes)===digest&&meta(s)===meta(stat(p)),'ROLE_MEDIA_PIN');
 return bytes;
}
export function verifyRole(dir,slot){
 const keep=keepFolder(dir,['release',...slot.files.map(r=>r.name)]);
 for(const item of slot.files)leaf(join(dir,item.name),item.sha256);
 const count=transferGraph(join(dir,'release'),null,slot.release);
 keep();
 return count;
}
export function readback(out){
 runtime();
 protectedVolumes([out]);
 const expected=descriptor(),full=join(out,'PAYLOAD.json');
 const keep=keepFolder(out,['PAYLOAD.json','ServiceCustody','DeviceCustody']);
 const serviceKeep=keepFolder(join(out,'ServiceCustody'),['root','profile','current']);
 const deviceKeep=keepFolder(join(out,'DeviceCustody'),['profile','current']);
 check(leaf(full,sha(expected)).equals(expected),'ROLE_MEDIA_DESCRIPTOR');
 const roles=plan().roles;
 let releaseFiles=0;
 for(const row of roles)releaseFiles+=verifyRole(join(out,row.subpath),row);
 serviceKeep();deviceKeep();keep();
 check(leaf(full,sha(expected)).equals(expected),'ROLE_MEDIA_DESCRIPTOR');
 return {payloadSHA256:sha(expected),roles:roles.length,releaseFiles,programFiles:roles.length*4,...denied};
}
function copyPinned(source,target,digest){
 const before=meta(stat(source));
 leaf(source,digest);
 fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
 fs.chmodSync(target,0o400);
 leaf(target,digest);
 check(before===meta(stat(source)),'ROLE_MEDIA_SOURCE_CHANGED');
}
export async function stage(base,proof,programs,out){
 runtime();
 protectedVolumes([base,proof,programs,dirname(out)]);
 for(const dir of [base,proof,programs,dirname(out)])checkedDirectory(dir,true);
 check(resolve(out)===out&&basename(out)!==''&&
   [base,proof,programs].every(p=>p!==out&&!out.startsWith(p+'/')),'ROLE_MEDIA_OUTPUT');
 verify(base);
 const report=await inspect(base,proof,join(programs,'programs'));
 const {compiler,sdk,commands}=JSON.parse(leaf(join(programs,'BUILD.json'),compilation));
 check(sha(JSON.stringify({compiler,sdk,commands,...report}))===compilation,'ROLE_MEDIA_BUILD');
 fs.mkdirSync(out,{mode:0o700});
 for(const name of ['ServiceCustody','DeviceCustody'])fs.mkdirSync(join(out,name),{mode:0o700});
 for(const row of plan().roles){
  const dest=join(out,row.subpath),device=row.purpose==='Device';
  fs.mkdirSync(dest,{mode:0o700});
  const common=join(base,'base'),here=device?join(proof,'device'):common;
  const from={
   'node':join(common,'node'),
   'mac-keychain':join(device?join(programs,'programs'):common,'custodian-'+row.role),
   'host.mjs':join(here,'host.mjs'),
   'original.mjs':join(proof,'original.mjs'),
   'export-original.mjs':join(common,'export-original.mjs')
  };
  for(const item of row.files)copyPinned(from[item.name],join(dest,item.name),item.sha256);
  transferGraph(join(here,'release'),join(dest,'release'),row.release);
  verifyRole(dest,row);
 }
 // An interrupted copy has no descriptor. Even a complete descriptor alone
 // is never evidence; all bytes must be re-read on the receiving host.
 fs.writeFileSync(join(out,'PAYLOAD.json'),descriptor(),{flag:'wx',mode:0o400,flush:true});
 return readback(out);
}
if(import.meta.main)try{
 const [verb,...args]=process.argv.slice(2);
 check(verb==='build'?args.length===4:verb==='verify'&&args.length===1,'ROLE_MEDIA_USAGE');
 console.log(JSON.stringify(verb==='build'?await stage(...args):readback(args[0])));
}catch(e){console.error(JSON.stringify({code:e.code||'ROLE_MEDIA_FAILURE',...denied}));process.exitCode=1;}
