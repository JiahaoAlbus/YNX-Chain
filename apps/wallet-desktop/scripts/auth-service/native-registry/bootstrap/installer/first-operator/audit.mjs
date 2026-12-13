// Read public directory metadata only. Never enumerate credentials, create
// an identity, prompt for credentials, or write to a managed directory.
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {preflight,principals,root} from '../preflight.mjs';
import {check} from '../../../../commissioning/stage.mjs';

export const service=join(root,'ServiceCustody');
const read=(command,args)=>{
  const p=spawnSync(command,args,{encoding:'utf8',timeout:12000,maxBuffer:1024*1024,
    env:{PATH:'/usr/bin:/bin:/usr/sbin',HOME:'/var/empty',LC_ALL:'C'}});
  check(!p.error&&p.status===0&&p.stderr===''&&!p.stdout.includes('DS Error:'),'OPERATOR_DIRECTORY_UNAVAILABLE');
  return p.stdout.trimEnd();
};
const ds=(...args)=>read('/usr/bin/dscl',['/Search',...args]);
const search=(domain,key,value)=>ds('-search','/'+domain,key,String(value));
const single=(body,name,property,value)=>
  body.replace(/\s+/g,' ').trim()===name+' '+property+' = ( '+value+' )';
const present=p=>fs.lstatSync(p,{throwIfNoEntry:false})!==undefined;
export function validGuids(table){
  check(table&&Object.keys(table).sort().join('|')==='current|profile|root','OPERATOR_PRINCIPALS');
  const seen=new Set();
  for(const {role} of principals){
    const row=table[role];
    check(row&&Object.keys(row).sort().join('|')==='groupGeneratedUID|userGeneratedUID','OPERATOR_GUID_FIELDS');
    for(const value of Object.values(row)){
      check(typeof value==='string'&&/^[A-F0-9]{8}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{12}$/.test(value)&&
        !/^(00000000-0000-0000-0000-000000000000|FFFFEEEE-DDDD-CCCC-BBBB-AAAA|ABCDEFAB-CDEF-ABCD-EFAB-CDEF)/.test(value)&&
        !seen.has(value),'OPERATOR_GUID_INVALID_OR_SHARED');
      seen.add(value);
    }
  }
}
export function noACL(path){
  const listing=read('/bin/ls',['-ldne',path]);
  check(listing.length>0&&!listing.includes('\n')&&!listing.split(' ')[0].includes('+'),'OPERATOR_ACL_REVIEW_REQUIRED');
}
export function protectedDirectory(path){
  check(fs.realpathSync(path)===path,'OPERATOR_ALIAS');
  const s=fs.lstatSync(path);
  check(s.isDirectory()&&s.uid===0&&!(s.mode&0o7022),'OPERATOR_DIRECTORY_OWNER');
  noACL(path);
  return {path,mode:(s.mode&0o7777).toString(8),device:String(s.dev),inode:String(s.ino)};
}
function searchPolicy(){
  // /Search alone can miss offline network nodes and shadowed names.
  // This tool only reports a local-only directory as complete.
  return ds('-read','/','SearchPath')==='SearchPath: /Local/Default';
}
export function directoryState(p,state,readAttribute=search){
  const {uid,gid,name}=p;
  const tuples=[['Users','RecordName',name],['Groups','RecordName',name],
    ['Users','UniqueID',uid],['Groups','PrimaryGroupID',gid],['Users','PrimaryGroupID',gid]];
  const actual=tuples.map(t=>readAttribute(...t));
  if(state==='UNASSIGNED_LOCAL')
    return actual.every(x=>x==='')&&readAttribute('Groups','GroupMembership',name)===''?'UNASSIGNED':'CONFLICT';
  if(state!=='LOCAL_ATTRIBUTES_MATCH')return 'UNVERIFIED';
  return tuples.every(([,property,value],i)=>single(actual[i],name,property,value))?'PRESENT':'CONFLICT';
}
export function checkCase(names,name,expected){
  const same=names.filter(n=>n.normalize('NFKC').toLowerCase()===name);
  return expected==='UNASSIGNED'?same.length===0:same.length===1&&same[0]===name;
}
function generated(domain,name){
  const result=ds('-read','/'+domain+'/'+name,'GeneratedUID');
  const id=result.match(/^GeneratedUID: ([A-F0-9-]+)$/)?.[1];
  check(id&&single(search(domain,'GeneratedUID',id),name,'GeneratedUID',id)&&
    search(domain==='Users'?'Groups':'Users','GeneratedUID',id)==='','OPERATOR_GUID_COLLISION');
  return id;
}
function confirmPrincipal(p){
  const {name}=p;
  const user=generated('Users',name),group=generated('Groups',name);
  check(!search('Groups','GroupMembership',name)&&!search('Groups','GroupMembers',user)&&
    !search('Groups','NestedGroups',group),'OPERATOR_SUPPLEMENTARY_GROUP');
  for(const key of ['GroupMembership','GroupMembers','NestedGroups']){
    const line=ds('-read','/Groups/'+name,key);
    check(line===''||line===key+':'||line==='No such key: '+key,'OPERATOR_SHARED_GROUP');
  }
  return {userGeneratedUID:user,groupGeneratedUID:group};
}
export function scan(expected){
  const host=preflight();
  const localOnly=searchPolicy();
  check(single(search('Users','UniqueID',0),'root','UniqueID',0)&&
    single(search('Groups','PrimaryGroupID',0),'wheel','PrimaryGroupID',0),'OPERATOR_SEARCH_INCOMPLETE');
  const rows=host.services.map(s=>({...s,searchState:directoryState(s,s.state)}));
  const users=ds('-list','/Users').split('\n'),groups=ds('-list','/Groups').split('\n');
  check(users.includes('root')&&groups.includes('wheel'),'OPERATOR_DIRECTORY_NOT_COMPLETE');
  for(const r of rows)if(!checkCase(users,r.name,r.searchState)||!checkCase(groups,r.name,r.searchState))
    r.searchState='CONFLICT';
  const seen={};
  for(const row of rows)if(row.searchState==='PRESENT')seen[row.role]=confirmPrincipal(row);
  if(Object.keys(seen).length===3)validGuids(seen);
  const topology=[...new Set(['/', '/Library',dirname(root),root,service,
    ...principals.map(r=>join(service,r.role))])].map(path=>present(path)?protectedDirectory(path):{path,missing:true});
  const attempted=principals.map(r=>r.role).filter(role=>present(join(service,role,'FIRST-USE')));
  const operationStatus=Object.fromEntries(principals.map(({role})=>[role,
    attempted.includes(role)?'FIRST_USE_PRESENT_RESULT_UNKNOWN':'NO_LOCAL_MARKER_RESULT_UNKNOWN']));
  const available=rows.every(s=>s.searchState==='UNASSIGNED')&&host.firstReviewPossible&&localOnly;
  if(expected){
    validGuids(expected);
    check(localOnly&&rows.every(s=>s.searchState==='PRESENT')&&
      principals.every(({role})=>['userGeneratedUID','groupGeneratedUID'].every(k=>seen[role][k]===expected[role][k])),
      'OPERATOR_PRINCIPAL_CHANGED_OR_MISSING');
    check(topology.every(row=>!row.missing),'OPERATOR_UNINSTALLED');
  }
  return {localOnly,available,rows,observed:seen,matchedIndependentIdentities:!!expected,
    attempted,operationStatus,topology,runtime:host.selectedNode,serviceState:host.blockers,
    passwordPolicyConfirmed:false,issuerApproved:false,activationAllowed:false};
}
if(import.meta.main)try{
  check(process.argv.length===2&&process.execArgv.includes('--no-addons'),'OPERATOR_USAGE');
  console.log(JSON.stringify(scan()));
}catch(e){console.error(JSON.stringify({code:e.code||'OPERATOR_CHECK_FAILED',activated:false}));process.exitCode=1;}
