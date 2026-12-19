// Review-only launchd input for the exact already inspected candidate.
// Never build a second activator. Never write into /Library, alter directory
// accounts or install/enable the job. Any changed or incomplete state stops.
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {userInfo} from 'node:os';
import {isDeepStrictEqual} from 'node:util';
import {resolve,join,dirname} from 'node:path';
import {check,file,sha} from '../../commissioning/stage.mjs';
import {pin,tool,slots,absolute} from '../installer-1219/graph.mjs';
import {inspect} from '../installer-1219/inspect.mjs';
import {describe} from '../issuer-1219/launcher.mjs';

const receiver='_ynxwintake',submitter='_ynxwsubmit';
const ds=(...fields)=>tool('/usr/bin/dscl',['/Search',...fields]).trimEnd();
const attr=(db,name,key)=>{
 const line=ds('-read','/'+db+'/'+name,key);
 check(line.startsWith(key+': ')&&!line.includes('\n'),'INTAKE_DIRECTORY_ITEM');
 return line.slice(key.length+2);
};
const numeric=value=>{
 check(/^[1-9][0-9]{2,9}$/.test(value)&&Number(value)<=2147483647,'INTAKE_NUMERIC_ID');
 return Number(value);
};
const entry=(db,n)=>({
 id:numeric(attr(db,n,db==='Users'?'UniqueID':'PrimaryGroupID')),
 uuid:attr(db,n,'GeneratedUID')
});
export function rolesOK(ids,local){
 // The original C activator and client check these effective identities,
 // not just the names or advertised directory memberships.
 const {user,group,clients}=ids;
 check(clients.id>100&&group.id!==clients.id&&user.id!==local.submitUid&&
  local.receiverUid===user.id&&local.receiverGid===group.id&&
  local.receiverGroups.length>0&&local.receiverGroups.every(v=>v===group.id)&&
  local.submitGroups.includes(clients.id)&&!local.submitGroups.includes(group.id),
 'INTAKE_EFFECTIVE_GROUPS');
}
function liveRoles(expected){
 const ids={missing:[],user:entry('Users',receiver),group:entry('Groups',receiver),
  clients:entry('Groups',submitter),
  membership:sha(ds('-read','/Groups/'+submitter,'GroupMembership','GroupMembers','NestedGroups'))};
 check(sha(JSON.stringify(ids))===expected,'INTAKE_CHANGED_DIRECTORY');
 const id=a=>tool('/usr/bin/id',[a,receiver]).trim();
 rolesOK(ids,{submitUid:process.getuid(),submitGroups:process.getgroups(),
  receiverUid:numeric(id('-u')),receiverGid:numeric(id('-g')),receiverGroups:id('-G').split(/\s+/).map(numeric)});
 return ids;
}
function convert(fmt,input){
 const r=spawnSync('/usr/bin/plutil',['-convert',fmt,'-o','-','--','-'],{
  input,encoding:'utf8',cwd:'/',maxBuffer:65536,timeout:5000,
  env:{HOME:'/var/empty',PATH:'/usr/bin:/bin',LC_ALL:'C'}});
 check(!r.error&&!r.status&&r.signal===null&&!r.stderr&&r.stdout.length>0,'INTAKE_PLIST_READBACK');
 return r.stdout;
}
export function plistBytes(data){
 const xml=convert('xml1',JSON.stringify(data));
 check(isDeepStrictEqual(JSON.parse(convert('json',xml)),data),'INTAKE_PLIST_CHANGED');
 return Buffer.from(xml,'utf8');
}
export function prepare(args){
 const [expected,out]=args;
 check(args.length===2&&/^[a-f0-9]{64}$/.test(expected)&&!/^[0]+$/.test(expected)&&
  process.umask()===0o077&&resolve(out)===out,'INTAKE_DRAFT_USAGE');
 const parent=absolute(dirname(out)),stat=()=>fs.lstatSync(parent,{bigint:true});
 const before=stat();
 function target(){
  const s=stat();
  check(s.isDirectory()&&s.uid===BigInt(process.getuid())&&s.ino===before.ino&&s.dev===before.dev&&
   s.birthtimeNs===before.birthtimeNs&&(s.mode&0o7777n)===0o700n&&
   out.startsWith(absolute(userInfo().homedir)+'/')&&
   !fs.lstatSync(out,{throwIfNoEntry:false}),'INTAKE_REVIEW_DIRECTORY');
 }
 const candidate=inspect(['first']);
 check(candidate.identity===expected&&candidate.manifest===pin,'INTAKE_ADMIN_REVIEW_REQUIRED');
 const ids=liveRoles(expected);
 const cfg=describe(pin,ids).configured;
 const bytes=plistBytes(cfg);
 check(isDeepStrictEqual(candidate,inspect(['first']))&&isDeepStrictEqual(ids,liveRoles(expected)),
  'INTAKE_DRAFT_CHANGED');
 target();
 fs.mkdirSync(out,{mode:0o700});
 const targetFile=join(out,'intake.review-only.plist');
 fs.writeFileSync(targetFile,bytes,{mode:0o600,flag:'wx',flush:true});
 check(file(targetFile).equals(bytes)&&isDeepStrictEqual(inspect(['status']).observed,candidate.observed)&&
  isDeepStrictEqual(ids,liveRoles(expected)),'INTAKE_PARTIAL_DRAFT');
 return {state:'review-only',manifest:pin,identity:expected,plistSHA256:sha(bytes),graph:candidate.graph,
  nodeSHA256:slots.node,activatorSHA256:slots.activate,installed:false,activated:false,approved:false};
}
if(import.meta.main)try{
 console.log(JSON.stringify(prepare(process.argv.slice(2))));
}catch(e){
 const reason=/^[A-Z_0-9]{1,80}$/.test(e?.code)?e.code:'INTAKE_UNVERIFIED_DRAFT';
 console.error(JSON.stringify({reason,state:'UNKNOWN',installed:false,activated:false,approved:false}));
 process.exitCode=2;
}
