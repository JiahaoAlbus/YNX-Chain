import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {encodePQNativeTransfer,preparePQTransferTransport} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {pqRegisteredPublicBinding} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {TransactionSubmissions} from '../src/transaction-submissions.mjs';
import {projectPendingTransactions,projectOriginalSignatureRead} from '../src/transaction-resolution-display.mjs';
import {readInterruptedTransfer} from '../src/wallet-pq-original-read.mjs';
import {createPQOriginalRecord} from '../src/wallet-pq-intent-record.mjs';
import {createPQTransferPreview} from '../src/wallet-pq-transfer-preview.mjs';
import {capturePQTransferV2OriginalDATA} from '../src/wallet-pq-v2-original.mjs';
import {publicTransfer} from './helpers/isolated-transfer-member.mjs';

const operationId='public-display-v2';
async function journal(t){
  const {account,chainId,snapshot,transfer,wire}=await publicTransfer();
  const origin='ynx-wallet:local-pq',policyRevision='1',kind='pq-transfer';
  const intent=createPQTransferPreview({id:operationId,origin,method:'ynx_signPQNativeTransfer',params:[],
    createdAt:'2026-10-31T00:00:00.000Z',review:{title:'Public',account,...transfer,policyRevision,
      expiresAt:'2026-10-31T00:01:00.000Z',warning:'Public test only'}},{account,networkId:chainId});
  const review={action:'sign',networkId:chainId,nativeChainId:'6423',account,operationId,origin,transfer,
    requestDigest:createHash('sha256').update(encodePQNativeTransfer(transfer)).digest('hex'),policyRevision,
    issuedAt:'2026-10-31T00:00:01.000Z',expiresAt:'2026-10-31T00:00:31.000Z'};
  const policyOriginal=Buffer.from(JSON.stringify({version:snapshot.policyVersion,networkId:chainId,
    enableAt:snapshot.enableAt,records:snapshot.records}));
  const v2Original=capturePQTransferV2OriginalDATA({intent,review,policyOriginal,signingSnapshot:snapshot});
  const record=createPQOriginalRecord({account,kind,operationId,request:preparePQTransferTransport(wire)});
  const directory=await mkdtemp(join(tmpdir(),'ynx-wallet-held-display-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const filePath=join(directory,'intent.json'),cold=()=>new FileTransactionIntentStore({filePath});
  const store=cold();
  await store.reserveOriginal(account,kind,{operationId,intent,v2Original});
  const prior=await readFile(filePath,'utf8');
  const query=owner=>readInterruptedTransfer({store:owner,guard:{account,assert(){}},networkId:chainId,operationId,
    vault:{readPQTransactionOriginalV2(){assert.fail('must not enter Native');}}});
  const list=async owner=>({ok:true,value:await new TransactionSubmissions({intentStore:owner}).list(account)});
  return {account,store,cold,query,list,prior,filePath,snapshot,wire,record};
}

// Run the installed renderer functions with deferred, non-authoritative IPC.
// The clock controls UI timers only. No signing or approval capability is installed.
const source=await readFile(new URL('../src/renderer.js',import.meta.url),'utf8');
function mount(account,rows){
  class Element{
    children=[];dataset={};style={};textContent='';disabled=false;
    constructor(tag){this.tag=tag;}
    addEventListener(name,fn){this[name]=fn;}
    append(...items){for(const item of items){this.children.push(item);item.parent=this;}}
    remove(){this.parent.children=this.parent.children.filter(c=>c!==this);}
    replaceChildren(...items){this.children=[];this.append(...items);}
    querySelectorAll(tag){return this.children.flatMap(c=>[...(c.tag===tag?[c]:[]),...c.querySelectorAll(tag)]);}
  }
  const nodes=new Map(),timers=new Map(),calls=[];
  const get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
  const document={querySelector:get,createElement:name=>new Element(name)};
  const api={pendingTransactions:async()=>rows,readOriginalSignature(id){
    const pending=Promise.withResolvers();calls.push({...pending,id});return pending.promise;
  }};
  const ctx={document,window:{ynxWallet:api},transactionRevision:0,transactionActionRevision:0,activeAccount:account,
    projectPendingTransactions,projectOriginalSignatureRead,keyState:{account,revision:7,locked:false,authenticating:false},
    setTimeout(fn,delay){timers.set(fn,delay);return fn;},clearTimeout(fn){timers.delete(fn);},copyUI(el,text){el.textContent=text;}};
  const start=source.indexOf('function clearTransactionResolution()'),end=source.indexOf('function clearAssetBalance()',start);
  assert.ok(start>=0&&end>start);
  runInNewContext(source.slice(start,end),ctx);
  const list=get('#pending-transactions');
  return {calls,ctx,refresh:()=>ctx.refreshTransactions(),buttons:()=>list.querySelectorAll('button'),
    text:()=>list.children[0].children.map(c=>c.textContent).join(' '),
    timeout(){const entries=[...timers];assert.equal(entries.length,1);assert.equal(entries[0][1],15000);entries[0][0]();}};
}

test('a retained V2 operation cannot be queried until the live owner releases it',async t=>{
  const f=await journal(t);
  f.store.originalFailed(f.account,Error('original outcome unknown'));
  await assert.rejects(f.query(f.store),{code:'PQ_NATIVE_OWNER_STILL_HELD'});
  const response=await f.list(f.store),ui=mount(f.account,response);
  await ui.refresh();
  assert.equal(ui.buttons().length,0);
  assert.match(ui.text(),/本次运行/);
  assert.match(ui.text(),/public-display-v2/);
  const [row]=projectPendingTransactions(response,f.account);
  assert.equal(row.originalReadHeld,true);
  assert.equal(row.originalQuery,undefined);
  for(const change of [{originalReadHeld:false},{originalQuery:{operationId,hash:null,queryOnly:true}},{signingIntent:null}])
    assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,...change}]},f.account));
  assert.equal(await readFile(f.filePath,'utf8'),f.prior);
  // The same process' verified output must keep the normal local-save path.
  f.store.capturePQTransferMember(f.account,f.wire,{operationId,registeredPublicBinding:pqRegisteredPublicBinding(f.snapshot),signingSnapshot:f.snapshot});
  const [held]=projectPendingTransactions(await f.list(f.store),f.account);
  assert.equal(held.status,'pq-save-unconfirmed');
  assert.equal(held.hash,f.record.hash);
  assert.equal(held.originalReadHeld,undefined);
});

