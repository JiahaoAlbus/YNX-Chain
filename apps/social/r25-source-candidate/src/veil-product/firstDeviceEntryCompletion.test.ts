import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import type {EnrollmentModule} from './firstDeviceEnrollment';

// Public projection controls only, not login/device authority or runtime acceptance.
const root = process.env.YNX_SOCIAL_ENTRY_SOURCE ?? process.cwd();
const load = (name: string) => import(pathToFileURL(resolve(root, 'src/veil-product', name)).href);
const modules = Promise.all([
  load('firstDeviceEnrollment.ts'), load('firstDeviceChallengeBridge.ts'),
  load('firstDeviceChallenge.ts'), load('productController.ts'), load('copy.ts'),
]);
const statuses = [
  'ACCOUNT_SERVICE_INSTANCE_REQUIRED', 'ACCOUNT_CHANNEL_UNKNOWN_RETAINED',
  'ENROLLMENT_ACCEPTED_PRODUCT_SOURCE_REQUIRED', 'NATIVE_PRODUCT_ATTACHED_OBSERVED',
] as const;
const projection = (status: string) => ({status, nativeBoundary: 'REQUIRED', deviceAuthorization: 'REQUIRED'});

test('both normal native projections preserve all four post-source states without granting authority', async () => {
  const [enrollment, challenge] = await modules;
  for (const status of statuses) {
    assert.deepEqual(enrollment.decodeEnrollment(projection(status)), projection(status));
    assert.deepEqual(challenge.decodeChallenge(projection(status)), projection(status));
  }
  assert.deepEqual([...challenge.challengeStatuses], [...enrollment.enrollmentStatuses]);
});

test('each observed native advancement prevents another enrollment even after a stale challenge result', async () => {
  const [enrollment] = await modules;
  for (const status of [...statuses, 'ENROLLMENT_COMMITTED_UNVERIFIED']) {
    let selected = status;
    let prepares = 0;
    const native: EnrollmentModule = {
      async observeFirstDeviceEnrollment() { return projection(selected); },
      async prepareFirstDeviceEnrollment() { prepares++; return projection('ENROLLMENT_PENDING'); },
    };
    const gate = new enrollment.FirstDeviceEnrollmentGate(async () => native);
    assert.equal((await gate.observe()).status, status);
    selected = 'CHALLENGE_ISSUED_UNVERIFIED';
    await gate.observe();
    assert.equal(gate.canPrepare(), false, status);
    await gate.prepareByUser();
    assert.equal(prepares, 0, status);
  }
});

test('challenge ownership retains advancement and cannot cancel an already accepted product', async () => {
  const [, , challenge] = await modules;
  for (const status of [...statuses, 'ENROLLMENT_COMMITTED_UNVERIFIED']) {
    let selected = status;
    let begins = 0;
    let cancels = 0;
    const native = {
      async observeFirstDeviceChallenge() { return projection(selected); },
      async beginFirstDeviceChallenge() { begins++; return projection('CHALLENGE_PENDING'); },
      async cancelFirstDeviceChallenge() { cancels++; return projection('CHALLENGE_CANCEL_PENDING'); },
    };
    const gate = new challenge.FirstDeviceChallengeGate(async () => native, () => null);
    assert.equal((await gate.observe()).status, status);
    assert.equal(gate.getSnapshot().begun, true);
    const cancellable = status === 'ACCOUNT_SERVICE_INSTANCE_REQUIRED' || status === 'ACCOUNT_CHANNEL_UNKNOWN_RETAINED';
    assert.equal(gate.canCancel(), cancellable);
    if (!cancellable) {
      await gate.cancelByUser();
      assert.equal(cancels, 0);
    }
    selected = 'CHALLENGE_REQUIRED';
    await gate.observe();
    assert.equal(gate.canContinue(), false);
    await gate.continueByUser();
    assert.equal(begins, 0);
  }
});

