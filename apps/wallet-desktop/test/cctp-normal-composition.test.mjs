import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MultiConfigStore} from '../src/multichain-config.mjs';
import {MultiJournal} from '../src/multichain-journal.mjs';
import {MultichainService} from '../src/multichain-service.mjs';
import {CctpStore,CctpFlow,installCctpIPC} from '../src/features/cross-chain/cctp-flow.mjs';
import {CctpReader} from '../src/features/cross-chain/cctp-reader.mjs';
import {CctpEVMAdapter} from '../src/features/cross-chain/cctp-action.mjs';
import {CctpHistory} from '../src/features/cross-chain/cctp-history.mjs';
import {CctpReadonlyRecovery} from '../src/features/cross-chain/cctp-readonly-recovery.mjs';
import {CctpReadonlyJournal} from '../src/features/cross-chain/cctp-readonly-journal.mjs';
import {EVMAdapter} from '../src/multichain-evm.mjs';
test('actual Main composition and preload expose the nine CCTP handlers without raw signing IPC',async t=>{
 const userData=await mkdtemp(path.join(tmpdir(),'PUBLIC-cctp-main-'));t.after(()=>rm(userData,{recursive:true,force:true}));
 const main=await readFile(new URL('../src/main.mjs',import.meta.url),'utf8'),preload=await readFile(new URL('../src/preload.cjs',import.meta.url),'utf8'),handlers=new Map(),events=[];
 const start=main.indexOf('  const cctpFile=path.join('),end=main.indexOf('  let pairConfig,',start);assert.ok(start>0&&end>start);
 const context={nativeOnly:false,app:{isPackaged:false},path,userData,MultiConfigStore,MultiJournal,MultichainService,CctpStore,CctpFlow,installCctpIPC,CctpReader,CctpEVMAdapter,CctpReadonlyRecovery,walletAuthority:{accountStatus:async()=>({account:'0x'+'11'.repeat(20)})},keyAccess:{status:()=>({locked:true,revision:1}),current:()=>assert.fail('No signing guard for these reads')},passwordVault:{withSecret:()=>assert.fail('No key access')},mainWindow:{webContents:{send:(...args)=>events.push(args)}},handleWalletIPC:(name,callback)=>handlers.set(name,callback),safeIPC:async action=>({ok:true,value:await action()}),sensitiveIPC:()=>assert.fail('No sensitive operation for these reads')};
 context.fixtureAction={CctpEVMAdapter};context.fixtureFlow={CctpStore,CctpFlow,installCctpIPC};context.fixtureReader={CctpReader};
 const block=main.slice(start,end).replace("import('./features/cross-chain/cctp-action.mjs')",'Promise.resolve(fixtureAction)').replace("import('./features/cross-chain/cctp-flow.mjs')",'Promise.resolve(fixtureFlow)').replace("import('./features/cross-chain/cctp-reader.mjs')",'Promise.resolve(fixtureReader)');
 context.multichain=await runInNewContext(`(async()=>{let multichain;${block}return multichain})()`,context);
 let api;const electron={contextBridge:{exposeInMainWorld(_name,value){api=value;}},ipcRenderer:{invoke:(name,input)=>handlers.get(name)({},input),on(){},removeListener(){}}};
 runInNewContext(preload,{require:()=>electron,process:{argv:['electron','--ynx-crosschain-development']}});
 assert.deepEqual(Object.keys(api.crossChain).sort(),['cancel','check','confirm','history','preflight','prepare','quote','routes','start']);
 assert.equal(handlers.size,11);assert.ok(handlers.has('wallet:cross-chain-preflight'));assert.equal([...handlers.keys()].some(n=>/raw|sign/.test(n)),false);
 const routes=await api.crossChain.routes();assert.equal(routes.ok,true);assert.equal(routes.value[0].id,'cctp-v2-sepolia-base-sepolia-usdc');
 assert.equal((await api.crossChain.history()).value.length,0);
 context.multichain.invalidate();assert.equal(events[0][0],'wallet:cross-chain-context-changed');
});
test('unresolved route protects original networks across accounts before configuration writes',async()=>{
 const input={name:'PUBLIC',rpcUrl:'https://example.com',chainId:'11155111',symbol:'ETH',decimals:18,genesis:'0x'+'aa'.repeat(32)};let writes=0,reads=0;
 const service=new MultichainService({config:{putNetwork:()=>{writes++;},remove:()=>{writes++;}},journal:{pendingNetwork:async()=>0},adapter:{verify:()=>{reads++;}},pendingRouteNetwork:async()=>true});
 await assert.rejects(()=>service.putNetwork(input),{code:'MULTICHAIN_RESOLUTION_REQUIRED'});await assert.rejects(()=>service.remove('PUBLIC-original-network'),{code:'MULTICHAIN_RESOLUTION_REQUIRED'});
 assert.equal(writes,0);assert.equal(reads,0);
});
test('PUBLIC packaged Main registers only read-only original history and does not load CCTP execution',async t=>{
 const userData=await mkdtemp(path.join(tmpdir(),'PUBLIC-native-release-'));t.after(()=>rm(userData,{recursive:true,force:true}));
 const main=await readFile(new URL('../src/main.mjs',import.meta.url),'utf8'),handlers=new Map();
 const start=main.indexOf('  const cctpFile=path.join('),end=main.indexOf('  let pairConfig,',start);assert.ok(start>0&&end>start);
 const context={nativeOnly:true,app:{isPackaged:true},path,userData,MultiConfigStore,MultiJournal,MultichainService,CctpHistory,CctpReadonlyRecovery,CctpReadonlyJournal,CctpReader,EVMAdapter,walletAuthority:{accountStatus:async()=>({account:'0x'+'11'.repeat(20)})},keyAccess:{status:()=>({locked:true,revision:1})},passwordVault:{withSecret:()=>assert.fail('No signer')},mainWindow:null,handleWalletIPC:(name,callback)=>handlers.set(name,callback),safeIPC:async action=>({ok:true,value:await action()})};
 const service=await runInNewContext(`(async()=>{let multichain;${main.slice(start,end)}return multichain})()`,context);
 assert.equal(service.allowCctp,false);assert.deepEqual([...handlers.keys()],['wallet:cross-chain-original-history','wallet:cross-chain-original-observe']);
 if(!['darwin','linux'].includes(process.platform)){
  await assert.rejects(handlers.get('wallet:cross-chain-original-history')({}),{code:'CCTP_STORE_READ_UNSUPPORTED'});
  await assert.rejects(service.putNetwork({name:'PUBLIC',rpcUrl:'https://example.com',chainId:'11155111',symbol:'ETH',decimals:18,genesis:'0x'+'aa'.repeat(32)}),{code:'CCTP_STORE_READ_UNSUPPORTED'});return;
 }
 const result=await handlers.get('wallet:cross-chain-original-history')({});assert.equal(result.ok,true);assert.equal(result.value.records.length,0);assert.equal(result.value.absenceIsProof,false);
 await assert.rejects(service.putNetwork({name:'PUBLIC',rpcUrl:'https://example.com',chainId:'11155111',symbol:'ETH',decimals:18,genesis:'0x'+'aa'.repeat(32)}),{code:'CCTP_STORE_MISSING'});
 await assert.rejects(readFile(path.join(userData,'cross-chain-cctp-v1.json')),{code:'ENOENT'});
});
test('PUBLIC network update in progress blocks concurrent original route insertion',async()=>{
 const input={name:'PUBLIC',rpcUrl:'https://example.com',chainId:'11155111',symbol:'ETH',decimals:18,genesis:'0x'+'aa'.repeat(32)};
 for(const op of ['put','remove']){
  const {validateNetwork}=await import('../src/multichain-config.mjs'),network=validateNetwork(input),entered=Promise.withResolvers(),release=Promise.withResolvers(),saved=[],file={read:async()=>({version:1,records:structuredClone(saved)}),mutate:async fn=>{const v=fn({version:1,records:structuredClone(saved)});saved.splice(0,saved.length,...v.records)}};
  const store=new CctpStore({file}),config={putNetwork:async()=>{},remove:async()=>{entered.resolve();await release.promise}},service=new MultichainService({config,journal:{pendingNetwork:async()=>0},adapter:{verify:async()=>{entered.resolve();await release.promise}},pendingRouteNetwork:id=>store.pendingNetwork(id),withRouteNetworkMutation:(id,fn)=>store.withNetworkMutation(id,fn)});
  const modifying=op==='put'?service.putNetwork(input):service.remove(network.id);await entered.promise;
  try{await assert.rejects(store.insert({id:'PUBLIC-original',binding:{account:'PUBLIC',sourceNetwork:{id:network.id},destinationNetwork:{id:'other'}}}),{code:'CCTP_NETWORK_BUSY'});assert.equal(saved.length,0)}finally{release.resolve()};await modifying;
 }
});
test('PUBLIC network change releases its lease on failure and does not block other networks',async()=>{
 const saved=[],file={read:async()=>({version:1,records:structuredClone(saved)}),mutate:async fn=>{const result=fn({version:1,records:structuredClone(saved)});saved.splice(0,saved.length,...result.records)}},store=new CctpStore({file}),entered=Promise.withResolvers(),release=Promise.withResolvers(),failure=Error('PUBLIC configuration failure');
 const changing=store.withNetworkMutation('A',async()=>{entered.resolve();await release.promise;throw failure});await entered.promise;
 const record={id:'other',binding:{account:'PUBLIC',sourceNetwork:{id:'B'},destinationNetwork:{id:'C'}}};await store.insert(record);assert.equal(saved.length,1);release.resolve();await assert.rejects(changing,error=>error===failure);
 await store.insert({id:'after',binding:{account:'PUBLIC-other',sourceNetwork:{id:'A'},destinationNetwork:{id:'D'}}});assert.equal(saved.length,2);
});
