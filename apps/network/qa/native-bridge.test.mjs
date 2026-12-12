// Auto-discovered Node test wrapper for the original Darwin launcher contract.
// It starts only isolated fixed subprocess fixtures, never NSApplication/GUI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
test('boolean delta: actual host result keeps CFBoolean across the WebKit arguments boundary',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-boolean-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'native-bridge-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa',
        '-framework', 'WebKit', '-framework', 'Security', path.join(here, 'native_bridge_test.m'), path.join(here, 'proof_profile.m'),
        '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory, '--boolean-delta'], { timeout: 5000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /SUMMARY BOOLEAN 5 passed; actual original host nativeResult boundary; no GUI or task/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
test('actual Clang launcher: fixed bridge, exact task Wait, limits, timeout and retired-document refusal',
  { skip: process.platform !== 'darwin', timeout: 60000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-bridge-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'native-bridge-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa',
        '-framework', 'WebKit', '-framework', 'Security', path.join(here, 'native_bridge_test.m'),
        path.join(here, 'proof_profile.m'), '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory], { timeout: 25000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /SUMMARY \d+ passed; no GUI/);
      assert.match(result.stdout, /real12s deadline terminates exact task and Wait without replay/);
      assert.match(result.stdout, /caller control denied: RawE5/);
      assert.match(result.stdout, /navigation retires session and cancels only original held task/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('resolve delta: actual Clang exact original request alias and normal Native gates without effects',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-resolve-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'native-bridge-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa',
        '-framework', 'WebKit', '-framework', 'Security', path.join(here, 'native_bridge_test.m'), path.join(here, 'proof_profile.m'),
        '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory, '--resolve-delta'], { timeout: 5000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, ''); assert.match(result.stdout, /SUMMARY RESOLVE \d+ passed/);
      assert.match(result.stdout, /zero task launch reader Wallet prepare sign submit or GUI/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('resource history delta: actual Clang host accepts only two bounded original read operations',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-resource-history-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'native-bridge-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa',
        '-framework', 'WebKit', '-framework', 'Security', path.join(here, 'native_bridge_test.m'), path.join(here, 'proof_profile.m'),
        '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory, '--resource-history-delta'], { timeout: 5000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /SUMMARY RESOURCE HISTORY \d+ passed; original host request and response; no GUI tasks execution signing or journal mutation/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('versioned original-stop bridge is closed before any helper launch or data write',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-stop-gate-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'stop-gate-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa',
        '-framework', 'WebKit', '-framework', 'Security', path.join(here, 'native_stop_gate_test.m'), path.join(here, 'proof_profile.m'),
        '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [], { timeout: 5000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /11 versioned stop gate checks passed; no helper launched or data touched/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('original stop fixture persists the exact bytes before the owned helper can read them',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-stop-original-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'stop-original-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa',
        '-framework', 'WebKit', '-framework', 'Security', path.join(here, 'native_stop_staged_wire_test.m'), path.join(here, 'proof_profile.m'),
        '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory], { timeout: 10000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /10 staged original fixture checks passed; production dispatch remains disabled/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('owned native status invocation binds the observed run to the original stop intent',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-stop-observation-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'stop-observation-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa',
        '-framework', 'WebKit', '-framework', 'Security', path.join(here, 'native_stop_observation_test.m'), path.join(here, 'proof_profile.m'),
        '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory], { timeout: 10000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /12 direct native observation fixture checks passed; UID is not process identity/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('original stop provider keeps the same held helper and document incarnation',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-stop-provider-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'stop-provider-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa',
        '-framework', 'WebKit', '-framework', 'Security', path.join(here, 'native_stop_provider_test.m'), path.join(here, 'proof_profile.m'),
        '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory], { timeout: 10000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /13 owned provider lifecycle checks passed; no node operation/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('original stop semantic binding has stable cross-language vector',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-stop-binding-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'stop-binding-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-Wall', '-Wextra', '-Wno-unused-parameter',
        '-Werror', '-framework', 'Foundation', path.join(here, 'stop_identity_test.m'),
        path.join(here, 'stop_identity.m'), '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [], { timeout: 5000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /9 shared semantic binding checks passed; checksum grants no authority/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('original stop host retains distinct runs and fences duplicate originals',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-stop-multi-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'stop-multi-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa',
        '-framework', 'WebKit', '-framework', 'Security', path.join(here, 'native_stop_multi_record_test.m'), path.join(here, 'proof_profile.m'),
        '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory], { timeout: 10000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /25 multi-original fixture checks passed; no node operation/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });


test('public runtime selection remains native-only and non-authoritative',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-runtime-check-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'runtime-check-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'Security',
        path.join(here, 'runtime_check_native_test.m'), path.join(here, 'proof_profile.m'), '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [], { timeout: 5000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /PASS web path denied, missing provider denied, twelve locale texts present/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });


test('public runtime check binds the original held helper and rejects peer replacement',
  { skip: process.platform !== 'darwin', timeout: 60000 }, async t => {
    const helper = process.env.YNX_NETWORK_TEST_HELPER;
    if (!helper || !path.isAbsolute(helper)) { t.skip('exact controlled helper binary not supplied'); return; }
    const directory = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'ynxd-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'direct-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'Security',
        path.join(here, 'runtime_direct_integration_test.m'), path.join(here, 'proof_profile.m'), '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const { runFixture } = await import('./runtime-direct-fixture.mjs');
      const output = await runFixture(helper, binary, directory);
      assert.match(output, /PASS exec replacement and path restore rejected by kernel code identity/);
      assert.match(output, /PASS real helper bound socket returned exact public check/);
      assert.match(output, /PASS no bytes sent to wrong same-user peer/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('public runtime chooser accepts only the current native main-frame session',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-materials-open-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'materials-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'Security',
        path.join(here, 'native_bridge_test.m'), path.join(here, 'proof_profile.m'), '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory, '--materials-delta'], { timeout: 5000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /SUMMARY MATERIALS 5 passed; no GUI or selected paths/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('direct original stop wire remains durable and a lost reply stays unknown',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'ynxs-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'stop-direct-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'Security',
        path.join(here, 'native_stop_direct_wire_test.m'), path.join(here, 'proof_profile.m'), '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory], { timeout: 15000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /PASS server read exact previously durable wire/);
      assert.match(result.stdout, /PASS dropped acknowledgement remains unknown/);
      assert.match(result.stdout, /PASS direct exact original wire, dropped reply UNKNOWN, no real stop/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('stop original viewer opens only for current native main-frame session',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-stop-view-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'stop-view-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'Security',
        path.join(here, 'native_bridge_test.m'), path.join(here, 'proof_profile.m'), '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [directory, '--stop-originals-delta'], { timeout: 5000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');assert.match(result.stdout, /SUMMARY STOP ORIGINALS 18 passed; no GUI or replay/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test('native governance source remains explicit and preserves the default',
  { skip: process.platform !== 'darwin', timeout: 30000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-governance-'));
    fs.chmodSync(directory, 0o700);
    try {
      const binary = path.join(directory, 'governance-source-test');
      await exec('xcrun', ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'Security',
        path.join(here, 'governance_source_test.m'), path.join(here, 'proof_profile.m'), '-o', binary], { timeout: 25000, maxBuffer: 256 << 10 });
      const result = await exec(binary, [], { timeout: 5000, maxBuffer: 256 << 10 });
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /governance source: default and explicit forwarding passed/);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
