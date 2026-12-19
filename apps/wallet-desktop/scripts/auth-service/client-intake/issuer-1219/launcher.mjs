// Create an inert private launchd input. Never create directory accounts,
// change permissions, register a daemon, modify records or start a listener.
import {lstatSync,realpathSync,mkdirSync,writeFileSync,copyFileSync,constants} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {sha,check,file,verifiedWalletReview} from '../../commissioning/stage.mjs';

const base='/Library/Application Support/YNX Wallet QA/Client Intake';
const label='com.ynxweb4.wallet.qa.intake',service='_ynxwintake',submit='_ynxwsubmit';
const nodeSHA='af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd';
const valid=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)&&!/^0+$/.test(x);
const available=p=>!!lstatSync(p,{throwIfNoEntry:false});
const run=(path,args,dir)=>{
 const r=spawnSync(path,args,{encoding:'utf8',timeout:20000,maxBuffer:262144,env:{
  HOME:'/var/empty',PATH:'/usr/bin:/bin',LC_ALL:'C',...(dir?{TMPDIR:dir}:{})}});
 check(!r.error&&r.status===0&&!r.stderr&&!r.stdout.includes('DS Error:'),'INTAKE_HOST_COMMAND');
 return r.stdout.trimEnd();
};
const ds=(...args)=>run('/usr/bin/dscl',['/Search',...args]);
const search=(db,field,value)=>ds('-search','/'+db,field,String(value));
function field(db,name,key){
 const x=ds('-read','/'+db+'/'+name,key);
 check(x.startsWith(key+': ')&&!x.includes('\n'),'INTAKE_DIRECTORY_ATTRIBUTE');
 return x.slice(key.length+2);
}
function ensureOne(db,key,v,name){
 const r=search(db,key,v).replace(/\s+/g,' ').trim();
 check(r===name+' '+key+' = ( '+v+' )','INTAKE_DIRECTORY_DUPLICATE');
}
function registered(db,name){
 const attr=db==='Users'?'UniqueID':'PrimaryGroupID',value=field(db,name,attr);
 const uuid=field(db,name,'GeneratedUID');
 check(/^[1-9][0-9]{2,9}$/.test(value)&&Number(value)<=2147483647&&
  ![481,482,483,484,485].includes(Number(value))&&
  /^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/.test(uuid),'INTAKE_IDENTITY');
 for(const [k,v] of [['RecordName',name],[attr,value],['GeneratedUID',uuid]])ensureOne(db,k,v,name);
 check(search(db==='Users'?'Groups':'Users','GeneratedUID',uuid)==='','INTAKE_GUID_CONFLICT');
 return {id:Number(value),uuid};
}
function roles(){
 check(ds('-read','/','SearchPath')==='SearchPath: /Local/Default','INTAKE_DIRECTORY_NOT_LOCAL');
 const needed=[['Users',service],['Groups',service],['Groups',submit]];
 const missing=needed.filter(([db,n])=>search(db,'RecordName',n)==='').map(pair=>pair.join('/'));
 if(missing.length)return {missing};
 const user=registered('Users',service),group=registered('Groups',service),clients=registered('Groups',submit);
 check(new Set([user.uuid,group.uuid,clients.uuid]).size===3&&group.id!==clients.id&&
  user.id!==process.getuid()&&field('Users',service,'PrimaryGroupID')===String(group.id)&&
  field('Users',service,'NFSHomeDirectory')==='/var/empty'&&
  field('Users',service,'UserShell')==='/usr/bin/false'&&field('Users',service,'IsHidden')==='1',
  'INTAKE_SERVICE_IDENTITY');
 ensureOne('Users','PrimaryGroupID',group.id,service);
 check(search('Users','PrimaryGroupID',clients.id)===''&&search('Groups','GroupMembership',service)===''&&
  search('Groups','GroupMembers',user.uuid)==='','INTAKE_GROUP_ACCESS');
 return {user,group,clients,missing};
}
export function describe(pin,ids){
 check(valid(pin),'INTAKE_MANIFEST');
 const x={Label:label,ProgramArguments:[base+'/activate',pin],UserName:service,GroupName:service,
  InitGroups:true,Umask:63,RunAtLoad:true,ThrottleInterval:15,
  Sockets:{Intake:{SockType:'stream',SockPathName:base+'/receive.sock',SockPathMode:432}}};
 if(ids.missing.length)return {template:x,required:['SockPathOwner','SockPathGroup']};
 x.Sockets.Intake.SockPathOwner=ids.user.id;
 x.Sockets.Intake.SockPathGroup=ids.clients.id;
 return {configured:x};
}
async function prepare(dest,pin,out){
 check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&process.umask()===0o077&&
  process.getuid()===process.geteuid()&&process.getgid()===process.getegid()&&
  sha(file(process.execPath))===nodeSHA,'INTAKE_BUILD_RUNTIME');
 const parent=dirname(out),st=lstatSync(parent);
 check(resolve(out)===out&&parent===realpathSync(parent)&&st.uid===process.getuid()&&
  st.isDirectory()&&(st.mode&0o7777)===0o700&&!available(out),'INTAKE_BUILD_LOCATION');
 check(resolve(dest)===dest&&realpathSync(dest)===dest&&valid(pin)&&
  sha(file(join(dest,'INTAKE-HOST.json')))===pin,'INTAKE_MANIFEST');
 const entry=join(dest,'apps/wallet-desktop/scripts/auth-service/client-intake/issuer-1219/host.mjs');
 check(sha(file(entry))===sha(file(join(import.meta.dirname,'host.mjs'))),'INTAKE_RUNTIME_SOURCE');
 const c=await verifiedWalletReview(dest),readerRoot=join(dest,'apps/wallet-desktop');
 const index=JSON.parse(file(join(dest,'INTAKE-HOST.json')));
 check(c.canonical(c.inputs)===c.canonical(index.inputs)&&
  realpathSync(join(readerRoot,'node_modules/@ynx-chain/wallet-auth'))===c.sdk,'INTAKE_ROOT_GRAPH');
 for(const [name,expected] of Object.entries(index.files)){
  const path=join(readerRoot,name);
  check(path.startsWith(readerRoot+'/')&&sha(file(path))===expected,'INTAKE_HOST_SOURCE');
 }
 check(sha(file(join(readerRoot,'scripts/auth-service/commissioning/stage.mjs')))===
  sha(file(resolve(import.meta.dirname,'../../commissioning/stage.mjs'))),'INTAKE_STAGE_VERSION');
 const {host}=await import(pathToFileURL(entry));
 const reader=await host(['verify',pin]);
 check(reader.state==='verified-private-reader','INTAKE_RUNTIME_VERIFY');
 const principals=roles();
 const blocked=available(base)||available('/Library/LaunchDaemons/'+label+'.plist');
 check(!blocked,'INTAKE_EXISTING_INSTALLATION_REVIEW_REQUIRED');
 mkdirSync(out,{mode:0o700});
 const write=(n,data)=>writeFileSync(join(out,n),JSON.stringify(data),{flag:'wx',mode:0o600,flush:true});
 const launcher=join(out,'activate'),sourceC=join(import.meta.dirname,'activate.c');
 const src=sha(file(sourceC));
 run('/usr/bin/clang',['-Wall','-Wextra','-Werror','-O2','-arch','arm64',sourceC,'-o',launcher],out);
 const libs=run('/usr/bin/otool',['-L',launcher]);
 check(sha(file(sourceC))===src&&libs.split('\n').length===2&&libs.includes('\n\t/usr/lib/libSystem.B.dylib '),
  'INTAKE_PROGRAM_GRAPH');
 copyFileSync(process.execPath,join(out,'node'),constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);
 check(sha(file(join(out,'node')))===nodeSHA,'INTAKE_RUNTIME_COPY');
 const config=describe(pin,principals);
 const doc=config.configured?label+'.json':'unconfigured.json';
 write(doc,config.configured??config);
 const plist=join(out,config.configured?label+'.plist':'unconfigured.xml');
 run('/usr/bin/plutil',['-convert','xml1','-o',plist,join(out,doc)]);
 run('/usr/bin/plutil',['-lint',plist]);
 const roundTrip=JSON.parse(run('/usr/bin/plutil',['-convert','json','-o','-',plist]));
 check(c.canonical(roundTrip)===c.canonical(config.configured??config),'INTAKE_LAUNCHD_VALUES');
 const report={manifest:pin,sdk:reader.sdk,sourceSHA256:src,launcherSHA256:sha(file(launcher)),nodeSHA256:nodeSHA,
  principals,configurationSHA256:sha(file(join(out,doc))),plistSHA256:config.configured?sha(file(plist)):null,
  serviceInstalled:false,activated:false,registered:false,authorized:false};
 write('UNINSTALLED.json',report);
 return report;
}
if(import.meta.main)try{
 check(process.argv.length===5,'INTAKE_PREPARE_USAGE');
 console.log(JSON.stringify(await prepare(...process.argv.slice(2))));
}catch(e){
 console.error(JSON.stringify({error:e?.code??'INTAKE_PREPARE_FAILED',installed:false}));process.exitCode=1;
}
