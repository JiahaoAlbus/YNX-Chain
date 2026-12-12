import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {MultichainService} from '../src/multichain-service.mjs';
import {CctpHistory} from '../src/features/cross-chain/cctp-history.mjs';
import {CctpReadonlyJournal} from '../src/features/cross-chain/cctp-readonly-journal.mjs';
import {verifyNativeOnlyArchive} from '../scripts/after-pack.mjs';
import {assertNativeOnlyPackageProfile,isNativeOnlyExcludedRuntime} from '../scripts/release-provenance.mjs';
import {DesktopAuthorizationController,parseWalletConnectActivation} from '../src/callback-policy.mjs';

test('PUBLIC packaged preload exposes original history but no cross-chain execution API',async()=>{
 const source=await readFile(new URL('../src/preload-native.cjs',import.meta.url),'utf8'),calls=[];let exposed;
 const ipc={invoke:(...args)=>{calls.push(args);return Promise.resolve()},on(){},removeListener(){}};
 vm.runInNewContext(source,{process:{argv:['electron']},require:name=>{assert.equal(name,'electron');return {ipcRenderer:ipc,contextBridge:{exposeInMainWorld:(_name,value)=>{exposed=value}}}},process:{argv:['electron']}});
 assert.equal(exposed.crossChain,undefined);assert.equal(exposed.onCrossChainContextChanged,undefined);
 await exposed.crossChainHistory();await exposed.crossChainObserve({id:'original',operationId:'step'});assert.deepEqual(calls,[['wallet:cross-chain-original-history'],['wallet:cross-chain-original-observe',{id:'original',operationId:'step'}]]);
});

test('PUBLIC cross-chain deep links cannot enter WalletConnect or original authorization',async()=>{
 let calls=0;const controller=new DesktopAuthorizationController({authority:{accountStatus:()=>{calls++;throw Error('unexpected account access')}},openExternal:()=>{calls++;throw Error('unexpected callback')}});
 for(const url of ['ynxwallet://cross-chain','ynxwallet://cctp?intent=original','ynxwallet://authorize/cctp?request=original']){
  assert.equal(parseWalletConnectActivation(url),null);const result=await controller.receive(url);assert.equal(result.acceptedForReview,false);assert.equal(controller.pending,null);
 }
 assert.equal(calls,0);
});

test('PUBLIC native-only service blocks cross-chain execution and returns old record without write',async()=>{
 const account='0x'+'11'.repeat(20),network={id:'old-network'},record={id:'original',account,network,cctp:{intentId:'original'},state:'unknown',raw:'private-original',hash:'0x'+'12'.repeat(32)};
 let effects=0;const config={read:async()=>({revision:1,selected:network.id,networks:[network]})};
 const service=new MultichainService({config,journal:{list:async()=>[record],transition:()=>{effects++;throw Error('write')}},adapter:{reconcile:()=>{effects++;throw Error('network')}},getContext:async()=>({account,revision:1,locked:false}),withSecret:()=>{effects++;throw Error('sign')},allowCctp:false});
 await assert.rejects(service.prepareCctpStep({}),{code:'CCTP_RELEASE_UNAVAILABLE'});
 assert.throws(()=>service.sendCctpStep('original',{}),{code:'CCTP_RELEASE_UNAVAILABLE'});
 await assert.rejects(service.checkCctpStep({}),{code:'CCTP_RELEASE_UNAVAILABLE'});
 service.reviews.set('original',{review:{expiresAt:Date.now()+10000,cctp:{}}});await assert.rejects(service.send('original',{}),{code:'CCTP_RELEASE_UNAVAILABLE'});
 const original=await service.check('original');assert.equal(original.hash,record.hash);assert.equal(original.state,'unknown');assert.equal('raw' in original,false);assert.equal(effects,0);
 record.state='included';record.receipt={hash:record.hash,blockHash:'0x'+'34'.repeat(32),blockNumber:'9',status:1,confirmationScope:'rpc-block-inclusion'};
 const history=await service.history(),checked=await service.check('original');for(const observed of [history.records[0],checked]){assert.equal(observed.state,'unknown');assert.equal(observed.receipt,null);assert.deepEqual(observed.retainedReceiptObservation,record.receipt);assert.equal(observed.currentObservationStorage,'unconfirmed');}
 assert.equal(effects,0);
});

