import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {createECDH} from 'node:crypto';
const url=new URL('../src/wallet-confirmation-key.mjs',import.meta.url).href;
const hook=registerHooks({resolve(name,context,next){
  if(context.parentURL===url){
    if(name==='./wallet-main-runtime.mjs')return {url:'data:text/javascript,export%20const%20refreshWalletImage%3D()%3D%3EglobalThis.publicRefresh()%3B',shortCircuit:true};
    if(name.endsWith('/original-auth-identity-fixed-native-image.js'))return {url:'data:text/javascript,export%20const%20loadOriginalAuthIdentityNativeImage%3D()%3D%3EglobalThis.publicImage%3B',shortCircuit:true};
  }
  return next(name,context);
}});
const {reviewDeviceKey}=await import(url);
const operationId='a'.repeat(64),address='ynx1public',permit=Buffer.from('4'.repeat(64));
function fixture(){
  const events=[],key=createECDH('prime256v1').generateKeys();
  let valid=true;
  const live=()=>{if(!valid)throw Error('locked');};
  globalThis.publicRefresh=async()=>{live();events.push('check');};
  const api=globalThis.publicImage={
    async originalPQConfirmationProbeV1(){events.push('probe');return permit;},
    async originalPQConfirmationPublicV1(){events.push('read');return key;},
    async originalPQConfirmationCreateV1(pin){assert.deepEqual(pin,permit);events.push('create');return key;},
  };
  const guard={assert:live},options={create:true,address,operationId,guard,stillHere:live,claim(){events.push('reserve');}};
  function run(create,ask){return reviewDeviceKey({...options,create},arg=>{
    assert.deepEqual(arg,{operationId,address,digest:permit.toString()});
    events.push('prompt');return ask();
  });}
  return {run,api,key,events,lock(){valid=false;}};
}
test('create requires a checked permit, user choice, reservation, fresh admission and exact independent public read',async()=>{
  const f=fixture();assert.equal(await f.run(true,()=>true),f.key.toString('hex'));
  assert.deepEqual(f.events,['check','probe','prompt','check','reserve','create','check','read','check']);
  const old=fixture();assert.equal(await old.run(false,()=>assert.fail()),old.key.toString('hex'));
  assert.deepEqual(old.events,['check','read','check']);
});
test('cancel, lock, invalid permit or changed image cannot reserve or create',async()=>{
  const a=fixture();assert.equal(await a.run(true,()=>false),null);
  const b=fixture();await assert.rejects(b.run(true,()=>{b.lock();return true;}),/locked/);
  const c=fixture();c.api.originalPQConfirmationProbeV1=async()=>Buffer.from('x');
  await assert.rejects(c.run(true,()=>assert.fail()),/IMAGE/);
  const d=fixture();await assert.rejects(d.run(true,()=>{globalThis.publicImage={...d.api};return true;}),/IMAGE/);
  for(const f of [a,b,c,d])assert.equal(f.events.includes('reserve')||f.events.includes('create'),false);
});
test('lost creation ACK and changed on-device public point never return a success or second creation',async()=>{
  const a=fixture();a.api.originalPQConfirmationCreateV1=async()=>{a.events.push('create');throw Error('ACK');};
  await assert.rejects(a.run(true,()=>true),/ACK/);
  assert.equal(a.events.filter(e=>e==='create').length,1);assert.equal(a.events.includes('read'),false);
  const b=fixture();b.api.originalPQConfirmationPublicV1=async()=>createECDH('prime256v1').generateKeys();
  await assert.rejects(b.run(true,()=>true),/CHANGED/);
  assert.equal(b.events.filter(e=>e==='create').length,1);
});
test.after(()=>{hook.deregister();delete globalThis.publicImage;delete globalThis.publicRefresh;});