test('refresh, timeout and stale arrivals cannot open a second physical V2 read',async t=>{
  const f=await journal(t),ui=mount(f.account,await f.list(f.cold()));
  await ui.refresh();
  assert.equal(ui.buttons().length,1);
  const first=ui.buttons()[0].click();
  assert.deepEqual(ui.calls.map(c=>c.id),[operationId]);
  await ui.refresh();
  const repeated=ui.buttons()[0].click();
  assert.equal(ui.calls.length,1);
  await repeated;
  assert.match(ui.text(),/查询/);
  ui.timeout();await first;
  await ui.buttons()[0].click();
  assert.equal(ui.calls.length,1);
  ui.calls[0].reject(Error('offline'));
  await new Promise(resolve=>setImmediate(resolve));
  const second=ui.buttons()[0].click();
  assert.deepEqual(ui.calls.map(c=>c.id),[operationId,operationId]);
  ui.timeout();await second;
  assert.match(ui.text(),/仍未|仍在/);
  assert.equal(ui.buttons()[0].disabled,false);
  const prior=ui.text();
  ui.ctx.keyState={...ui.ctx.keyState,locked:true,revision:8};
  ui.calls[1].resolve({ok:false,error:{code:'unavailable'}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ui.text(),prior);
  await ui.refresh();
  assert.equal(ui.buttons()[0].disabled,true);
  assert.equal(await readFile(f.filePath,'utf8'),f.prior);
});

test('a cold read uses the original member and ignores a response after switching accounts',async t=>{
  const f=await journal(t),pending=await f.list(f.cold());
  const saved=JSON.parse(f.prior);
  saved.v2Reads.push({...f.record,status:'signature-recovered-submission-unknown'});
  await writeFile(f.filePath,JSON.stringify(saved));
  const result={ok:true,value:await f.query(f.cold())};
  const mounted=mount(f.account,pending);
  await mounted.refresh();
  const request=mounted.buttons()[0].click(),before=mounted.text();
  mounted.ctx.activeAccount='0x'+'ab'.repeat(20);
  mounted.calls[0].resolve(result);await request;
  assert.equal(mounted.text(),before);
  const restored=mount(f.account,await f.list(f.cold()));
  await restored.refresh();
  assert.equal(restored.buttons().length,0);
  assert.ok(restored.text().includes(f.record.hash));
  assert.match(restored.text(),/提交和到账仍未确认/);
  assert.equal(restored.calls.length,0);
});

test('in-memory unverified data cannot be displaced by a cold read',async t=>{
  const f=await journal(t);
  f.store.capturePQTransferMember(f.account,f.wire,{operationId,retainOnly:true});
  const ui=mount(f.account,await f.list(f.store));
  await ui.refresh();
  assert.match(ui.text(),/仅保存在当前进程内/);
  assert.equal(ui.buttons().length,0);
  assert.equal(await readFile(f.filePath,'utf8'),f.prior);
});

test('known original-reader refusals remain distinct from a missing device and never imply payment',async t=>{
  const f=await journal(t),pending=await f.list(f.cold());
  for(const [code,expected,count] of [
    ['PQ_NATIVE_V2_ORIGINAL_OWNER_NOT_SUPPLIED',/本版本暂不支持查询/,0],
    ['PQ_NATIVE_OWNER_STILL_HELD',/本次运行/,0],
    ['AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED',/尚未获准/,1],
    ['UNCLASSIFIED',/暂时无法查询/,1]
  ]){
    const ui=mount(f.account,pending);
    await ui.refresh();
    const action=ui.buttons()[0].click();
    ui.calls[0].resolve({ok:false,error:{code,message:'PRIVATE_DIAGNOSTIC',transactionHash:f.record.hash}});
    await action;
    assert.match(ui.text(),expected);
    assert.equal(ui.buttons().length,count);
    assert.equal(ui.text().includes('PRIVATE_DIAGNOSTIC'),false);
    assert.equal(ui.text().includes(f.record.hash),false);
  }
  assert.equal(await readFile(f.filePath,'utf8'),f.prior);
});
