import assert from 'node:assert/strict';
import test from 'node:test';
import {FirstDeviceEnrollmentGate, type EnrollmentModule} from './firstDeviceEnrollment';
const result = (status: string) => ({status, nativeBoundary: 'REQUIRED', deviceAuthorization: 'REQUIRED'});

test('loader rejection permits a later original observation without authorizing or preparing', async () => {
  let loads = 0, reads = 0, prepares = 0;
  const gate = new FirstDeviceEnrollmentGate(async () => {
    if (++loads === 1) throw Error('temporary loader failure');
    return {observeFirstDeviceEnrollment: async () => { reads++; return result('CHALLENGE_ISSUED_UNVERIFIED'); },
      prepareFirstDeviceEnrollment: async () => { prepares++; return result('ENROLLMENT_PENDING'); }};
  });
  assert.equal((await gate.observe()).status, 'ENROLLMENT_UNKNOWN_RETAINED');
  assert.equal((await gate.observe()).status, 'CHALLENGE_ISSUED_UNVERIFIED');
  await gate.prepareByUser();
  assert.deepEqual([loads, reads, prepares], [2, 1, 0]);
  assert.equal(gate.canPrepare(), false);
});

test('pending concurrent observations share one load and original Native read', async () => {
  let loads = 0, reads = 0;
  let finish!: (module: EnrollmentModule) => void;
  const gate = new FirstDeviceEnrollmentGate(() => { loads++; return new Promise(resolve => { finish = resolve; }); });
  const a = gate.observe(), b = gate.observe();
  await new Promise(resolve => setImmediate(resolve));
  finish({observeFirstDeviceEnrollment: async () => { reads++; return result('ENROLLMENT_PENDING'); },
    prepareFirstDeviceEnrollment: async () => { throw Error('unexpected'); }});
  assert.equal((await a).status, 'ENROLLMENT_PENDING'); assert.equal((await b).status, 'ENROLLMENT_PENDING');
  assert.deepEqual([loads, reads], [1, 1]); assert.equal(gate.canPrepare(), false);
});

test('Native failure and null module keep the original module and prevent re-preparation', async () => {
  let loads = 0, reads = 0, prepares = 0;
  const gate = new FirstDeviceEnrollmentGate(async () => { loads++; return {
    observeFirstDeviceEnrollment: async () => { if (++reads === 1) throw Error('Native'); return result('CHALLENGE_ISSUED_UNVERIFIED'); },
    prepareFirstDeviceEnrollment: async () => { prepares++; return result('ENROLLMENT_PENDING'); },
  }; });
  assert.equal((await gate.observe()).status, 'ENROLLMENT_UNKNOWN_RETAINED');
  await gate.observe(); await gate.prepareByUser();
  assert.deepEqual([loads, reads, prepares], [1, 2, 0]); assert.equal(gate.canPrepare(), false);
  let nullLoads = 0; const missing = new FirstDeviceEnrollmentGate(async () => { nullLoads++; return null; });
  await missing.observe(); await missing.observe(); assert.equal(nullLoads, 1); assert.equal(missing.canPrepare(), false);
});

test('synchronous loader throw is safely distinguished from an entered Native operation', async () => {
  let loads = 0, reads = 0;
  const gate = new FirstDeviceEnrollmentGate(() => {
    if (++loads === 1) throw Error('synchronous load');
    return Promise.resolve({observeFirstDeviceEnrollment: async () => { reads++; return result('ENROLLMENT_PENDING'); },
      prepareFirstDeviceEnrollment: async () => { throw Error('unexpected'); }});
  });
  assert.equal((await gate.observe()).status, 'ENROLLMENT_UNKNOWN_RETAINED');
  assert.equal((await gate.observe()).status, 'ENROLLMENT_PENDING');
  assert.deepEqual([loads, reads], [2, 1]); assert.equal(gate.canPrepare(), false);
});
