// New cancellation-only actual launcher test. No NSApplication/WebKit process,
// original helper, Node/Wallet operation or GUI; no old bridge groups rerun.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const sha = raw => createHash('sha256').update(raw).digest('hex');
test('actual native node-start cancellation: exact original scope, real owned task and sole Wait',
  { skip: process.platform !== 'darwin', timeout: 45000 }, async () => {
    const supplied = process.env.YNX_NATIVE_CANCEL_ARTIFACT_DIR;
    if (supplied) assert.ok(path.isAbsolute(supplied), 'test artifact directory must be absolute');
    const directory = supplied || fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-cancel-start-'));
    if (supplied) fs.mkdirSync(directory, { mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    let passed = false;
    let stage = 'source-snapshot';
    try {
      const snapshot = path.join(directory, 'source');
      fs.mkdirSync(snapshot, { mode: 0o700 });
      const files = ['native_cancel_start_test.m', 'launcher.m', 'proof_profile.m',
        'proof_profile.h', 'native_chrome_copy.m', 'native_chrome_copy.h',
        'stop_identity.h', 'stop_identity.m', 'stop_record.h', 'stop_record.m', 'stop_store.h', 'stop_store.m', 'stop_host.h', 'stop_host.m', 'stop_recovery_bridge.h', 'stop_recovery_bridge.m'];
      const pins = files.map(name => {
        const raw = fs.readFileSync(path.join(here, name));
        fs.writeFileSync(path.join(snapshot, name), raw, { flag: 'wx', mode: 0o600 });
        return { name, bytes: raw.length, sha256: sha(raw) };
      });
      fs.writeFileSync(path.join(directory, 'SOURCE.json'), JSON.stringify({
        pins, runnerSHA256: sha(fs.readFileSync(fileURLToPath(import.meta.url))),
        actualLauncherIncludedUnmodified: true, callerObjects: 'PUBLIC test boundaries only, no OS or Source authority',
      }, null, 2), { flag: 'wx' });
      const binary = path.join(directory, 'native-cancel-start-test');
      const args = ['--sdk', 'macosx', 'clang', '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
        '-mmacosx-version-min=12.0', '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
        '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror', '-framework', 'Cocoa',
        '-framework', 'WebKit', '-framework', 'Security', path.join(snapshot, 'native_cancel_start_test.m'),
        path.join(snapshot, 'proof_profile.m'), '-o', binary];
      stage = 'actual-clang';
      fs.writeFileSync(path.join(directory, 'COMPILE_COMMAND.json'), JSON.stringify({ command: 'xcrun', args }, null, 2));
      const compiled = await exec('xcrun', args, { timeout: 30000, maxBuffer: 256 << 10 });
      fs.writeFileSync(path.join(directory, 'COMPILE_RESULT.json'), JSON.stringify(compiled, null, 2));
      stage = 'actual-owned-nstask';
      const result = await exec(binary, [directory], { timeout: 12000, maxBuffer: 256 << 10 });
      fs.writeFileSync(path.join(directory, 'STDOUT.txt'), result.stdout);
      fs.writeFileSync(path.join(directory, 'STDERR.txt'), result.stderr);
      assert.equal(result.stderr, '');
      assert.match(result.stdout, /SUMMARY NATIVE CANCEL START \d+ passed; exact6key originaltask soleWait UNKNOWN or NOT_SENT/);
      assert.match(result.stdout, /same real NSTask has exactly one explicit waitUntilExit and no replacement/);
      assert.match(result.stdout, /node-start cancellation leaves actual Wallet invocation untouched/);
      assert.match(result.stdout, /prelaunch explicit cancellation is NOT_SENT with no task or replay/);
      assert.match(result.stdout, /cancellation cannot clear inflight admission before original Wait/);
      for (const pin of pins) assert.equal(sha(fs.readFileSync(path.join(here, pin.name))), pin.sha256, `original source changed during isolated run: ${pin.name}`);
      fs.writeFileSync(path.join(directory, 'RESULT.json'), JSON.stringify({ code: 0, binarySHA256: sha(fs.readFileSync(binary)), GUI: false, Root: false }, null, 2));
      passed = true;
    } catch (error) {
      fs.writeFileSync(path.join(directory, 'FAILURE.json'), JSON.stringify({ stage, message: error.message,
        code: error.code, signal: error.signal, stdout: error.stdout, stderr: error.stderr }, null, 2));
      throw error;
    } finally {
      // Preserve failed source, first-cause output and all owned test evidence.
      // A caller-selected artifact root is always retained for exact intake.
      if (passed && !supplied) fs.rmSync(directory, { recursive: true, force: true });
    }
  });
