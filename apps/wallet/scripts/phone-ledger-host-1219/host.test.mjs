import {test} from "node:test";
import assert from "node:assert/strict";
import {addressOf,isPeer} from "./prepare.mjs";
import {readRequest,readReply} from "./host.mjs";

const row={host:"192.168.13.3",prefix:"24",port:43820,
  nativeGenesisHash:"a".repeat(64),cometGenesisSHA256:"b".repeat(64),migrationStateHash:"c".repeat(64)};
const request="GET /accounts/0x"+"13".repeat(20)+"/committed-observation?nativeGenesisHash="+row.nativeGenesisHash+
  "&cometGenesisSHA256="+row.cometGenesisSHA256+"&migrationStateHash="+row.migrationStateHash+
  " HTTP/1.0\r\nHost: 192.168.13.3:43820\r\nAccept: application/json\r\nConnection: close\r\n\r\n";
test("Wi-Fi peer is a different local unicast endpoint on the exact configured subnet",()=>{
  const iface={family:"IPv4",internal:false,address:row.host,cidr:row.host+"/24"};
  assert.deepEqual(addressOf("en0",{en0:[iface]}),{host:row.host,prefix:"24"});
  assert.throws(()=>addressOf("en0",{en0:[iface,iface]}));
  assert(isPeer(row,"192.168.13.129"));
  for(const ip of [row.host,"192.168.13.255","192.168.13.0","192.168.12.1","::1","0.0.0.0","127.0.0.1","::ffff:192.168.13.4","192.168.13.01"]) {
    assert.equal(isPeer(row,ip),false);
  }
});
test("one exact original account observation only",()=>{
  assert.deepEqual(readRequest(row,Buffer.from(request)),Buffer.from(request));
  for(const other of [request+request,request.slice(0,-1),request.replace("GET","POST"),
    request.replace("observation","transfer"),request.replace("13".repeat(20),"00".repeat(20)),
    request.replace("192.168.13.3","localhost"),request.replace("43820","43821"),request.replace("aa","ba"),
    request.replace("Host:", "X-Header: extra\r\nHost:"),request.replace("HTTP/1.0","HTTP/1.1")]){
    assert.equal(readRequest(row,Buffer.from(other)),undefined);
  }
});
test("bounded ledger-only replies, no upstream headers or upstream errors",()=>{
  const wire="HTTP/1.0 200 OK\r\nX-Server: example\r\nContent-Length: 2\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n{}";
  const read=readReply(Buffer.from(wire)).toString();
  assert(!read.includes("example"));
  assert(read.endsWith("\r\n\r\n{}"));
  for(const other of [wire+"a",wire.replace("200","503"),wire.replace("no-store","public"),
    wire.replace("X-Server","Transfer-Encoding"),wire.replace("json","xml"),wire.repeat(5),wire.replace("{}","x".repeat(16385))]){
    assert.equal(readReply(Buffer.from(other)),undefined);
  }
});
