// Ordinary-identity view of an independently provisioned host. Does not
// install, start services, open the Keychain, approve or select identities.
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {check,file,sha,inventory} from '../../../../commissioning/stage.mjs';
import {scan,noACL,validGuids} from './audit.mjs';
import {pins,pin,review,writeNew} from './plan.mjs';

const exact=(obj,fields)=>check(obj&&Object.getPrototypeOf(obj)===Object.prototype&&
  Object.keys(obj).length===fields.length&&fields.every(k=>Object.hasOwn(obj,k)),'OPERATOR_FIELDS');
const digest=h=>typeof h==='string'&&/^[0-9a-f]{64}$/.test(h)&&!/^0+$/.test(h);
export function matchReview(selection,plan){
  exact(selection,['version','planSHA256','principals','requestSHA256','originalApprovals']);
  check(selection.version===1&&selection.planSHA256===sha(JSON.stringify(plan))&&
    digest(selection.requestSHA256),'OPERATOR_INDEPENDENT_PLAN');
  validGuids(selection.principals);
  const map=selection.originalApprovals;
  exact(map,['root','profile','current']);
  check(Object.values(map).every(digest)&&new Set(Object.values(map)).size===3,'OPERATOR_DISTINCT_REVIEWS');
}
function installed(item){
  const st=fs.lstatSync(item.target);
  check(st.uid===item.uid&&st.gid===item.gid&&st.isFile()&&st.nlink===1&&
    (st.mode&0o7777)===Number.parseInt(item.mode,8)&&fs.realpathSync(item.target)===item.target,'OPERATOR_INSTALL_ATTR');
  noACL(item.target);
  const publicFile=!!(st.mode&0o004);
  if(publicFile)pin(item.target,item.sha256);
  return {path:item.target,hashVerified:publicFile,administratorMustReadHash:!publicFile};
}
function graph(record){
  const paths=[];
  function visit(p){
    const s=fs.lstatSync(p);
    check(s.uid===0&&s.gid===0&&!/[\n\r]/.test(p),'OPERATOR_TREE_ENTRY');
    paths.push(p);
    if(s.isDirectory()){
      check([0o755,0o555].includes(s.mode&0o7777),'OPERATOR_TREE_DIRECTORY');
      for(const n of fs.readdirSync(p))visit(join(p,n));
    }else check(s.isFile()&&s.nlink===1&&[0o444,0o555].includes(s.mode&0o7777),'OPERATOR_TREE_FILE');
  }
  visit(record.target);
  for(let n=0;n<paths.length;n+=128){
    const batch=paths.slice(n,n+128);
    const cmd=spawnSync('/bin/ls',['-ldne',...batch],{encoding:'utf8',timeout:10000,
      env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',LC_ALL:'C'}});
    const rows=cmd.stdout?.trimEnd().split('\n')??[];
    check(cmd.status===0&&!cmd.error&&!cmd.stderr&&rows.length===batch.length&&
      rows.every(line=>/^[d-]/.test(line)&&!line.split(' ')[0].includes('+')),'OPERATOR_TREE_ACL');
  }
  check(inventory(record.target).digest===pins.release,'OPERATOR_INSTALL_GRAPH');
}
function compareFirst(joint,request,selection,dir){
  const script=join(import.meta.dirname,'../first-review.mjs');
  pin(script,pins.firstReview);
  const result=spawnSync(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',script,
    'compare',joint,request,selection.requestSHA256,dir],
    {encoding:'utf8',timeout:60000,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',LC_ALL:'C'}});
  check(result.status===0&&!result.error,'OPERATOR_FIRST_REVIEW_MISSING_OR_CHANGED');
  const proof=JSON.parse(result.stdout);
  return JSON.parse(pin(join(dir,'REVIEW.json'),proof.reviewSHA256));
}
async function reviewInstall(joint,custody,runtime,request,record,independentPin,dest){
  check(process.argv.length===9&&digest(independentPin)&&fs.lstatSync(record).size<=16384&&
    dest===resolve(dest)&&[joint,custody,runtime].every(d=>!dest.startsWith(d+'/')),'OPERATOR_INSPECT_USAGE');
  const parent=dirname(dest),s=fs.lstatSync(parent);
  check(parent===fs.realpathSync(parent)&&s.isDirectory()&&s.uid===process.getuid()&&
    (s.mode&0o7777)===0o700&&!parent.startsWith('/Library/'),'OPERATOR_INSPECT_DEST');
  const plan=review(joint,custody,runtime);
  const selection=JSON.parse(pin(record,independentPin));
  matchReview(selection,plan);
  const a=scan(selection.principals);
  check(a.attempted.length===0,'OPERATOR_ALREADY_TRIED');
  fs.mkdirSync(dest,{mode:0o700});
  const proposals={};
  const held=[];
  try{
    const {canonical,ref,holdFile}=await import(pathToFileURL(join(joint,'release/packages/wallet-auth/scripts/runtime-image-commissioning/protected-inputs.mjs')));
    check(Buffer.from(canonical(selection)).equals(file(record)),'OPERATOR_INPUT_ENCODING');
    const original=compareFirst(joint,request,selection,join(dest,'before'));
    for(const row of plan.roles){
      const {role,uid,gid,base}=row;
      const files=row.files.map(installed);
      graph(row.release);
      const marker=join(base,'FIRST-USE');
      check(!fs.lstatSync(marker,{throwIfNoEntry:false}),'OPERATOR_AMBIGUOUS_ATTEMPT');
      noACL(row.sealed.target);
      const approval=ref(join(base,'first-approval.json'));
      const current=holdFile(approval,{publicOriginal:true,max:16384});
      held.push(current);
      check(approval.uid===0&&approval.gid===0&&approval.mode===0o444&&
        approval.sha256===selection.originalApprovals[role]&&approval.sha256===original.roleDecisions[role].adminOriginalSHA256,
        'OPERATOR_DECISION_PIN');
      noACL(approval.path);
      // This exact reference can only be computed from a real decision that
      // passed first-review compare on this machine. Do not install it.
      const value={version:1,role,serviceUid:uid,serviceGid:gid,releaseDigest:pins.release,
        action:'seal-first-pair',approval};
      const intended=Buffer.from(canonical(value));
      const target=join(base,'selection.json');
      const exists=!!fs.lstatSync(target,{throwIfNoEntry:false});
      if(exists)installed({target,mode:'0444',uid:0,gid:0,sha256:sha(intended)});
      proposals[role]={files,selectionExists:exists,selectionSHA256:sha(intended),reviewBytes:intended.toString()};
    }
    for(const h of held)h.current();
    check(canonical(scan(selection.principals))===canonical(a),'OPERATOR_STATE_CHANGED');
    const after=compareFirst(joint,request,selection,join(dest,'after'));
    check(canonical(original)===canonical(after)&&sha(file(record))===independentPin,'OPERATOR_APPROVAL_CHANGED');
    for(const h of held)h.current();
    const out=canonical({review:proposals,planSHA256:selection.planSHA256,started:false,
      independentPasswordAndGroupReviewRequired:true,rootOnlyBytesVerified:false,
      administratorActionRequired:true,approvedByTool:false,admitted:false});
    writeNew(join(dest,'UNINSTALLED.json'),out);
    console.log(JSON.stringify({sha256:sha(out),activated:false,approvedByTool:false}));
  }finally{for(const h of held.reverse())h.close();}
}
if(import.meta.main)try{await reviewInstall(...process.argv.slice(2));}
catch(e){console.error(JSON.stringify({code:e.code||'OPERATOR_UNVERIFIED',activated:false}));process.exitCode=1;}
