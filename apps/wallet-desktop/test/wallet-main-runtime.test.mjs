import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {PUBLICOriginalPreloadOwner,PUBLICPreloadAdmission} from './public-device-finalization-native.fixture.mjs';
const file=new URL('../src/wallet-main-runtime.mjs',import.meta.url).href;
const requests=[];
const kit=registerHooks({resolve(specifier,context,next){
  if(context.parentURL?.startsWith(file+'?')){
    if(specifier==='@ynx-chain/wallet-auth/original-wallet-main-namespace-bootstrap')return {shortCircuit:true,url:'data:text/javascript,export%20const%20initializeOriginalWalletMainNamespaceV1%3D()%3D%3EglobalThis.publicStart()%3B'};
    if(specifier.endsWith('/original-auth-runtime-image-source-v1.js'))return {url:new URL('./public-device-finalization-native.fixture.mjs',import.meta.url).href,shortCircuit:true};
  }
  return next(specifier,context);
}});
let n=0;
async function setup({read,brand=true,error=null}={}){
 const events=[];
 const fields={async recheck(){events.push('check');if(read)return read();}};
 const admission=brand?PUBLICOriginalPreloadOwner(fields):fields;
 PUBLICPreloadAdmission.current=()=>{events.push('assert');};
 const result=Object.freeze({admission,errorPresent:error!==null,error});
 globalThis.publicStart=()=>{events.push('start');return Object.freeze({completion:Promise.resolve(result),
   retire(){events.push('retire');},async join(){events.push('join');},async close(){events.push('close');},statusDATA(){}});};
 const {originalMainNamespaceStartup:main,refreshWalletImage:refresh}=await import(file+'?'+(++n));
 requests.push(main);
 return {events,main,refresh};
}
test('does not start the namespace on a request or accept a replacement after a cached success',async()=>{
 const {main,refresh,events}=await setup();
 await assert.rejects(refresh(),{code:'WALLET_MAIN_STARTUP_REQUIRED'});
 assert.deepEqual(events,[]);
 await main.settle(main.start());
 await assert.rejects(refresh({}),{code:'WALLET_MAIN_IMAGE_ZERO_INPUT'});
 await refresh();await refresh();
 assert.deepEqual(events,['start','check','assert','check','assert']);
 await main.shutdown();await assert.rejects(refresh(),{code:'WALLET_MAIN_STARTUP_RETIRED'});
 assert.deepEqual(events.slice(-3),['retire','join','close']);
});
test('a DATA holder or refused current image cannot reach Native',async()=>{
 const fake=await setup({brand:false});await fake.main.settle(fake.main.start());
 await assert.rejects(fake.refresh(),{code:'PUBLIC_IMAGE_OWNER'});
 assert.deepEqual(fake.events,['start']);
 const bad=await setup({read:()=>false});await bad.main.settle(bad.main.start());
 await assert.rejects(bad.refresh(),{code:'WALLET_MAIN_IMAGE_CURRENT_REQUIRED'});
 assert.deepEqual(bad.events,['start','check']);
 const expired=await setup();await expired.main.settle(expired.main.start());
 PUBLICPreloadAdmission.current=()=>{throw Error('revoked during check');};
 await assert.rejects(expired.refresh(),/revoked during check/);
});
test('quit while the same original is checking does not return a current assertion',async()=>{
 let enter,leave;
 const wait=new Promise(r=>leave=r),began=new Promise(r=>enter=r);
 const {main,refresh,events}=await setup({read:()=>{enter();return wait;}});
 await main.settle(main.start());const pending=refresh();await began;
 main.retire();leave();await assert.rejects(pending,{code:'WALLET_MAIN_STARTUP_RETIRED'});
 assert.deepEqual(events,['start','check','retire']);
});
test.after(async()=>{for(const main of requests)await main.shutdown();kit.deregister();delete globalThis.publicStart;});
