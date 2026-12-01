import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { observeJsGuardianProcess } from './local-js-debug-session.mjs';

test('guardian spawn failure does not report closure before the real child close', async () => {
  const child = spawn('/nonexistent-ynx-debug-guardian-executable', [], { stdio: ['pipe', 'pipe', 'pipe'] });
  const events = [];
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('child close was not observed')), 5000);
    observeJsGuardianProcess(child, error => {
      events.push('error');
      assert.equal(error.code, 'ENOENT');
      assert.deepEqual(events, ['error']);
    }, () => {
      events.push('close');
      clearTimeout(timeout);
      resolve();
    });
  });
  assert.deepEqual(events, ['error', 'close']);
});

test('ready is published only after the actual guardian spawn event', async () => {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
  const events = [];
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('child close was not observed')), 5000);
    observeJsGuardianProcess(child, reject, () => { events.push('close'); clearTimeout(timeout); resolve(); }, () => {
      assert.ok(Number.isInteger(child.pid) && child.pid > 0);
      events.push('spawn');
    });
    assert.deepEqual(events, []);
  });
  assert.deepEqual(events, ['spawn', 'close']);
});

test('a guardian that fails to spawn never publishes ready', async () => {
  const child = spawn('/nonexistent-ynx-debug-guardian-executable', [], { stdio: 'ignore' });
  const events = [];
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('child close was not observed')), 5000);
    observeJsGuardianProcess(child, () => events.push('error'), () => { events.push('close'); clearTimeout(timeout); resolve(); }, () => events.push('spawn'));
  });
  assert.deepEqual(events, ['error', 'close']);
});

test('confirmed spawn failure can retire only after the original child close', async () => {
  const { confirmUnspawnedJsGuardian } = await import('./local-js-debug-session.mjs');
  const child = spawn('/nonexistent-ynx-debug-guardian-executable', [], { stdio: 'ignore' });
  const entry = { child, closed: false };
  let resolveDone;
  entry.done = new Promise(resolve => { resolveDone = resolve; });
  const result = new Promise((resolve, reject) => {
    observeJsGuardianProcess(child, error => {
      entry.spawnError = error;
      confirmUnspawnedJsGuardian(entry, 1000).then(resolve, reject);
    }, () => { entry.closed = true; resolveDone(); });
  });
  assert.equal(await result, true);
});

test('missing close or a possible guardian pid never proves a failed spawn retired', async () => {
  const { confirmUnspawnedJsGuardian } = await import('./local-js-debug-session.mjs');
  assert.equal(await confirmUnspawnedJsGuardian({ child: { pid: undefined }, spawnError: Error('failed'), done: new Promise(() => {}), closed: false }, 10), false);
  assert.equal(await confirmUnspawnedJsGuardian({ child: { pid: 123 }, spawnError: Error('failed'), closed: true }, 10), false);
  assert.equal(await confirmUnspawnedJsGuardian({ child: { pid: undefined }, closed: true }, 10), false);
});

test('cancellation waits for the original guardian admission before deciding cleanup', async () => {
  const { waitForJsGuardianAdmission } = await import('./local-js-debug-session.mjs');
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
  const entry = { child, guardianSpawned: false };
  let admitted;
  entry.guardianStart = new Promise(resolve => { admitted = resolve; });
  const closed = new Promise((resolve, reject) => observeJsGuardianProcess(child, reject, resolve, () => { entry.guardianSpawned = true; admitted(); }));
  assert.equal(await waitForJsGuardianAdmission(entry, 1000), true);
  assert.ok(entry.guardianSpawned);
  assert.ok(child.pid > 0);
  await closed;
});

test('cancellation retains a guardian whose admission remains unknown', async () => {
  const { waitForJsGuardianAdmission } = await import('./local-js-debug-session.mjs');
  const entry = { child: { pid: undefined }, guardianStart: new Promise(() => {}) };
  assert.equal(await waitForJsGuardianAdmission(entry, 10), false);
  assert.equal(entry.child.pid, undefined);
});
