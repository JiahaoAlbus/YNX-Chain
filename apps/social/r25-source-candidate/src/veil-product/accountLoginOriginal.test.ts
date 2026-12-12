import assert from 'node:assert/strict';
import test from 'node:test';
import {AccountLoginGate, decodeAccountLoginOriginal, type AccountLoginModule} from './accountLogin';

const observation = (originalCase: string | null, status = 'AWAIT_CALLBACK') => ({version: 1, scope: 'PROCESS', originalState: originalCase === null ? 'ABSENT' : 'RETAINED', originalCase, status, deviceAuthorization: 'REQUIRED'});
const outcome = (status = 'AWAIT_CALLBACK') => ({status, deviceAuthorization: 'REQUIRED'});
const base = (): AccountLoginModule => ({beginAccountLogin: async () => { throw Error('unexpected begin'); }, observeAccountLogin: async () => { throw Error('unexpected observe'); }, cancelAccountLogin: async () => { throw Error('unexpected cancel'); }});

test('native original decoder has a fixed public shape and does not invoke accessors', () => {
  const cases = ['newIdentityFirstDevice', 'existingIdentityAddDevice', 'restoreIdentity', 'revokedDeviceAttempt'];
  for (const [index, native] of ['A', 'B', 'C', 'D'].entries()) {
    const actual = decodeAccountLoginOriginal(observation(native));
    assert.equal(actual.intent, cases[index]); assert.equal(actual.deviceAuthorization, 'REQUIRED'); assert.ok(Object.isFrozen(actual));
  }
  let touched = false;
  const getter = {...observation('A'), get originalCase() { touched = true; return 'A'; }};
  for (const raw of [null, [], {}, getter, {...observation('A'), cookie: 'secret'}, {...observation('A'), scope: 'DURABLE'}, {...observation('A'), version: 2}, {...observation(null), originalState: 'RETAINED'}, {...observation('A'), originalState: 'ABSENT'}, {...observation('A'), originalCase: 'E'}, {...observation('A'), deviceAuthorization: 'AUTHORIZED'}, {...observation('A'), [Symbol('extra')]: 1}, Object.create(observation('A'))]) assert.throws(() => decodeAccountLoginOriginal(raw));
  assert.equal(touched, false);
});

test('fresh JS restores each retained native case through a read without starting login', async () => {
  for (const [index, native] of ['A', 'B', 'C', 'D'].entries()) {
    const cases = ['newIdentityFirstDevice', 'existingIdentityAddDevice', 'restoreIdentity', 'revokedDeviceAttempt'] as const;
    const selected = cases[index]; assert.ok(selected);
    const calls: string[] = [];
    const gate = new AccountLoginGate(async () => ({...base(), readAccountLoginOriginal: async () => { calls.push('read'); return observation(native); }, observeAccountLogin: async () => { calls.push('observe'); return outcome('ACCOUNT_OBSERVED'); }}));
    assert.equal((await gate.recoverOriginal()).status, 'AWAIT_CALLBACK');
    assert.equal(gate.getSnapshot().intent, selected);
    assert.equal((await gate.execute('begin', selected)).status, 'ACCOUNT_OBSERVED');
    assert.deepEqual(calls, ['read', 'observe']);
    for (const other of cases.filter(value => value !== selected)) assert.equal(gate.canSelectIntent(other), false);
  }
});

test('a read showing no process owner still allows the first explicit begin', async () => {
  const calls: string[] = [];
  const gate = new AccountLoginGate(async () => ({...base(), readAccountLoginOriginal: async () => { calls.push('read'); return observation(null, 'UNAVAILABLE'); }, beginAccountLogin: async selected => { calls.push(`begin:${selected}`); return outcome(); }}));
  assert.equal((await gate.recoverOriginal()).status, 'UNAVAILABLE'); assert.equal(gate.getSnapshot().intent, null);
  assert.equal((await gate.execute('begin', 'newIdentityFirstDevice')).status, 'AWAIT_CALLBACK');
  assert.deepEqual(calls, ['read', 'begin:A']);
});

test('read timeout keeps the original physical read and blocks selection changes', async () => {
  let finish!: (value: unknown) => void; let reads = 0;
  const gate = new AccountLoginGate(async () => ({...base(), readAccountLoginOriginal: () => { reads++; return new Promise(resolve => { finish = resolve; }); }}));
  assert.equal((await gate.recoverOriginal(1)).status, 'OBSERVATION_PENDING');
  assert.equal(gate.canSelectIntent('newIdentityFirstDevice'), false);
  assert.equal((await gate.execute('begin', 'newIdentityFirstDevice')).status, 'BUSY');
  assert.equal(gate.getSnapshot().intent, null);
  const joined = gate.recoverOriginal(); finish(observation('C'));
  assert.equal((await joined).status, 'AWAIT_CALLBACK'); assert.equal(reads, 1);
  assert.equal(gate.getSnapshot().intent, 'restoreIdentity'); assert.equal(gate.isPending(), false);
});