test('PUBLIC release file rules exclude execution modules and keep shared original validators',async()=>{
 const metadata=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')),files=metadata.build.files;
 assert.ok(files.includes('!src/preload.cjs'));assert.ok(!files.includes('!src/preload-native.cjs'));
 for(const name of ['cctp-action.mjs','cctp-flow.mjs','cctp-ui.mjs'])assert.ok(files.includes('!src/features/cross-chain/'+name));
 for(const name of ['cctp-history.mjs','cctp-original-json.mjs','cctp-binding.mjs','cctp-record.mjs','cctp-wire.mjs','cctp-reader.mjs','cctp-readonly-recovery.mjs','cctp-readonly-journal.mjs'])assert.ok(!files.includes('!src/features/cross-chain/'+name));
 const html=await readFile(new URL('../src/index.html',import.meta.url),'utf8');assert.ok(!html.includes('desktop-open-crosschain'));
 const profile=JSON.parse(await readFile(new URL('../src/native-only-release-profile.json',import.meta.url),'utf8'));assert.equal(profile.crossChainExecution,false);assert.equal(profile.unknownRetryAuthorized,false);assert.equal(profile.missingHistoryBlocksNetworkMutation,true);
 assert.doesNotThrow(()=>assertNativeOnlyPackageProfile(metadata,profile));assert.throws(()=>assertNativeOnlyPackageProfile(metadata,{...profile,crossChainExecution:true}),/NATIVE_ONLY_RELEASE_PROFILE_INVALID/);
 assert.throws(()=>assertNativeOnlyPackageProfile({...metadata,build:{...metadata.build,files:files.filter(rule=>rule!=='!src/features/cross-chain/cctp-flow.mjs')}},profile),/NATIVE_ONLY_RELEASE_PROFILE_INVALID/);
 for(const name of ['apps/wallet-desktop/src/preload.cjs','apps/wallet-desktop/src/features/cross-chain/cctp-flow.mjs','apps/wallet-desktop/src/features/cross-chain/cctp-ui.test.mjs','apps/wallet-desktop/src/features/cross-chain/INTEGRATION.md'])assert.equal(isNativeOnlyExcludedRuntime(name),true);
 for(const name of ['apps/wallet-desktop/src/preload-native.cjs','apps/wallet-desktop/src/features/cross-chain/cctp-history.mjs','apps/wallet-desktop/src/features/cross-chain/cctp-record.mjs','apps/wallet-desktop/src/original-journal-validation.mjs','packages/wallet-auth/src/pq-wallet-policy.js'])assert.equal(isNativeOnlyExcludedRuntime(name),false);
});

