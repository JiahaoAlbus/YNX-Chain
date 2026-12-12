import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {decodeNativeLocalOwner} from './localOwner';
import {localEntryPresentation} from './entryPresentation';

// Exact public field shape of Source102 Owner.read()/Module snapshot projection.
// A retained local intent may exist without any warm process key command or rows.
const raw = {ownerState: 'RECOVERY_PENDING', queued: 0, pendingTickets: 0,
  reopenedPendingRows: 0, pendingStoreState: 'READY', failureRetained: false,
  nativeBoundary: 'REQUIRED', localGenesisAttempted: false, localGenesisStatus: null};
const intents = ['newIdentityFirstDevice', 'existingIdentityAddDevice', 'restoreIdentity', 'revokedDeviceAttempt'] as const;
test('cold retained intent exposes original recovery without needing a warm command flag', () => {
  const owner = decodeNativeLocalOwner(raw);
  for (const intent of intents) assert.deepEqual(localEntryPresentation(owner, intent),
    {mode: 'retained', canPrepare: false, showOriginal: true});
  assert.equal(owner.status, 'OBSERVED');
  if (owner.status === 'OBSERVED') {assert.equal(owner.localGenesisAttempted, false); assert.equal(owner.localGenesisStatus, null);}
  assert.ok(Object.isFrozen(owner)); assert.equal(raw.localGenesisAttempted, false);
});
test('only the original fresh local lifecycle offers preparation', () => {
  const fresh = decodeNativeLocalOwner({...raw, ownerState: 'LOCAL_PENDING'});
  assert.deepEqual(localEntryPresentation(fresh, 'newIdentityFirstDevice'), {mode: 'prepare', canPrepare: true, showOriginal: false});
  for (const intent of intents.slice(1)) assert.equal(localEntryPresentation(fresh, intent).canPrepare, false);
  for (const ownerState of ['STARTING', 'INIT_FAILED', 'DRAIN_REQUIRED', 'CLOSE_UNRESOLVED'])
    assert.equal(localEntryPresentation(decodeNativeLocalOwner({...raw, ownerState}), 'newIdentityFirstDevice').canPrepare, false);
});
test('reopened prepared original remains retained and cannot enter fresh local preparation', () => {
  const source = readFileSync(new URL('../../modules/native-matrix/android/src/main/java/com/ynx/social/matrix/VeilCryptoEngineOwner.kt', import.meta.url), 'utf8');
  const initial = source.slice(source.indexOf('val retainedLocalIntent ='), source.indexOf('val retainedLocalIntent =') + 260);
  assert.match(initial, /coordinator!!\.localGenesisStatus\(\)\.record != null/);
  assert.doesNotMatch(initial, /resumedPreparedLocalIntent == null/);
  const start = source.indexOf('fun prepareLocalGenesis():');
  const prepare = source.slice(start, source.indexOf('fun revalidateLocalGenesis', start));
  assert.match(prepare, /owner\.resumedPreparedLocalIntent == null/);
  assert.match(prepare, /VEIL_PREPARED_LOCAL_ORIGINAL_REVIEW_REQUIRED/);
  const readStart = source.indexOf('fun inspectExistingLocalRecovery()');
  const read = source.slice(readStart, source.indexOf('fun prepareExistingLocalRecovery()', readStart));
  assert.match(read, /original\.record === resumed\.record/);
  assert.match(read, /c\.observePreparedLocalGenesis\(resumed\)/);
  assert.match(read, /return VeilLocalDeviceRouting\.RecoveryInspection\.PreparedOriginal/);
  assert.doesNotMatch(read, /return null \/\/ Normal setup resumes/);
});
test('closed and uncertain observations do not expose original authentication controls', () => {
  for (const ownerState of ['CLOSED', 'CLOSING']) assert.deepEqual(
    localEntryPresentation(decodeNativeLocalOwner({...raw, ownerState, localGenesisAttempted: true}), 'restoreIdentity'),
    {mode: 'closed', canPrepare: false, showOriginal: false});
  for (const status of ['MODULE_UNAVAILABLE', 'READ_FAILED', 'READ_TIMEOUT', 'INVALID_REPLY'] as const)
    assert.equal(localEntryPresentation({status, nativeBoundary: 'REQUIRED'}, 'restoreIdentity').showOriginal, false);
  assert.equal(localEntryPresentation(undefined, 'restoreIdentity').showOriginal, false);
  assert.throws(() => decodeNativeLocalOwner({...raw, ownerState: 'CIPHERTEXT_HELD_UNVERIFIED'}));
});
