import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { debugSessionPolicy } from './local-debug-session.mjs';

test('debug policy escapes quotes and backslashes consistently in bootstrap ancestor paths', () => {
  const bootstrap = '/private/tmp/YNX\\work "project"/nested/bootstrap.py';
  const policy = debugSessionPolicy('(version 1)(allow default)', [30101, 30102, 30103], bootstrap);
  const escaped = value => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  for (const ancestor of ['/private/tmp/YNX\\work "project"', '/private/tmp/YNX\\work "project"/nested'])
    assert.ok(policy.includes(`(allow file-read-metadata (literal "${escaped(ancestor)}"))`), policy);
  assert.ok(policy.includes(`(allow file-read* (literal "${escaped(bootstrap)}"))`));
  if (process.platform === 'darwin') {
    const parsed = spawnSync('/usr/bin/sandbox-exec', ['-p', policy, '/usr/bin/true'], { encoding: 'utf8' });
    assert.equal(parsed.status, 0, parsed.stderr);
  }
});
