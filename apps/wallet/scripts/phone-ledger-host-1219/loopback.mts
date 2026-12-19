// Deliberately restricted to 127.0.0.1. Exercise the real local ledger through
// the phone service transport without making a LAN socket or approving a user.
import {connect,checkServerIdentity} from "node:tls";
import {once} from "node:events";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {accountServer,exchange,readReply} from "./host.mjs";
import {loadHost} from "./prepare.mjs";
import {LabObservations} from "../../src/chain/isolatedAccount.ts";
import {WalletOperationLifecycle} from "../../src/security/operationLifecycle.ts";

const [root,review,a,b]=process.argv.slice(2);
assert(a && b && a!==b);
const host=loadHost(root,review), row=host.receipt;
const server=accountServer(host,socket=>{
  exchange(socket,row,()=>{
    host.checkAddress();
    return socket.remoteAddress==="127.0.0.1" && Date.now()<row.expires;
  });
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
const port=server.address().port;
const pins=row.nativeGenesisHash+row.cometGenesisSHA256+row.migrationStateHash;
const bridge={
  async observe(owner:string) {
    const tls=connect({port,host:"127.0.0.1",ca:host.cert,allowPartialTrustChain:true,
      minVersion:"TLSv1.2",rejectUnauthorized:true,
      checkServerIdentity:(_,cert)=>checkServerIdentity(row.host,cert)});
    tls.setTimeout(4500,()=>tls.destroy(new Error("loopback timeout")));
    try{
      await once(tls,"secureConnect");
      assert(tls.authorized && createHash("sha256").update(tls.getPeerCertificate().raw).digest("hex")===row.leafSHA256);
      const path="/accounts/"+owner+"/committed-observation?nativeGenesisHash="+row.nativeGenesisHash+
        "&cometGenesisSHA256="+row.cometGenesisSHA256+"&migrationStateHash="+row.migrationStateHash;
      tls.write("GET "+path+" HTTP/1.0\r\nHost: "+row.host+":"+row.port+"\r\nAccept: application/json\r\nConnection: close\r\n\r\n");
      const parts=[];
      for await(const part of tls) parts.push(part);
      const wire=readReply(Buffer.concat(parts));
      assert(wire,"No complete committed observation");
      return {value:JSON.parse(wire.subarray(wire.indexOf("\r\n\r\n")+4).toString()),pins};
    }finally{tls.destroy()}
  }
};
try{
  const observations=new LabObservations();
  const life=new WalletOperationLifecycle();
  for(const account of [a,b]){
    life.setAccount(account);
    const lease=life.scope().begin({requireUnlocked:false});
    try {
      const {owner,absent,height,appHash,balance,nonce}=await observations.read(bridge,lease);
      console.log(JSON.stringify({transport:"loopback",device:false,authorized:false,
        leaf:row.leafSHA256,owner,absent,height,appHash,balance,nonce}));
    }finally{lease.finish();}
  }
}finally{server.close();}