test('PUBLIC after-pack validation refuses execution files and mismatched release preload',async()=>{
 const dev=await readFile(new URL('../src/preload.cjs',import.meta.url),'utf8'),native=await readFile(new URL('../src/preload-native.cjs',import.meta.url),'utf8');
 const entries=['/src/preload-native.cjs','/src/features/cross-chain/cctp-history.mjs','/src/features/cross-chain/cctp-original-json.mjs','/src/features/cross-chain/cctp-readonly-journal.mjs','/src/features/cross-chain/cctp-readonly-recovery.mjs','/src/features/cross-chain/cctp-binding.mjs','/src/features/cross-chain/cctp-record.mjs','/src/features/cross-chain/cctp-wire.mjs','/src/features/cross-chain/cctp-reader.mjs','/src/private-file-observation.mjs','/src/original-network-fields.mjs','/src/original-journal-validation.mjs','/src/legacy-records-ui.mjs','/src/native-payment-recipient.mjs','/src/native-receive-code.mjs','/src/local-transfer-draft.mjs','/src/native-receive-code-ui.mjs','/src/native-recipient-camera-ui.mjs','/src/native-recipient-scan-ui.mjs','/src/native-payment-recipient-ui.mjs','/src/evm-original-read.mjs'];
 const asar={listPackage:()=>entries,extractFile:()=>Buffer.from(native)};verifyNativeOnlyArchive(asar,'PUBLIC',dev);
 const originalJson=entries.indexOf('/src/features/cross-chain/cctp-original-json.mjs');entries.splice(originalJson,1);assert.throws(()=>verifyNativeOnlyArchive(asar,'PUBLIC',dev),/NATIVE_ONLY_RECOVERY_FILE_MISSING/);entries.splice(originalJson,0,'/src/features/cross-chain/cctp-original-json.mjs');
 for(const dependency of ['/src/features/cross-chain/cctp-binding.mjs','/src/features/cross-chain/cctp-record.mjs','/src/features/cross-chain/cctp-wire.mjs','/src/features/cross-chain/cctp-reader.mjs','/src/private-file-observation.mjs','/src/original-network-fields.mjs','/src/original-journal-validation.mjs','/src/legacy-records-ui.mjs','/src/native-payment-recipient.mjs','/src/native-receive-code.mjs','/src/local-transfer-draft.mjs','/src/native-receive-code-ui.mjs','/src/native-recipient-camera-ui.mjs','/src/native-recipient-scan-ui.mjs','/src/native-payment-recipient-ui.mjs','/src/evm-original-read.mjs']){const index=entries.indexOf(dependency);entries.splice(index,1);assert.throws(()=>verifyNativeOnlyArchive(asar,'PUBLIC',dev),/NATIVE_ONLY_RECOVERY_FILE_MISSING/,dependency);entries.splice(index,0,dependency)}
 entries.push('/src/features/cross-chain/cctp-flow.mjs');assert.throws(()=>verifyNativeOnlyArchive(asar,'PUBLIC',dev),/NATIVE_ONLY_EXECUTION_FILE_PACKAGED/);entries.pop();
 for(const extra of [
  '/src/features/pq-transaction/fixtures/test.json.gz','/src/features/pq-transaction/example.fixture.mjs',
  '/src/features/pq-transaction/example.test-body.mjs','/src/features/pq-transaction/example.test-runner.mjs',
  '/src/multichain-family-tron-submit.mjs','/node_modules/bitcoinjs-lib/index.js','/src/multichain-ui.mjs']){
  entries.push(extra);assert.throws(()=>verifyNativeOnlyArchive(asar,'PUBLIC',dev),/NATIVE_ONLY_EXECUTION_FILE_PACKAGED/);entries.pop();
 }
 entries.push('/src/preload.cjs');assert.throws(()=>verifyNativeOnlyArchive(asar,'PUBLIC',dev),/NATIVE_ONLY_EXECUTION_FILE_PACKAGED/);entries.pop();
 assert.throws(()=>verifyNativeOnlyArchive({...asar,extractFile:()=>Buffer.from(native+'changed')},'PUBLIC',dev),/NATIVE_ONLY_PRELOAD_INVALID/);
});

test('PUBLIC standalone original-history maintenance does not write files or accept missing originals',async t=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'ynx-cctp-readonly-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const history=path.join(dir,'history.json'),journal=path.join(dir,'journal.json'),contents=JSON.stringify({version:1,records:[]});
 await fs.writeFile(history,contents);await fs.writeFile(journal,contents);
 const script=new URL('../scripts/cctp-original-recovery.mjs',import.meta.url),run=promisify(execFile),account='0x'+'11'.repeat(20);
 if(!['darwin','linux'].includes(process.platform)){await assert.rejects(run(process.execPath,[fileURLToPath(script),history,journal,account]));assert.equal(await fs.readFile(history,'utf8'),contents);return;}
 const result=JSON.parse((await run(process.execPath,[fileURLToPath(script),history,journal,account])).stdout);
 assert.equal(result.writes,false);assert.equal(result.canRetry,false);assert.equal(result.absenceIsProof,false);assert.equal(result.accountAuthenticated,false);
 assert.equal(await fs.readFile(history,'utf8'),contents);assert.equal(await fs.readFile(journal,'utf8'),contents);
 await assert.rejects(run(process.execPath,[fileURLToPath(script),history,path.join(dir,'missing'),account]));
});

