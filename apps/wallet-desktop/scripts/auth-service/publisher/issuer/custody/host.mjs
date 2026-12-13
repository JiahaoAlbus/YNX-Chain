// Fixed child of the independent, root-owned installed broker. No caller
// may name a provider, signing target, script, or public wrapping key.
import {readFileSync,readSync,writeSync,closeSync,lstatSync,realpathSync,readdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const base='/Library/Application Support/YNX Wallet QA/PublisherCustody';
const dir=join(base,'publisher/issuer'),stage=join(base,'service6'),state=join(base,'state');
const sha=b=>createHash('sha256').update(b).digest('hex');
const check=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function original(path,mode){
  const st=lstatSync(path);
  check(st.isFile()&&st.uid===0&&st.nlink===1&&(st.mode&0o7777)===mode&&
    st.size>0&&st.size<=2**20&&realpathSync(path)===path,'CUSTODY_ORIGINAL_FILE');
  for(let p=dirname(path);;p=dirname(p)){
    const d=lstatSync(p);
    check(d.isDirectory()&&d.uid===0&&!(d.mode&0o022),'CUSTODY_ORIGINAL_PARENT');
    if(p==='/')break;
  }
  return readFileSync(path);
}
function protectedStage(path){
  const s=lstatSync(path);
  check(s.uid===0&&!(s.mode&0o022)&&(s.isDirectory()||s.isFile()&&s.nlink===1),'CUSTODY_STAGE');
  if(s.isDirectory())for(const name of readdirSync(path))protectedStage(join(path,name));
}
function readDigest(name){
  const b=original(join(base,name),0o400);
  check(b.length===65&&/^[a-f0-9]{64}\n$/.test(b.toString()),'CUSTODY_REVIEW_PIN');
  return b.toString().slice(0,64);
}
function exchange(mode,pub){
  const frame=Buffer.concat([Buffer.from(mode),pub]),wrapped=Buffer.alloc(384);
  try{
    for(let i=0;i<frame.length;){
      const n=writeSync(3,frame,i,frame.length-i);check(n>0,'CUSTODY_PIPE_WRITE');i+=n;
    }
    for(let i=0;i<wrapped.length;){
      const n=readSync(3,wrapped,i,wrapped.length-i);check(n>0,'CUSTODY_KEYCHAIN_UNKNOWN');i+=n;
    }
    return wrapped;
  }finally{closeSync(3);}
}
async function run(){
  const inspect=process.argv.length===3&&process.argv[2]==='--check';
  check(process.platform==='darwin'&&process.getuid()===0&&process.umask()===0o117&&
    process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&
    process.execPath===join(base,'node')&&process.execArgv.join(' ')==='--no-addons'&&
    (process.argv.length===2||inspect)&&fileURLToPath(import.meta.url)===join(dir,'custody/host.mjs'),'CUSTODY_HOST');
  const files=['custody/sealed.mjs','custody/state.mjs','device.mjs','ledger.mjs','original.mjs','transport.mjs',
    '../protocol.mjs','../../commissioning/stage.mjs'];
  const graph=sha(JSON.stringify(files.map(rel=>[rel,sha(original(join(dir,rel),0o400))])));
  check(readDigest('closure.sha256')===graph,'CUSTODY_CLOSURE');
  protectedStage(stage);
  const {context,administrative,validatePlan}=await import('../original.mjs');
  const ctx=await context(stage);
  const {select,retainPublic,checkPolicy,directoryIdentity,notWithdrawn}=await import('./state.mjs');
  const {servePublisherDevice,issuerPublicKey}=await import('../device.mjs');
  const {restoreHandle}=await import('./sealed.mjs');
  const pin=readDigest('approved.sha256');
  const approval=original(join(base,'operation.json'),0o400),spec=ctx.parse(approval);
  let last=Date.now();
  function current(){
    const now=Date.now();check(now>=last,'CUSTODY_CLOCK');last=now;
    check(readDigest('approved.sha256')===pin&&sha(approval)===pin&&
      original(join(base,'operation.json'),0o400).equals(approval),'CUSTODY_REVIEW_CHANGED');
    notWithdrawn(state);checkPolicy(spec,directoryIdentity(state),now);
  }
  current();
  const live=spec.action==='serve'||spec.action==='resume';
  const adminPath=join(base,'admin.json'),devicePath=join(base,'device.json'),
    rootPath=join(base,'root.json'),planPath=join(base,'plan.json');
  const holds=[];
  if(live){
    const admin=administrative(ctx,adminPath,spec.adminDigest);holds.push(admin);
    const device=administrative(ctx,devicePath,spec.deviceDigest);holds.push(device);
    const root=ctx.parse(ctx.read(rootPath,spec.rootDigest)),plan=ctx.parse(ctx.read(planPath,spec.planDigest));
    validatePlan(ctx,admin.value,root,plan,admin.value.ledger);
    check(root.rootId===spec.rootId&&root.rootKeyId===spec.rootKeyId&&
      device.value.version===1&&device.value.purpose==='ynx-wallet-publisher-independent-custody/v1'&&
      device.value.adminDigest===spec.adminDigest&&device.value.ledger.path===join(state,'device.db'),'CUSTODY_DEPLOYMENT');
  }
  const guard=()=>{current();for(const h of holds)h.current();};
  if(inspect){
    guard();
    const candidate=join(state,'candidate.json'),first=join(state,'first.json');
    const marker=join(base,'spent.sha256');
    if(spec.action==='create'){
      check([candidate,first,marker].every(p=>!lstatSync(p,{throwIfNoEntry:false})),'CUSTODY_ALREADY_STARTED');
    }else{
      check(select(state,spec,approval)==='R','CUSTODY_REOPEN');
      if(live){
        const {ledger}=await import('../ledger.mjs');
        const db=ledger(join(state,'device.db'),true);
        try{
          check(ctx.canonical(db.id)===ctx.canonical(holds[1].value.ledger),'CUSTODY_DEVICE_LEDGER');
          if(spec.action==='resume'){
            const row=db.read(holds[0].value.selection.operationId);
            check(!row.withdrawn&&row.adminDigest===spec.adminDigest&&
              row.confirmedAt<row.review.issuedAt&&sha(ctx.canonical(row.review))===spec.planDigest,
              'CUSTODY_DEVICE_REOPEN');
          }
        }finally{db.close();}
      }
    }
    guard();
    for(const h of holds.reverse())h.close();
    console.log(JSON.stringify({action:spec.action,configurationChecked:true,
      keychainAccessed:false,signingVerified:false,identityIssued:false,admitted:false}));
    return;
  }
  const handle=await restoreHandle(pub=>{
    guard();
    const mode=select(state,spec,approval);
    guard();return exchange(mode,pub);
  });
  guard();
  const bytes=Buffer.from(ctx.canonical({version:1,purpose:ctx.enrollment.ORIGINAL_WALLET_SERVICE_ROLE_PURPOSE,
    rootId:spec.rootId,rootKeyId:spec.rootKeyId,publicKey:await issuerPublicKey(handle)}));
  guard();
  if(!live){
    const candidateDigest=retainPublic(state,bytes);
    guard();console.log(JSON.stringify({candidateDigest,admitted:false,identityIssued:false}));return;
  }
  check(sha(bytes)===spec.rootDigest,'CUSTODY_RESTORED_ROOT');
  const device=await servePublisherDevice({stage,path:join(state,'device.db'),adminPath,adminDigest:spec.adminDigest,
    devicePath,deviceDigest:spec.deviceDigest,rootPath,planPath,planDigest:spec.planDigest,handle,
    reopen:spec.action==='resume',assertCustody:guard});
  let stopping=false;
  const stop=async()=>{
    if(stopping)return;stopping=true;
    try{await device.close();}catch{stopping=false;setTimeout(stop,100);return;}
    for(const h of holds.reverse())h.close();clearInterval(watch);
  };
  const watch=setInterval(()=>{try{guard();}catch{stop();}},500);
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  guard();console.log(JSON.stringify({operationId:device.operationId,serving:true,admitted:false}));
}
run().catch(e=>{
  console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'CUSTODY_FAILURE',admitted:false}));
  process.exitCode=1;
});
