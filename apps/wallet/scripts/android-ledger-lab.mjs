// Developer emulator only. The reviewed desktop launcher generates the three
// independent pins, starts four disposable validators and freezes mutations.
// No account secret or credential is accepted. No response body is invented.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync,realpathSync} from "node:fs";
import {createConnection,createServer} from "node:net";
import {createInterface} from "node:readline";
import {pathToFileURL} from "node:url";

const [serial,address,launcher,generator,binaries]=process.argv.slice(2);
assert.match(serial,/^emulator-\d+$/);
assert.match(address,/^ynx1[023456789acdefghjklmnpqrstuvwxyz]{38}$/);
const sha=file=>createHash("sha256").update(readFileSync(file)).digest("hex");
const file=realpathSync(launcher);
assert.equal(sha(file),"783c151592ec795275b3e26a2114ead44ea16b946484ba87008f04f904bb100e");
const adb=(...args)=>execFileSync("adb",["-s",serial,...args],{encoding:"utf8",timeout:6000});
assert.equal(adb("emu","avd","name").split(/\r?\n/)[0],"Wallet1212");
const remote="localabstract:ynx.wallet.observer.v1";
assert.ok(!adb("reverse","--list").includes(remote));
const {start}=await import(pathToFileURL(file));
const lab=await start(address,realpathSync(generator),realpathSync(binaries));
const {port,nativeGenesisHash,cometGenesisSHA256,migrationStateHash}=JSON.parse(lab.config);
const pins=nativeGenesisHash+cometGenesisSHA256+migrationStateHash;
const query=new URLSearchParams({nativeGenesisHash,cometGenesisSHA256,migrationStateHash});
const sessions=new Set();
let delay=false,offline=false,local;
const bridge=createServer(phone=>{
  sessions.add(phone);
  const socket=()=>phone.destroy();
  let gateway;
  phone.once("close",()=>{sessions.delete(phone);gateway?.destroy()});
  phone.on("error",socket);
  phone.setTimeout(6500,socket);
  if(delay)return; // timeout: no fabricated response
  phone.write(pins);
  let request="";
  phone.on("data",chunk=>{
    if(gateway || request.length+chunk.length>1024 || chunk.some(c=>c>127))return socket();
    request+=chunk.toString("ascii");
    if(!request.includes("\r\n\r\n"))return;
    const owner=/^GET \/accounts\/(0x[0-9a-f]{40})\//.exec(request)?.[1];
    if(!owner || request!=="GET /accounts/"+owner+"/committed-observation?"+query+" HTTP/1.0\r\nHost: 127.0.0.1\r\nAccept: application/json\r\nConnection: close\r\n\r\n")return socket();
    const hash=createHash("sha256");
    gateway=createConnection({host:"127.0.0.1",port});
    gateway.on("error",socket);
    gateway.on("data",chunk=>hash.update(chunk));
    gateway.once("end",()=>console.log("Gateway HTTP SHA-256",hash.digest("hex")));
    gateway.pipe(phone);
    gateway.write(request);
  });
});
try{
  await new Promise((ok,fail)=>bridge.once("error",fail).listen(0,"127.0.0.1",ok));
  local="tcp:"+bridge.address().port;
  adb("reverse","--no-rebind",remote,local);
  console.log("READY: four validators and GET-only bridge. Commands: offline, reconnect, stall, resume, stop");
  const terminal=createInterface({input:process.stdin});
  process.once("SIGTERM",()=>terminal.close());
  process.once("SIGINT",()=>terminal.close());
  for await(const cmd of terminal){
    if(cmd==="stop"){terminal.close();break;}
    if(cmd==="offline"&&!offline){await lab.offline();offline=true;}
    else if(cmd==="reconnect"&&offline){await lab.reconnect();offline=false;}
    else if(cmd==="stall"||cmd==="resume")delay=cmd==="stall";
    else continue;
    console.log("Gateway",offline?"offline":"connected","bridge",delay?"stalled":"active");
  }
}finally{
  process.stdin.pause();
  try{
    if(local && adb("reverse","--list").trim().split(/\r?\n/).some(line=>line.endsWith(remote+" "+local)))
      adb("reverse","--remove",remote);
  }finally{
    for(const session of sessions)session.destroy();
    bridge.close();
    await lab.stop();
    console.log("Stopped own isolated ledger");
  }
}
