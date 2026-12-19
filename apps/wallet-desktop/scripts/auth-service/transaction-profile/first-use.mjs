// Profile provisioning is an offline operation of the dedicated service.
// No app, login callback, RPC, daemon startup or retry can invoke this path.
import {lstatSync,realpathSync,readdirSync} from 'node:fs';
import {check,provisionJournal,inspectJournalIdentityDATA} from './ledger.mjs';

export function measureDirectory(directory){
 const s=lstatSync(directory,{bigint:true});
 check(directory===realpathSync.native(directory)&&s.isDirectory()&&s.uid>0n&&s.uid===BigInt(process.getuid())&&
   (s.mode&0o7777n)===0o700n&&s.birthtimeNs>0n&&s.ctimeNs>0n,'PQ_FIRST_DIRECTORY');
 return Object.freeze({device:String(s.dev),inode:String(s.ino),birthtimeNs:String(s.birthtimeNs),
   changeNs:String(s.ctimeNs),serviceUid:String(s.uid)});
}
const match=(expected,seen)=>['device','inode','birthtimeNs','serviceUid'].every(k=>seen[k]===expected[k]);
export function prepareJournalDATA(action,directory,inputs,expected){
 check(['inspect','initialize','read-original','verify-existing'].includes(action),'PQ_FIRST_ACTION');
 const current=measureDirectory(directory);
 check(match(expected,current)&&current.serviceUid===inputs.serviceUid,'PQ_FIRST_DIRECTORY_CHANGED');
 const entries=readdirSync(directory);
 if(action==='inspect'||action==='initialize'){
   check(!Object.hasOwn(inputs,'database')&&inputs.initialRegistration===inputs.registrationDigest&&
     entries.length===0&&current.changeNs===expected.changeNs,'PQ_FIRST_USED_OR_CHANGED');
   if(action==='inspect')return Object.freeze({state:'empty-at-review',authorized:false});
 }else{
   check(entries.length===1&&entries[0]==='original.sqlite','PQ_FIRST_UNKNOWN');
   check(action==='read-original'?!Object.hasOwn(inputs,'database'):!!inputs.database,'PQ_FIRST_PIN');
 }
 const fields=action==='initialize'?{...inputs,database:provisionJournal(directory,inputs)}:inputs;
 const held=inspectJournalIdentityDATA(directory,fields);
 const after=measureDirectory(directory);
 check(match(expected,after)&&readdirSync(directory).length===1&&
   (action==='initialize'||after.changeNs===current.changeNs),'PQ_FIRST_DIRECTORY_CHANGED');
 if(action!=='verify-existing')check(!held.used,'PQ_FIRST_NOT_NEW');
 return Object.freeze({...held,state:action==='initialize'?'created-and-read':
   action==='read-original'?'history-unpinned':'history-matched'});
}
export function launchIdentityDATA(identity){
 const {device,inode,birthtimeNs}=identity;
 for(const field of [device,inode,birthtimeNs])check(typeof field==='string'&&/^[1-9][0-9]{0,19}$/.test(field)&&
   BigInt(field)<=0xffffffffffffffffn,'PQ_FIRST_IDENTITY');
 const nanos=BigInt(birthtimeNs);
 check(nanos>=1000000000n,'PQ_FIRST_TIME');
 return [device,inode,String(nanos/1000000000n),String(nanos%1000000000n)];
}
