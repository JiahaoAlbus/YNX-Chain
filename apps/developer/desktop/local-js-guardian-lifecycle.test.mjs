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
