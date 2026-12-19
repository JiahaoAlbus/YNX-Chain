// Fixed entry for a separately approved and supervised read-only restart.
// No invocation of mac-keychain, restoration of a handle, or inbox parameters.
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
const base='/Library/Application Support/YNX Wallet QA/PublisherCustody';
const dir=join(base,'publisher/issuer'),code=join(dir,'custody/recovery-1219');
const state=join(base,'state'),stage=join(base,'service6'),db=join(state,'device.db');
const sha=b=>createHash('sha256').update(b).digest('hex');
const check=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function fixed(p,mode=0o400,max=1024*1024){
  check(fs.realpathSync(p)===p,'HISTORY_PATH');
  for(let d=dirname(p);;d=dirname(d)){
    const st=fs.lstatSync(d);
    check(st.uid===0&&st.isDirectory()&&!(st.mode&0o022),'HISTORY_PARENT');
    if(d==='/')break;
  }
  const s=fs.lstatSync(p,{bigint:true});
  check(s.uid===0n&&s.isFile()&&s.nlink===1n&&s.size>0n&&s.size<=BigInt(max)&&
    (s.mode&0o7777n)===BigInt(mode),'HISTORY_ORIGINAL_FILE');
  const b=fs.readFileSync(p),a=fs.lstatSync(p,{bigint:true});
  check(a.dev===s.dev&&a.ino===s.ino&&a.ctimeNs===s.ctimeNs&&BigInt(b.length)===s.size,'HISTORY_CHANGED');
  return b;
}
function stageOwner(p){
  const s=fs.lstatSync(p);
  check(s.uid===0&&!(s.mode&0o022)&&(s.isDirectory()||(s.isFile()&&s.nlink===1)),'HISTORY_STAGE');
  if(s.isDirectory())for(const n of fs.readdirSync(p))stageOwner(join(p,n));
}
function pin(file){
  const raw=fixed(join(base,file),0o400,65).toString();
  check(/^[a-f0-9]{64}\n$/.test(raw),'HISTORY_PIN');
  return raw.slice(0,-1);
}
function checkCode(){
  const launch=fixed(join(base,'launch.sha256'),0o400,195).toString();
  check(/^(?:[a-f0-9]{64}\n){3}$/.test(launch),'HISTORY_LAUNCH');
  const [native,node,entry]=launch.trim().split('\n');
  check(sha(fixed(join(base,'mac-keychain'),0o500))===native&&
    sha(fixed(process.execPath,0o500,256*1024*1024))===node&&
    sha(fixed(join(dir,'custody/host.mjs')))===entry,'HISTORY_LAUNCH_CHANGED');
  const files=['custody/sealed.mjs','custody/state.mjs','device.mjs','ledger.mjs','original.mjs','transport.mjs',
    '../protocol.mjs','../../commissioning/stage.mjs'];
  const digest=sha(JSON.stringify(files.map(rel=>[rel,sha(fixed(join(dir,rel)))])));
  check(digest===pin('closure.sha256'),'HISTORY_CLOSURE');
  const sources=['history.mjs','original-history.mjs'].map(rel=>[rel,sha(fixed(join(code,rel)))]);
  check(sha(JSON.stringify(sources))===pin('history-program.sha256'),'HISTORY_PROGRAM');
  check(fs.lstatSync(stage).isDirectory()&&fs.realpathSync(stage)===stage,'HISTORY_STAGE');
  stageOwner(stage);
}

