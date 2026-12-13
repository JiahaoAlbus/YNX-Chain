// Query public host metadata only. Never query the login keychain, pass
// credentials to a directory service or execute the proposed Node binary.
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

export const root='/Library/Application Support/YNX Wallet QA';
export const tag='12d9920c15df';
export const label='com.ynxweb4.wallet.qa.role-custody.candidate-'+tag;
export const candidate=root+'/RoleCandidates/'+tag;
export const roles=Object.freeze(['root','profile','current']);
export const principals=Object.freeze(roles.map((role,i)=>Object.freeze({role,name:'_ynxw'+role,uid:481+i,gid:481+i})));
export function requireState(ok,code){if(!ok)throw Object.assign(Error(code),{code});}
const checked=(bin,args)=>{
  const p=spawnSync(bin,args,{encoding:'utf8',timeout:12000,env:{PATH:'/usr/bin:/bin:/usr/sbin',HOME:'/var/empty',LC_ALL:'C'}});
  requireState(!p.error&&p.status===0,'ROLE_PREFLIGHT_TOOL');
  return p.stdout;
};
const list=(resource,attr)=>checked('/usr/bin/dscl',['.','-list','/'+resource,attr]).trim().split('\n')
  .map(line=>line.match(/^(\S+)\s+(-?[0-9]+)$/)).filter(Boolean).map(([,n,id])=>[n,Number(id)]);
function inspectPrincipals(){
  const user=list('Users','UniqueID'),primary=list('Users','PrimaryGroupID'),group=list('Groups','PrimaryGroupID');
  requireState([user,primary,group].every(t=>t.length>0&&t.some(row=>row[1]===0)),'ROLE_PREFLIGHT_DIRECTORY');
  function count(t,name,id){
    return t.filter(([n,u])=>name===n||u===id);
  }
  return principals.map(p=>{
    const {name,uid,gid}=p;
    const u=count(user,name,uid),g=count(group,name,gid),members=count(primary,name,gid);
    const query=(k,attr,value)=>checked('/usr/bin/dscacheutil',['-q',k,'-a',attr,String(value)]).trim();
    if(!u.length&&!g.length&&!members.length){
      const clear=!query('user','uid',uid)&&!query('group','gid',gid)&&
        !query('user','name',name)&&!query('group','name',name);
      return {...p,state:clear?'UNASSIGNED_LOCAL':'DIRECTORY_CONFLICT'};
    }
    const one=(t,expected)=>t.length===1&&t[0][0]===name&&t[0][1]===expected;
    if(!one(u,uid)||!one(g,gid)||!one(members,gid))return {...p,state:'ID_OR_MEMBERSHIP_CONFLICT'};
    const profile=checked('/usr/bin/dscl',['.','-read','/Users/'+name,'UserShell','NFSHomeDirectory','IsHidden']);
    const groups=checked('/usr/bin/id',['-G',name]).trim().split(/\s+/);
    const peer=query('group','gid',gid);
    const userInfo=query('user','uid',uid);
    const unique=peer.split('\n').filter(k=>k.startsWith('name: ')).join('')==='name: '+name&&
      userInfo.split('\n').filter(k=>k.startsWith('name: ')).join('')==='name: '+name;
    const ok=unique&&/^UserShell: \/usr\/bin\/false$/m.test(profile)&&/^NFSHomeDirectory: \/var\/empty$/m.test(profile)&&
      /^IsHidden: 1$/m.test(profile)&&groups.length===1&&groups[0]===String(gid)&&
      !/^users: .+$/m.test(peer);
    return {...p,state:ok?'LOCAL_ATTRIBUTES_MATCH':'SERVICE_ISOLATION_UNVERIFIED'};
  });
}
function exists(path){
  try{fs.lstatSync(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
}
export function inspectRuntime(path){
  // This screen only recognizes an independently supplied standalone host.
  // A matching ABI still needs original binary review and dependency custody.
  const abs=fs.realpathSync(path),stat=fs.lstatSync(abs);
  requireState(stat.isFile(),'ROLE_NODE_TYPE');
  let protectedPath=stat.uid===0&&!(stat.mode&0o022)&&stat.nlink===1&&path===abs;
  for(let p=dirname(abs);;p=dirname(p)){
    const s=fs.lstatSync(p);
    if(s.uid!==0||!s.isDirectory()||(s.mode&0o022))protectedPath=false;
    if(p==='/')break;
  }
  const dependencies=checked('/usr/bin/otool',['-arch','arm64','-L',abs]).trim().split('\n').slice(1)
    .map(line=>line.trim().split(' (compatibility')[0]);
  const external=dependencies.filter(d=>!/^\/(usr\/lib|System\/Library)\//.test(d)||d.includes('..'));
  const current=abs===process.execPath;
  return {sha256:createHash('sha256').update(fs.readFileSync(abs)).digest('hex'),protectedPath,
    nonSystemDependencies:external.length,node:current?process.versions.node:null,openssl:current?process.versions.openssl:null,
    runtimeMatches:current&&process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4',
    verifiedDeployment:false};
}
export function preflight(){
  requireState(process.getuid()>0&&process.platform==='darwin'&&process.arch==='arm64','ROLE_UNPRIVILEGED_MAC_REQUIRED');
  const services=inspectPrincipals();
  const runtime=inspectRuntime(process.execPath);
  const previous=exists(candidate),active=exists(join(root,'ServiceCustody'));
  const present=services.every(p=>p.state==='LOCAL_ATTRIBUTES_MATCH');
  const absent=services.every(p=>p.state==='UNASSIGNED_LOCAL');
  return {version:1,label,services,selectedNode:runtime,previousCandidate:previous,serviceDirectoryExists:active,
    firstReviewPossible:absent&&!previous&&!active,
    blockers:[...(!present?['DEDICATED_ACCOUNTS_NOT_VERIFIED']:[]),
      ...(!runtime.runtimeMatches||!runtime.protectedPath||runtime.nonSystemDependencies?['RUNTIME_NOT_ISOLATED']:[]),
      ...(previous||active?['REVIEW_EXISTING_INSTALLATION']:[]),
      'INDEPENDENT_OPERATOR_APPROVAL_REQUIRED','FINAL_RELEASE_REGISTRATION_REQUIRED'],
    installApproved:false,activated:false};
}
if(import.meta.main)try{
  requireState(process.argv.length===2,'ROLE_PREFLIGHT_USAGE');
  console.log(JSON.stringify(preflight()));
}catch(e){console.error(JSON.stringify({code:e.code||'ROLE_PREFLIGHT_FAILED',activated:false}));process.exitCode=1;}
