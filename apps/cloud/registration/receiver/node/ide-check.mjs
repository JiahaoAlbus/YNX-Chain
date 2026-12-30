// Run only the pinned PUBLIC P03 gateway test in a fresh private directory.
// The IDE fixture still owns its SQLite, independent review controls and signer spy.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const [project,out]=process.argv.slice(2);
const file=resolve(project,'services/codeoss-service/test/cloud-deployment-v2-review.test.mjs');
const original=readFileSync(file,'utf8');
assert.equal(createHash('sha256').update(original).digest('hex'),'18098e37bc669d70c793edf6271cbf8c2c27429b33ae5fc41d60045193a3a88b');
const generated=original.replace(/from '(\.\.?\/[^']+)'/g,(_,rel)=>'from '+JSON.stringify(pathToFileURL(resolve(dirname(file),rel)).href))
 .replace('inspector.override(value)','inspector.override(value,admission,selection,signal)')
 .replace("h.inspector.override=()=>{throw Object.assign(Error('PRIVATE_FIXTURE'),{code:'ECONNRESET'});};",`
 const {createReservationInspector}=await import('./build/operator.mjs');
 const {createRequire}=await import('node:module');
 const observe=createRequire(import.meta.url)('./build/e11-peer.node');
 let released=0,denied=0;
 const inspect=createReservationInspector(async(admission,selection)=>{
   const socket=await startPublicPeer(t);
   const facts=observe(socket._handle.fd);
   assert.notEqual(facts.readUInt32BE(),0);
   return {socket,installer:{auditSHA256:facts.subarray(24).toString('hex'),cdhash:facts.subarray(4,24).toString('hex')},
      assertCurrent:async()=>true,release:async()=>{released++}};
 });
 h.inspector.override=async(_,admission,selection,signal)=>{
   try{return await inspect(admission,selection,{signal})}
   catch(e){if(e.message==='Installer observation unavailable')denied++;throw e}
 };`)
 .replace('delete h.inspector.override;\n assert.equal((await read()).recovery', 'assert.equal(denied,2);assert.equal(released,2);delete h.inspector.override;\n assert.equal((await read()).recovery');
assert.ok(generated.includes('assert.equal(denied,2)'));
const testPath=join(out,'gateway.test.mjs');
writeFileSync(testPath,generated+`
test('interrupted reservation lookup times out, preserves the original ID and bars signing during drain',async t=>{
 const {createReservationInspector}=await import('./build/operator.mjs');
 const h=await installGateway(t);
 const late=Promise.withResolvers();
 let calls=0,releases=0;
 const inspect=createReservationInspector(()=>{calls++;return late.promise});
 h.inspector.override=(_,admission,selection,signal)=>inspect(admission,selection,{signal});
 const match={code:'deployment_reservation_unknown',status:503,requestId:id,recovery:'unknown'};
 try{
  await assert.rejects(h.owner.inspectSignerReservation(h.projectHandle,id,h.opts),match);
  await assert.rejects(h.owner.signPrepared(h.projectHandle,id,h.opts),match);
  assert.equal(calls,1);
  assert.deepEqual(h.calls,[]);
  assert.deepEqual(await h.owner.reviewPrepared(h.projectHandle,id),h.first);
 }finally{
  late.resolve({release(){releases++}});
  await new Promise(resolve=>setImmediate(resolve));
 }
 assert.equal(releases,1);
 assert.equal(calls,1);
 assert.deepEqual(h.calls,[]);
});
async function startPublicPeer(t){
 const {spawn}=await import('node:child_process');
 const {mkdtemp,rm}=await import('node:fs/promises');
 const {once}=await import('node:events');
 const {connect}=await import('node:net');
 const dir=await mkdtemp('/private/tmp/ide-peer-');
 const child=spawn(process.execPath,['-e',"const s=require('node:net').createServer(c=>{c.on('data',()=>process.exit(7));c.on('close',()=>s.close())});s.listen(process.argv[1],()=>console.log('ready'))",dir+'/s'],{timeout:5000});
 const exit=once(child,'exit');
 t.after(async()=>{const [code]=await exit;await rm(dir,{recursive:true,force:true});assert.equal(code,0)});
 await once(child.stdout,'data');
 const socket=connect(dir+'/s');
 await once(socket,'connect');
 return socket;
}
`,{flag:'wx',mode:0o600});
const result=spawnSync(process.execPath,['--test','--test-name-pattern=^interrupted reservation lookup',testPath],{encoding:'utf8',timeout:30000});
process.stdout.write(result.stdout);process.stderr.write(result.stderr);
assert.equal(result.status,0);
assert.match(result.stdout,/pass 2\b/);
assert.equal(readFileSync(file,'utf8'),original);