test('PUBLIC original-history reader rejects symlinks and files above its byte budget',async t=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'ynx-cctp-bounded-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'history.json'),link=path.join(dir,'link.json');await fs.writeFile(file,JSON.stringify({version:1,records:[]}));
 if(!['darwin','linux'].includes(process.platform)){await assert.rejects(new CctpHistory({filePath:file}).list('0x'+'11'.repeat(20)),{code:'CCTP_STORE_READ_UNSUPPORTED'});return;}
 await fs.symlink(file,link);
 await assert.rejects(new CctpHistory({filePath:link}).list('0x'+'11'.repeat(20)));
 await fs.writeFile(file,Buffer.alloc(4_000_001,0x20));await assert.rejects(new CctpHistory({filePath:file}).list('0x'+'11'.repeat(20)),{code:'MULTICHAIN_STORE_INVALID'});
 assert.equal((await fs.stat(file)).size,4_000_001);
});
test('PUBLIC readonly original journal neither creates missing files nor follows leaf symlinks',async t=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'ynx-cctp-journal-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'journal.json'),link=path.join(dir,'link.json'),journal=new CctpReadonlyJournal({filePath:file});
 if(!['darwin','linux'].includes(process.platform)){await assert.rejects(journal.list('network','account'),{code:'CCTP_STORE_READ_UNSUPPORTED'});await assert.rejects(fs.access(file));return;}
 await assert.rejects(journal.list('network','account'),{code:'MULTICHAIN_STORE_MISSING'});await assert.rejects(fs.access(file));
 const contents=JSON.stringify({version:1,records:[]});await fs.writeFile(file,contents);assert.deepEqual(await journal.list('network','account'),[]);
 await fs.symlink(file,link);await assert.rejects(new CctpReadonlyJournal({filePath:link}).list('network','account'));
 assert.equal(await fs.readFile(file,'utf8'),contents);assert.equal(typeof journal.transition,'undefined');
});

test('packaged bridge cannot start another network or submit a legacy transaction',async()=>{
 const source=await readFile(new URL('../src/preload-native.cjs',import.meta.url),'utf8');
 let exposed;
 runBridge();
 function runBridge(){vm.runInNewContext(source,{process:{argv:['electron']},require:()=>({ipcRenderer:{on(){}},contextBridge:{exposeInMainWorld(_name,api){exposed=api}}})})}
 assert.equal(exposed.localTransferDraft,undefined);
 assert.deepEqual(Object.keys(exposed).filter(name=>/^(?:family|multichain)/i.test(name)),[]);
 for(const name of ['crossChainHistory','crossChainObserve','receiveCode','paymentRecipient','onPayInvoiceLink'])assert.equal(typeof exposed[name],'function',name);
 const metadata=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
 for(const name of ['bitcoinjs-lib','tiny-secp256k1','tronweb','ecpair'])assert.equal(metadata.dependencies[name],undefined);
 for(const name of ['multichain-family-bitcoin-transfer','multichain-family-tron-submit','multichain-ui','multichain-bitcoin','multichain-tron','multichain-family-maintenance','multichain-journal','multichain-config','wallet-locale-multichain','receive-code-ui','recipient-camera-ui','recipient-scan-ui','payment-recipient-ui','multichain-service','multichain-evm','payment-recipient','receive-code']){
   assert.equal(isNativeOnlyExcludedRuntime('apps/wallet-desktop/src/'+name+'.mjs'),true);
 }
});
