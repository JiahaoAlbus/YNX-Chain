import test from 'node:test';import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,symlink,rm,realpath} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {assertCurrentNativeConsumerMapping} from './product-consumer-compatibility.mjs';
import {verifyPackagedSDKResolution} from './verify-packaged-sdk-resolution.mjs';
test('native identity requires exact current main and bridge, not a historical base with the same labels',()=>{
 const rows=['main.m','ynx-wallet-admission-parent.m'].map((n,i)=>({relativePath:'apps/developer/desktop/macos/'+n,role:'current own native source/header',bytes:i+1,sha256:String(i).repeat(64)}));
 assert.equal(assertCurrentNativeConsumerMapping(rows,rows).length,2);
 assert.throws(()=>assertCurrentNativeConsumerMapping(rows,rows.map((r,i)=>i? r:{...r,sha256:'f'.repeat(64)})));
 assert.throws(()=>assertCurrentNativeConsumerMapping(rows,[...rows,rows[0]]));assert.throws(()=>assertCurrentNativeConsumerMapping(rows,rows.slice(1)));
});
async function fixture(t,{split=false,missing=false,divergent=false}={}){
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-sdk-graph-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const sdk=join(root,'vendor/identity-admission'),old=join(root,'node_modules/@ynx-chain/wallet-auth');await mkdir(join(sdk,'src'),{recursive:true});await mkdir(join(root,'services/codeoss-service/src'),{recursive:true});await mkdir(join(root,'node_modules/@ynx-chain'),{recursive:true});
 const names=['original-ide-held-session-read','original-ide-admission','original-ide-deployment-v2-source'],exports={};
 for(const [i,name] of names.entries()){exports['./'+name]={types:'./src/'+name+'.d.ts',browser:null,node:'./src/'+name+'.js',default:null};await writeFile(join(sdk,'src',name+'.js'),'throw Error("SDK MUST NOT EXECUTE DURING ARTIFACT CHECK");');}
 for(const name of ['original-held-session-read','original-project-reader','original-deployment-v2-signer'])await writeFile(join(root,'services/codeoss-service/src',name+'.mjs'),'export {};');
 if(missing)delete exports['./original-ide-held-session-read'];if(divergent)exports['./original-ide-held-session-read'].import='./src/other.js';
 const pkg={name:'@ynx-chain/wallet-auth',type:'module',exports};await writeFile(join(sdk,'package.json'),JSON.stringify(pkg));
 if(split){await mkdir(join(old,'src'),{recursive:true});await writeFile(join(old,'package.json'),JSON.stringify(pkg));for(const name of names)await writeFile(join(old,'src',name+'.js'),'throw Error("OLD SDK MUST NOT EXECUTE");');}
 else await symlink(sdk,old,'dir');return root;
}
test('one physical SDK graph resolves Node exports without executing any SDK code',async t=>{const r=await verifyPackagedSDKResolution(await fixture(t));assert.equal(r.records.length,3);assert.equal(r.modulesExecuted,false);assert.equal(r.NativeAdmission,false);});
test('same-version stale second SDK copy is refused',async t=>{await assert.rejects(verifyPackagedSDKResolution(await fixture(t,{split:true})),{code:'YNX_PRODUCT_SDK_RESOLUTION_MISMATCH'});});
test('missing R2 or divergent import graph refuses without falling back',async t=>{for(const options of [{missing:true},{divergent:true}])await assert.rejects(verifyPackagedSDKResolution(await fixture(t,options)),{code:'YNX_PRODUCT_SDK_RESOLUTION_MISMATCH'});});
