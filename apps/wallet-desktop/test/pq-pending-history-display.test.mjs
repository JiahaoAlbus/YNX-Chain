import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {projectPendingTransactions} from '../src/transaction-resolution-display.mjs';
import {appendPQFinalityActions} from '../src/wallet-pq-finality-ui.mjs';
import {TransactionSubmissions} from '../src/transaction-submissions.mjs';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {createPQTransferPreview} from '../src/wallet-pq-transfer-preview.mjs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
const account='0x'+'11'.repeat(20),hash=i=>'0x'+i.toString(16).padStart(64,'0');
const terminal=(i,status='pq-finalized-succeeded')=>({hash:hash(i),account,kind:'pq-transfer',operationId:'PUBLIC-'+i,status,canRetryExact:false,resultStorageConfirmed:true,resultHeldInMemory:false,consensusFinality:true,nativeGrant:false});
const active=(i)=>({hash:hash(i),account,kind:'pq-transfer',operationId:'PUBLIC-'+i,status:'pq-submission-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true});
const envelope=value=>({ok:true,value});
test('PUBLIC concurrent cold lists of one account share one original read',async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-cold-coalesce-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const filePath=path.join(directory,'journal.json'),seed=new FileTransactionIntentStore({filePath});await seed.reserveOriginal(account,'pq-migration',{operationId:'PUBLIC-original'});const bytes=await fs.readFile(filePath);
 let release,opens=0,armed=true;const gate=new Promise(resolve=>{release=resolve});const io={...fs,async open(file,...args){if(armed&&file===filePath){opens++;await gate;}return fs.open(file,...args);}};
 const submissions=new TransactionSubmissions({intentStore:new FileTransactionIntentStore({filePath,io})}),first=submissions.list(account),second=submissions.list(account);
 try{for(let i=0;i<1000&&opens<2;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(opens,1,'same-account callers should not both enter the journal');}
 finally{armed=false;release();}
 const [a,b]=await Promise.all([first,second]);for(const rows of [a,b]){assert.equal(rows[0].signingUnknown,true);assert.equal(rows[0].signingOperation.operationId,'PUBLIC-original');assert.equal(rows[0].canRetryExact,false);}assert.deepEqual(await fs.readFile(filePath),bytes);
});
test('PUBLIC a newly entered original does not share an older cold list',async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-cold-owner-change-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const filePath=path.join(directory,'journal.json'),seed=new FileTransactionIntentStore({filePath});await seed.reserveOriginal('0x'+'22'.repeat(20),'pq-migration',{operationId:'PUBLIC-other'});
 let release,entered=false,armed=true;const gate=new Promise(resolve=>{release=resolve});const io={...fs,async open(file,...args){if(armed&&file===filePath){entered=true;await gate;}return fs.open(file,...args);}};
 const store=new FileTransactionIntentStore({filePath,io}),submissions=new TransactionSubmissions({intentStore:store}),first=submissions.list(account);
 try{for(let i=0;i<1000&&!entered;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(entered,true);armed=false;await store.reserveOriginal(account,'pq-migration',{operationId:'PUBLIC-new-original'});
  const rows=await submissions.list(account);assert.equal(rows[0].signingUnknown,true);assert.equal(rows[0].signingOperation.operationId,'PUBLIC-new-original');assert.equal(rows[0].canRetryExact,false);
  const stale=assert.rejects(first,error=>error.data?.code==='TRANSACTION_PENDING_SNAPSHOT_CHANGED');release();await stale;
 }finally{armed=false;release();await Promise.allSettled([first]);}
 assert.equal((await new FileTransactionIntentStore({filePath}).unresolvedPreparation(account)).operationId,'PUBLIC-new-original');
});
test('PUBLIC cold journal reads stay physically bounded and retain the original marker',async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-cold-pending-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const filePath=path.join(directory,'journal.json'),seed=new FileTransactionIntentStore({filePath});
 await seed.reserveOriginal(account,'pq-migration',{operationId:'PUBLIC-cold-original'});const bytes=await fs.readFile(filePath);
 let release,openCount=0,closed=0,armed=true;const gate=new Promise(resolve=>{release=resolve});
 const io={...fs,async open(file,...args){const gated=armed&&file===filePath;if(gated){openCount++;await gate;}const handle=await fs.open(file,...args);return gated?{stat:(...a)=>handle.stat(...a),read:(...a)=>handle.read(...a),async close(){try{return await handle.close()}finally{closed++;}}}:handle;}};
 const store=new FileTransactionIntentStore({filePath,io}),submissions=new TransactionSubmissions({intentStore:store});
 t.mock.timers.enable({apis:['setTimeout']});const pending=[submissions.list(account),submissions.list('0x'+'22'.repeat(20))];
 try{
  for(let i=0;i<100&&openCount<2;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(openCount,2);
  t.mock.timers.tick(2000);const settled=await Promise.race([Promise.allSettled(pending),new Promise(resolve=>setImmediate(()=>resolve(null)))]);
  assert.ok(settled,'cold reads must return unavailable while physical opens remain pending');
  for(const result of settled){assert.equal(result.status,'rejected');assert.equal(result.reason.data.code,'TRANSACTION_PENDING_READ_TIMEOUT');}
  await assert.rejects(submissions.list(account),error=>error.data?.code==='TRANSACTION_PENDING_READ_BUSY');assert.equal(openCount,2);
 }finally{armed=false;release();await Promise.allSettled(pending);}
 for(let i=0;i<1000&&closed<2;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,2);
 const rows=await submissions.list(account);assert.equal(rows[0].signingUnknown,true);assert.equal(rows[0].canRetryExact,false);assert.equal(rows[0].signingOperation.operationId,'PUBLIC-cold-original');assert.deepEqual(await fs.readFile(filePath),bytes);
});
for(const blockedAt of [2,3])test(`PUBLIC cold list reports unavailable when journal read ${blockedAt} stalls`,async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-cold-stage-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const filePath=path.join(directory,'journal.json'),other='0x'+'22'.repeat(20),seed=new FileTransactionIntentStore({filePath});
 await seed.reserveOriginal(other,'pq-migration',{operationId:'PUBLIC-other-original'});const bytes=await fs.readFile(filePath);
 let release,count=0,closed=false,armed=true;const gate=new Promise(resolve=>{release=resolve});
 const io={...fs,async open(file,...args){const gated=armed&&file===filePath&&++count===blockedAt;if(gated)await gate;const handle=await fs.open(file,...args);return gated?{stat:(...a)=>handle.stat(...a),read:(...a)=>handle.read(...a),async close(){try{return await handle.close()}finally{closed=true;}}}:handle;}};
 const store=new FileTransactionIntentStore({filePath,io}),submissions=new TransactionSubmissions({intentStore:store});t.mock.timers.enable({apis:['setTimeout']});
 const pending=submissions.list(account);
 try{for(let i=0;i<1000&&count<blockedAt;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(count,blockedAt);t.mock.timers.tick(2000);await assert.rejects(pending,error=>error.data?.code==='TRANSACTION_PENDING_READ_TIMEOUT');}
 finally{armed=false;release();await Promise.allSettled([pending]);}
 for(let i=0;i<1000&&!closed;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,true);
 assert.deepEqual(await submissions.list(account),[]);const otherRows=await submissions.list(other);assert.equal(otherRows[0].signingUnknown,true);assert.equal(otherRows[0].signingOperation.operationId,'PUBLIC-other-original');assert.deepEqual(await fs.readFile(filePath),bytes);
});
test('PUBLIC cold journal errors preserve their first cause and do not become empty history',async()=>{
 for(const stage of ['unresolvedPreparation','pqSummaries','snapshot']){
  const cause=Error('PUBLIC first cause'),store={localOriginal:()=>null,async unresolvedPreparation(){if(stage==='unresolvedPreparation')throw cause;return null;},async pqSummaries(){if(stage==='pqSummaries')throw cause;return [];},async snapshot(){if(stage==='snapshot')throw cause;return [];}};
  await assert.rejects(new TransactionSubmissions({intentStore:store}).list(account),error=>error===cause);
 }
});
test('bounded 64 verified terminal rows plus one original UNKNOWN retain every bound identity',()=>{
 const rows=[active(100),...Array.from({length:64},(_,i)=>terminal(i+1))],out=projectPendingTransactions(envelope(rows),account);
 assert.equal(out.length,65);assert.equal(out[0].status,'pq-submission-unknown');assert.equal(out[0].hash,hash(100));assert.equal(out[0].canRetryExact,false);
 assert(out.slice(1).every(row=>row.consensusFinality===true&&row.nativeGrant===false&&row.canRetryExact===false));
 for(const bad of [[...rows,terminal(65)],[terminal(1),terminal(1)],[terminal(1),{...terminal(2),account:'0x'+'22'.repeat(20)}],[active(1),active(2)]])assert.throws(()=>projectPendingTransactions(envelope(bad),account));
 const signingUnknown={hash:null,account,status:'signing_unknown',canRetryExact:false,to:null,amount:null,signingUnknown:true};assert.deepEqual(projectPendingTransactions(envelope([signingUnknown,terminal(1)]),account),[signingUnknown,terminal(1)]);
});
test('terminal state is not invented from incomplete or contradictory finality fields',()=>{
 const good=terminal(1),unknown={...good,status:'pq-finality-save-unknown',resultStorageConfirmed:false,resultHeldInMemory:true,consensusFinality:false};
 assert.equal(projectPendingTransactions(envelope([unknown]),account)[0].consensusFinality,false);
 assert.equal(projectPendingTransactions(envelope([terminal(2,'pq-finalized-rejected')]),account)[0].status,'pq-finalized-rejected');
 for(const altered of [{...good,consensusFinality:false},{...good,nativeGrant:true},{...good,resultStorageConfirmed:false},{...good,resultHeldInMemory:true},{...good,canRetryExact:true},Object.fromEntries(Object.entries(good).filter(([key])=>key!=='consensusFinality')),{...unknown,consensusFinality:true},{...unknown,resultHeldInMemory:false}])assert.throws(()=>projectPendingTransactions(envelope([altered]),account));
});
test('an in-memory UNKNOWN remains visible if separate archive reading fails',async()=>{
 const held={kind:'native',native:null},store={localOriginal:()=>held,async pqSummaries(){throw Error('PUBLIC archive unavailable')}};
 const rows=await new TransactionSubmissions({intentStore:store}).list(account);assert.equal(rows.length,1);assert.equal(rows[0].signingUnknown,true);assert.equal(rows[0].canRetryExact,false);
});
test('hung archive reads cannot indefinitely hide the original or accumulate after timeout',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const held={kind:'native',native:null},pending=[];
 const store={localOriginal:()=>held,pqSummaries:()=>new Promise(resolve=>pending.push(resolve))},submissions=new TransactionSubmissions({intentStore:store});
 for(let i=0;i<2;i++){const reading=submissions.list(account);assert.equal(pending.length,i+1);t.mock.timers.tick(2000);const rows=await reading;assert.equal(rows.length,1);assert.equal(rows[0].signingUnknown,true);}
 const saturated=await submissions.list(account);assert.equal(saturated.length,1);assert.equal(saturated[0].signingUnknown,true);assert.equal(pending.length,2);
 pending[0]([terminal(1)]);await Promise.resolve();await Promise.resolve();
 const recovered=submissions.list(account);assert.equal(pending.length,3);pending[2]([terminal(1)]);const rows=await recovered;assert.equal(rows.length,2);assert.equal(rows[0].signingUnknown,true);assert.equal(rows[1].hash,hash(1));pending[1]([]);
});
test('a cold transfer keeps its checked original ID when both optional archive reads time out',async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-cold-transfer-recheck-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const filePath=path.join(directory,'journal.json'),operationId='PUBLIC-UNSIGNED',networkId='22'.repeat(32);
 // An unsigned public intent only. No permission, conversion to V2, signer or transport.
 const intent=createPQTransferPreview({id:operationId,origin:'ynx-wallet:local-pq',method:'ynx_signPQNativeTransfer',
  params:[],createdAt:'2026-10-30T00:00:00.000Z',review:{title:'PUBLIC',account,chainId:networkId,
   nativeChainId:'6423',from:account,to:'0x'+'33'.repeat(20),amount:'4',fee:'1',nonce:'2',policyRevision:'1',
   expiresAt:'2026-10-30T00:00:10.000Z',warning:'Public DATA only'}},{account,networkId});
 await new FileTransactionIntentStore({filePath}).reserveOriginal(account,'pq-transfer',{operationId,intent});
 const bytes=await fs.readFile(filePath),store=new FileTransactionIntentStore({filePath});
 const read=store.unresolvedPreparation.bind(store),archives=[];let reads=0;
 store.unresolvedPreparation=owner=>{reads++;return read(owner);};
 store.pqSummaries=()=>new Promise(resolve=>archives.push(resolve));
 const service=new TransactionSubmissions({intentStore:store});
 t.mock.timers.enable({apis:['setTimeout']});
 try{
  for(let i=1;i<=3;i++){
   const pending=service.list(account);
   if(i<=2){
    for(let turn=0;turn<1000&&archives.length<i;turn++)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(archives.length,i);t.mock.timers.tick(2000);
   }
   const rows=projectPendingTransactions(envelope(await pending),account);
   assert.equal(rows.length,1);assert.equal(rows[0].signingUnknown,true);assert.equal(rows[0].canRetryExact,false);
   assert.equal(rows[0].signingIntent?.operationId,operationId);assert.equal(rows[0].signingIntent.amountAtoms,'4');
   assert.equal(rows[0].originalQuery,undefined);assert.equal(reads,2*i,'always recheck the disk marker');
  }
  assert.equal(archives.length,2);assert.deepEqual(await fs.readFile(filePath),bytes);
 }finally{for(const release of archives)release([]);}
});
async function saturateOptionalArchives(t,unresolvedPreparation){
 t.mock.timers.enable({apis:['setTimeout']});
 const archives=[],local={kind:'native',native:null};
 const store={localOriginal:owner=>owner===account?null:local,unresolvedPreparation,
  pqSummaries:()=>new Promise(resolve=>archives.push(resolve))};
 const service=new TransactionSubmissions({intentStore:store});
 t.after(()=>{for(const release of archives)release([]);});
 const blocked=['22','33'].map(byte=>service.list('0x'+byte.repeat(20)));
 assert.equal(archives.length,2);t.mock.timers.tick(2000);await Promise.all(blocked);
 return {service,archives};
}
test('a changed, failed or missing marker during a saturated archive lookup never restores old facts',async t=>{
 const marker={account,kind:'pq-migration',operationId:'PUBLIC-first'};let reads=0;
 const {service,archives}=await saturateOptionalArchives(t,()=>{
  if(++reads%2)return marker;
  if(reads===2)return {...marker,operationId:'PUBLIC-other'};
  if(reads===4)throw Error('PUBLIC read failure');
  return null;
 });
 const changed=error=>error.data?.code==='TRANSACTION_PENDING_SNAPSHOT_CHANGED';
 await assert.rejects(service.list(account),changed);
 const [generic]=await service.list(account);assert.equal(generic.signingUnknown,true);
 assert.equal(generic.canRetryExact,false);assert.equal(generic.signingOperation,undefined);
 await assert.rejects(service.list(account),changed);assert.equal(reads,6);assert.equal(archives.length,2);
});
test('timed out spillover rechecks hold the same two cold slots and release only on physical settlement',async t=>{
 const marker={account,kind:'pq-migration',operationId:'PUBLIC-cold'},rechecks=[];let reads=0;
 const {service,archives}=await saturateOptionalArchives(t,()=>{
  if(++reads%2)return marker;
  return new Promise(resolve=>rechecks.push(resolve));
 });
 try{
  for(let i=1;i<=2;i++){
   const pending=service.list(account);await new Promise(resolve=>setImmediate(resolve));
   assert.equal(rechecks.length,i);t.mock.timers.tick(2000);
   const [row]=await pending;assert.equal(row.signingUnknown,true);assert.equal(row.signingOperation,undefined);
  }
  await assert.rejects(service.list(account),error=>error.data?.code==='TRANSACTION_PENDING_READ_BUSY');
  assert.equal(reads,4);assert.equal(archives.length,2);
  rechecks[0](marker);await new Promise(resolve=>setImmediate(resolve));
  const fresh=service.list(account);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(rechecks.length,3);rechecks[2](marker);
  const [row]=await fresh;assert.equal(row.signingOperation.operationId,marker.operationId);assert.equal(row.canRetryExact,false);
 }finally{for(const release of rechecks)release(marker);}
});
test('one recheck in each pool still prevents a third physical marker recheck',async t=>{
 const marker={account,kind:'pq-migration',operationId:'PUBLIC-checked'},rechecks=[];
 let first=true;
 const {service,archives}=await saturateOptionalArchives(t,()=>{
  if(first){first=false;return marker;}
  return new Promise(resolve=>rechecks.push(resolve));
 });
 const start=()=>{first=true;return service.list(account);},settle=()=>new Promise(resolve=>setImmediate(resolve));
 try{
  const cold=start();await settle();assert.equal(rechecks.length,1);t.mock.timers.tick(2000);await cold;
  archives[0]([]);await settle();
  const history=start();await settle();assert.equal(archives.length,3);archives[2]([]);
  await settle();assert.equal(rechecks.length,2);t.mock.timers.tick(2000);await history;
  const [row]=await start();assert.equal(rechecks.length,2);
  assert.equal(row.signingUnknown,true);assert.equal(row.signingOperation,undefined);
  rechecks[0](marker);await settle();
  const refreshed=start();await settle();assert.equal(rechecks.length,3);rechecks[2](marker);
  const [fresh]=await refreshed;assert.equal(fresh.signingOperation.operationId,marker.operationId);
  assert.equal(fresh.canRetryExact,false);
 }finally{for(const release of rechecks)release(marker);}
});
test('pending view refuses a local original replaced during asynchronous archive lookup',async()=>{
 let local={kind:'native',native:null},release,entered;const ready=new Promise(resolve=>{entered=resolve}),gate=new Promise(resolve=>{release=resolve});
 const store={localOriginal:()=>local,async pqSummaries(){entered();await gate;return[terminal(1)];}};
 const pending=new TransactionSubmissions({intentStore:store}).list(account);await ready;local={kind:'native',native:null};release();await assert.rejects(pending,error=>error.data?.code==='TRANSACTION_PENDING_SNAPSHOT_CHANGED');
});
test('pending view refuses a preparation replaced during the final archive recheck',async()=>{
 const marker={account,kind:'pq-transfer'},changed={account,kind:'pq-migration'};let calls=0,release,entered;const ready=new Promise(resolve=>{entered=resolve}),gate=new Promise(resolve=>{release=resolve});
 const store={localOriginal:()=>null,async unresolvedPreparation(){if(++calls===1)return marker;entered();await gate;return changed;},async pqSummaries(){return[terminal(1)];}};
 const pending=new TransactionSubmissions({intentStore:store}).list(account);await ready;release();await assert.rejects(pending,error=>error.data?.code==='TRANSACTION_PENDING_SNAPSHOT_CHANGED');
});
test('hung preparation recheck returns generic UNKNOWN without adopting archive or freeing physical slots',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const marker={account,kind:'pq-migration',operationId:'PUBLIC-original'},pending=[];let initial=true;
 const store={localOriginal:()=>null,unresolvedPreparation(){if(initial){initial=false;return Promise.resolve(marker);}return new Promise(resolve=>pending.push(resolve));},async pqSummaries(){return[terminal(1)];}};
 const submissions=new TransactionSubmissions({intentStore:store}),start=()=>{initial=true;return submissions.list(account);};
 const reading=start();let completed=false;const observed=reading.then(value=>{completed=true;return value});
 try{for(let i=0;i<20;i++)await Promise.resolve();assert.equal(pending.length,1);t.mock.timers.tick(2000);for(let i=0;i<20;i++)await Promise.resolve();assert.equal(completed,true);
  let rows=await observed;assert.equal(rows.length,1);assert.equal(rows[0].signingUnknown,true);assert.equal(rows[0].canRetryExact,false);assert.equal('signingOperation' in rows[0],false);
  const second=start();for(let i=0;i<20;i++)await Promise.resolve();assert.equal(pending.length,2);t.mock.timers.tick(2000);rows=await second;assert.equal(rows.length,1);assert.equal(rows[0].signingUnknown,true);
  rows=await start();assert.equal(rows.length,1);assert.equal(pending.length,2);assert.equal('signingOperation' in rows[0],false);
  pending[0](marker);for(let i=0;i<20;i++)await Promise.resolve();const fresh=start();for(let i=0;i<20;i++)await Promise.resolve();assert.equal(pending.length,3);pending[2](marker);rows=await fresh;assert.equal(rows.length,2);assert.equal(rows[0].signingOperation.operationId,'PUBLIC-original');assert.equal(rows[1].hash,hash(1));
 }finally{for(const resolve of pending)resolve(marker);await observed;}
});
test('failed preparation recheck cannot attach stale intent or archive',async()=>{
 const marker={account,kind:'pq-migration',operationId:'PUBLIC-original'};let calls=0;
 const store={localOriginal:()=>null,async unresolvedPreparation(){if(++calls===1)return marker;throw Error('PUBLIC read error');},async pqSummaries(){return[terminal(1)];}};
 const rows=await new TransactionSubmissions({intentStore:store}).list(account);assert.equal(rows.length,1);assert.equal(rows[0].signingUnknown,true);assert.equal(rows[0].canRetryExact,false);assert.equal('signingOperation' in rows[0],false);
});
test('owner change during a timed-out preparation recheck refuses the stale snapshot',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const marker={account,kind:'pq-migration',operationId:'PUBLIC-original'};let calls=0,local=null,release;
 const store={localOriginal:()=>local,unresolvedPreparation(){if(++calls===1)return Promise.resolve(marker);return new Promise(resolve=>{release=resolve;});},async pqSummaries(){return[terminal(1)];}};
 const pending=new TransactionSubmissions({intentStore:store}).list(account);for(let i=0;i<20;i++)await Promise.resolve();assert.equal(typeof release,'function');local={kind:'native',native:null};t.mock.timers.tick(2000);
 await assert.rejects(pending,error=>error.data?.code==='TRANSACTION_PENDING_SNAPSHOT_CHANGED');release(marker);
});
test('pending view adds only same-account fully stored terminal archive',async()=>{
 const held={kind:'native',native:null},good=terminal(1),store={localOriginal:()=>held,async pqSummaries(){return[good,{...terminal(2),account:'0x'+'22'.repeat(20)},{...terminal(3),resultStorageConfirmed:false},active(4)];}};
 const rows=await new TransactionSubmissions({intentStore:store}).list(account);assert.equal(rows.length,2);assert.equal(rows[0].signingUnknown,true);assert.deepEqual(rows[1],good);
});
test('held native and PQ originals remain distinct from archived rows',async()=>{
 const saved=terminal(1);
 for(const held of [{kind:'native',native:{hash:hash(2),transaction:{to:'0x'+'33'.repeat(20),value:'1000000000000000000'}},originalCause:null,storageCause:null},{kind:'pq-transfer',pq:{hash:hash(3),operationId:'PUBLIC-held'}}]){
  const store={localOriginal:()=>held,async pqSummaries(){return[saved]}},rows=await new TransactionSubmissions({intentStore:store}).list(account),view=projectPendingTransactions(envelope(rows),account);
  assert.equal(view.length,2);assert.equal(view[0].hash,held.native?.hash??held.pq.hash);assert.equal(view[0].canRetryExact,false);assert.equal(view[1].hash,saved.hash);
 }
});
test('normal renderer shows retained UNKNOWN alongside original terminal without creating a retry',async()=>{
 const source=await readFile(new URL('../src/renderer.js',import.meta.url),'utf8'),start=source.indexOf('const pendingTransactionReads = new Set()'),end=source.indexOf('\ndocument.querySelector("#refresh-pending-transactions")',start),nodes=new Map();
 class Element{constructor(doc){this.ownerDocument=doc;this.children=[];this.textContent='';this.hidden=false;this.disabled=false;this.dataset={};this.style={};}append(...args){this.children.push(...args)}replaceChildren(...args){this.children=args}addEventListener(){}querySelectorAll(){return [];}}
 const doc={querySelector(name){if(!nodes.has(name))nodes.set(name,new Element(doc));return nodes.get(name)},createElement(){return new Element(doc)}};
 const records=[active(2),terminal(1)],context={document:doc,window:{ynxWallet:{pendingTransactions:async()=>envelope(records)}},activeAccount:account,transactionRevision:0,transactionActionRevision:0,keyState:{account,revision:1,locked:false,authenticating:false},setTimeout,clearTimeout,projectPendingTransactions,appendPQOriginalRecoveryActions(){},appendPQProgressActions(){},appendPQFinalityActions:options=>appendPQFinalityActions({...options,document:doc}),copyUI:(node,text)=>node.textContent=text};
 runInNewContext(source.slice(start,end),context);await context.refreshTransactions();const list=nodes.get('#pending-transactions');assert.equal(list.children.length,2);assert.equal(nodes.get('#transaction-resolution').hidden,false);
 const text=node=>node.textContent+' '+node.children.map(text).join(' ');assert.match(text(list.children[0]),/outcome unknown/i);assert.match(text(list.children[1]),/Consensus-finalized/i);assert(!/retry identical|sign again/i.test(text(list.children[1])));
});
