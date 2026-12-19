// Local observations only. launchctl print has no stable API, so never parse it as an authority.
// Select only the registered UNIX endpoint. Never enumerate arbitrary system jobs or environments.
import fs from 'node:fs';
import {join} from 'node:path';
import {check,sha} from '../../commissioning/stage.mjs';
import {pin,daemon,service,tool,flat} from '../installer-1219/graph.mjs';
import {identityOf} from '../installer-1219/inspect.mjs';
import {protectedIntakeEndpoint} from '../../../../src/wallet-client-ledger.mjs';

const node=join(service,'node');
const args=[node,'--no-global-search-paths','--no-addons','--disable-sigusr1',
 join(service,'reader/apps/wallet-desktop/scripts/auth-service/client-intake/issuer-1219/host.mjs'),'listen',pin];
const positive=v=>typeof v==='string'&&/^[1-9][0-9]{0,9}$/.test(v)&&Number(v)<=2147483647;
const hash=x=>sha(JSON.stringify(x));
const stat=p=>fs.lstatSync(p,{bigint:true});
function rows(value){
 check(typeof value==='string'&&value.endsWith('\0\n'),'INTAKE_PROCESS_OUTPUT');
 return value.slice(0,-2).split('\0\n').map(row=>{
  const fields=Object.create(null);
  for(const part of row.split('\0')){
   const k=part[0],v=part.slice(1);
   check(!Object.hasOwn(fields,k)&&k&&v&&!/[\n\r]/.test(v),'INTAKE_PROCESS_FIELDS');
   fields[k]=v;
  }
  return fields;
 });
}
export function descriptor(raw,endpoint,uid){
 const list=rows(raw);
 const owners=[];
 let owner;
 for(const row of list){
  if(Object.hasOwn(row,'p')){
   check(positive(row.p)&&row.u===String(uid),'INTAKE_WRONG_RECEIVER');
   owner=Number(row.p);
  }else{
   check(owner&&row.t==='unix'&&/^[0-9]+$/.test(row.f),'INTAKE_SOCKET_RECORD');
   if(row.f==='3'&&row.n===endpoint)owners.push(owner);
  }
 }
 check(owners.length===1,'INTAKE_NO_UNIQUE_SERVER');
 return owners[0];
}
export function mapping(text,pid,path,fileStat){
 const all=rows(text),first=all.shift();
 check(first?.p===String(pid)&&all.every(o=>o.f==='txt'&&!Object.hasOwn(o,'p')),'INTAKE_PROCESS_MAPPING');
 const matches=all.filter(o=>o.n===path);
 check(matches.length===1&&/^0x[0-9a-fA-F]+$/.test(matches[0].D)&&/^\d+$/.test(matches[0].i)&&
   BigInt(matches[0].D)===fileStat.dev&&BigInt(matches[0].i)===fileStat.ino,'INTAKE_PROCESS_NODE');
}
export function command(raw,pid,uid,gid,entry=args){
 const m=/^ *(\d+) +(\d+) +(\d+) +(\d+) +([A-Za-z]{3} [A-Za-z]{3} +\d{1,2} \d\d:\d\d:\d\d \d{4}) +([^\n\r]+)\n$/.exec(raw);
 check(m&&m[1]===String(pid)&&m[2]==='1'&&m[3]===String(uid)&&m[4]===String(gid)&&
  m[6]===entry.join(' '),'INTAKE_JOB_MISMATCH');
 return m[5];
}
const owner=uid=>descriptor(tool('/usr/sbin/lsof',['-nP','-a','-u',String(uid),'-U',
 '-F0fptun',protectedIntakeEndpoint]),protectedIntakeEndpoint,uid);
const start=(pid,uid,gid)=>command(tool('/bin/ps',['-ww','-p',String(pid),'-o',
 'pid=,ppid=,uid=,gid=,lstart=,command=']),pid,uid,gid);
function executable(pid,path,st){
 const txt=tool('/usr/sbin/lsof',['-nP','-a','-p',String(pid),'-d','txt','-F0Dinf']);
 mapping(txt,pid,path,st);
}
export function liveStamp(){
 const plist=JSON.parse(tool('/usr/bin/plutil',['-convert','json','-o','-',daemon]));
 check(plist.Label==='com.ynxweb4.wallet.qa.intake'&&plist.UserName==='_ynxwintake'&&
  plist.GroupName==='_ynxwintake'&&plist.Sockets.Intake.SockPathName===protectedIntakeEndpoint,
  'INTAKE_PROCESS_CONFIGURATION');
 const uid=plist.Sockets.Intake.SockPathOwner;
 const gid=Number(tool('/usr/bin/id',['-g','_ynxwintake']).trim());
 check(Number.isSafeInteger(uid)&&uid>0&&Number.isSafeInteger(gid)&&gid>0,'INTAKE_PROCESS_USER');
 const bound=stat(protectedIntakeEndpoint),program=stat(node);
 check(bound.isSocket()&&bound.uid===BigInt(uid)&&bound.gid===BigInt(plist.Sockets.Intake.SockPathGroup)&&
  bound.nlink===1n&&(bound.mode&0o7777n)===0o660n,'INTAKE_SOCKET');
 flat(service,'node',true);
 const pid=owner(uid),at=start(pid,uid,gid);
 executable(pid,node,program);
 const identity={pid,at,uid,gid,node:identityOf(program),slot:identityOf(bound),manifest:pin};
 check(owner(uid)===pid&&start(pid,uid,gid)===at&&hash(identity.slot)===hash(identityOf(stat(protectedIntakeEndpoint)))&&
   hash(identity.node)===hash(identityOf(stat(node))),'INTAKE_PROCESS_CHANGED');
 return hash(identity);
}
