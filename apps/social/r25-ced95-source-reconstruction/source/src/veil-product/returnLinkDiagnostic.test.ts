import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeReturnLinkDiagnostic, returnLinkChecks} from './returnLinkDiagnostic';
import {AccountLoginGate} from './accountLogin';

const absent = {version: 1, scope: 'PROCESS', originalState: 'ABSENT', originalCase: null,
  status: 'UNAVAILABLE', deviceAuthorization: 'REQUIRED'} as const;

test('exact low-sensitivity enumeration only; no getters, unknown values or extra payload', () => {
  for (const check of returnLinkChecks) for (const outcome of ['RETURNED_FALSE', 'THREW_EXCEPTION']) assert.deepEqual(decodeReturnLinkDiagnostic({state:'REJECTED', check, outcome, completedChecks:0, totalChecks:12}), {state:'REJECTED', check, outcome, completedChecks:0, totalChecks:12});
  assert.deepEqual(decodeReturnLinkDiagnostic({state:'NOT_STARTED', check:'NOT_CHECKED', outcome:'NOT_CHECKED', completedChecks:0, totalChecks:12}), {state:'NOT_STARTED', check:'NOT_CHECKED', outcome:'NOT_CHECKED', completedChecks:0, totalChecks:12});
  for (const raw of [null, [], {check:'cookie', outcome:'RETURNED_FALSE'}, {check:'EXACT_RESOLVER',outcome:'APPROVED'}, {check:'NOT_CHECKED',outcome:'THREW_EXCEPTION'}, {check:'EXACT_RESOLVER',outcome:'RETURNED_FALSE', callback:'private'}]) assert.throws(() => decodeReturnLinkDiagnostic(raw));
  let touched = false;
  assert.throws(() => decodeReturnLinkDiagnostic({get check() {touched = true; return 'EXACT_RESOLVER';}, outcome:'RETURNED_FALSE'})); assert.equal(touched, false);
});
test('diagnostic preserves original failed login and first refusal across observation/cancel/remount', async () => {
  let begins = 0; let diagnostic = {state:'REJECTED', check:'APPROVED_PINS_PRESENT', outcome:'RETURNED_FALSE', completedChecks:3, totalChecks:12};
  const calls: string[] = [];
  const gate = new AccountLoginGate(async () => ({
    readAccountLoginOriginal: async () => { calls.push('read'); return absent; },
    beginAccountLogin: async intent => { calls.push('begin:' + intent); begins++; return {status:'VERIFIED_CALLBACK_REQUIRED',deviceAuthorization:'REQUIRED'}; },
    observeAccountLogin: async () => ({status:'VERIFIED_CALLBACK_REQUIRED',deviceAuthorization:'REQUIRED'}),
    cancelAccountLogin: async () => ({status:'CANCELLED',deviceAuthorization:'REQUIRED'}),
    readAccountLoginDiagnostic: async () => { calls.push('diagnostic'); return diagnostic; },
  }));
  await gate.execute('begin','newIdentityFirstDevice'); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['read', 'begin:A', 'diagnostic']);
  assert.equal(gate.getSnapshot().status, 'VERIFIED_CALLBACK_REQUIRED');
  assert.equal(gate.getSnapshot().diagnostic?.check,'APPROVED_PINS_PRESENT');
  diagnostic = {state:'REJECTED', check:'EXACT_RESOLVER',outcome:'THREW_EXCEPTION', completedChecks:11, totalChecks:12};
  await gate.execute('cancel','newIdentityFirstDevice'); await gate.observeOriginal(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(gate.getSnapshot().diagnostic?.check,'APPROVED_PINS_PRESENT'); assert.equal(begins,1);
  assert.equal(gate.canSelectIntent('restoreIdentity'),false);
});
test('broken diagnostic cannot change original login outcome', async () => {
  const calls: string[] = [];
  const gate = new AccountLoginGate(async () => ({
    readAccountLoginOriginal: async () => { calls.push('read'); return absent; },
    beginAccountLogin: async intent => { calls.push('begin:' + intent); return {status:'VERIFIED_CALLBACK_REQUIRED',deviceAuthorization:'REQUIRED'}; },
    observeAccountLogin: async () => null,
    cancelAccountLogin: async () => null,
    readAccountLoginDiagnostic: async () => { calls.push('diagnostic'); throw Error('not exported'); },
  }));
  assert.equal((await gate.execute('begin','newIdentityFirstDevice')).status,'VERIFIED_CALLBACK_REQUIRED');
  await new Promise(resolve => setImmediate(resolve)); assert.equal(gate.getSnapshot().diagnostic,undefined);
  assert.deepEqual(calls, ['read', 'begin:A', 'diagnostic']);
});

test('absent login rejects observe and resume without invoking a login or diagnostic hook', async () => {
  const calls: string[] = [];
  const gate = new AccountLoginGate(async () => ({
    readAccountLoginOriginal: async () => { calls.push('read'); return absent; },
    beginAccountLogin: async () => { calls.push('begin'); },
    observeAccountLogin: async () => { calls.push('observe'); },
    cancelAccountLogin: async () => { calls.push('cancel'); },
    readAccountLoginDiagnostic: async () => { calls.push('diagnostic'); },
    readAccountLoginFailureDiagnostic: async () => { calls.push('failure'); },
  }));
  assert.equal((await gate.recoverOriginal()).status, 'UNAVAILABLE');
  assert.equal(gate.getSnapshot().originalState, 'ABSENT');
  const refused = {status: 'REVIEW_REQUIRED', deviceAuthorization: 'REQUIRED'};
  assert.deepEqual(await gate.observeOriginal(), refused);
  assert.deepEqual(await gate.resumeOriginal(), refused);
  assert.equal(gate.getSnapshot().intent, null);
  assert.deepEqual(calls, ['read']);
});

test('missing or unreadable original cannot be treated as absence to reach diagnostics', async () => {
  for (const mode of ['missing', 'throw', 'unavailable']) {
    const calls: string[] = [];
    const gate = new AccountLoginGate(async () => ({
      ...(mode === 'missing' ? {} : {readAccountLoginOriginal: async () => {
        calls.push('read');
        if (mode === 'throw') throw Error('read failed');
        return {version: 1, scope: 'NATIVE_STORAGE', originalState: 'UNAVAILABLE', originalCase: null,
          status: 'REVIEW_REQUIRED', deviceAuthorization: 'REQUIRED'};
      }}),
      beginAccountLogin: async () => { calls.push('begin'); },
      observeAccountLogin: async () => { calls.push('observe'); },
      cancelAccountLogin: async () => { calls.push('cancel'); },
      readAccountLoginDiagnostic: async () => { calls.push('diagnostic'); },
      readAccountLoginFailureDiagnostic: async () => { calls.push('failure'); },
    }));
    assert.deepEqual(await gate.execute('begin', 'newIdentityFirstDevice'),
      {status: 'REVIEW_REQUIRED', deviceAuthorization: 'REQUIRED'});
    assert.equal(gate.getSnapshot().originalState, 'UNAVAILABLE');
    assert.equal(gate.getSnapshot().intent, null);
    assert.equal(gate.canSelectIntent('newIdentityFirstDevice'), false);
    assert.deepEqual(calls, mode === 'missing' ? [] : ['read']);
  }
});
