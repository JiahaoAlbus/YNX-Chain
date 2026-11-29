import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Duplex, PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { attach, installBackend, installInheritedBackend, OPEN, DATA, END, MAX_FRAME } = require('../../ynx-workbench/lib/windows-http-stream-bridge.cjs');
function frame(kind,id,value=Buffer.alloc(0)){const h=Buffer.alloc(9);h[0]=kind;h.writeUInt32BE(id,1);h.writeUInt32BE(value.length,5);return Buffer.concat([h,value]);}
function fixture(server){
 const inbound=new PassThrough(),outbound=new PassThrough(),pipe=Duplex.from({writable:outbound,readable:inbound});
 const bridge=attach(server,pipe);let bytes=Buffer.alloc(0),waiting=[];
 outbound.on('data',chunk=>{bytes=Buffer.concat([bytes,chunk]);while(bytes.length>=9&&bytes.length>=9+bytes.readUInt32BE(5)){const n=bytes.readUInt32BE(5),row={kind:bytes[0],id:bytes.readUInt32BE(1),data:bytes.subarray(9,9+n)};bytes=bytes.subarray(9+n);const resolve=waiting.shift();if(resolve)resolve(row);else queued.push(row);}});
 const queued=[];return {inbound,bridge,next(){return queued.length?Promise.resolve(queued.shift()):new Promise(resolve=>waiting.push(resolve));}};
}
test('real Node HTTP server receives a framed inherited connection and returns its response',async()=>{
 const server=http.createServer((req,res)=>{assert.equal(req.url,'/project');res.writeHead(200,{'content-type':'text/plain'});res.end('original project');});
 const f=fixture(server);f.inbound.write(Buffer.concat([frame(OPEN,1),frame(DATA,1,Buffer.from('GET /project HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'))]));
 let output='';for(let i=0;i<10;i++){const row=await f.next();assert.equal(row.id,1);if(row.kind===DATA)output+=row.data.toString();if(row.kind===END)break;}
 assert.match(output,/HTTP\/1\.1 200 OK/);assert.match(output,/original project/);f.bridge.close();server.close();
});
test('oversized or invalid inherited frames close the transport',async()=>{
 const f=fixture(http.createServer());const header=Buffer.alloc(9);header[0]=DATA;header.writeUInt32BE(1,1);header.writeUInt32BE(MAX_FRAME+1,5);
 f.inbound.write(header);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.inbound.destroyed,true);
});
test('several individually bounded frames in one chunk reach the original HTTP request',async()=>{
 const body=Buffer.alloc(180000,0x61);let received=0;
 const server=http.createServer((req,res)=>{req.on('data',part=>received+=part.length);req.on('end',()=>res.end('received:'+received));});const f=fixture(server);
 const head=Buffer.from('POST /large HTTP/1.1\r\nHost: localhost\r\nContent-Length: '+body.length+'\r\nConnection: close\r\n\r\n');
 const frames=[frame(OPEN,1),frame(DATA,1,Buffer.concat([head,body.subarray(0,59000)])),frame(DATA,1,body.subarray(59000,119000)),frame(DATA,1,body.subarray(119000))];
 try{
  f.inbound.write(Buffer.concat(frames));let output='';
  for(let i=0;i<10;i++){let timer;const row=await Promise.race([f.next(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('HTTP response unavailable')),1000);})]).finally(()=>clearTimeout(timer));if(row.kind===DATA)output+=row.data.toString();if(row.kind===END)break;}
  assert.equal(received,body.length);assert.match(output,/received:180000/);assert.equal(f.inbound.destroyed,false);
 }finally{f.bridge.close();server.close();}
});
test('a large coalesced request survives a temporarily paused HTTP consumer',async()=>{
 const body=Buffer.alloc(512000,0x62);let received=0;
 const server=http.createServer((req,res)=>{req.pause();setTimeout(()=>req.resume(),25);req.on('data',part=>received+=part.length);req.on('end',()=>res.end('received:'+received));});const f=fixture(server);
 const head=Buffer.from('POST /slow HTTP/1.1\r\nHost: localhost\r\nContent-Length: '+body.length+'\r\nConnection: close\r\n\r\n');const frames=[frame(OPEN,1),frame(DATA,1,head)];
 for(let at=0;at<body.length;at+=60000)frames.push(frame(DATA,1,body.subarray(at,at+60000)));
 try{
  f.inbound.write(Buffer.concat(frames));let output='';
  for(let i=0;i<10;i++){let timer;const row=await Promise.race([f.next(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('HTTP response unavailable')),1000);})]).finally(()=>clearTimeout(timer));if(row.kind===DATA)output+=row.data.toString();if(row.kind===END)break;}
  assert.equal(received,body.length);assert.match(output,/received:512000/);assert.equal(f.inbound.destroyed,false);
 }finally{f.bridge.close();server.close();}
});
test('independent HTTP connections remain distinct across fragmented frames',async()=>{
 const server=http.createServer((req,res)=>{res.end(req.url);});const f=fixture(server);
 const all=Buffer.concat([frame(OPEN,1),frame(DATA,1,Buffer.from('GET /one HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n')),frame(OPEN,2),frame(DATA,2,Buffer.from('GET /two HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'))]);
 f.inbound.write(all.subarray(0,7));f.inbound.write(all.subarray(7));const output=new Map([[1,''],[2,'']]);let ended=0;
 while(ended<2){const row=await f.next();assert.ok(output.has(row.id));if(row.kind===DATA)output.set(row.id,output.get(row.id)+row.data.toString());if(row.kind===END)ended++;}
 assert.match(output.get(1),/\/one/);assert.match(output.get(2),/\/two/);f.bridge.close();server.close();
});
test('HTTP upgrade retains the same bidirectional connection',async()=>{
 const server=http.createServer();server.on('upgrade',(_req,socket)=>{socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: test\r\n\r\n');socket.on('data',chunk=>socket.end('echo:'+chunk));});
 const f=fixture(server);f.inbound.write(Buffer.concat([frame(OPEN,7),frame(DATA,7,Buffer.from('GET /rpc HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: test\r\n\r\n'))]));
 let row=await f.next();assert.equal(row.id,7);assert.match(row.data.toString(),/101 Switching Protocols/);
 f.inbound.write(frame(DATA,7,Buffer.from('ping')));let output='';for(let i=0;i<4;i++){row=await f.next();assert.equal(row.id,7);if(row.kind===DATA)output+=row.data.toString();if(row.kind===END)break;}
 assert.equal(output,'echo:ping');f.bridge.close();server.close();
});
test('backend installation starts contributions on an unbound server and requires the inherited endpoint',async()=>{
 const inbound=new PassThrough(),outbound=new PassThrough(),pipe=Duplex.from({writable:outbound,readable:inbound});let started=0,settled=0;
 class Backend { async start(){throw Error('TCP listener must not start');} }
 const restore=installBackend(Backend,pipe);const backend=new Backend();
 backend.app=(_req,res)=>res.end('bound');backend.contributionsProvider={getContributions:()=>[{onStart(server){started++;assert.equal(server.listening,false);}}]};
 backend.measureContribution=(_contribution,_name,operation)=>operation();backend.settlementContext={armAllSettled(){settled++;}};
 const server=await backend.start();assert.equal(server.listening,false);assert.equal(started,1);assert.equal(settled,1);
 let received=Buffer.alloc(0);outbound.on('data',chunk=>received=Buffer.concat([received,chunk]));
 inbound.write(Buffer.concat([frame(OPEN,1),frame(DATA,1,Buffer.from('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'))]));
 await new Promise(resolve=>setImmediate(resolve));assert.match(received.toString(),/bound/);
 server.emit('close');restore();await assert.rejects(new Backend().start(),/TCP listener/);
 assert.throws(()=>installInheritedBackend({}),/unavailable/);
});
