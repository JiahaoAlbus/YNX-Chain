import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {EventEmitter} from 'node:events';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fixture as exportFixture,original,binding,row} from './helpers/pq-host-export.mjs';
import {PQFinalityEvidence} from '../src/wallet-pq-finality-evidence.mjs';
import {PQFinalityVerifierProcessKernel} from '../src/wallet-pq-verifier-process.mjs';
import {createPQFinalityVerification} from '../src/wallet-pq-finality-verification.mjs';
import {readPQFinalityVerifierEvidence} from '../src/wallet-pq-verifier-restore.mjs';
import {runInNewContext} from 'node:vm';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {pqFinalityRecordGeneration} from '../src/wallet-pq-finality-record.mjs';
import {createPQHostSelectionCapture} from '../src/wallet-pq-host-selection-capture.mjs';
async function fixture(t,{createSelection=null,adoptTerminal=null}={}){
 const root=await fs.mkdtemp(path.join(tmpdir(),'wallet-host-main-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const f=exportFixture();f.encode();
 let writes=0,fault=0,hostCalls=0,proofCalls=0,selectCalls=0,locked=false,missing=false,rejected=false,afterProof=()=>{},journalFault=false,journalCalls=0,flushCalls=0;const observations=[];
 const journalFile=path.join(root,'journal.json');await fs.writeFile(journalFile,JSON.stringify({schemaVersion:9,records:[],rejections:[],resolutions:[],signedPayments:[],payProgress:[],payHistory:[],preparations:[],pqOriginals:[original],sessionOriginals:[],sessionPublications:[],pqProgress:[]}),{mode:0o600});
 const journal=new FileTransactionIntentStore({filePath:journalFile,io:{...fs,async rename(...args){if(journalFault)throw false;return fs.rename(...args);}}});
 const io={...fs,open:async(...args)=>{if(typeof args[1]==='number'&&(args[1]&constants.O_CREAT)&&++writes===fault)throw Error('PUBLIC storage refusal');return fs.open(...args);}},evidence=new PQFinalityEvidence({directory:path.join(root,'evidence'),io});
 const guard={account:binding.account,assert(){if(locked)throw Object.assign(Error('PUBLIC locked'),{code:'PUBLIC_LOCKED'});}};
 function kernel(mode){return new PQFinalityVerifierProcessKernel({mode,prepare:async input=>({executable:'/PUBLIC/not-a-real-binary',contextPath:mode==='proof'?input.contextPath:input.sourcePath,contextSha256:mode==='proof'?input.contextSha256:input.sourceSha256,stdin:input.stdin}),spawn:()=>{
  mode==='proof'?proofCalls++:hostCalls++;const child=new EventEmitter();for(const name of ['stdin','stdout','stderr']){child[name]=new EventEmitter();child[name].destroy=()=>{};}child.kill=()=>true;
  child.stdin.end=()=>queueMicrotask(()=>{child.stdout.emit('data',mode==='proof'?Buffer.from(JSON.stringify(rejected?{version:'YNX-CONSENSUS-TRANSACTION-PROOF-VERIFY-RESULT/v1',code:'PROOF_REJECTED',error:'PUBLIC rejection; not a transaction failure claim'}:row.expectedResponse)):f.encode().stdout);if(mode==='proof')afterProof();child.emit('close',mode==='proof'&&rejected?1:0,null);});return child;
 }});}
 const service=createPQFinalityVerification({evidence,adoptTerminal,createSelection:createSelection&&((o,b)=>createSelection(o,b,evidence,f)),selectSource:async()=>{selectCalls++;if(missing)throw Object.assign(Error('PUBLIC no genuine source'),{code:'PQ_HOST_SOURCE_NOT_SUPPLIED'});return f.selection;},createProducer:()=>kernel('host-producer'),createVerifier:()=>kernel('proof'),persistObservation:async(o,r)=>{journalCalls++;assert.equal(o,original);observations.push(r);return journal.savePQFinalityObservation(o,r);},flushObservation:async(o,r,g)=>{flushCalls++;g.assert();assert.equal(o,original);assert(observations.includes(r));return journal.flushPQFinalityObservation(o.account,o.hash,pqFinalityRecordGeneration(r),()=>g.assert());}});
 return {root,f,service,evidence,guard,journal,journalFile,observations,journalCounts:()=>({journalCalls,flushCalls}),journalFault:v=>{journalFault=v;},counts:()=>({hostCalls,proofCalls,selectCalls}),fault:n=>{fault=n;},lock:v=>{locked=v;},missing:()=>{missing=true;},rejectProof:()=>{rejected=true;},afterProof:fn=>{afterProof=fn;}};
}
test('Main verification orchestrates acquire/current, same original proof capture and final current without granting finality',async t=>{
 const f=await fixture(t),result=await f.service.verify(original,binding,row.request.proof,f.guard);
 assert.deepEqual(f.counts(),{selectCalls:1,hostCalls:3,proofCalls:1});assert.equal(result.operationId,original.operationId);assert.equal(result.hash,original.hash);assert.equal(result.rawStored,true);assert.equal(result.status,'verifier-result-data');
 for(const key of ['independentFinality','consensusFinality','nativeGrant','canRetry','clearsOriginal'])assert.equal(result[key],false);
 assert.doesNotMatch(JSON.stringify(result),/contextPath|sourcePath|references|nativeWire|envelope/);assert.equal(f.service.pending(),false);f.service.assertSafeToClose();
 assert.equal(result.observationStored,true);assert.equal(f.observations.length,1);assert.equal(f.observations[0].target.index,row.expectedTransaction.index);assert.equal(f.observations[0].references.manifest.kind,'verifier-result');
 const found=await f.evidence.candidates(original,binding);assert.equal(found.candidates.length,17);const ref=found.candidates.find(x=>x.kind==='verifier-result');const cold=await readPQFinalityVerifierEvidence(original,binding,f.evidence,ref);assert.equal(cold.status,'verifier-result-data');assert.equal(cold.independentFinality,false);
});
test('journal failure after complete Host/proof current keeps the same result; explicit flush never reselects or reruns',async t=>{
 const f=await fixture(t);f.journalFault(true);await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),e=>e.data?.code==='TRANSACTION_JOURNAL_WRITE_FAILED'&&e.cause===false);assert.deepEqual(f.counts(),{selectCalls:1,hostCalls:3,proofCalls:1});assert.deepEqual(f.journalCounts(),{journalCalls:1,flushCalls:0});assert.equal(f.service.pending(original),true);assert.throws(()=>f.service.assertSafeToClose());await assert.rejects(f.journal.assertPQProgressSafeToClose(),e=>e.data?.code==='PQ_FINALITY_CLOSE_UNCONFIRMED');await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard));f.journalFault(false);const saved=await f.service.save(original,binding,f.guard);assert.equal(saved.operationId,original.operationId);assert.equal(saved.saved,true);assert.deepEqual(f.journalCounts(),{journalCalls:1,flushCalls:1});assert.deepEqual(f.counts(),{selectCalls:1,hostCalls:3,proofCalls:1});f.service.assertSafeToClose();await f.journal.assertPQProgressSafeToClose();assert.equal(saved.consensusFinality,false);const cold=new FileTransactionIntentStore({filePath:f.journalFile}),stored=await cold.readPQFinalityObservations(binding.account,original.hash,()=>{});assert.equal(stored.length,1);assert.deepEqual(stored[0].storageCause,{kind:'boolean',value:false,code:null});
});
test('a second normal read-only verification retains its new evidence generation without a local-save deadlock',async t=>{
 const f=await fixture(t);const first=await f.service.verify(original,binding,row.request.proof,f.guard),second=await f.service.verify(original,binding,row.request.proof,f.guard);assert.equal(first.observationStored,true);assert.equal(second.observationStored,true);assert.deepEqual(f.counts(),{selectCalls:2,hostCalls:6,proofCalls:2});const saved=await f.journal.readPQFinalityObservations(binding.account,original.hash,()=>{});assert.equal(saved.length,2);assert.notEqual(saved[0].references.manifest.eventId,saved[1].references.manifest.eventId);assert.deepEqual(saved[0].observation,saved[1].observation);f.service.assertSafeToClose();await f.journal.assertPQProgressSafeToClose();
});
test('failed saving of the second evidence generation flushes that generation, not its already-stored predecessor',async t=>{
 const f=await fixture(t);await f.service.verify(original,binding,row.request.proof,f.guard);const first=(await f.journal.readPQFinalityObservations(binding.account,original.hash,()=>{}))[0];f.journalFault(true);await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),e=>e.cause===false);assert.equal(f.service.pending(original),true);f.journalFault(false);await f.service.save(original,binding,f.guard);const saved=await f.journal.readPQFinalityObservations(binding.account,original.hash,()=>{});assert.equal(saved.length,2);assert.deepEqual(saved[0],first);assert.deepEqual(saved[1].storageCause,{kind:'boolean',value:false,code:null});assert.deepEqual(f.counts(),{selectCalls:2,hostCalls:6,proofCalls:2});assert.deepEqual(f.journalCounts(),{journalCalls:2,flushCalls:1});f.service.assertSafeToClose();await f.journal.assertPQProgressSafeToClose();
});
test('missing original source refuses before producer or verifier construction, without an alternate supplier',async t=>{
 const f=await fixture(t);f.missing();await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),{code:'PQ_HOST_SOURCE_NOT_SUPPLIED'});
 assert.deepEqual(f.counts(),{selectCalls:1,hostCalls:0,proofCalls:0});assert.equal(f.service.pending(),false);f.service.assertSafeToClose();
});
test('Main retains PUBLIC selector-owner save debt through retire/join without selecting a replacement',async t=>{
 let pending=true,runs=0,saves=0,retired=0,joined=0;
 const owner={async run(){runs++;throw Object.assign(Error('PUBLIC selector storage refusal'),{code:'PUBLIC_SELECTOR_SAVE'});},retire(){retired++;},async join(){joined++;},assertSafeToClose(){if(pending)throw Error('PUBLIC held selector evidence');},async save(guard){guard.assert();saves++;pending=false;}};
 const f=await fixture(t,{createSelection:(o,b)=>{assert.equal(o,original);assert.equal(b,binding);return owner;}});
 await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),{code:'PUBLIC_SELECTOR_SAVE'});
 assert(f.service.pending(original));assert.throws(()=>f.service.assertSafeToClose());
 await f.service.join();assert.equal(joined,1);assert.equal(retired,1);
 const saved=await f.service.save(original,binding,f.guard);
 assert(saved.saved);assert.equal(saved.canRetry,false);assert.equal(runs,1);assert.equal(saves,1);
 assert.deepEqual(f.counts(),{selectCalls:0,hostCalls:0,proofCalls:0});
 assert.equal(f.service.pending(),false);f.service.assertSafeToClose();
});
test('selected new owner returning null cannot silently fall back to legacy source',async t=>{
 const f=await fixture(t,{createSelection:()=>null});
 await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),{code:'PQ_HOST_SELECTION_OWNER_REQUIRED'});
 assert.deepEqual(f.counts(),{selectCalls:0,hostCalls:0,proofCalls:0});f.service.assertSafeToClose();
});
test('actual capture owner joins Main Host/proof flow and cold evidence; PUBLIC child output is not a Source grant',async t=>{
 let selectionRuns=0;
 const f=await fixture(t,{createSelection:(o,b,evidence,exported)=>{
  const selector=new PQFinalityVerifierProcessKernel({mode:'host-selection',prepare:async input=>({executable:'/PUBLIC/not-executable',contextPath:input.catalogPath,contextSha256:input.catalogSha256,stdin:input.stdin}),spawn:()=>{
   selectionRuns++;const child=new EventEmitter();for(const name of ['stdin','stdout','stderr']){child[name]=new EventEmitter();child[name].destroy=()=>{};}
   child.kill=()=>true;child.stdin.end=()=>queueMicrotask(()=>{child.stdout.emit('data',Buffer.from(JSON.stringify(exported.selection)));child.emit('close',0,null);});return child;
  }});
  return createPQHostSelectionCapture({original:o,binding:b,evidence,selector,sourceCatalog:{catalogPath:'/PUBLIC/private-catalog',catalogSha256:'a'.repeat(64)}});
 }});
 const result=await f.service.verify(original,binding,row.request.proof,f.guard);
 assert.equal(result.nativeGrant,false);assert.equal(result.independentFinality,false);
 assert.equal(selectionRuns,1);assert.deepEqual(f.counts(),{selectCalls:0,hostCalls:3,proofCalls:1});
 const cold=new PQFinalityEvidence({directory:path.join(f.root,'evidence')}),found=await cold.candidates(original,binding);
 const refs=found.candidates.filter(x=>x.kind.startsWith('host-selection-'));assert.equal(refs.length,4);
 const metadata=JSON.parse(await cold.read(original,binding,refs.find(x=>x.kind==='host-selection-result')));
 assert.equal(metadata.exitCode,0);assert.equal(metadata.lifecycle.closeObserved,true);
 f.service.assertSafeToClose();
});
test('explicit verifier rejection remains error DATA in the Main envelope and cold record, never success or retry',async t=>{
 const f=await fixture(t);f.rejectProof();const result=await f.service.verify(original,binding,row.request.proof,f.guard);
 assert.equal(result.status,'verifier-error-data');assert.equal(result.observation.status,'verifier-error-data');assert.equal(result.observation.verifierCode,'PROOF_REJECTED');assert.equal(result.observation.reportedOutcome,null);
 for(const key of ['independentFinality','consensusFinality','nativeGrant','canRetry','clearsOriginal'])assert.equal(result[key],false);
 const found=await f.evidence.candidates(original,binding),ref=found.candidates.find(x=>x.kind==='verifier-result'),cold=await readPQFinalityVerifierEvidence(original,binding,f.evidence,ref);assert.equal(cold.status,'verifier-error-data');assert.equal(cold.verifierCode,'PROOF_REJECTED');assert.deepEqual(f.counts(),{selectCalls:1,hostCalls:3,proofCalls:1});f.service.assertSafeToClose();
});
test('proof-result storage refusal retains same operation; explicit local save constructs no second process or source',async t=>{
 const f=await fixture(t);f.fault(11);await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),{code:'PQ_FINALITY_EVIDENCE_UNCONFIRMED'});
 assert.deepEqual(f.counts(),{selectCalls:1,hostCalls:2,proofCalls:1});assert.equal(f.service.pending(original),true);assert.throws(()=>f.service.assertSafeToClose());
 await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),{code:'PQ_FINALITY_VERIFICATION_UNCONFIRMED'});f.fault(0);
 const saved=await f.service.save(original,binding,f.guard);assert.equal(saved.saved,true);assert.equal(saved.canRetry,false);assert.deepEqual(f.counts(),{selectCalls:1,hostCalls:2,proofCalls:1});f.service.assertSafeToClose();
});
test('lock on proof output preserves captured result and does not start final current or another proof',async t=>{
 const f=await fixture(t);f.afterProof(()=>{f.lock(true);f.service.retire();});await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),{code:'PUBLIC_LOCKED'});
 assert.deepEqual(f.counts(),{selectCalls:1,hostCalls:2,proofCalls:1});f.lock(false);const found=await f.evidence.candidates(original,binding);assert.equal(found.candidates.length,13);assert(found.candidates.some(r=>r.kind==='verifier-result'));f.service.assertSafeToClose();
});
test('retiring an unentered process settles join without spawning, including predispatch storage failure cleanup',async()=>{
 let spawns=0;const kernel=new PQFinalityVerifierProcessKernel({prepare:()=>assert.fail('no preparation'),spawn:()=>{spawns++;}});kernel.retire();await kernel.join();kernel.assertSafeToClose();await assert.rejects(kernel.run({}),{code:'PQ_FINALITY_VERIFIER_CANCELLED'});assert.equal(spawns,0);
});
test('normal Main close retires before joining actual proof owners and existing review cleanup',async()=>{
 const main=await fs.readFile(new URL('../src/main.mjs',import.meta.url),'utf8'),start=main.indexOf('async function shutdownOriginalPQWallet(){'),end=main.indexOf('\nconst originalAdmissionExit=',start),calls=[];let releaseRegistration,releaseJoin,otherStarted;
 const registration=new Promise(r=>{releaseRegistration=r;}),joined=new Promise(r=>{releaseJoin=r;}),others=new Promise(r=>{otherStarted=r;});
 const context={originalMainNamespaceStartup:{retire(){calls.push('parent-retire');},async shutdown(){calls.push('parent-close');}},originalPayContextBridge:{invalidateAll(){calls.push('pay-retire');},assertSafeToClose(){}},originalProductContextBridge:{invalidateAll(){calls.push('product-retire');},assertSafeToClose(){}},nativePayMainEntry:null,nativePayProduct:null,standalonePayNavigationSteps:null,pqTransactionSubmission:null,originalDeviceRegistration:{close(){calls.push('registration');return registration;}},originalDeviceFinalization:{async close(){calls.push('finalization');}},originalDeviceCreation:{async close(){calls.push('creation');}},originalDeviceQuery:null,originalIDEIdentityPeerOwner:{async shutdown(){}},agentDelegationsService:{async close(){},assertSafeToClose(){}},originalProjectControl:{shutdown(){calls.push('control');otherStarted();return Promise.resolve();}},pqFinalityCollection:{retire(){calls.push('retire');},join(){calls.push('join');return joined;}},walletAuthority:{transactionSender:{submissions:{assertSafeToClose(){}}},shutdownPQReviews(){calls.push('reviews');return Promise.resolve();}}};
 assert(start>=0&&end>start);runInNewContext(main.slice(start,end)+'\nthis.shutdown=shutdownOriginalPQWallet;',context);let done=false;const work=context.shutdown().then(()=>{done=true;});assert.deepEqual(calls,['parent-retire','pay-retire','product-retire','retire','registration','finalization']);assert.equal(done,false);releaseRegistration();await others;assert.deepEqual(calls,['parent-retire','pay-retire','product-retire','retire','registration','finalization','reviews','creation','join','control']);assert.equal(done,false);assert.equal(calls.includes('parent-close'),false);releaseJoin();await work;assert.equal(done,true);assert.equal(calls.at(-1),'parent-close');
 assert.match(main,/keyAccess\.subscribe\(status=>\{if\(status.locked\)pqFinalityCollection\?\.retire\(\)/);
});
test('predispatch storage failure can drain locally after retirement without launching the proof process',async t=>{
 const f=await fixture(t);f.fault(9);await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),{code:'PQ_FINALITY_EVIDENCE_UNCONFIRMED'});
 assert.deepEqual(f.counts(),{selectCalls:1,hostCalls:2,proofCalls:0});await f.service.join();f.fault(0);
 await assert.rejects(f.service.save(original,binding,f.guard),{code:'PQ_FINALITY_VERIFIER_PROCESS_INCOMPLETE'});
 assert.deepEqual(f.counts(),{selectCalls:1,hostCalls:2,proofCalls:0});assert.equal(f.service.pending(),false);f.service.assertSafeToClose();
 const found=await f.evidence.candidates(original,binding);assert(found.candidates.some(x=>x.kind==='verifier-result'));
});
test('successful-looking PUBLIC process output cannot enter protected terminal adoption; explicit save remains DATA without another process',async t=>{
 let adopted=0;const f=await fixture(t,{adoptTerminal:async()=>{adopted++;assert.fail('PUBLIC callers have no terminal authority');}});
 await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),{code:'PQ_FINALITY_ORIGINAL_CALLER_REQUIRED'});assert.equal(adopted,0);assert.equal(f.service.pending(original),true);const counts=f.counts();
 const saved=await f.service.save(original,binding,f.guard);assert.equal(saved.consensusFinality,false);assert.equal(adopted,0);assert.deepEqual(f.counts(),counts);assert.deepEqual(JSON.parse(await fs.readFile(f.journalFile,'utf8')).pqOriginals,[original]);f.service.assertSafeToClose();
});
test('changed Host on the final current boundary prevents terminal adoption and preserves raw proof evidence',async t=>{
 let adopted=0;const f=await fixture(t,{adoptTerminal:async()=>{adopted++;assert.fail('changed Host cannot adopt');}});f.afterProof(()=>{f.f.exported.sourceFingerprint='f'.repeat(64);});
 await assert.rejects(f.service.verify(original,binding,row.request.proof,f.guard),{code:'PQ_HOST_CONTEXT_MISMATCH'});assert.equal(adopted,0);assert.equal(f.counts().proofCalls,1);const refs=await f.evidence.candidates(original,binding);assert(refs.candidates.some(r=>r.kind==='verifier-result'));assert.deepEqual(JSON.parse(await fs.readFile(f.journalFile,'utf8')).pqOriginals,[original]);
});
test('normal proof-verifier exit1 rejection is error DATA, not an on-chain rejected terminal transaction',async t=>{
 let adopted=0;const f=await fixture(t,{adoptTerminal:async()=>{adopted++;assert.fail('proof rejection cannot adopt terminal');}});f.rejectProof();const result=await f.service.verify(original,binding,row.request.proof,f.guard);assert.equal(result.status,'verifier-error-data');assert.equal(result.consensusFinality,false);assert.equal(adopted,0);assert.deepEqual(JSON.parse(await fs.readFile(f.journalFile,'utf8')).pqOriginals,[original]);
});