test('invalid or failed native observations do not invent a selected case', async () => {
  for (const readAccountLoginOriginal of [async () => ({...observation('A'), originalState: 'ABSENT'}), async () => { throw Error('private failure'); }]) {
    const gate = new AccountLoginGate(async () => ({...base(), readAccountLoginOriginal}));
    assert.equal((await gate.recoverOriginal()).status, 'REVIEW_REQUIRED');
    assert.equal(gate.getSnapshot().intent, null); assert.equal(gate.isPending(), false);
    assert.equal(gate.canSelectIntent('newIdentityFirstDevice'), false);
    assert.equal((await gate.execute('begin', 'newIdentityFirstDevice')).status, 'REVIEW_REQUIRED');
  }
});

test('closed retained case remains closed and cannot become a different first device', async () => {
  const gate = new AccountLoginGate(async () => ({...base(), readAccountLoginOriginal: async () => observation('D', 'CLOSED')}));
  assert.equal((await gate.recoverOriginal()).status, 'CLOSED');
  assert.equal(gate.getSnapshot().intent, 'revokedDeviceAttempt');
  assert.equal((await gate.execute('begin', 'newIdentityFirstDevice')).status, 'BUSY');
});

test('missing original-read support stays explicit without starting another owner', async () => {
  assert.equal((await new AccountLoginGate(async () => base()).recoverOriginal()).status, 'REVIEW_REQUIRED');
  assert.equal((await new AccountLoginGate(async () => null).recoverOriginal()).status, 'UNAVAILABLE');
});

test('the first explicit begin waits for the native original query before selecting a case', async () => {
  let finish!: (value: unknown) => void;
  const calls: string[] = [];
  const gate = new AccountLoginGate(async () => ({...base(), readAccountLoginOriginal: () => {
    calls.push('read'); return new Promise(resolve => { finish = resolve; });
  }, beginAccountLogin: async selected => { calls.push(`begin:${selected}`); return outcome(); }}));
  assert.equal(gate.canSelectIntent('newIdentityFirstDevice'), false);
  const beginning = gate.execute('begin', 'newIdentityFirstDevice');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['read']); assert.equal(gate.getSnapshot().intent, null);
  finish(observation('B'));
  assert.equal((await beginning).status, 'BUSY');
  assert.equal(gate.getSnapshot().intent, 'existingIdentityAddDevice');
  assert.deepEqual(calls, ['read']);
});

test('explicit recovery reloads only after loader rejection without starting native login', async () => {
 let loads=0,reads=0,starts=0;
 const gate=new AccountLoginGate(async()=>{if(++loads===1)throw Error('module load');return {...base(),readAccountLoginOriginal:async()=>{reads++;return observation('A')},beginAccountLogin:async()=>{starts++;return outcome()}}});
 assert.equal((await gate.recoverOriginal()).status,'REVIEW_REQUIRED');assert.equal(gate.getSnapshot().originalState,'UNAVAILABLE');
 assert.equal((await gate.recoverOriginal()).status,'AWAIT_CALLBACK');assert.equal(loads,2);assert.equal(reads,1);assert.equal(starts,0);
});
test('concurrent recovery shares a failed load and later shares one replacement load', async () => {
 let loads=0,reject!:(e:Error)=>void,resolve!:(m:AccountLoginModule)=>void,reads=0;
 const gate=new AccountLoginGate(()=>{loads++;return loads===1?new Promise((_,r)=>reject=r):new Promise(r=>resolve=r)});
 const a=gate.recoverOriginal(),b=gate.recoverOriginal();await new Promise(r=>setImmediate(r));assert.equal(loads,1);reject(Error('load'));assert.equal((await a).status,'REVIEW_REQUIRED');assert.equal((await b).status,'REVIEW_REQUIRED');
 const c=gate.recoverOriginal(),d=gate.recoverOriginal();await new Promise(r=>setImmediate(r));assert.equal(loads,2);resolve({...base(),readAccountLoginOriginal:async()=>{reads++;return observation('A')}});await Promise.all([c,d]);assert.equal(reads,1);
});
test('null module remains cached and never starts login', async () => {
 let loads=0;const gate=new AccountLoginGate(async()=>{loads++;return null});assert.equal((await gate.recoverOriginal()).status,'UNAVAILABLE');assert.equal((await gate.recoverOriginal()).status,'UNAVAILABLE');assert.equal(loads,1);
});
test('native read failure and pending native original retain the loaded module', async () => {
 let loads=0,reads=0,starts=0,finish!:(v:unknown)=>void;
 const gate=new AccountLoginGate(async()=>{loads++;return {...base(),readAccountLoginOriginal:()=>{reads++;if(reads===1)throw Error('native');return new Promise(r=>finish=r)},beginAccountLogin:async()=>{starts++;return outcome()}}});
 assert.equal((await gate.recoverOriginal()).status,'REVIEW_REQUIRED');assert.equal((await gate.recoverOriginal(1)).status,'OBSERVATION_PENDING');const joined=gate.recoverOriginal();finish(observation('A'));assert.equal((await joined).status,'AWAIT_CALLBACK');assert.equal(loads,1);assert.equal(reads,2);assert.equal(starts,0);
});
