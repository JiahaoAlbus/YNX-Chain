// Installer review, never runs an install command. The independent role
// record must come from the existing five-principal installation review.
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {digest,requireOK as check,nodePin,roleInfo,destination,checkedFile,journalIdentity,
  noGrant,runtime,inventory} from './reader.mjs';
import {audit,checkIdentities} from '../../../native-registry/bootstrap/installer/isolated-operator/directory.mjs';
import {noACL,protectedDirectory} from '../../../native-registry/bootstrap/installer/first-operator/audit.mjs';
const status={...noGrant,installedByTool:false,approvalProvided:false,mayInitialize:false};
const hostPin='b871d5fdaee141410b203f79f48a0eb7139cebd4940d318fbe5356c979f175e2';

export function plan(pin){
  const folder=destination(pin);
  return {version:1,reader:{folder,owner:'0:0',directory:'0755',file:'0444',sha256:pin},
    roles:[481,484].map(id=>{
      const r=roleInfo(id);
      return {...r,hostPin,nodePin,owner:id+':'+id,mode:'0700',
        // Presence is never proof of completion or permission to retry.
        reservation:join(r.path,'ISSUANCE-PARENT-V1')};
    }),...status};
}
function approvedIdentities(path,pin){
  const s=fs.lstatSync(path);
  check(s.size>0&&s.size<=16384&&s.uid===0&&s.gid===0&&(s.mode&0o7777)===0o444,'READER_IDENTITY_REFERENCE');
  for(let q=dirname(path);;q=dirname(q)){
    protectedDirectory(q);
    if(q==='/')break;
  }
  noACL(path);
  const b=checkedFile(path,true);
  check(digest(b)===pin,'READER_IDENTITY_HASH');
  const ids=JSON.parse(b.toString());
  checkIdentities(ids);
  const a=audit(ids);
  check(a.localOnly&&a.metadataComplete,'READER_IDENTITY_INSTALL');
  return ids;
}
const existing=path=>fs.lstatSync(path,{throwIfNoEntry:false});
export function parentState(reservation,parent){
  if(reservation&&!parent||!reservation&&parent)return 'EXISTING_OR_INCOMPLETE_UNKNOWN';
  if(reservation&&parent)return 'PRESERVE_EXISTING';
  return 'NO_VISIBLE_RECORD_HISTORY_UNKNOWN';
}
// Local absence is never authority to renew an old installation. Emit only
// the fixed plan for an independent first-install review. No mkdir/chown.
function parentReview(role,identitiesSHA256,pin){
  const info=protectedDirectory(role.path);
  const state=parentState(existing(role.reservation),existing(role.journalParent));
  const plan={version:1,uid:role.uid,owner:role.owner,readerSHA256:pin,identitiesSHA256,
    parent:info,reservation:role.reservation,journalParent:role.journalParent,state};
  return {...plan,reviewSHA256:digest(JSON.stringify(plan)),...status};
}
export function deployment(pin,uid,identitiesPath,identitiesSHA256,before=false){
  const layout=plan(pin),role=layout.roles.find(r=>r.uid===uid);
  check(role,'READER_UID');
  approvedIdentities(identitiesPath,identitiesSHA256);
  const {folder}=layout.reader;
  for(let d=dirname(folder);;d=dirname(d)){
    protectedDirectory(d);
    if(d==='/')break;
  }
  const graph=inventory(folder,true);
  check(graph.sha256===pin&&graph.files===10440,'READER_INSTALL_GRAPH');
  if(before)return parentReview(role,identitiesSHA256,pin);
  // An existing parent from an earlier installation is handled as-is.
  // Never create a marker retrospectively or require a replacement parent.
  const parent=fs.lstatSync(role.journalParent,{bigint:true});
  noACL(role.journalParent);
  check(fs.realpathSync.native(role.journalParent)===role.journalParent,'READER_JOURNAL_ALIAS');
  const journalParentSHA256=journalIdentity(role,parent);
  check(digest(checkedFile(role.node,true,0o555n))===nodePin&&
    digest(checkedFile(join(role.path,'host.mjs'),true))===hostPin,'READER_ROLE_SOURCE');
  noACL(role.node);noACL(join(role.path,'host.mjs'));
  approvedIdentities(identitiesPath,identitiesSHA256);
  check(journalIdentity(role,fs.lstatSync(role.journalParent,{bigint:true}))===journalParentSHA256,
    'READER_JOURNAL_CHANGED');
  return {state:'METADATA_ONLY',version:1,uid,issuer:role.issuer,pin,journalParentSHA256,identitiesSHA256,...status};
}
if(import.meta.main)try{
  runtime(false);
  const [mode,pin,id,identities,ref]=process.argv.slice(2);
  check(mode==='plan'&&process.argv.length===4||['before','inspect'].includes(mode)&&process.argv.length===7&&
    ['481','484'].includes(id),'READER_LAYOUT_ARGUMENTS');
  console.log(JSON.stringify(mode==='plan'?plan(pin):deployment(pin,Number(id),identities,ref,mode==='before')));
}catch(e){
  console.error(JSON.stringify({state:'UNKNOWN',code:/^[A-Z_0-9]+$/.test(e?.code)?e.code:'LAYOUT_FAILED',...status}));
  process.exitCode=2;
}
