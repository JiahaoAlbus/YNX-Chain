// Non-privileged public installation metadata. Local-only verification.
// The two labels are candidates, not reservations. No credentials queried.
import {spawnSync} from 'node:child_process';
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {check} from '../../../../commissioning/stage.mjs';
import {root,principals} from '../preflight.mjs';
import {scan,validGuids,directoryState,checkCase,protectedDirectory} from '../first-operator/audit.mjs';
export const deny=Object.freeze({operatorApproved:false,issued:false,installedByTool:false,
  independentlyControlled:false,permissionToLaunch:false,signingVerified:false,retryAllowed:false});
export const base=join(root,'DeviceCustody');
export const extra=Object.freeze(['profile','current'].map((role,i)=>Object.freeze({
  role,name:'_ynxwd'+role,uid:484+i,gid:484+i,path:join(base,role)
})));
const list=(bin,...args)=>{
  const result=spawnSync(bin,args,{encoding:'utf8',maxBuffer:1024*1024,timeout:12000,
    env:{PATH:'/usr/bin:/bin:/usr/sbin',LC_ALL:'C',HOME:'/var/empty'}});
  check(result.status===0&&!result.error&&!result.stderr&&!result.stdout.includes('DS Error:'),'DEVICE_DIRECTORY_READ');
  return result.stdout.trimEnd();
};
const read=(...args)=>list('/usr/bin/dscl','/Search',...args);
const search=(group,key,value)=>read('-search','/'+group,key,String(value));
const single=(s,name,key,value)=>s.replace(/\s+/g,' ').trim()===name+' '+key+' = ( '+value+' )';
const present=path=>lstatSync(path,{throwIfNoEntry:false})!==undefined;
const cache=(kind,attr,value)=>list('/usr/bin/dscacheutil','-q',kind,'-a',attr,String(value));
function uuid(kind,name){
  const id=read('-read','/'+kind+'/'+name,'GeneratedUID').match(/^GeneratedUID: ([A-Z0-9-]+)$/)?.[1];
  check(id&&single(search(kind,'GeneratedUID',id),name,'GeneratedUID',id)&&
    !search(kind==='Users'?'Groups':'Users','GeneratedUID',id),'DEVICE_DIRECTORY_DUPLICATE_ID');
  return id;
}
function metadata(p){
  const n=p.name;
  const userGeneratedUID=uuid('Users',n),groupGeneratedUID=uuid('Groups',n);
  check(!search('Groups','GroupMembership',n)&&!search('Groups','GroupMembers',userGeneratedUID)&&
    !search('Groups','NestedGroups',groupGeneratedUID),'DEVICE_DIRECTORY_MEMBER');
  for(const k of ['GroupMembership','GroupMembers','NestedGroups']){
    const actual=read('-read','/Groups/'+n,k);
    check(['',k+':','No such key: '+k].includes(actual),'DEVICE_DIRECTORY_SHARED');
  }
  const data=read('-read','/Users/'+n,'UserShell','NFSHomeDirectory','IsHidden');
  check(/^UserShell: \/usr\/bin\/false$/m.test(data)&&/^NFSHomeDirectory: \/var\/empty$/m.test(data)&&
    /^IsHidden: 1$/m.test(data)&&list('/usr/bin/id','-G',n)===String(p.gid),'DEVICE_DIRECTORY_USER');
  return {userGeneratedUID,groupGeneratedUID};
}
function observe(p,users,groups){
  const cached=[cache('user','uid',p.uid),cache('user','name',p.name),cache('group','gid',p.gid),cache('group','name',p.name)];
  let state=directoryState(p,cached.every(x=>!x)?'UNASSIGNED_LOCAL':'LOCAL_ATTRIBUTES_MATCH');
  if(!checkCase(users,p.name,state)||!checkCase(groups,p.name,state))state='CONFLICT';
  if(state==='PRESENT'&&cached.some((s,i)=>s.split('\n').filter(line=>line.startsWith('name: ')).join('')!=='name: '+p.name||
      !s.includes('\ngid: '+p.gid+'\n')&&!s.endsWith('\ngid: '+p.gid)||
      (i<2?!s.includes('\nuid: '+p.uid+'\n'):/^users: .+$/m.test(s))))state='CONFLICT';
  return {...p,state,observed:state==='PRESENT'?metadata(p):null,
    attempt:present(join(p.path,'FIRST-USE'))?'FIRST_USE_PRESENT_RESULT_UNKNOWN':'NO_LOCAL_MARKER_RESULT_UNKNOWN'};
}
export function checkIdentities(expected){
  check(expected&&Object.keys(expected).sort().join('|')==='device|final'&&expected.device&&
    Object.keys(expected.device).sort().join('|')==='current|profile','DEVICE_IDENTITY_TABLE');
  validGuids(expected.final);
  validGuids({root:expected.final.root,...expected.device});
  const values=[...Object.values(expected.final),...Object.values(expected.device)].flatMap(o=>Object.values(o));
  check(new Set(values).size===10,'DEVICE_OVERLAPPING_GENERATED_ID');
}
export function audit(expected){
  if(expected)checkIdentities(expected);
  const f=scan(expected?.final);
  const users=read('-list','/Users').split('\n'),groups=read('-list','/Groups').split('\n');
  const rows=extra.map(p=>observe(p,users,groups));
  const observed={final:f.observed,device:Object.fromEntries(rows.filter(p=>p.observed).map(p=>[p.role,p.observed]))};
  const topology=[base,...extra.map(p=>p.path)].map(p=>present(p)?protectedDirectory(p):{path:p,missing:true});
  const complete=f.localOnly&&rows.every(p=>p.state==='PRESENT')&&principals.every(p=>f.observed[p.role]);
  if(complete)checkIdentities(observed);
  if(expected)check(complete&&topology.every(p=>!p.missing)&&extra.every(p=>
    ['userGeneratedUID','groupGeneratedUID'].every(k=>observed.device[p.role][k]===expected.device[p.role][k])),
    'DEVICE_INSTANCE_NOT_INSTALLED');
  return {...deny,localOnly:f.localOnly,metadataComplete:complete,selectedRuntime:f.runtime,
    final:f.rows.map(p=>({name:p.name,uid:p.uid,gid:p.gid,state:p.searchState,attempt:f.operationStatus[p.role]})),
    device:rows,observed,topology,passwordPolicyConfirmed:false};
}
if(import.meta.main)try{
  check(process.argv.length===2&&process.execArgv.includes('--no-addons'),'DEVICE_AUDIT_ARGS');
  console.log(JSON.stringify(audit()));
}catch(e){console.error(JSON.stringify({...deny,code:e.code||'DEVICE_AUDIT_FAILED'}));process.exitCode=1;}
