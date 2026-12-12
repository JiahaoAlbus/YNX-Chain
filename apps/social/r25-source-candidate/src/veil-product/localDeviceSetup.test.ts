import assert from 'node:assert/strict';
import test from 'node:test';
import {decodeLocalDeviceSetup,localDeviceSetupStatuses,LocalDeviceSetupGate} from './localDeviceSetup';
const reply=(status='LOCAL_INITIALIZATION_PENDING')=>({status,nativeBoundary:'REQUIRED',deviceAuthorization:'REQUIRED'});
test('local setup results are exact diagnostics, never authority',()=>{
 for(const status of localDeviceSetupStatuses){const value=decodeLocalDeviceSetup(reply(status));assert.ok(Object.isFrozen(value));assert.equal(value.deviceAuthorization,'REQUIRED');}
 for(const delta of [{status:'AUTHORIZED'},{status:'OBSERVATION_TIMEOUT'},{nativeBoundary:'READY'},{deviceAuthorization:'APPROVED'},{privateKey:'forbidden'}])assert.throws(()=>decodeLocalDeviceSetup({...reply(),...delta}));
 let invoked=false;const raw=Object.defineProperty(reply(),'status',{enumerable:true,get(){invoked=true;return 'LOCAL_INITIALIZATION_PENDING';}});assert.throws(()=>decodeLocalDeviceSetup(raw));assert.equal(invoked,false);
});
test('observation timeout retains exact native call and original locale',async()=>{
 let finish!:(raw:unknown)=>void;const pending=new Promise<unknown>(resolve=>{finish=resolve;});let loads=0,calls=0;
 const gate=new LocalDeviceSetupGate(async()=>{loads++;return {initializeLocalDevice:async locale=>{calls++;assert.equal(locale,'zh');return pending;}};});
 assert.equal((await gate.observe('zh',2)).status,'OBSERVATION_TIMEOUT');
 assert.equal((await gate.observe('en',2)).status,'OBSERVATION_TIMEOUT');
 assert.equal(loads,1);assert.equal(calls,1);
 const last=gate.observe('en',100);finish(reply());assert.equal((await last).status,'LOCAL_INITIALIZATION_PENDING');assert.equal(calls,1);
});
test('missing module, rejection and invalid reply do not publish success',async()=>{
 for(const load of [async()=>null,async()=>{throw Error('test loader');}])assert.equal((await new LocalDeviceSetupGate(load).observe('en',100)).status,'UNAVAILABLE');
 for(const load of [async()=>({initializeLocalDevice:async()=>{throw Error('test native');}}),async()=>({initializeLocalDevice:async()=>reply('AUTHORIZED')})])assert.equal((await new LocalDeviceSetupGate(load).observe('en',100)).status,'RECOVERY_REQUIRED');
 const gate=new LocalDeviceSetupGate(async()=>null);await assert.rejects(gate.observe('en',0));await assert.rejects(gate.observe('en',120001));
});

test('a failed or malformed native reply retains the original and cannot start another setup',async()=>{
 for(const malformed of [false,true]){let loads=0,calls=0;const gate=new LocalDeviceSetupGate(async()=>{loads++;return {initializeLocalDevice:async()=>{calls++;if(!malformed)throw Error('bridge lost');return reply('AUTHORIZED');}}});
 const first=await gate.observe('en',100),second=await gate.observe('zh',100);assert.equal(first.status,'RECOVERY_REQUIRED');assert.strictEqual(second,first);assert.equal(loads,1);assert.equal(calls,1);assert.equal(second.deviceAuthorization,'REQUIRED');}
});
test('native recovery-required result retains the original and disables another setup',async()=>{
 let calls=0;const gate=new LocalDeviceSetupGate(async()=>({initializeLocalDevice:async()=>{calls++;return reply('RECOVERY_REQUIRED')}}));
 const first=await gate.observe('en',100);assert.equal(first.status,'RECOVERY_REQUIRED');assert.equal(gate.isRecoveryRequired(),true);
 const second=await gate.observe('zh',100);assert.strictEqual(second,first);assert.equal(calls,1);
});

test('concurrent observers share one rejected native call and keep the unknown result',async()=>{
 let reject!:(e:Error)=>void,calls=0;const gate=new LocalDeviceSetupGate(async()=>({initializeLocalDevice:async()=>{calls++;return new Promise((_,r)=>{reject=r})}}));
 const one=gate.observe('en',100),two=gate.observe('en',100);for(let i=0;i<8&&!reject;i++)await Promise.resolve();assert.equal(calls,1);reject(Error('lost response'));const [a,b]=await Promise.all([one,two]);assert.strictEqual(a,b);assert.strictEqual(await gate.observe('en',100),a);assert.equal(calls,1);
});
test('an observed native cancellation retains its existing explicit retry semantics',async()=>{
 let calls=0;const gate=new LocalDeviceSetupGate(async()=>({initializeLocalDevice:async()=>{calls++;return reply('AUTHENTICATION_CANCELLED')}}));assert.equal((await gate.observe('en',100)).status,'AUTHENTICATION_CANCELLED');assert.equal((await gate.observe('en',100)).status,'AUTHENTICATION_CANCELLED');assert.equal(calls,2);
});
