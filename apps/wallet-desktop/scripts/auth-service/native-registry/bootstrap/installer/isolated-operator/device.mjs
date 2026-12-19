// First-use public operator for Device profile/current only. The Final root is
// a historical dependency and can never be created, prepared or selected here.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {audit,extra,deny,checkIdentities} from './directory.mjs';
import {canonical,check,exact,valid,parse,network,device,roleFor,sha} from './original.mjs';
import {validateRequest} from '../first-review.mjs';
import {noACL} from '../first-operator/audit.mjs';
import {bytes,stamp,node} from '../../service-runtime/pins.mjs';
import {brokers,launch} from '../../service-runtime/split.mjs';

const source='a5336c17f51039311c4601c28afd95c1f6e1b371bdb000acdefa525d252ea2e0';
const manifest='ed7c601f3b5674219f1ef1b466e5d01523764baa2ab3a75a31a7b1768b4b0844';
const host='b871d5fdaee141410b203f79f48a0eb7139cebd4940d318fbe5356c979f175e2';
const brokerPins={profile:'9746898fbcbf72fbd131029ca3c826593da4daed3bd46fa0389dfdb2520cad27',
  current:'55938410eec7847edd4b8a25239bb73e6ec8472accd64cdaa034fb362e827026'};
const roles=extra.map(p=>p.role);
const positive=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x)&&BigInt(x)<=18446744073709551615n;
const held=p=>fs.lstatSync(p,{bigint:true});
const exists=p=>fs.lstatSync(p,{throwIfNoEntry:false})!==undefined;
export async function sourcePlan(src){
  const report=JSON.parse(bytes(join(src,'UNREGISTERED.json'),source));
  const folder=join(src,'device'),release=join(folder,'release');
  const c=await brokers();
  for(const role of roles)check(bytes(join(folder,role+'.c'),brokerPins[role]).equals(Buffer.from(c[role])),
    'DEVICE_BROKER_ORIGINAL');
  check(bytes(join(folder,'host.mjs'),host).equals(Buffer.from(launch('device'))),'DEVICE_HOST_ORIGINAL');
  const tree=stamp(release);
  check(report.issued===false&&report.admitted===false&&report.activated===false&&
    report.device.purpose===device&&report.device.release.sha256===manifest&&tree.files===10435&&
    tree.sha256===manifest&&report.device.launchSHA256===host,'DEVICE_RELEASE_SOURCE');
  return {...deny,source,release:manifest,node,host,brokerSourceSHA256:brokerPins,
    exporterSHA256:sha(bytes(join(import.meta.dirname,'original.mjs'))),layout:extra};
}
export function validateDevice(request,at){
  exact(request,['version','purpose','networkId','sourceSHA256','finalOriginal','roles','notBeforeMs','expiresAtMs']);
  const {finalOriginal:old,notBeforeMs:start,expiresAtMs:end}=request;
  check(request.version===1&&request.purpose===device&&request.networkId===network&&
    request.sourceSHA256===source,'DEVICE_REQUEST_SCOPE');
  check(Number.isSafeInteger(at)&&Number.isSafeInteger(start)&&start>0&&Number.isSafeInteger(end)&&
    start<=at&&at<end&&end-start<=86400000,'DEVICE_FIRST_WINDOW');
  // Historical schema/owner comparison only. Never renew an expired Final permit.
  check(Number.isSafeInteger(old?.notBeforeMs)&&old.notBeforeMs>0&&old.notBeforeMs<=start,'DEVICE_PRIOR_REQUEST');
  const history=validateRequest(old,old.notBeforeMs);
  exact(request.roles,roles);
  const owners=new Set([old.subject.owner,...history.map(h=>h.binding.owner)]);
  const ops=new Set(history.map(h=>h.binding.operation));
  return extra.map(p=>{
    const input=request.roles[p.role];
    exact(input,['owner','operation','keyVersion']);
    check(typeof input.owner==='string'&&input.owner.startsWith('0x')&&valid(input.owner.slice(2),40)&&
      valid(input.operation)&&positive(input.keyVersion),'DEVICE_FIRST_FIELDS');
    check(!owners.has(input.owner)&&!ops.has(input.operation),'DEVICE_FIRST_OVERLAP');
    owners.add(input.owner);ops.add(input.operation);
    return {...p,binding:{schema:'ynx-wallet-role/v1',networkId:network,purpose:device,role:p.role,...input}};
  });
}
export function draftDATA(request,item,identity){
  const {role,uid,path:base}=item;
  const original=roleFor(uid);
  check(original.role===role&&original.purpose===device&&base===original.base,'DEVICE_FIRST_ROLE');
  exact(identity,['device','inode','ctimeNs']);
  const {device:dev,inode,ctimeNs}=identity;
  check([dev,inode,ctimeNs].every(positive)&&[dev,inode].every(x=>Number.isSafeInteger(Number(x))),
    'DEVICE_FIRST_DIRECTORY');
  const directory={path:join(base,'sealed'),uid,gid:uid,device:dev,inode,mode:0o700};
  return {version:1,action:'seal-first-pair',approved:false,plan:{...item.binding,directory},
    notBeforeMs:request.notBeforeMs,expiresAtMs:request.expiresAtMs,proposalSHA256:null,emptyDirectoryCTimeNs:ctimeNs};
}
function measure(item){
  const path=join(item.path,'sealed');
  check(!exists(join(item.path,'FIRST-USE')),'DEVICE_FIRST_UNKNOWN');
  const d=held(path);
  check(fs.realpathSync.native(path)===path&&d.isDirectory()&&d.uid===BigInt(item.uid)&&
    d.gid===BigInt(item.uid)&&(d.mode&0o7777n)===0o700n,'DEVICE_FIRST_DIRECTORY');
  noACL(path);
  return {device:String(d.dev),inode:String(d.ino),ctimeNs:String(d.ctimeNs)};
}
function file(p,mode){
  const s=held(p);
  check(s.isFile()&&s.uid===0n&&s.gid===0n&&s.nlink===1n&&(s.mode&0o7777n)===BigInt(mode)&&
    fs.realpathSync.native(p)===p&&s.ino<=9007199254740991n,'DEVICE_FIRST_FILE');
  noACL(p);
}
function installedTree(dir){
  // Never evaluate an installed SDK in the reviewer. Check the whole tree.
  const observed=[],paths=[];
  function walk(rel){
    const path=join(dir,rel),s=held(path);
    check(!/[\r\n]/.test(path),'DEVICE_TREE_PATH');
    paths.push(path);
    if(s.isDirectory()){
      check(s.uid===0n&&s.gid===0n&&[0o755n,0o555n].includes(s.mode&0o7777n),'DEVICE_TREE_DIRECTORY');
      for(const name of fs.readdirSync(path).sort())walk(join(rel,name));
    }else{
      check(s.isFile()&&s.nlink===1n&&s.uid===0n&&s.gid===0n&&[0o444n,0o555n].includes(s.mode&0o7777n),
        'DEVICE_TREE_FILE');
      const data=bytes(path);
      observed.push([rel,data.length,sha(data)]);
    }
  }
  walk('');
  for(let i=0;i<paths.length;i+=96){
    const batch=paths.slice(i,i+96);
    const proc=spawnSync('/bin/ls',['-ldne',...batch],{encoding:'utf8',timeout:10000,
      env:{LC_ALL:'C',PATH:'/usr/bin:/bin',HOME:'/var/empty'}});
    const rows=proc.stdout?.trimEnd().split('\n')??[];
    check(!proc.error&&proc.status===0&&!proc.stderr&&rows.length===batch.length&&
      rows.every(line=>/^[d-]/.test(line)&&!line.split(' ')[0].includes('+')),'DEVICE_RELEASE_ACL');
  }
  check(observed.length===10435&&sha(JSON.stringify(observed))===manifest,'DEVICE_INSTALL_RELEASE');
}
export function matchDecision(draft,actual){
  exact(actual,Object.keys(draft));
  check(actual.approved===true&&canonical({...actual,approved:false})===canonical(draft),'DEVICE_FIRST_APPROVAL');
}
// Hold the public decision with the same reference tuple as protected-inputs.
// Do not execute code from a staging directory in the operator process.
function decision(path,approved,retained){
  file(path,0o444);
  const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  const close=()=>fs.closeSync(fd);
  try{
    const s=fs.fstatSync(fd,{bigint:true});
    check(s.size>0n&&s.size<=16384n&&s.uid===0n&&s.gid===0n&&s.nlink===1n&&
      s.isFile()&&(s.mode&0o7777n)===0o444n&&s.ino<=9007199254740991n,'DEVICE_FIRST_APPROVAL_PIN');
    const current=()=>{
      for(const x of [held(path),fs.fstatSync(fd,{bigint:true})])check(
        ['dev','ino','ctimeNs','mtimeNs','size','uid','gid','mode','nlink'].every(k=>x[k]===s[k])&&
        fs.realpathSync.native(path)===path,'DEVICE_FIRST_CHANGED');
    };
    current();
    const raw=Buffer.alloc(Number(s.size)+1);
    check(fs.readSync(fd,raw,0,raw.length,0)===Number(s.size),'DEVICE_FIRST_APPROVAL_READ');
    const value=parse(raw.subarray(0,-1),approved);
    current();
    const ref={path,uid:0,gid:0,mode:0o444,device:String(s.dev),inode:String(s.ino),bytes:Number(s.size),sha256:approved};
    retained.push({current,close});
    return {ref,value};
  }catch(error){try{close();}catch{}throw error;}
}
function inspectInstall(item,draft,record,retained){
  const {role,path:base,uid}=item;
  const approved=record.firstApprovals[role];
  for(const [name,mode] of [['mac-keychain',0o500],['launch.sha256',0o400],['host.mjs',0o444],
    ['original.mjs',0o444],['node',0o555],['first-approval.json',0o444]])file(join(base,name),mode);
  bytes(join(base,'host.mjs'),host);bytes(join(base,'node'),node);
  bytes(join(base,'original.mjs'),record.exporterSHA256);
  installedTree(join(base,'release'));
  const {ref,value}=decision(join(base,'first-approval.json'),approved,retained);
  matchDecision(draft,value);
  const reviewed=canonical({version:1,action:'seal-first-pair',approval:ref,role,
    serviceUid:uid,serviceGid:uid,releaseDigest:manifest});
  const path=join(base,'selection.json'),present=exists(path);
  if(present){file(path,0o444);check(bytes(path).equals(Buffer.from(reviewed)),'DEVICE_FIRST_SELECTION');}
  const launchLines=[record.brokerSHA256[role],node,host].join('\n')+'\n';
  return {selectionExists:present,selectionSHA256:sha(reviewed),reviewBytes:reviewed,
    expectedLaunchDigest:sha(launchLines),rootOnlyBytesVerified:false,releaseACLVerified:true};
}
export function validateRecord(r,pin,plan,compare){
  exact(r,['version','requestSHA256','principals',...(compare?['firstApprovals','brokerSHA256','exporterSHA256']:[])]);
  check(r.version===1&&r.requestSHA256===pin,'DEVICE_FIRST_REFERENCE');
  checkIdentities(r.principals);
  if(compare){
    exact(r.firstApprovals,roles);exact(r.brokerSHA256,roles);
    const refs=[...Object.values(r.firstApprovals),...Object.values(r.brokerSHA256)];
    check(refs.every(x=>valid(x))&&new Set(refs).size===4&&r.exporterSHA256===plan.exporterSHA256,
      'DEVICE_FIRST_DISTINCT_APPROVALS');
  }
}
function input(p,pin){
  const s=held(p);
  check(s.isFile()&&s.size<=32768n&&!(s.mode&0o022n)&&resolve(p)===p,'DEVICE_FIRST_PUBLIC');
  return parse(bytes(p),pin);
}
async function run([mode,src,path,pin,reviewPath,reviewPin]){
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&process.getuid()===process.geteuid()&&
    process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&
    process.execArgv.join('|')==='--no-addons|--no-global-search-paths|--disable-sigusr1'&&
    ((mode==='plan'&&process.argv.length===4)||(mode==='layout'&&process.argv.length===6)||
      (['draft','compare'].includes(mode)&&process.argv.length===8)),'DEVICE_FIRST_ARGS');
  bytes(process.execPath,node);
  const plan=await sourcePlan(src);
  if(mode==='plan')return plan;
  const request=input(path,pin),initial=Date.now();
  const layout=validateDevice(request,initial);
  if(mode==='layout')return {...deny,layout};
  const compare=mode==='compare',record=input(reviewPath,reviewPin);
  validateRecord(record,pin,plan,compare);
  const a=audit(record.principals);
  const snapshots=()=>layout.map(p=>measure(p));
  const before=snapshots();
  check(new Set(before.map(s=>s.device+'/'+s.inode)).size===2,'DEVICE_SHARED_DIRECTORY');
  const retained=[],review={};
  let fault;
  try{
    for(const [i,item] of layout.entries()){
      const draft=draftDATA(request,item,before[i]);
      review[item.role]=compare?inspectInstall(item,draft,record,retained):{unsigned:canonical(draft)};
    }
    const b=audit(record.principals);
    check(canonical(a.observed)===canonical(b.observed)&&canonical(a.topology)===canonical(b.topology)&&
      canonical(before)===canonical(snapshots())&&canonical(input(path,pin))===canonical(request)&&
      canonical(input(reviewPath,reviewPin))===canonical(record),'DEVICE_FIRST_CHANGED');
    for(const h of retained)h.current();
    const t=Date.now();check(t>=initial,'DEVICE_FIRST_TIME');validateDevice(request,t);
    return {...deny,stage:mode,requestSHA256:pin,review};
  }catch(e){fault=e;throw e;}finally{
    let cleanup;for(const h of retained.reverse())try{h.close();}catch(e){cleanup??=e;}
    if(!fault&&cleanup)throw cleanup;
  }
}
if(import.meta.main)try{console.log(JSON.stringify(await run(process.argv.slice(2))));}
catch(e){console.error(JSON.stringify({...deny,code:e.code||'DEVICE_REVIEW_FAILED',result:'UNKNOWN'}));process.exitCode=1;}
