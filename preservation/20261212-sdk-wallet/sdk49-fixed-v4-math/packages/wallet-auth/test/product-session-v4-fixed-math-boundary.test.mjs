// PUBLIC mathematical fixtures only; no Source, Native admission or HTTP effect.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createOriginalV4VerificationDATAFromFixedMath } from '../src/product-session-pq-v4-verification-core.js';
import { parseProductSessionApproval } from '../src/product-session-v2.js';
import { createStoredIssueFixtureContext } from './fixtures/stored-device-v4-issue.fixture.mjs';

let context, fixture;
before(async () => {
  context = await createStoredIssueFixtureContext();
  fixture = context.fixture();
});
after(() => context?.close());

test('fixed factory rejects the original no-op injection and every supplied argument without reading getters', () => {
  let calls = 0;
  const injected = { verifyMember() { calls++; }, copyMessage: value => value };
  const getters = {
    get verifyMember() { calls++; throw Error('UNEXPECTED_GETTER'); },
    get copyMessage() { calls++; throw Error('UNEXPECTED_GETTER'); },
    get copyApprovalMember() { calls++; throw Error('UNEXPECTED_GETTER'); },
  };
  for (const args of [[injected], [undefined], [null], [{}], [getters], [undefined, injected]]) {
    assert.throws(() => createOriginalV4VerificationDATAFromFixedMath(...args), {
      code: 'PQ_SESSION_FIXED_VERIFICATION_REQUIRED',
    });
  }
  assert.equal(calls, 0);
});

test('zero-argument fixed factory rejects AA approval instead of minting a state-machine capability', () => {
  const math = createOriginalV4VerificationDATAFromFixedMath();
  const { pair, pairPolicy, registrationOriginal } = fixture;
  const forged = { ...pair.approval, walletProof: 'AA' };
  assert.throws(() => math.verifyProductSessionApprovalV4Data(
    context.registry, pair.request, forged, pairPolicy,
    Buffer.from(registrationOriginal), new Date(2000),
  ));
  assert.throws(() => parseProductSessionApproval(
    context.registry, pair.request, forged, new Date(2000), Object.freeze({}),
  ), { code: 'PQ_SESSION_VERIFICATION_REQUIRED' });
});

test('fixed registration verifier rejects empty and zero-byte members while genuine proof remains DATA', () => {
  const math = createOriginalV4VerificationDATAFromFixedMath();
  const original = Buffer.from(fixture.registrationOriginal);
  for (const member of [new Uint8Array(), new Uint8Array([0])]) {
    assert.throws(() => math.verifyProductSessionDeviceRegistrationProofV4Data(
      original, member, new Date(2000),
    ));
  }
  const verified = math.verifyProductSessionDeviceRegistrationProofV4Data(
    original, Buffer.from(fixture.pair.registrationMember, 'base64url'), new Date(2000),
  );
  assert.equal(verified.signatureVerified, true);
  assert.equal(verified.dataOnly, true);
  assert.equal(verified.registered, false);
  assert.equal(verified.current, false);
  assert.equal(verified.SourceAdmission, false);
  assert.equal(verified.NativeAdmission, false);
});

test('genuine fixed verification yields an exact original parser capability without Source admission', () => {
  const math = createOriginalV4VerificationDATAFromFixedMath();
  const { pair, pairPolicy, registrationOriginal } = fixture;
  const at = new Date(2000);
  const verified = math.verifyProductSessionApprovalV4Data(
    context.registry, pair.request, pair.approval, pairPolicy,
    Buffer.from(registrationOriginal), at,
  );
  assert.equal(verified.signatureVerified, true);
  assert.equal(verified.dataOnly, true);
  assert.equal(verified.SourceAdmission, false);
  assert.equal(verified.NativeAdmission, false);
  assert.deepEqual(parseProductSessionApproval(
    context.registry, pair.request, pair.approval, at, verified.verifiedApproval,
  ), pair.approval);
  assert.throws(() => parseProductSessionApproval(
    context.registry, pair.request, { ...pair.approval, walletProof: 'AA' },
    at, verified.verifiedApproval,
  ), { code: 'PQ_SESSION_VERIFICATION_REQUIRED' });
});
