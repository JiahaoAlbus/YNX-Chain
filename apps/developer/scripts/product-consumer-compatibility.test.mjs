import test from 'node:test';import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,copyFile,readFile,rm,realpath} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {createHash} from 'node:crypto';import {pathToFileURL} from 'node:url';
import {assertCurrentNativeConsumerMapping} from './product-consumer-compatibility.mjs';
import {verifyPackagedSDKResolution} from './verify-packaged-sdk-resolution.mjs';
test('native identity requires exact main and bridge bytes with unique provenance labels',()=>{
 const rows=['main.m','ynx-wallet-admission-parent.m'].map((n,i)=>({relativePath:'apps/developer/desktop/macos/'+n,role:'current own native source/header',bytes:i+1,sha256:String(i).repeat(64)}));
 assert.equal(assertCurrentNativeConsumerMapping(rows,rows).length,2);
 assert.throws(()=>assertCurrentNativeConsumerMapping(rows,rows.map((r,i)=>i? r:{...r,sha256:'f'.repeat(64)})));
 assert.throws(()=>assertCurrentNativeConsumerMapping(rows,[...rows,rows[0]]));assert.throws(()=>assertCurrentNativeConsumerMapping(rows,rows.slice(1)));
});
async function fixture(t,{split=false,missing=false,divergent=false}={}){
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-sdk-graph-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const sdk=join(root,'vendor/identity-admission'),old=join(root,'node_modules/@ynx-chain/wallet-auth');await mkdir(join(sdk,'src'),{recursive:true});await mkdir(join(root,'services/codeoss-service/src'),{recursive:true});await mkdir(join(root,'desktop'),{recursive:true});await mkdir(join(sdk,'scripts'),{recursive:true});await copyFile(new URL('../desktop/identity-sdk-loader.mjs',import.meta.url),join(root,'desktop/identity-sdk-loader.mjs'));await mkdir(join(root,'node_modules/@ynx-chain'),{recursive:true});
 const names=['original-ide-held-session-read','original-ide-admission','original-ide-deployment-v2'],exports={};
 for(const [i,name] of names.entries()){exports['./'+name]={types:'./src/'+name+'.d.ts',browser:null,node:'./src/'+name+'.js',default:null};await writeFile(join(sdk,'src',name+'.js'),'throw Error("SDK MUST NOT EXECUTE DURING ARTIFACT CHECK");');}
 for(const name of ['original-held-session-read','original-project-reader','original-deployment-v2-signer'])await writeFile(join(root,'services/codeoss-service/src',name+'.mjs'),'export {};');
 if(missing)delete exports['./original-ide-held-session-read'];if(divergent)exports['./original-ide-held-session-read'].import='./src/other.js';
 const pkg={name:'@ynx-chain/wallet-auth',type:'module',exports};await writeFile(join(sdk,'package.json'),JSON.stringify(pkg));
 if(split){await mkdir(join(old,'src'),{recursive:true});await writeFile(join(old,'package.json'),JSON.stringify(pkg));for(const name of names)await writeFile(join(old,'src',name+'.js'),'throw Error("OLD SDK MUST NOT EXECUTE");');}
 for(const rel of ['scripts/ynx-ide-service-admission-supplier.mjs','src/original-ide-service-admission-startup.js'])await writeFile(join(sdk,rel),'throw Error("SDK MUST NOT EXECUTE DURING ARTIFACT CHECK");');
 const files=[];for(const rel of ['package.json',...names.map(n=>'src/'+n+'.js'),'scripts/ynx-ide-service-admission-supplier.mjs','src/original-ide-service-admission-startup.js']){const bytes=await readFile(join(sdk,rel));files.push({path:rel,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}
 await writeFile(join(root,'identity-sdk-pins.json'),JSON.stringify({schema:'YNX_IDE_SDK_CODE_PINS/v1',files}));return root;
}
test('one physical SDK graph resolves Node exports without executing any SDK code',async t=>{const r=await verifyPackagedSDKResolution(await fixture(t));assert.equal(r.records.length,5);assert.equal(r.modulesExecuted,false);assert.equal(r.NativeAdmission,false);});
test('stale caller node_modules never redirects the anchored public Node exports',async t=>{const root=await fixture(t,{split:true}),r=await verifyPackagedSDKResolution(root);assert.ok(r.records.every(row=>row.url.startsWith(pathToFileURL(join(root,'vendor/identity-admission')).href+'/')));});
test('missing R2 or divergent import graph refuses without falling back',async t=>{for(const options of [{missing:true},{divergent:true}])await assert.rejects(verifyPackagedSDKResolution(await fixture(t,options)),{code:'YNX_PRODUCT_SDK_RESOLUTION_MISMATCH'});});

test('changed supplier code refuses before even the fixed startup module executes',async t=>{const root=await fixture(t);await writeFile(join(root,'vendor/identity-admission/src/original-ide-admission.js'),'throw Error("MUST NOT EXECUTE ALTERED SOURCE");');const {loadBundledIdentitySDK}=await import(pathToFileURL(join(root,'desktop/identity-sdk-loader.mjs')).href);await assert.rejects(loadBundledIdentitySDK('scripts/ynx-ide-service-admission-supplier.mjs'),{code:'YNX_PRODUCT_SDK_RESOLUTION_MISMATCH'});});
async function repin(root,rel,body){
 await writeFile(join(root,'vendor/identity-admission',rel),body);
 const path=join(root,'identity-sdk-pins.json'),manifest=JSON.parse(await readFile(path));
 const row=manifest.files.find(r=>r.path===rel);row.bytes=Buffer.byteLength(body);row.sha256=createHash('sha256').update(body).digest('hex');await writeFile(path,JSON.stringify(manifest));
}
test('actual default held reader selects the fixed SDK, never stale caller node_modules',async t=>{
 const root=await fixture(t,{split:true});
 await repin(root,'src/original-ide-held-session-read.js','throw Object.assign(Error("PUBLIC_EXPECTED_FIXED_SDK"),{code:"PUBLIC_EXPECTED_FIXED_SDK"});');
 await copyFile(new URL('../services/codeoss-service/src/original-held-session-read.mjs',import.meta.url),join(root,'services/codeoss-service/src/original-held-session-read.mjs'));
 const {createOriginalIDEHeldRead}=await import(pathToFileURL(join(root,'services/codeoss-service/src/original-held-session-read.mjs')).href);
 const held=createOriginalIDEHeldRead();assert.equal(held.status().acquisitionEntered,false);
 await assert.rejects(held.assertCurrent(),{code:'PUBLIC_EXPECTED_FIXED_SDK'});await held.close();
 assert.equal(held.status().ownerRetained,false);
});
test('startup import stays lazy; damaged package refuses before supplier evaluation',async t=>{
 const root=await fixture(t);for(const file of ['wallet-admission-startup.mjs','wallet-admission-delivery.mjs'])await copyFile(new URL('../desktop/'+file,import.meta.url),join(root,'desktop',file));
 await writeFile(join(root,'vendor/identity-admission/scripts/ynx-ide-service-admission-supplier.mjs'),'throw Error("SUPPLIER_EXECUTED_BEFORE_PINS");');
 const {openBundledWalletAdmission}=await import(pathToFileURL(join(root,'desktop/wallet-admission-startup.mjs')).href);
 const facade=await openBundledWalletAdmission('PUBLIC_NO_AUTHORITY');assert.throws(()=>facade.assertCurrent(),{code:'YNX_PRODUCT_SDK_RESOLUTION_MISMATCH'});
 facade.close();assert.deepEqual(await facade.finishCleanup(),{complete:true});
});
test('a graph changed after a successful inspection is rechecked before import',async t=>{
 const root=await fixture(t);await verifyPackagedSDKResolution(root);
 await writeFile(join(root,'vendor/identity-admission/src/original-ide-admission.js'),'throw Error("ALTERED_AFTER_CHECK");');
 const {loadBundledIdentitySDK}=await import(pathToFileURL(join(root,'desktop/identity-sdk-loader.mjs')).href);
 await assert.rejects(loadBundledIdentitySDK('original-ide-admission'),{code:'YNX_PRODUCT_SDK_RESOLUTION_MISMATCH'});
});
