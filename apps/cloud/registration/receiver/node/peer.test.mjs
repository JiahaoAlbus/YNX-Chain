import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {connect} from 'node:net';

const root=process.env.E11_DEVELOPMENT_BUILD;
const manifest=JSON.parse(readFileSync(root+'/BUILD.json'));
const hash=b=>createHash('sha256').update(b).digest('hex');
for(const file of ['e11-peer.node','wire.mjs','operator.mjs'])
 assert.equal(hash(readFileSync(root+'/'+file)),manifest.files[file]);
const observe=createRequire(import.meta.url)(root+'/e11-peer.node');
const {createReservationInspector}=await import(pathToFileURL(root+'/operator.mjs'));
const {captureSelection,exchange}=await import(pathToFileURL(root+'/wire.mjs'));
const selection=captureSelection({requestId:'PUBLIC-operation',requestIdSHA256:hash('PUBLIC-operation'),reviewSHA256:hash('PUBLIC-review')});
const child=`
const net=require('node:net');
const [path,mode]=process.argv.slice(1);
const server=net.createServer(c=>{
 c.on('error',()=>{});
 let data=Buffer.alloc(0);
 c.on('data',b=>{
  data=Buffer.concat([data,b]);
  if(data.length===72){
   if(data.subarray(0,8).toString()!=='E11READ2')process.exit(2);
   let r={requestId:'PUBLIC-operation',requestIdSHA256:data.subarray(8,40).toString('hex'),reviewSHA256:data.subarray(40).toString('hex'),recovery:'unavailable'};
   if(mode==='drift')r.reviewSHA256='0'.repeat(64);
   if(mode==='extra')r.authorized=true;
   if(mode==='stall')return;
   if(mode==='large'){c.end(Buffer.alloc(4097));return}
   const line=JSON.stringify(r)+String.fromCharCode(10);
   c.write(line.slice(0,10));setTimeout(()=>c.write(line.slice(10)),5);
  }else if(data.length===73&&data[72]===6)c.end(Buffer.from(mode==='lost'?[]:mode==='trailing'?[6,6]:[6]));
 });
 c.on('close',()=>{console.log(data.length);server.close()});
});
server.listen(path,()=>console.log('ready'));
`;
async function withPeer(mode,fn){
 const dir=mkdtempSync('/private/tmp/e11-node-'),path=dir+'/s';
 const proc=spawn(process.execPath,['-e',child,path,mode],{stdio:['ignore','pipe','inherit'],timeout:9000});
 const exit=once(proc,'exit');
 let socket;
 try{
  await once(proc.stdout,'data');
  socket=connect(path);
  await once(socket,'connect');
  const count=once(proc.stdout,'data');
  await fn(socket);
  assert.equal(Number(String((await count)[0]).trim()),mode==='root'?0:mode==='ok'||mode==='lost'||mode==='trailing'?73:72);
  assert.equal((await exit)[0],0);
 }finally{socket?.destroy();if(proc.exitCode===null)proc.kill();await exit;rmSync(dir,{recursive:true,force:true})}
}
test('real peer audit and code identity stay stable, non-root gets no request',async()=>{
 assert.notEqual(process.getuid(),0);
 assert.throws(()=>observe(-1));
 await withPeer('root',async socket=>{
  const facts=observe(socket._handle.fd);
  assert.equal(facts.readUInt32BE(),process.getuid());
  assert.deepEqual(observe(socket._handle.fd),facts);
  let released=0;
  const inspect=createReservationInspector(async()=>({socket,
   installer:{auditSHA256:facts.subarray(24).toString('hex'),cdhash:facts.subarray(4,24).toString('hex')},
   assertCurrent:async()=>true,release:async()=>{released++}}));
  await assert.rejects(inspect({},selection,{signal:AbortSignal.timeout(3000)}),/unavailable/);
  assert.equal(released,1);
 });
});
for(const mode of ['ok','drift','extra','large','withdraw','lost','trailing','stall']){
 test('unprivileged framing only '+mode,async()=>{
  await withPeer(mode,async socket=>{
   let checks=0;
   const read=exchange(socket,selection,async()=>{
    checks++;
    if(mode==='withdraw'&&checks===2)throw Error('withdrawn');
   },AbortSignal.timeout(mode==='stall'?150:3000));
   if(mode==='ok'){
    assert.deepEqual(await read,{...selection,recovery:'unavailable'});
    assert.equal(checks,2);
   }else await assert.rejects(read);
  });
 });
}
