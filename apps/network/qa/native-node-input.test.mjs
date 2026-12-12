import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {nativeNodeInput, NATIVE_NODE_SOURCE_ROLES} from './native-node-input.mjs';

const selected = process.env.YNX_NETWORK_TEST_NATIVE_NODE_HANDOFF;
const selectedPin = process.env.YNX_NETWORK_TEST_NATIVE_NODE_HANDOFF_SHA256;
const actual = {skip: !selected && !selectedPin ? 'Original qualified c6 bytes not selected; portable contract tests still run' : false};
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

test('optional Node prepack role stays absent by default and requires an independent paired pin', async () => {
  assert.equal(await nativeNodeInput(), null);
  await assert.rejects(nativeNodeInput('/not-selected/HANDOFF.json'), /independent SHA256/);
  await assert.rejects(nativeNodeInput(undefined, '0'.repeat(64)), /independent SHA256/);
  await assert.rejects(nativeNodeInput('relative/HANDOFF.json', '0'.repeat(64)), /absolute canonical/);
});

test('Node prepack refuses a different independent source tuple before consulting received DATA', async () => {
  await assert.rejects(nativeNodeInput('/not-selected/HANDOFF.json', '0'.repeat(64), {
    ...NATIVE_NODE_SOURCE_ROLES, swiftBuilderTree: '0'.repeat(40),
  }), /independent source tuple/);
});

test('actual qualified Node-only bytes run the original SDK verifyPackage without a Native/App claim', actual, async () => {
  assert.ok(selected && selectedPin, 'select both original handoff and independently supplied pin');
  const result = await nativeNodeInput(selected, selectedPin);
  assert.equal(result.verifierMethod, 'native49C6NormalNodeComponent.verifyPackage');
  assert.equal(result.verification.nodeArtifactBytesVerified, true);
  assert.equal(result.verification.recordBytesVerified, true);
  assert.equal(result.componentInputs.length, 10);
  assert.equal(result.verifierSourceInputs.length, 3);
  assert.deepEqual(result.sourceRoles, NATIVE_NODE_SOURCE_ROLES);
  assert.equal(result.unusedByCocoaRuntime, true);
  assert.equal(result.disposition, 'VERIFIED_INPUT_NOT_PACKAGED');
  assert.equal(result.packaged, false);
  assert.equal(result.runtimeLoaded, false);
  assert.equal(result.independentC25RoleUnchanged, true);
  for (const field of ['RootAdmission', 'SourceAdmission', 'NativeAdmission', 'wholeAppReady']) assert.equal(result[field], false);
  for (const field of ['RootAdmission', 'SourceAdmission', 'NativeAdmission', 'actualPeer', 'wholeAppReady', 'installed', 'businessVerified', 'NativeLoaded']) assert.equal(result.verification[field], false);
});

test('actual component corruption and verifier-source pollution fail before any Native load', actual, async () => {
  assert.ok(selected && selectedPin);
  const original = path.dirname(selected);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-node-negative-'));
  try {
    for (const file of ['HANDOFF.json', 'SOURCE_CONTRACT.json']) fs.copyFileSync(path.join(original, file), path.join(directory, file), fs.constants.COPYFILE_EXCL);
    const sdk = 'source/apps/wallet-desktop/scripts';
    fs.mkdirSync(path.join(directory, sdk), {recursive: true, mode: 0o700});
    for (const name of ['native49-c6-normal-component.mjs', 'native49-c6-normal-component.data.json', 'native49-c6-plan.json']) fs.copyFileSync(path.join(original, sdk, name), path.join(directory, sdk, name), fs.constants.COPYFILE_EXCL);
    fs.cpSync(path.join(original, 'component-input'), path.join(directory, 'component-input'), {recursive: true, errorOnExist: true, force: false});
    const handoff = path.join(directory, 'HANDOFF.json');
    assert.equal(sha(fs.readFileSync(handoff)), selectedPin, 'original handoff unchanged');
    const library = path.join(directory, 'component-input/apps/wallet-desktop/native/original-auth-runtime-libs/libssl.3.dylib');
    const bytes = fs.readFileSync(library), changed = Buffer.from(bytes); changed[0] ^= 1;
    fs.writeFileSync(library, changed);
    await assert.rejects(nativeNodeInput(handoff, selectedPin), /pin mismatch/);
    fs.writeFileSync(library, bytes);
    const module = path.join(directory, sdk, 'native49-c6-normal-component.mjs');
    fs.appendFileSync(module, '\nthrow Error("polluted SDK must never execute");\n');
    await assert.rejects(nativeNodeInput(handoff, selectedPin), /pin mismatch/);
  } finally {
    // Only this test's uniquely created private input copy is removed.
    fs.rmSync(directory, {recursive: true, force: false});
  }
});