test('actual enrollment module invalidates the normal controller once and still requires a fresh native read', async () => {
  const [enrollment, , , product] = await modules;
  const controller = new product.VeilProductController();
  controller.activate();
  const read = controller.beginRead();
  assert.ok(read);
  controller.completeRead(read, {context: read.context, snapshot: {kind: 'LOCKED'}});
  controller.release(read);
  const before = controller.getSnapshot();
  let selected = 'ENROLLMENT_ACCEPTED_PRODUCT_SOURCE_REQUIRED';
  let prepares = 0;
  const native: EnrollmentModule = {
    async observeFirstDeviceEnrollment() { return projection(selected); },
    async prepareFirstDeviceEnrollment() { prepares++; return projection('ENROLLMENT_PENDING'); },
  };
  const compiler = createRequire(resolve(root, 'package.json'))('typescript') as typeof import('typescript');
  const file = resolve(root, 'src/veil-product/firstDeviceEnrollmentModule.ts');
  const compiled = compiler.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {module: compiler.ModuleKind.CommonJS, target: compiler.ScriptTarget.ES2022},
  }).outputText;
  const exported: {firstDeviceEnrollmentGate?: InstanceType<typeof enrollment.FirstDeviceEnrollmentGate>} = {};
  runInNewContext(compiled, {
    exports: exported,
    require(name: string) {
      if (name === 'react-native') return {Platform: {OS: 'android'}};
      if (name === 'expo-modules-core') return {requireOptionalNativeModule(value: string) {
        assert.equal(value, 'YNXSocialCryptoEngine'); return native;
      }};
      if (name === './firstDeviceEnrollment') return enrollment;
      if (name === './productController') return {veilProductController: controller};
      if (name === './accountLogin') return {accountLoginGate: {getSnapshot: () => ({pending:false,intent:null,status:'UNAVAILABLE'})}};
      if (name === './localDeviceSetup') return {localAuthenticationGate: {getSnapshot: () => ({pending:false,result:null})}};
      throw new Error('UNEXPECTED_TEST_IMPORT:' + name);
    },
  }, {filename: file});
  const gate = exported.firstDeviceEnrollmentGate;
  assert.ok(gate);
  await gate.observe();
  assert.equal(controller.getSnapshot(), before, 'missing product source does not fake an attached product');
  selected = 'NATIVE_PRODUCT_ATTACHED_OBSERVED';
  assert.equal((await gate.observe()).status, selected);
  assert.equal(controller.getSnapshot().snapshot, null);
  assert.equal(controller.getSnapshot().needsRead, true);
  assert.equal(controller.canExecute('sendMessage'), false);
  const next = controller.beginRead();
  assert.ok(next);
  controller.completeRead(next, {context: next.context, snapshot: {kind: 'LOCKED'}});
  controller.release(next);
  const fresh = controller.getSnapshot();
  await gate.observe();
  assert.equal(controller.getSnapshot(), fresh, 'polling does not erase the conversation view repeatedly');
  assert.equal(controller.canExecute('sendMessage'), false);
  assert.equal(prepares, 0);
});

test('post-source projection never accepts authority, secret fields, accessors or unknown states', async () => {
  const [enrollment, challenge] = await modules;
  let reads = 0;
  for (const status of statuses) {
    const malformed = [
      {...projection(status), deviceAuthorization: 'AUTHORIZED'},
      {...projection(status), nativeBoundary: 'READY'},
      {...projection(status), privateKey: 'not-a-key'},
      {...projection(status), get status() { reads++; return status; }},
    ];
    for (const value of malformed) {
      assert.throws(() => enrollment.decodeEnrollment(value));
      assert.throws(() => challenge.decodeChallenge(value));
    }
  }
  assert.throws(() => enrollment.decodeEnrollment(projection('AUTHORIZED')));
  assert.equal(reads, 0);
  let notifications = 0;
  const gate = new enrollment.FirstDeviceEnrollmentGate(async () => ({
    async observeFirstDeviceEnrollment() { return {...projection('NATIVE_PRODUCT_ATTACHED_OBSERVED'), authorized: true}; },
    async prepareFirstDeviceEnrollment() { throw Error('MUST_NOT_PREPARE'); },
  }), () => { notifications++; });
  assert.equal((await gate.observe()).status, 'ENROLLMENT_UNKNOWN_RETAINED');
  assert.equal(notifications, 0);
});

