// Read-only. No directory creation, service registration, account credentials,
// socket connection, approvals, key access or enumeration of journal entries.
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {check,file,sha} from '../../commissioning/stage.mjs';
import {protectedIntakeEndpoint,intakePeer} from '../../../../src/wallet-client-ledger.mjs';
import {describe} from '../issuer-1219/launcher.mjs';
import {root,candidate,service,daemon,absolute,slots,normalized,tool,dry,binaryGraph,pin} from './graph.mjs';

const noActivation={approved:false,installedByCheck:false,activatedByCheck:false,authorized:false,maySign:false};
const receiver='_ynxwintake',submit='_ynxwsubmit';
const spec=[['Users',receiver],['Groups',receiver],['Groups',submit]];
const state=p=>fs.lstatSync(p,{throwIfNoEntry:false,bigint:true});
const ds=(...args)=>tool('/usr/bin/dscl',['/Search',...args]).trimEnd();
const find=(db,k,x)=>ds('-search','/'+db,k,String(x));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const uuid=/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/;
const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)&&!/^0+$/.test(s);
function noACL(path,recursive=false){
 const listing=tool('/bin/ls',[recursive?'-laneR':'-ldne',path]);
 check(!listing.split('\n').some(s=>/^[ld-][rwxstST-]{9}\+/.test(s)||/^\s*\d+: /.test(s)),'INTAKE_EXTENDED_ACCESS');
}
export function protectDirectory(path){
 const s=state(path);
 check(s?.isDirectory()&&s.uid===0n&&!(s.mode&0o7022n)&&(s.mode&1n)===1n,'INTAKE_ANCESTOR');
 absolute(path);noACL(path);
}
function optionalRoot(p){
 if(!state(p))return false;
 protectDirectory(p);return true;
}
function directories(){
 for(const p of ['/','/Library','/Library/Application Support','/Library/LaunchDaemons'])protectDirectory(p);
 const shared=optionalRoot(root);
 const prior=shared&&optionalRoot(dirname(candidate))&&optionalRoot(candidate);
 const existing=shared&&optionalRoot(service);
 return {shared,prior,existing,plist:!!state(daemon)};
}
function directoryFacts(){
 check(ds('-read','/','SearchPath')==='SearchPath: /Local/Default','INTAKE_DIRECTORY_SCOPE');
 const missing=spec.filter(([db,n])=>find(db,'RecordName',n)==='').map(x=>x.join('/'));
 if(missing.length)return {missing};
 const get=(db,n,key)=>{
  const reply=ds('-read','/'+db+'/'+n,key);
  check(reply.startsWith(key+': ')&&!reply.includes('\n'),'INTAKE_ATTRIBUTE');
  return reply.slice(key.length+2);
 };
 const one=(db,k,v,name)=>{
  const result=find(db,k,v).replace(/\s+/g,' ').trim();
  check(result===name+' '+k+' = ( '+v+' )','INTAKE_DIRECTORY_ALIAS');
 };
 const [user,group,clients]=spec.map(([db,n])=>{
  const k=db==='Users'?'UniqueID':'PrimaryGroupID',gid=get(db,n,k),guid=get(db,n,'GeneratedUID');
  check(/^[1-9][0-9]{2,9}$/.test(gid)&&Number(gid)<=2147483647&&uuid.test(guid)&&
    ![481,482,483,484,485].includes(Number(gid)),'INTAKE_DIRECTORY_RESERVED');
  one(db,'RecordName',n,n);one(db,k,gid,n);one(db,'GeneratedUID',guid,n);
  check(!find(db==='Users'?'Groups':'Users','GeneratedUID',guid),'INTAKE_GUID_REUSED');
  return {id:Number(gid),uuid:guid};
 });
 one('Users','PrimaryGroupID',group.id,receiver);
 check(group.id!==clients.id&&!find('Users','PrimaryGroupID',clients.id)&&
  !find('Groups','GroupMembership',receiver)&&!find('Groups','GroupMembers',user.uuid)&&
  get('Users',receiver,'UserShell')==='/usr/bin/false'&&get('Users',receiver,'NFSHomeDirectory')==='/var/empty'&&
  get('Users',receiver,'IsHidden')==='1','INTAKE_ROLE_CONTAMINATION');
 // Include direct and nested memberships in the out-of-band digest without printing their names.
 const membership=sha(ds('-read','/Groups/'+submit,'GroupMembership','GroupMembers','NestedGroups'));
 return {missing,user,group,clients,membership};
}
function roleCheck(ids){
 check(ids.missing.length===0&&process.getuid()===ids.user.id&&process.getgid()===ids.group.id&&
  process.getgroups().every(k=>k===ids.group.id),'INTAKE_RECEIVER_UID_REQUIRED');
}
function binaryCheck(root,live){
 const graph=normalized(root,live,true);
 for(const n of Object.keys(slots))noACL(join(root,n));
 noACL(join(root,'reader'),true);
 return {graph:graph.digest,arm64:binaryGraph(root),reader:dry(root)};
}
export function identityOf(s){
 return [s.dev,s.ino,s.birthtimeNs,s.uid,s.gid,s.mode].map(String);
}
export function privateDir(s,uid,gid){
 check(s?.isDirectory()&&s.uid===BigInt(uid)&&s.gid===BigInt(gid)&&
  (s.mode&0o7777n)===0o700n&&s.birthtimeNs>0n,'INTAKE_RECORD_DIRECTORY');
 return identityOf(s);
}
function history(ids){
 roleCheck(ids);
 return ['records','records/received-v1'].map(n=>{
  const p=join(service,n);
  const t=privateDir(state(p),ids.user.id,ids.group.id);
  noACL(p);absolute(p);
  fs.accessSync(p,fs.constants.R_OK|fs.constants.W_OK|fs.constants.X_OK);
  return t;
 });
}
export function enforceIdentity(actual,expected){
 check(hash(expected)&&sha(JSON.stringify(actual))===expected,'INTAKE_RECHECK_ORIGINAL_ONLY');
}
function deployment(ids){
 const daemonFile=state(daemon);
 check(daemonFile?.isFile()&&daemonFile.uid===0n&&daemonFile.gid===0n&&daemonFile.nlink===1n&&
  daemonFile.size>0n&&daemonFile.size<65536n&&(daemonFile.mode&0o7777n)===0o644n,'INTAKE_PLIST');
 noACL(daemon);absolute(daemon);
 const actual=JSON.parse(tool('/usr/bin/plutil',['-convert','json','-o','-',daemon]));
 const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?
  Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
 check(same(stable(actual),stable(describe(pin,ids).configured)),'INTAKE_LAUNCH_SELECTION');
 return {ids,manifest:pin,static:identityOf(state(service)),plist:sha(file(daemon))};
}
export function socketOwner(s,ids){
 check(s?.isSocket()&&s.uid===BigInt(ids.user.id)&&s.gid===BigInt(ids.clients.id)&&s.nlink===1n&&
  (s.mode&0o7777n)===0o660n,'INTAKE_SOCKET');
}
export function inspect([action,...args]){
 const count={status:0,candidate:0,first:0,cutover:1,reopen:1,client:1};
 check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&
  process.getuid()===process.geteuid()&&process.getgid()===process.getegid()&&
  sha(file(process.execPath))===slots.node&&Object.hasOwn(count,action)&&count[action]===args.length,'INTAKE_AUDIT_USAGE');
 const observed=directories(),ids=directoryFacts(),identity=ids.missing.length?null:sha(JSON.stringify(ids));
 const common={...noActivation,observed,missing:ids.missing,identity,manifest:pin};
 if(action==='status'){
  const blockers=[...(ids.missing.length?['INTAKE_PRINCIPALS_NOT_ESTABLISHED']:[]),
   ...(!observed.prior?['INTAKE_CANDIDATE_ABSENT']:[]),
   ...(!observed.existing||!observed.plist?['INTAKE_SUPERVISOR_NOT_INSTALLED']:[]),
   ...(observed.existing||observed.plist?['PRESERVE_EXISTING_INSTALLATION']:[])];
  return {...common,blockers};
 }
 if(action==='candidate'||action==='first'){
  check(observed.prior,'INTAKE_CANDIDATE_ABSENT');
  const inspected=binaryCheck(candidate,false);
  if(action==='first'){
   check(identity&&!observed.existing&&!observed.plist,'INTAKE_NO_FIRST_INSTALL');
   check(same(ids,directoryFacts())&&same(observed,directories()),'INTAKE_CHANGED');
  }
  return {...common,...inspected,phase:action,needsIndependentDecision:true};
 }
 check(identity&&observed.existing&&observed.plist,'INTAKE_SUPERVISOR_NOT_INSTALLED');
 const release=deployment(ids);
 if(action==='client'){
  enforceIdentity(release,args[0]);
  const p=protectedIntakeEndpoint;
  socketOwner(state(p),ids);
  const observation=intakePeer(p,false);
  check(process.getuid()!==ids.user.id&&same(release,deployment(directoryFacts()))&&
   observation===intakePeer(p,false),'INTAKE_PEER_CHANGED');
  return {...common,socketAccessible:true,submitted:false};
 }
 const records=history(ids),bundle={release,records};
 if(action==='cutover'){
  enforceIdentity(ids,args[0]);
  check(!state(protectedIntakeEndpoint),'INTAKE_SUPERVISOR_ALREADY_PRESENT');
 }else{
  enforceIdentity(bundle,args[0]);
  socketOwner(state(protectedIntakeEndpoint),ids);
 }
 const checked=binaryCheck(service,true);
 check(same(release,deployment(directoryFacts()))&&same(records,history(ids)),'INTAKE_CHANGING');
 return {...common,...checked,phase:action,releaseSHA256:sha(JSON.stringify(release)),
  historySHA256:sha(JSON.stringify(bundle)),journalContentsRead:false};
}
if(import.meta.main)try{
 console.log(JSON.stringify(inspect(process.argv.slice(2))));
}catch(e){
 console.error(JSON.stringify({...noActivation,error:e.code||'INTAKE_CHECK_FAILED',state:'UNKNOWN'}));process.exitCode=2;
}
