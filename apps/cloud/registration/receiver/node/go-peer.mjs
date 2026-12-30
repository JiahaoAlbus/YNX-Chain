// Public cross-language wire test only. Never used by the installed operator.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect} from 'node:net';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [build,path,mode]=process.argv.slice(2);
assert.notEqual(process.getuid(),0);
const observe=createRequire(import.meta.url)(build+'/e11-peer.node');
const {captureSelection,exchange}=await import(pathToFileURL(build+'/wire.mjs'));
const {createReservationInspector}=await import(pathToFileURL(build+'/operator.mjs'));
const id=mode==='wrong-id'?'PUBLIC-other':'PUBLIC-IDE<&>';
const hash=b=>createHash('sha256').update(b).digest();
const digest=hash(id);
const review=hash(Buffer.concat([Buffer.from('YNX-E11-INSTALL-REVIEW/v1\0'),digest,Buffer.alloc(160)]));
if(mode==='wrong-review')review[0]^=1;
const selection=captureSelection({requestId:id,requestIdSHA256:digest.toString('hex'),reviewSHA256:review.toString('hex')});
const c=connect(path);
await once(c,'connect');
const signal=AbortSignal.timeout(4000);
try{
 if(mode==='host-recovery'){
  const chunks=[];
  for await(const chunk of c)chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks),Buffer.alloc(0));
 }else{
 const peer=observe(c._handle.fd);
 assert.equal(peer.readUInt32BE(),process.getuid());
 if(mode==='operator'){
  let released=0;
  const inspect=createReservationInspector(async()=>({socket:c,
    installer:{auditSHA256:peer.subarray(24).toString('hex'),cdhash:peer.subarray(4,24).toString('hex')},
    assertCurrent:async()=>true,release:async()=>{released++}}));
  await assert.rejects(inspect({},selection,{signal}),/Installer observation unavailable/);
  assert.equal(released,1);
 }else{
  let checks=0;
  const pending=exchange(c,selection,async()=>{
    assert.deepEqual(observe(c._handle.fd),peer);
    if(++checks===2&&mode==='withdraw')throw Error('withdrawn');
  },signal);
  if(mode==='unknown'){
   assert.deepEqual(await pending,{...selection,recovery:'unknown'});
   assert.equal(checks,2);
  }else{
   await assert.rejects(pending,mode==='withdraw'?/withdrawn/:/Unconfirmed E11 reservation/);
   assert.equal(checks,mode==='withdraw'?2:1);
  }
 }
}}finally{c.destroy()}
