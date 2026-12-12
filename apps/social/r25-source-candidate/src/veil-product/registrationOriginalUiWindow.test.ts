import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';
import * as enrollment from './firstDeviceEnrollment';
import {FirstDeviceChallengeGate} from './firstDeviceChallenge';
const value=(status:string)=>({status,nativeBoundary:'REQUIRED',deviceAuthorization:'REQUIRED'});
const tick=()=>new Promise<void>(r=>setImmediate(r));
const deferred=<T>()=>{let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>resolve=r);return{promise,resolve};};
// PUBLIC UI snapshots/Native status seams only; never account or Source authority.
for(const boundary of ['login','local']as const){
 test('enrollment preflight cannot move an old click into a replacement '+boundary+' snapshot with identical status',async()=>{
  let window={login:{},local:{}};let reads=0,prepares=0;const pending=deferred<unknown>();
  const gate=new enrollment.FirstDeviceEnrollmentGate(async()=>({observeFirstDeviceEnrollment:async()=>++reads===1?value('CHALLENGE_ISSUED_UNVERIFIED'):pending.promise,prepareFirstDeviceEnrollment:async()=>{prepares++;return value('ENROLLMENT_PENDING');}}),()=>{},()=>null,()=>window);
  await gate.observe();const original=gate.prepareByUser();await tick();window={...window,[boundary]:{}};pending.resolve(value('CHALLENGE_ISSUED_UNVERIFIED'));const result=await original;
  assert.equal(prepares,0);assert.equal(result.status,'ORIGINAL_INTENT_REQUIRED');assert.equal(gate.canPrepare(),false);
 });
 test('challenge preflight cannot move an old click into a replacement '+boundary+' snapshot with identical status',async()=>{
  let window={login:{},local:{}};let begins=0;const pending=deferred<unknown>();
  const gate=new FirstDeviceChallengeGate(async()=>({observeFirstDeviceChallenge:async()=>pending.promise,beginFirstDeviceChallenge:async()=>{begins++;return value('CHALLENGE_PENDING');},cancelFirstDeviceChallenge:async()=>value('CHALLENGE_CANCELED')}),()=>null,()=>window);
  const original=gate.continueByUser();await tick();window={...window,[boundary]:{}};pending.resolve(value('CHALLENGE_REQUIRED'));const result=await original;
  assert.equal(begins,0);assert.equal(result.status,'ORIGINAL_INTENT_REQUIRED');assert.equal(gate.canContinue(),false);
 });
 test('normal mounted enrollment binding captures actual '+boundary+' UI snapshot identity, not just status',async()=>{
  let login={pending:false,intent:'newIdentityFirstDevice',status:'ACCOUNT_OBSERVED'};let local={pending:false,result:{status:'LOCAL_KEYS_AUTHENTICATED'}};let reads=0,prepares=0;const pending=deferred<unknown>();
  const native={observeFirstDeviceEnrollment:async()=>++reads===1?value('CHALLENGE_ISSUED_UNVERIFIED'):pending.promise,prepareFirstDeviceEnrollment:async()=>{prepares++;return value('ENROLLMENT_PENDING');}};
  const root=process.cwd();const compiler=createRequire(resolve(root,'package.json'))('typescript')as typeof import('typescript');const file=resolve(root,'src/veil-product/firstDeviceEnrollmentModule.ts');const js=compiler.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:compiler.ModuleKind.CommonJS,target:compiler.ScriptTarget.ES2022}}).outputText;
  const output:{firstDeviceEnrollmentGate?:enrollment.FirstDeviceEnrollmentGate}={};runInNewContext(js,{exports:output,require(name:string){if(name==='react-native')return{Platform:{OS:'android'}};if(name==='expo-modules-core')return{requireOptionalNativeModule:()=>native};if(name==='./firstDeviceEnrollment')return enrollment;if(name==='./productController')return{veilProductController:{invalidate(){}}};if(name==='./accountLogin')return{accountLoginGate:{getSnapshot:()=>login}};if(name==='./localDeviceSetup')return{localAuthenticationGate:{getSnapshot:()=>local}};throw Error(name);}});
  const gate=output.firstDeviceEnrollmentGate!;await gate.observe();const original=gate.prepareByUser();await tick();if(boundary==='login')login={...login};else local={...local};pending.resolve(value('CHALLENGE_ISSUED_UNVERIFIED'));
  assert.equal((await original).status,'ORIGINAL_INTENT_REQUIRED');assert.equal(prepares,0);
 });
}
test('already dispatched enrollment result is retained after UI replacement without new prepare',async()=>{
 let window={login:{},local:{}};let prepares=0;const pending=deferred<unknown>();const gate=new enrollment.FirstDeviceEnrollmentGate(async()=>({observeFirstDeviceEnrollment:async()=>value('CHALLENGE_ISSUED_UNVERIFIED'),prepareFirstDeviceEnrollment:async()=>{prepares++;return pending.promise;}}),()=>{},()=>null,()=>window);
 await gate.observe();const original=gate.prepareByUser();await tick();assert.equal(prepares,1);window={login:{},local:{}};pending.resolve(value('ENROLLMENT_UNKNOWN_RETAINED'));assert.equal((await original).status,'ENROLLMENT_UNKNOWN_RETAINED');await gate.prepareByUser();assert.equal(prepares,1);
});
test('already dispatched challenge result and readonly recovery survive UI replacement without rebegin',async()=>{
 let window={login:{},local:{}};let begins=0;let reads=0;const pending=deferred<unknown>();const gate=new FirstDeviceChallengeGate(async()=>({observeFirstDeviceChallenge:async()=>value(++reads===1?'CHALLENGE_REQUIRED':'DEVICE_PROVISIONING_ORIGINAL_PENDING_RESTORED'),beginFirstDeviceChallenge:async()=>{begins++;return pending.promise;},cancelFirstDeviceChallenge:async()=>value('CHALLENGE_CANCELED')}),()=>null,()=>window);
 const original=gate.continueByUser();await tick();assert.equal(begins,1);window={login:{},local:{}};pending.resolve(value('CHALLENGE_UNKNOWN_RETAINED'));assert.equal((await original).status,'CHALLENGE_UNKNOWN_RETAINED');assert.equal((await gate.observe()).status,'DEVICE_PROVISIONING_ORIGINAL_PENDING_RESTORED');await gate.continueByUser();assert.equal(begins,1);
});
