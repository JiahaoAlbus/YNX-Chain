// Dedicated test emulator only. Forward a single bounded account GET to the
// frozen four-validator loopback gateway. No other HTTP requests are allowed.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync, lstatSync} from "node:fs";
import {createConnection} from "node:net";
import {createInterface} from "node:readline";
import {createServer} from "node:tls";
import {directBinding, emulatorTLS} from "./prepare-direct-ledger.mjs";

const [config,digest,certificate,certificateDigest,key]=process.argv.slice(2);
assert.equal(process.argv.length,7);
const raw=readFileSync(config);
directBinding(raw,digest);
const {port,...pins}=JSON.parse(raw);
assert.ok(port>=38012 && port<47992);
const leaf=readFileSync(certificate);
emulatorTLS(leaf,certificateDigest);
const keyFile=lstatSync(key);
assert.ok(keyFile.isFile() && keyFile.uid===process.getuid() && (keyFile.mode & 0o077)===0);
const pem="-----BEGIN CERTIFICATE-----\n"+leaf.toString("base64").match(/.{1,64}/g).join("\n")+"\n-----END CERTIFICATE-----\n";
const active=new Set();
const server=createServer({key:readFileSync(key),cert:pem,minVersion:"TLSv1.2",handshakeTimeout:5000},peer=>{
  const close=()=>peer.destroy();
  let request="",upstream;
  peer.once("close",()=>upstream?.destroy());
  peer.on("error",close);
  peer.setTimeout(5500,close);
  peer.on("data",chunk=>{
    if(upstream || request.length+chunk.length>1024 || chunk.some(byte=>byte>127))return close();
    request+=chunk.toString("ascii");
    if(!request.includes("\r\n\r\n"))return;
    const owner=/^GET \/accounts\/(0x[0-9a-f]{40})\//.exec(request)?.[1];
    const path="/accounts/"+owner+"/committed-observation?"+new URLSearchParams(pins);
    const expected="GET "+path+" HTTP/1.0\r\nHost: 10.0.2.2:"+(port+1)+"\r\nAccept: application/json\r\nConnection: close\r\n\r\n";
    if(!owner||request!==expected)return close();
    console.log("GET original committed observation");
    const hash=createHash("sha256");
    upstream=createConnection({host:"127.0.0.1",port});
    upstream.on("error",close);
    upstream.on("data",bytes=>hash.update(bytes));
    upstream.once("end",()=>console.log("Gateway HTTP SHA-256",hash.digest("hex")));
    upstream.pipe(peer);
    upstream.write(request);
  });
});
server.on("connection",socket=>{active.add(socket);socket.once("close",()=>active.delete(socket));});
server.on("tlsClientError",()=>console.log("TLS aborted before account GET"));
await new Promise((resolve,reject)=>server.once("error",reject).listen(port+1,"127.0.0.1",resolve));
console.log("READY: lab TLS on loopback",port+1,"certificate",certificateDigest);
const lines=createInterface({input:process.stdin,terminal:false});
for(const signal of ["SIGINT","SIGTERM","SIGHUP"])process.once(signal,()=>lines.close());
try{for await(const command of lines)if(command==="stop")break;}
finally{
  lines.close();
  for(const socket of active)socket.destroy();
  await new Promise(resolve=>server.close(resolve));
}
