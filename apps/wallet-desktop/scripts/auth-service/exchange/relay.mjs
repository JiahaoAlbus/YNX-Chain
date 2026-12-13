// Pre-authorized issuer station only. Never launches a custodian, accepts
// credentials, constructs a decision, or infers a signature from a response.
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {join,dirname} from 'node:path';
import {context,administrative} from '../publisher/issuer/original.mjs';
import {check,sha} from '../commissioning/stage.mjs';
import {openExchange,until} from '../../../src/publisher-exchange.mjs';
import {inspectSignedOriginal,scheduledReview,digestOf} from '../../../src/publisher-window.mjs';
import {saveNew} from './prepare.mjs';
const cmd=fileURLToPath(new URL('../publisher/issuer/issuer.mjs',import.meta.url));
const base='/Library/Application Support/YNX Wallet QA/Publisher';

async function relay([stage,mode,adminPath,adminPin,rootPath,exchangePin,...extra]){
  check(['run','lookup','deliver-original','recover-receipt','recover-role'].includes(mode)&&process.getuid()>0&&
    extra.length===0,'RELAY_USAGE');
  const ctx=await context(stage);
  const held=[];
  function original(path,digest){
    const h=administrative(ctx,path,digest);held.push(h);return h.value;
  }
  try{
    const policy=original(adminPath,adminPin);
    const selection=original(join(base,'exchange.json'),exchangePin);
    const plan=original(join(base,'first-enrollment.json'),selection.operatorDigest);
    const s=policy.selection,review=scheduledReview(plan);
    check(s.reviewDigest===selection.reviewDigest&&s.rootDigest===digestOf(plan.root)&&
      s.keyId===selection.keyId&&s.roleExpiresAt===selection.roleExpiresAt&&s.operationId===plan.operationId&&
      s.sdkDigest===ctx.inputs.stamp.digest&&review.registryDigest===ctx.inputs.registryDigest,'RELAY_BINDING');
    const exchange=openExchange(plan,selection,'issuer');
    const db=policy.ledger.path;
    const current=()=>{
      for(const h of held)h.current();
      exchange.current();ctx.read(rootPath,s.rootDigest);
    };
    function call(action,...args){
      current();
      const child=spawnSync(process.execPath,['--no-addons',cmd,stage,action,db,...args],{
        timeout:12000,maxBuffer:65536,encoding:'utf8',env:{PATH:'/usr/bin:/bin'}});
      current();
      check(!child.error&&child.status===0,'RELAY_CHECK_ORIGINAL');
      const result=JSON.parse(child.stdout);
      check(result.operationId===plan.operationId&&result.reviewDigest===s.reviewDigest&&
        result.admitted===false,'RELAY_WRONG_RESULT');
      return result;
    }
    function deliver(result){
      current();
      if(!result.receipt||!['RECEIPT','REVOKED','ROLE'].includes(result.state))return;
      inspectSignedOriginal(plan,selection,result.receipt,result.role);
      for(const name of ['receipt','role']){
        if(!result[name])continue;
        const seen=exchange.read(name);
        if(seen===null)exchange.publish(name,result[name]);
        else check(ctx.canonical(seen)===ctx.canonical(result[name]),'RELAY_RESULT_CHANGED');
      }
    }
    const lookup=()=>call('lookup',plan.operationId,s.reviewDigest,rootPath,s.rootDigest);
    const advance=(phase,data,recovery=false)=>{
      current();
      check(data?.operations?.length===1&&ctx.canonical(data.operations[0].review)===ctx.canonical(review),'RELAY_WRONG_REVIEW');
      const file=join(dirname(db),s.reviewDigest+'.'+phase+'.json');
      const bytes=ctx.canonical(data),pin=sha(bytes);
      if(!recovery)saveNew(file,bytes);
      ctx.read(file,pin);
      check(ctx.canonical(exchange.read(phase==='receipt'?'pending':'recorded'))===bytes,'RELAY_CHANGED');
      return call((recovery?'recover-':'')+phase,adminPath,adminPin,rootPath,file,pin);
    };
    let result=lookup();
    if(mode==='run'){
      check(result.state==='PLANNED'&&Date.now()<review.issuedAt,'RELAY_PRESTART_REQUIRED');
      const pending=await until(review.expiresAt,current,at=>at>=review.issuedAt?exchange.read('pending'):null);
      result=advance('receipt',pending);
      deliver(result);
      if(result.state==='RECEIPT'){
        const recorded=await until(Math.min(Date.now()+30000,s.roleExpiresAt),current,()=>exchange.read('recorded'));
        result=advance('role',recorded);
        deliver(result);
      }
    }else if(mode.startsWith('recover-')){
      const phase=mode.slice(8);
      check(result.state==='UNKNOWN','RELAY_NO_OUTSTANDING_CLAIM');
      result=advance(phase,exchange.read(phase==='receipt'?'pending':'recorded'),true);
      deliver(result);
    }else if(mode==='deliver-original'){
      check(['RECEIPT','REVOKED','ROLE'].includes(result.state),'RELAY_RETAINED_ONLY');
      // Republish only an already signed original if a crash interrupted
      // local delivery. No claim, issuance or change to either log.
      deliver(result);
    }
    console.log(JSON.stringify({operationId:result.operationId,state:result.state,
      receiptRetained:!!result.receipt,roleRetained:!!result.role,admitted:false}));
  }finally{for(const h of held.reverse())h.close();}
}
if(import.meta.main)relay(process.argv.slice(2)).catch(e=>{
  console.error(JSON.stringify({error:e.code||'RELAY_NOT_READY',admitted:false}));process.exitCode=1;
});
