// Public submission to the designated local inbox. Connect before claiming,
// claim before sending. An attempted send always becomes query-only.
import {createConnection} from 'node:net';
import {join} from 'node:path';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {walletApplication,clientNetwork} from './wallet-client-application.mjs';
import {localIntakeEndpoint,protectedIntakeEndpoint,intakePeer,originalJournal} from './wallet-client-ledger.mjs';
const fail=code=>{throw Object.assign(Error(code),{code,data:{code}});};
const missing='WALLET_CLIENT_INTAKE_UNAVAILABLE';
function exchange(path,isolated,row,action,begin) {
  let peer;
  try{peer=intakePeer(path,isolated);}catch{fail(missing);}
  return new Promise((ok,no)=>{
    const socket=createConnection({path,allowHalfOpen:true});
    const timer=setTimeout(()=>finish(Error(missing)),4500);
    let done=false,reply=Buffer.alloc(0),entered=false;
    function finish(cause,data){
      if(done)return;
      done=true;clearTimeout(timer);socket.destroy();
      if(cause)no(cause);else ok(data);
    }
    socket.once('error',finish);
    socket.once('close',()=>{if(!done)finish(Error(missing));});
    socket.on('data',chunk=>{
      if(!entered||reply.length+chunk.length>1024)return finish(Error(missing));
      reply=Buffer.concat([reply,chunk]);
    });
    socket.once('connect',()=>{
      try{
        if(intakePeer(path,isolated)!==peer)fail(missing);
        const packet=canonicalJSON({action,operationId:row.operationId,digest:row.digest,
          ...(action==='submit'?{original:row.original}:{})});
        begin();
        entered=true;
        socket.end(packet);
      }catch(e){finish(e);}
    });
    socket.once('end',()=>{
      try{
        if(!entered||intakePeer(path,isolated)!==peer)fail(missing);
        const receipt={version:1,operationId:row.operationId,digest:row.digest,received:true};
        if(!reply.equals(Buffer.from(canonicalJSON(receipt))))fail('WALLET_CLIENT_RECEIPT_UNKNOWN');
        finish(null,receipt);
      }catch(e){finish(e);}
    });
  });
}
export function walletClientIntake({vault,profilePath,isolated}) {
  const profile=isolated?'isolated-application':'installed-application';
  const busy=new Set();
  return async function handle(action,selected) {
    if(!['inspect','submit','lookup'].includes(action)||(action==='inspect'?selected!==undefined:
        typeof selected!=='string'||!/^[0-9a-f]{64}$/.test(selected)))fail('WALLET_CLIENT_BAD_ACTION');
    const guard=vault.authorization.current();
    const load=async()=>{
      guard.assert();
      const {deviceId,publicBinding}=await vault.readWalletApplicationBinding(clientNetwork,profile);
      guard.assert();
      if(publicBinding.owner!==guard.account)fail('WALLET_CLIENT_CHANGED');
      return walletApplication(publicBinding,deviceId,profile);
    };
    const row=await load(),{operationId,body}=row;
    if((selected&&selected!==operationId)||busy.has(operationId))fail('WALLET_CLIENT_CHANGED');
    busy.add(operationId);
    try{
      const journal=originalJournal(join(profilePath,'wallet-client-applications-v1'));
      const path=isolated?localIntakeEndpoint(profilePath):protectedIntakeEndpoint;
      const record=kind=>journal.read(kind,operationId);
      const application=record('request'),attempt=record('sent'),ack=record('receipt');
      const expectedReceipt=canonicalJSON({version:1,operationId,digest:row.digest,received:true});
      if((application!==null&&application!==row.original)||(attempt!==null&&(!application||attempt!==row.digest))||
         (ack!==null&&(!application||ack!==expectedReceipt)))fail('WALLET_CLIENT_RECORD_CHANGED');
      let status=ack?'received':attempt?'unknown':'ready',available=false;
      try{intakePeer(path,isolated);available=true;}catch{}
      if(action!=='inspect'){
        if(action==='submit'&&(attempt||ack))fail('WALLET_CLIENT_QUERY_ONLY');
        if(!available)fail(missing);
        // An inspect or lookup never publishes a fresh application.
        if(action==='submit')journal.claim('request',operationId,row.original);
        let receipt;
        try{
          receipt=await exchange(path,isolated,row,action,()=>{
            guard.assert();
            if(action==='submit'&&(record('request')!==row.original||record('receipt')!==null||
              !journal.claim('sent',operationId,row.digest)))fail('WALLET_CLIENT_QUERY_ONLY');
            guard.assert();
          });
          // Save the original receipt even if the user locked the account.
          if(action==='lookup')journal.claim('request',operationId,row.original);
          journal.claim('receipt',operationId,canonicalJSON(receipt));
          status='received';
        }catch(e){
          if(e.code==='WALLET_CLIENT_QUERY_ONLY')throw e;
          if(action==='submit'&&!record('sent'))fail(missing);
          status=ack?'previously-received':'unknown';
        }
        if((await load()).original!==row.original)fail('WALLET_CLIENT_CHANGED');
      }
      guard.assert();
      return Object.freeze({account:guard.account,address:body.identity.account,networkId:clientNetwork,
        binding:body.publicBindingSHA256,operationId,status,available,isolated,registered:false,authorized:false});
    }finally{busy.delete(operationId);}
  };
}