test('an observation callback cannot replace native state or strand the original gate', async () => {
  const [enrollment] = await modules;
  let notifications = 0;
  const gate = new enrollment.FirstDeviceEnrollmentGate(async () => ({
    async observeFirstDeviceEnrollment() { return projection('NATIVE_PRODUCT_ATTACHED_OBSERVED'); },
    async prepareFirstDeviceEnrollment() { throw Error('MUST_NOT_PREPARE'); },
  }), () => { notifications++; throw Error('OBSERVER_FAILURE'); });
  assert.equal((await gate.observe()).status, 'NATIVE_PRODUCT_ATTACHED_OBSERVED');
  assert.equal(gate.snapshot().pending, false);
  assert.equal((await gate.observe()).status, 'NATIVE_PRODUCT_ATTACHED_OBSERVED');
  assert.equal(notifications, 1);
  assert.equal(gate.canPrepare(), false);
});

test('all new normal registration observations have distinct English and Chinese user copy', async () => {
  const [, , challenge, , copy] = await modules;
  for (const status of statuses) {
    const key = challenge.challengeCopy[status];
    assert.equal(typeof key, 'string');
    const en = copy.productCopy('en', key);
    const zh = copy.productCopy('zh', key);
    assert.ok(typeof en === 'string' && en.length > 0);
    assert.ok(typeof zh === 'string' && zh.length > 0);
    assert.notEqual(en, zh);
    assert.ok(!en.includes(status) && !zh.includes(status));
  }
});

for(const boundary of ['login-cancel','local-auth-loss']as const){
 test('normal enrollment module prerequisite: '+boundary+' during preflight stops physical prepare',async()=>{
  const [enrollment]=await modules;let prepares=0;let reads=0;let resolveOriginal!:(v:unknown)=>void;
  let login={pending:false,intent:'newIdentityFirstDevice',status:'ACCOUNT_OBSERVED'};
  let local={pending:false,result:{status:'LOCAL_KEYS_AUTHENTICATED'}};
  const native={observeFirstDeviceEnrollment:async()=>++reads===2?new Promise(r=>resolveOriginal=r):projection('CHALLENGE_ISSUED_UNVERIFIED'),prepareFirstDeviceEnrollment:async()=>{prepares++;return projection('ENROLLMENT_PENDING');}};
  const compiler=createRequire(resolve(root,'package.json'))('typescript')as typeof import('typescript');const file=resolve(root,'src/veil-product/firstDeviceEnrollmentModule.ts');
  const compiled=compiler.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:compiler.ModuleKind.CommonJS,target:compiler.ScriptTarget.ES2022}}).outputText;
  const output:{firstDeviceEnrollmentGate?:InstanceType<typeof enrollment.FirstDeviceEnrollmentGate>}={};
  runInNewContext(compiled,{exports:output,require(name:string){if(name==='react-native')return{Platform:{OS:'android'}};if(name==='expo-modules-core')return{requireOptionalNativeModule:()=>native};if(name==='./firstDeviceEnrollment')return enrollment;if(name==='./productController')return{veilProductController:{invalidate(){}}};if(name==='./accountLogin')return{accountLoginGate:{getSnapshot:()=>login}};if(name==='./localDeviceSetup')return{localAuthenticationGate:{getSnapshot:()=>local}};throw Error(name);}});
  const gate=output.firstDeviceEnrollmentGate!;await gate.observe();assert.equal(gate.canPrepare(),true);const pending=gate.prepareByUser();await new Promise<void>(r=>setImmediate(r));
  if(boundary==='login-cancel')login={...login,status:'CANCELLED'};else local={...local,result:{status:'AUTHENTICATION_CANCELLED'}};
  resolveOriginal(projection('CHALLENGE_ISSUED_UNVERIFIED'));const result=await pending;
  assert.equal(result.status,boundary==='login-cancel'?'ORIGINAL_A_LOGIN_REQUIRED':'LOCAL_KEYS_REQUIRED');assert.equal(prepares,0);assert.equal(gate.canPrepare(),false);
 });
}