async function run(){
  const mode=process.argv[2],gid=process.getgid();
  check(process.platform==='darwin'&&process.getuid()===0&&process.geteuid()===0&&gid>0&&
    process.getegid()===gid&&process.umask()===0o117&&process.cwd()===base&&
    process.execPath===join(base,'node')&&import.meta.filename===join(code,'history.mjs')&&
    process.execArgv.join(' ')==='--no-addons --no-global-search-paths --disable-sigusr1'&&
    process.argv.length===3&&['--check','--lookup-only'].includes(mode),'HISTORY_PROTECTED_INSTALL_REQUIRED');
  checkCode();
  const {context,administrative}=await import('../../original.mjs');
  const ctx=await context(stage);
  const {directoryIdentity,checkPolicy,select,notWithdrawn}=await import('../state.mjs');
  const {inspectOriginal,requireWindow}=await import('./original-history.mjs');
  const {servePublisherHistory}=await import('../../device.mjs');
  const {assertOwner,endpoint}=await import('../../transport.mjs');
  const held=[];
  function hold(name,digest){
    const h=administrative(ctx,join(base,name),digest);
    held.push(h);
    return h.value;
  }
  let server;
  try{
    const approved=pin('approved.sha256'),readonly=pin('history-only.sha256');
    const operation=hold('operation.json',approved),window=hold('history-only.json',readonly);
    check(['serve','resume'].includes(operation.action),'HISTORY_LIVE_PREIMAGE');
    const auth=hold('admin.json',operation.adminDigest),device=hold('device.json',operation.deviceDigest);
    const root=hold('root.json',operation.rootDigest),plan=hold('plan.json',operation.planDigest);
    check(root.rootId===operation.rootId&&root.rootKeyId===operation.rootKeyId,'HISTORY_ROOT');
    const old=fixed(join(base,'operation.json'),0o400,8192);
    const parent=dirname(endpoint);
    let start=Date.now(),last=start;
    const elapsed=performance.now();
    function current(){
      const now=Date.now(),delta=performance.now()-elapsed;
      check(now>=last&&delta>=0&&Math.max(now,start+delta)<Math.min(window.expiresAt,operation.expiresAt),
        'HISTORY_CLOCK');
      last=now;
      notWithdrawn(state);
      for(const h of held)h.current();
      check(pin('approved.sha256')===approved&&pin('history-only.sha256')===readonly&&
        sha(old)===approved&&gid===process.getegid(),'HISTORY_REVIEW_CHANGED');
      checkPolicy(operation,directoryIdentity(state),now);
      requireWindow(ctx,window,approved,auth,gid,now);
      // select only on verified live actions. Its create branch is unreachable.
      check(select(state,operation,old)==='R','HISTORY_ORIGINAL');
      assertOwner();
      const p=fs.lstatSync(parent);
      check(p.gid===gid&&fs.realpathSync(parent)===parent&&(p.mode&0o007)===0,'HISTORY_SOCKET_GROUP');
    }
    const summary=inspectOriginal(ctx,db,auth,device,root,plan,current);
    current();
    check(!fs.lstatSync(endpoint,{throwIfNoEntry:false}),'HISTORY_ENDPOINT_OCCUPIED');
    if(mode==='--check'){
      console.log(JSON.stringify({...summary,configurationChecked:true,serving:false}));
      return;
    }
    check(summary.receiptClaimed,'HISTORY_NO_CLAIM');
    server=await servePublisherHistory({stage,path:db,adminPath:join(base,'admin.json'),adminDigest:operation.adminDigest,
      devicePath:join(base,'device.json'),deviceDigest:operation.deviceDigest,rootPath:join(base,'root.json'),
      planPath:join(base,'plan.json'),planDigest:operation.planDigest,reopen:true,assertCustody:current});
    const socket=fs.lstatSync(endpoint,{bigint:true});
    const live=()=>{
      current();
      const s=fs.lstatSync(endpoint,{bigint:true});
      check(socket.ino===s.ino&&socket.dev===s.dev&&s.isSocket()&&s.uid===0n&&s.gid===BigInt(gid)&&
        (s.mode&0o7777n)===0o660n,'HISTORY_SOCKET_CHANGED');
    };
    live();
    console.log(JSON.stringify({...summary,serving:true,lookupOnly:true}));
    await new Promise(resolve=>{
      let ended=false;
      function end(){
        if(ended)return;
        ended=true;
        clearInterval(timer);process.off('SIGTERM',end);process.off('SIGINT',end);resolve();
      }
      const timer=setInterval(()=>{try{live();}catch{process.exitCode=1;end();}},500);
      process.once('SIGTERM',end);process.once('SIGINT',end);
    });
  }finally{
    if(server)for(;;){
      try{await server.close();break;}
      catch(e){if(e?.code!=='ISSUER_DEVICE_BUSY')throw e;await new Promise(r=>setTimeout(r,50));}
    }
    for(const h of held.reverse())h.close();
  }
}
run().catch(e=>{
  console.error(JSON.stringify({error:/^[A-Z_0-9]+$/.test(e?.code)?e.code:'HISTORY_UNAVAILABLE',
    admitted:false,signingAvailable:false}));
  process.exitCode=1;
});
