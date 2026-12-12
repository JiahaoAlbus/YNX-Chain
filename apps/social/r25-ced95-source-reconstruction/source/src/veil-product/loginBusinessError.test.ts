import assert from 'node:assert/strict';
import test from 'node:test';
import {AccountLoginGate} from './accountLogin';
import {decodeLoginFailureDiagnostic} from './loginFailureDiagnostic';

const original = {state: 'CLIENT_REFUSED', operation: 'ORIGINAL', reason: 'HTTP_REFUSED',
  httpStatus: 409, remoteOutcomeUnknown: true, exception: 'NONE'};
const refusal = {...original, businessError: 'LOGIN_ATTEMPT_REQUIRES_RESOLUTION'};

test('legacy diagnostic stays exact and known public login codes require their matching status', () => {
  assert.deepEqual(decodeLoginFailureDiagnostic(original), original);
  const cases = [
    ['START', 400, 'INVALID_LOGIN_INTENT'], ['START', 400, 'INVALID_LOGIN_ASSOCIATION'],
    ['START', 400, 'INVALID_LOGIN_REQUEST'], ['ORIGINAL', 400, 'INVALID_LOGIN_ORIGINAL'],
    ['START', 400, 'REQUEST_REJECTED'], ['ORIGINAL', 403, 'LOGIN_ORIGIN_NOT_VERIFIED'],
    ['REDEEM', 403, 'LOGIN_ASSOCIATION_REQUIRED'], ['ORIGINAL', 404, 'NOT_FOUND'],
    ['START', 405, 'METHOD_NOT_ALLOWED'], ['ORIGINAL', 409, 'LOGIN_ATTEMPT_REQUIRES_RESOLUTION'],
    ['CALLBACK', 409, 'LOGIN_CALLBACK_NOT_ACCEPTED'], ['ACCOUNT_OBSERVE', 409, 'LOGIN_ACCOUNT_NOT_OBSERVED'],
    ['CANCEL', 503, 'LOGIN_BACKEND_NOT_CONFIGURED'], ['START', 503, 'M1QA_BOUND_CONSUMER_REQUIRED'],
  ] as const;
  for (const [operation, httpStatus, businessError] of cases) {
    const projection = {...original, operation, httpStatus, businessError};
    const decoded = decodeLoginFailureDiagnostic(projection);
    assert.deepEqual(decoded, projection);
    assert.ok(Object.isFrozen(decoded));
    assert.throws(() => decodeLoginFailureDiagnostic({...projection, httpStatus: 200}));
  }
});

test('dynamic values, mismatched operations and getters never enter a diagnostic', () => {
  let touched = false;
  for (const raw of [
    {...refusal, extra: 'untrusted'}, {...refusal, reason: 'TLS_FAILED'},
    {...refusal, remoteOutcomeUnknown: false}, {...refusal, operation: 'LOGIN_WORKER'},
    {...refusal, operation: 'CALLBACK'}, {...refusal, operation: 'ACCOUNT_OBSERVE'},
    {...refusal, httpStatus: 400, businessError: 'INVALID_LOGIN_INTENT'},
    {...refusal, httpStatus: 403, businessError: 'LOGIN_ASSOCIATION_REQUIRED'},
    {...refusal, businessError: 'LOGIN_CALLBACK_NOT_ACCEPTED'},
    {...refusal, businessError: 'LOGIN_ACCOUNT_NOT_OBSERVED'},
    {...refusal, businessError: 'LOGIN_ATTEMPT_REQUIRES_RESOLUTION\nuntrusted'},
    {...refusal, businessError: '__proto__'}, {...refusal, businessError: 'ACCOUNT_OBSERVED'},
    {...refusal, businessError: null}, {...refusal, businessError: undefined},
    {...refusal, get businessError() { touched = true; return refusal.businessError; }},
    {...refusal, businessError: {toString() { touched = true; return refusal.businessError; }}},
  ]) assert.throws(() => decodeLoginFailureDiagnostic(raw), /^Error: INVALID_LOGIN_FAILURE_DIAGNOSTIC$/);
  assert.equal(touched, false);
});

test('recover keeps the first in-process original failure across a later explicit cancellation', async () => {
  const calls: string[] = [];
  let diagnostic: unknown = refusal;
  const gate = new AccountLoginGate(async () => ({
    readAccountLoginOriginal: async () => ({version: 1, scope: 'NATIVE_STORAGE', originalState: 'RETAINED',
      originalCase: 'B', status: 'REVIEW_REQUIRED', deviceAuthorization: 'REQUIRED'}),
    readAccountLoginFailureDiagnostic: async () => diagnostic,
    beginAccountLogin: async () => { calls.push('begin'); },
    observeAccountLogin: async () => { calls.push('observe'); },
    cancelAccountLogin: async () => { calls.push('cancel'); return {status: 'CANCELLED', deviceAuthorization: 'REQUIRED'}; },
  }));
  assert.deepEqual(await gate.recoverOriginal(), {status: 'REVIEW_REQUIRED', deviceAuthorization: 'REQUIRED'});
  await new Promise(resolve => setImmediate(resolve));
  const first = gate.getSnapshot().failureDiagnostic;
  assert.deepEqual(first, refusal);
  assert.deepEqual(calls, []);
  diagnostic = {...original, operation: 'CANCEL', reason: 'TIMEOUT', httpStatus: 0};
  assert.equal((await gate.execute('cancel', 'existingIdentityAddDevice')).status, 'CANCELLED');
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(gate.getSnapshot().failureDiagnostic, first);
  assert.deepEqual(calls, ['cancel']);
});

test('an unavailable or malformed diagnostic cannot drop a retained request or change its outcome', async () => {
  for (const broken of [false, true]) {
    const calls: string[] = [];
    const gate = new AccountLoginGate(async () => ({
      readAccountLoginOriginal: async () => ({version: 1, scope: 'PROCESS', originalState: 'RETAINED',
        originalCase: 'A', status: 'REVIEW_REQUIRED', deviceAuthorization: 'REQUIRED'}),
      get readAccountLoginFailureDiagnostic() {
        if (broken) throw Error('untrusted');
        return async () => ({...refusal, businessError: 'untrusted'});
      },
      beginAccountLogin: async () => { calls.push('begin'); },
      observeAccountLogin: async () => { calls.push('observe'); },
      cancelAccountLogin: async () => { calls.push('cancel'); },
    }));
    assert.deepEqual(await gate.recoverOriginal(), {status: 'REVIEW_REQUIRED', deviceAuthorization: 'REQUIRED'});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(gate.getSnapshot().originalState, 'RETAINED');
    assert.equal(gate.getSnapshot().intent, 'newIdentityFirstDevice');
    assert.equal(gate.getSnapshot().failureDiagnostic, undefined);
    assert.deepEqual(calls, []);
  }
});
