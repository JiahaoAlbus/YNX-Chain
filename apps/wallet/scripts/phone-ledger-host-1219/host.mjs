// Short-lived, single Wi-Fi peer lab. The only upstream is the pinned loopback
// account observer. This is a read transport and confers no device identity.
import assert from "node:assert/strict";
import {createConnection} from "node:net";
import {createServer} from "node:tls";
import {createInterface} from "node:readline";
import {performance} from "node:perf_hooks";
import {isPeer,loadHost} from "./prepare.mjs";

const maximumLifetime = 15*60_000;
const requestLifetime = 4000;
const acceptLimit = 80;
const pinnedFields = ["nativeGenesisHash","cometGenesisSHA256","migrationStateHash"];
export function readRequest(row, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length>1024) return;
  const account = /^GET \/accounts\/(0x[0-9a-f]{40})\//.exec(bytes.toString("latin1"))?.[1];
  if (!account || /^0x0+$/.test(account)) return;
  const query = pinnedFields.map(field => field+"="+row[field]).join("&");
  const target = "/accounts/"+account+"/committed-observation?"+query;
  const request = Buffer.from("GET "+target+" HTTP/1.0\r\nHost: "+row.host+":"+row.port+
    "\r\nAccept: application/json\r\nConnection: close\r\n\r\n","ascii");
  if (bytes.equals(request)) return request;
}

// Match the consuming LedgerObserver. Do not expose upstream errors, unrelated
// response headers, redirect targets, connection data or unbounded payloads.
export function readReply(bytes) {
  if(!Buffer.isBuffer(bytes) || bytes.length>4096+16384) return;
  const end=bytes.indexOf("\r\n\r\n");
  if(end<0 || end+4>4096) return;
  const body=bytes.subarray(end+4);
  if(!body.length || body.length>16384 || body.some(x=>x>127)) return;
  const [status,...rows]=bytes.subarray(0,end).toString("latin1").split("\r\n");
  if(status!=="HTTP/1.0 200 OK") return;
  const fields=new Map();
  for (const header of rows) {
    const match=/^([a-zA-Z0-9-]+): ([ -~]+)$/.exec(header);
    if(!match) return;
    const key=match[1].toLowerCase();
    if(fields.has(key)) return;
    fields.set(key,match[2]);
  }
  if(fields.has("content-encoding") || fields.has("transfer-encoding") ||
    fields.get("content-length")!==String(body.length) || fields.get("cache-control")!=="no-store" ||
    fields.get("content-type")?.split(";")[0]!=="application/json") return;
  return Buffer.concat([Buffer.from("HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n"+
    "Cache-Control: no-store\r\nContent-Length: "+body.length+"\r\nConnection: close\r\n\r\n"),body]);
}

export function exchange(socket, row, current) {
  let upstream, content=Buffer.alloc(0), reply=Buffer.alloc(0), closed=false;
  const until=performance.now()+requestLifetime;
  function close() {
    if (closed) return;
    closed=true;
    clearTimeout(timeout);
    upstream?.destroy();
    socket.destroy();
  }
  const timeout=setTimeout(close, requestLifetime);
  function valid() {
    try {return !closed && performance.now()<until && current()===true;}
    catch {return false;}
  }
  socket.on("close",close).on("error",close);
  socket.on("data",part=>{
    if(!valid() || upstream || content.length+part.length>1024) return close();
    content=Buffer.concat([content,part]);
    if(!content.includes("\r\n\r\n")) return;
    const expected=readRequest(row,content);
    if(!expected) return close();
    upstream=createConnection({host:"127.0.0.1",port:row.port-1,family:4});
    upstream.on("error",close).once("connect",()=>{
      if(!valid()) return close();
      upstream.write(expected);
    }).on("data",part=>{
      if(!valid() || reply.length+part.length>20480) return close();
      reply=Buffer.concat([reply,part]);
    }).once("end",()=>{
      const body=readReply(reply);
      if(!valid() || !body) return close();
      socket.end(body);
    }).once("close",()=>{if(!socket.writableEnded)close();});
  });
}

export function accountServer(host,respond) {
  return host.withKey(key=>createServer({key,cert:host.cert,minVersion:"TLSv1.2",maxVersion:"TLSv1.3",
    handshakeTimeout:3000,sessionTimeout:1},respond));
}
export async function serve(root, expected, peer) {
  const host=loadHost(root,expected);
  const {receipt:row}=host;
  assert(isPeer(host.row,peer) && peer!=="10.0.2.2");
  const start=Date.now(), clock=performance.now();
  const stopAt=Math.min(row.expires,start+maximumLifetime);
  let active=true, total=0;
  const live=new Set();
  function valid() {
    const now=Date.now();
    if(!active || now<start || now<row.issued || now>=stopAt || performance.now()-clock>=maximumLifetime) return false;
    try {host.checkAddress();return true;} catch {return false;}
  }
  function matches(socket) {
    return socket.localAddress===row.host && socket.localPort===row.port && socket.remoteAddress===peer && valid();
  }
  assert(valid());
  const server=accountServer(host,socket=>{
    if(!matches(socket)) return socket.destroy();
    socket.disableRenegotiation();
    exchange(socket,row,()=>matches(socket));
  });
  server.maxConnections=4;
  server.prependListener("connection",raw=>{
    if(!matches(raw) || ++total>acceptLimit) return raw.destroy();
    live.add(raw);
    raw.once("close",()=>live.delete(raw)).on("error",()=>raw.destroy());
  });
  await new Promise((resolve,reject)=>{
    server.once("error",reject);
    server.listen({host:row.host,port:row.port,exclusive:true},()=>{
      server.off("error",reject);
      resolve();
    });
  });
  const timer=setInterval(()=>{if(!valid() || total>acceptLimit) stop();},500);
  function stop() {
    if(!active) return;
    active=false;
    clearInterval(timer);
    server.close();
    for(const raw of live) raw.destroy();
  }
  server.on("error",stop);
  if(!valid()) { stop(); throw Error("Network not current"); }
  return {stop,server,stopAt};
}

if(import.meta.main){
  try {
    assert.equal(process.argv.length,5);
    const {stop,server,stopAt}=await serve(...process.argv.slice(2));
    const input=createInterface({input:process.stdin,terminal:false});
    console.log(JSON.stringify({state:"READY",expires:new Date(stopAt),accountReadOnly:true}));
    input.on("line",line=>{if(line==="stop")stop();}).once("close",stop);
    process.once("SIGINT",stop).once("SIGTERM",stop);
    server.once("close",()=>{input.close();process.stdin.pause();console.log("CLOSED");});
  } catch(e) {
    console.error(JSON.stringify({state:"UNAVAILABLE",cause:e.code??"CHECK"}));
    process.exitCode=1;
  }
}
