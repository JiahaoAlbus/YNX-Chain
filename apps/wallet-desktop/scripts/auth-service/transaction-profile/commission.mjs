// The dedicated service may initialize its data file after the installer
// has deposited a separate, immutable first-use decision. There is no
// invocation from entry.mjs or the Wallet. All CLI output is review DATA.
import {execFileSync,spawnSync} from 'node:child_process';
import {readFileSync,realpathSync,lstatSync,readdirSync,statfsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {canonicalJSON} from '../../../src/wallet-canonical.mjs';
import {check,sha} from './ledger.mjs';
import {A,N,registration,hex,MAX} from './wire.mjs';
import {root,inspectSelectionInputs,approvalRecord,protectedOriginal,inspectSelection,exact,version} from './selection.mjs';
import {measureDirectory,prepareJournalDATA,launchIdentityDATA} from './first-use.mjs';
import {installedImage} from './live.mjs';

export const purpose='YNX-WALLET-ISOLATED-PROFILE-FIRST-JOURNAL/v1';
const cliName=join(root,'runtime/apps/wallet-desktop/scripts/auth-service/transaction-profile/commission.mjs');
const notGranted={activated:false,signed:false,authorized:false,registered:false,transferPermitted:false};
const privateEntry=path=>{
 const info=lstatSync(path,{bigint:true});
 check(realpathSync.native(path)===path&&info.birthtimeNs>0n,'PQ_COMMISSION_PATH');
 // Darwin ACLs are not represented by POSIX permissions. A trailing @ can
 // mask a +, so reject an ACL listing even if there are extended attributes.
 const row=execFileSync('/bin/ls',['-ldne',path],{env:{LC_ALL:'C'},encoding:'utf8',timeout:2500});
 check(row.endsWith('\n')&&!row.slice(0,-1).includes('\n')&&!row.split(/\s/)[0].endsWith('+'),'PQ_COMMISSION_ACL');
 return info;
};
function protectedDir(path){
 for(let p=path;;p=dirname(p)){
   const st=privateEntry(p);
   check(st.isDirectory()&&st.uid===0n&&!(st.mode&0o022n),'PQ_COMMISSION_OWNER');
   if(p==='/')break;
 }
}
function fixed(file,max){
 privateEntry(file);
 return protectedOriginal(file,max);
}
const match=(a,b)=>a.device===b.device&&a.inode===b.inode&&a.birthtimeNs===b.birthtimeNs;
export function localSystemStoreDATA(path){
 // Darwin filesystem type numbers depend on boot-time registration. Use
 // the actual writable Data volume, not an assumed numeric APFS constant.
 const anchor='/System/Volumes/Data';
 const lines=execFileSync('/sbin/mount',['-t','apfs'],{encoding:'utf8',env:{LC_ALL:'C'},timeout:2500}).split('\n');
 const found=lines.filter(line=>/^\/dev\/disk[0-9s]+ on \/System\/Volumes\/Data \(apfs, [^()]*\)$/.test(line));
 const flags=found[0]?.split('(').at(-1).slice(0,-1).split(', ')||[];
 return found.length===1&&flags.includes('local')&&!flags.includes('read-only')&&
    lstatSync(path,{bigint:true}).dev===lstatSync(anchor,{bigint:true}).dev&&
    statfsSync(path,{bigint:true}).type===statfsSync(anchor,{bigint:true}).type;
}
function locations(uid){
 check(/^[1-9][0-9]{0,9}$/.test(uid)&&Number(uid)<=2147483647&&String(process.getuid())!==uid,
   'PQ_COMMISSION_WALLET_UID');
 const pub=join(root,uid),service=join(root,'service'),store=join(service,uid);
 protectedDir(pub);
 const st=privateEntry(service),sub=privateEntry(store);
 check(st.isDirectory()&&st.uid===BigInt(process.getuid())&&st.gid===BigInt(process.getgid())&&
   (st.mode&0o7777n)===0o710n&&st.dev===sub.dev&&localSystemStoreDATA(store),
   'PQ_COMMISSION_SERVICE');
 check(!readdirSync(service).includes('profile.sock'),'PQ_COMMISSION_NOT_OFFLINE');
 return {pub,store,uid,serviceUid:String(st.uid),traversalGid:String(st.gid),directory:measureDirectory(store)};
}
function data(bytes){
 const o=JSON.parse(bytes.toString('utf8'));
 check(bytes.equals(Buffer.from(canonicalJSON(o))),'PQ_COMMISSION_NON_CANONICAL');
 return o;
}
function rowFor(x,r,database){
 const row={version,realmId:x.realmId,uid:r.uid,serviceUid:r.serviceUid,consentPoint:x.consentPoint,
   initialRegistration:r.registrationDigest,registrationDigest:r.registrationDigest,priorRegistrations:[],
   database,binding:x.binding,source:x.source,device:x.device};
 const bytes=Buffer.from(canonicalJSON(row));
 inspectSelection(bytes,r);
 return bytes;
}
// Check the distinct operator decision, original app and role identifiers.
// This is not a signature verification and grants no wallet permissions.
export function validateFirstDecisionDATA(bytes,expected,admission,pointRecord,context,at){
 check(Buffer.isBuffer(bytes)&&hex(expected)&&sha(bytes)===expected,'PQ_COMMISSION_DECISION');
 const r=registration(admission),d=data(bytes);
 exact(d,['purpose','action','networkId','client','registrationDigest','runtimeDigest','roleDigest','operationId',
   'directory','traversalGid','notBeforeMs','expiresAtMs','realmId','binding','consentPoint','device','source']);
 exact(d.directory,['device','inode','birthtimeNs','changeNs','serviceUid']);
 check(d.purpose===purpose&&d.action==='create-service-journal-once'&&d.networkId===N&&d.client===A&&
   d.registrationDigest===r.registrationDigest&&d.runtimeDigest===context.runtimeDigest&&hex(d.runtimeDigest)&&
   d.roleDigest===context.roleDigest&&hex(d.roleDigest)&&hex(d.operationId)&&hex(d.realmId)&&
   d.operationId!==d.realmId&&r.serviceUid===context.serviceUid&&r.uid===context.uid&&
   d.traversalGid===context.traversalGid&&d.directory.serviceUid===r.serviceUid&&
   match(d.directory,context.directory)&&/^[1-9][0-9]{0,19}$/.test(d.directory.changeNs)&&
   Number.isSafeInteger(d.notBeforeMs)&&d.notBeforeMs>0&&Number.isSafeInteger(d.expiresAtMs)&&
   d.expiresAtMs>d.notBeforeMs&&d.expiresAtMs-d.notBeforeMs<=86400000&&
   Number.isSafeInteger(at)&&at>=d.notBeforeMs,'PQ_COMMISSION_SCOPE');
 check(approvalRecord(r,d.consentPoint).equals(pointRecord),'PQ_COMMISSION_DIFFERENT_KEY');
 // The final database identity does not exist until the service returns.
 // Validate the other exact fields before creating any journal.
 const x={version,realmId:d.realmId,uid:r.uid,serviceUid:r.serviceUid,consentPoint:d.consentPoint,
   initialRegistration:r.registrationDigest,registrationDigest:r.registrationDigest,priorRegistrations:[],
   binding:d.binding,source:d.source,device:d.device};
 inspectSelectionInputs(x,r);
 return {r,d,x,expired:at>=d.expiresAtMs};
}
function measure(pub){
 const raw=fixed(join(pub,'admission.json'),4096),r=registration(raw);
 const dir=join(pub,'original'),st=privateEntry(dir);
 check(st.uid===BigInt(r.uid)&&st.isDirectory()&&(st.mode&0o7777n)===0o700n&&
   String(st.dev)===r.device&&String(st.ino)===r.inode&&localSystemStoreDATA(dir),'PQ_COMMISSION_CLIENT_DIRECTORY');
 const binary=join(root,'profiled'),info=privateEntry(binary);
 check(info.isFile()&&info.uid===0n&&info.gid===0n&&info.nlink===1n&&(info.mode&0o7777n)===0o555n&&
   info.size>0n&&info.size<67108864n,'PQ_COMMISSION_DAEMON');
 const opt={env:{LC_ALL:'C'},encoding:'utf8',timeout:4000,stdio:['ignore','pipe','pipe']};
 execFileSync('/usr/bin/codesign',['--verify','--strict',binary],opt);
 const cd=spawnSync('/usr/bin/codesign',['-d','--verbose=3','--arch','arm64',binary],opt);
 check(cd.status===0&&cd.stderr.split('\n').includes('CDHash='+r.daemonCD)&&
   cd.stderr.split('\n').includes('Identifier=com.ynxweb4.wallet.isolated.profile-v2')&&
   !cd.stderr.includes('Signature=adhoc'),'PQ_COMMISSION_DAEMON');
 return {raw,roleDigest:sha(readFileSync(binary)),runtimeDigest:sha(fixed(join(root,'runtime.tsv'),1048576))};
}
function action(mode,uid,pin){
 const context=locations(uid);
 const {pub,store,directory}=context;
 if(mode==='measure'){
   check(pin===undefined,'PQ_COMMISSION_ARGUMENT');
   return {state:'directory-measured',directory,uid,traversalGid:context.traversalGid,empty:readdirSync(store).length===0,...notGranted};
 }
 const reference=measure(pub),source=join(pub,'journal-first.json'),point=join(pub,'approval.json');
 const original=fixed(source,MAX),approval=fixed(point,1024);
 const initial=Date.now();
 const {r,d,x,expired}=validateFirstDecisionDATA(original,pin,reference.raw,approval,{...context,...reference},initial);
 const live=()=>{
   const current=locations(uid),again=measure(current.pub);
   check(match(directory,current.directory)&&reference.raw.equals(again.raw)&&again.roleDigest===reference.roleDigest&&
     again.runtimeDigest===reference.runtimeDigest&&original.equals(fixed(source,MAX))&&approval.equals(fixed(point,1024)),
     'PQ_COMMISSION_CHANGED');
 };
 const base={operationId:d.operationId,decisionSHA256:pin,registrationDigest:r.registrationDigest,expired,...notGranted};
 const fresh=mode==='initialize'||mode==='inspect';
 if(fresh)check(!expired,'PQ_COMMISSION_EXPIRED');
 if(mode==='verify-existing'){
   const held=inspectSelection(fixed(join(pub,'selection.json'),MAX),r);
   check(held.realmId===x.realmId&&held.initialRegistration===x.initialRegistration,'PQ_COMMISSION_HISTORY');
   x.database=held.database;
 }
 if(!fresh)privateEntry(join(store,'original.sqlite'));
 const inventory=fresh?installedImage(x.binding):null;
 try{
   live();
   if(fresh)check(Date.now()>=initial&&Date.now()<d.expiresAtMs,'PQ_COMMISSION_EXPIRED');
   const result=prepareJournalDATA(mode,store,x,d.directory);
   inventory?.rehash();
   live();
   if(mode==='inspect')return {...base,state:result.state};
   privateEntry(join(store,'original.sqlite'));
   const selected=rowFor(x,r,result.database);
   if(mode==='verify-existing')check(selected.equals(fixed(join(pub,'selection.json'),MAX)),'PQ_COMMISSION_HISTORY');
   const args=[uid,r.serviceUid,d.traversalGid,reference.roleDigest,reference.runtimeDigest,r.registrationDigest,
     sha(selected),...launchIdentityDATA(directory),...launchIdentityDATA(result.database)];
   check(args.length===15&&args.every(s=>typeof s==='string'),'PQ_COMMISSION_LAUNCH');
   return {...base,...result,selectionOriginal:selected.toString('utf8'),selectionSHA256:sha(selected),launchArguments:args,
      needsIndependentComparison:true,authorityCurrent:false};
 }finally{inventory?.close();}
}
if(import.meta.main){
 let writing=false;
 try{
   const [mode,uid,pin]=process.argv.slice(2);
   check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&process.getuid()===process.geteuid()&&
     process.getgid()===process.getegid()&&process.cwd()==='/'&&realpathSync.native(process.execPath)===join(root,'runtime/node')&&
     process.execArgv.join(' ')==='--no-global-search-paths --no-addons'&&process.argv[1]===cliName&&
     Object.keys(process.env).every(k=>k==='LANG'||k==='TZ')&&process.env.LANG==='C'&&process.env.TZ==='UTC',
     'PQ_COMMISSION_LAUNCH');
   check(['initialize','inspect','measure','read-original','verify-existing'].includes(mode)&&
     process.argv.length===(mode==='measure'?4:5),'PQ_COMMISSION_ARGUMENT');
   writing=mode==='initialize';
   console.log(canonicalJSON(action(mode,uid,pin)));
 }catch(error){
   const code=typeof error?.code==='string'&&/^(?:PQ_|AUTH_RUNTIME_)[A-Z0-9_]+$/.test(error.code)?
     error.code:'PQ_COMMISSION_CHECK_FAILED';
   console.error(JSON.stringify({code,unknown:writing,mayRetry:false,...notGranted}));process.exitCode=1;
 }
}
