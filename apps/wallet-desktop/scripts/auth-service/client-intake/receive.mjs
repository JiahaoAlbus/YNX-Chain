// The intake is intentionally unprivileged. It accepts untrusted PUBLIC requests,
// retains exact originals and answers receipt queries. No credential or decision.
import {createServer} from 'node:net';
import {lstatSync,realpathSync,mkdirSync,chmodSync,readdirSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {installedClientRegistry,parseWalletApplication} from '../../../src/wallet-client-application.mjs';
import {localIntakeEndpoint,protectedIntakeEndpoint,originalJournal,readWalletJournalRecord} from '../../../src/wallet-client-ledger.mjs';

const check=ok=>{if(!ok)throw Error('WALLET_INTAKE_REFUSED');};
function paths(mode,profile){
  check(process.getuid()>0&&process.platform==='darwin');
  if(mode==='isolated'){
    const dir=resolve(profile);
    check(dir===profile&&realpathSync.native(dir)===dir);
    const st=lstatSync(dir);
    check(st.uid===process.getuid()&&st.isDirectory()&&!(st.mode&0o077));
    return {path:localIntakeEndpoint(dir),root:join(dir,'isolated-received-v1'),expected:'isolated-application'};
  }
  check(mode==='service'&&profile===undefined);
  const path=protectedIntakeEndpoint;
  const parent=dirname(path);
  for(let d=parent;;d=dirname(d)){
    const st=lstatSync(d);
    check(st.uid===0&&st.isDirectory()&&!(st.mode&0o022));
    if(d==='/')break;
  }
  // The service supervisor must hand down the pre-bound listener. Do not
  // grant the intake UID write access to the root-owned socket directory.
  const own=join(parent,'records');
  const st=lstatSync(own);
  check(st.isDirectory()&&st.uid===process.getuid()&&(st.mode&0o777)===0o700);
  return {path,root:join(own,'received-v1'),expected:'installed-application'};
}
const key=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
export function readIntakeOriginal(mode,profile,id){
  check(key(id));
  installedClientRegistry();
  const {root,expected}=paths(mode,profile);
  const raw=readWalletJournalRecord(root,'application',id);
  if(raw===null)return null;
  const item=parseWalletApplication(raw,expected);
  check(item.operationId===id);
  return item;
}
export function openIntake(mode,profile){
  installedClientRegistry();
  const {path,root,expected}=paths(mode,profile);
  const journal=originalJournal(root);
  function lookup(id){
    check(key(id));
    const raw=journal.read('application',id);
    if(raw===null)return null;
    const item=parseWalletApplication(raw,expected);
    check(item.operationId===id);
    return item;
  }
  function receive(bytes){
    const {action,operationId,digest,original}=JSON.parse(bytes);
    check(['submit','lookup'].includes(action)&&key(operationId)&&key(digest));
    const packet={action,operationId,digest,...(action==='submit'?{original}:{})};
    check(Buffer.from(canonicalJSON(packet)).equals(bytes));
    if(action==='submit'){
      const item=parseWalletApplication(original,expected);
      check(item.operationId===operationId&&item.digest===digest);
      // Never replace an old operation, including after an ambiguous write.
      if(!lookup(operationId)){
        check(readdirSync(root).length<1024);
        journal.claim('application',operationId,original);
      }
    }
    const held=lookup(operationId);
    check(held?.digest===digest);
    return Buffer.from(canonicalJSON({version:1,operationId,digest,received:true}));
  }
  async function listen(){
    const server=createServer({allowHalfOpen:true},socket=>{
      const close=()=>socket.destroy();
      socket.on('error',close);
      const timer=setTimeout(close,5000);
      socket.once('close',()=>clearTimeout(timer));
      let body=Buffer.alloc(0);
      socket.on('data',chunk=>{
        if(chunk.length+body.length>16384)return close();
        body=Buffer.concat([body,chunk]);
      });
      socket.once('end',()=>{
        if(socket.destroyed)return;
        try{socket.end(receive(body));}catch{close();}
      });
    });
    server.maxConnections=8;
    if(mode==='isolated'){
      const parent=dirname(path);
      try{mkdirSync(parent,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
      const st=lstatSync(parent);
      check(st.isDirectory()&&st.uid===process.getuid()&&(st.mode&0o777)===0o700&&
        realpathSync.native(parent)===parent&&!lstatSync(path,{throwIfNoEntry:false}));
    }else{
      const socket=lstatSync(path);
      check(socket.isSocket()&&socket.uid===process.getuid()&&(socket.mode&0o777)===0o660);
    }
    await new Promise((yes,no)=>{
      server.once('error',no);
      server.listen(mode==='isolated'?path:{fd:3},()=>{server.off('error',no);yes();});
    });
    if(mode==='isolated')chmodSync(path,0o600);
    return server;
  }
  return Object.freeze({listen,lookup});
}
if(import.meta.main){
  process.umask(0o077);
  try{
    const [action,mode,...args]=process.argv.slice(2);
    check(['start','receipt'].includes(action)&&args.length===Number(mode==='isolated')+Number(action==='receipt'));
    const intake=openIntake(mode,mode==='isolated'?args.shift():undefined);
    if(action==='start'){
      const server=await intake.listen();
      process.on('SIGTERM',()=>server.close());
      process.on('SIGINT',()=>server.close());
      console.log(JSON.stringify({listening:true,mode,authority:false}));
    }else{
      const row=intake.lookup(args[0]);check(row);
      console.log(JSON.stringify({operationId:row.operationId,digest:row.digest,
        account:row.body.identity.account,binding:row.body.publicBindingSHA256,network:row.body.chainId,
        state:'received-for-review',registered:false,authorized:false}));
    }
  }catch{console.error('WALLET_INTAKE_UNAVAILABLE');process.exitCode=1;}
}
