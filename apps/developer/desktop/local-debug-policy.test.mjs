import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { debugSessionPolicy, dapDecoder } from './local-debug-session.mjs';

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

test('debug protocol rejects an oversized header regardless of chunk boundaries', () => {
  const oversized = Buffer.from(`Content-Length: 2\r\nX-Filler: ${'x'.repeat(8192)}\r\n\r\n{}`);
  for (const chunks of [[oversized], [oversized.subarray(0, 200), oversized.subarray(200)]]) {
    let received = 0; const decode = dapDecoder(() => received++);
    assert.throws(() => { for (const chunk of chunks) decode(chunk); }, /header/i);
    assert.equal(received, 0);
  }
  const messages = [], decode = dapDecoder(value => messages.push(value)), valid = Buffer.from('Content-Length: 2\r\n\r\n{}');
  decode(valid.subarray(0, 8)); decode(valid.subarray(8)); assert.deepEqual(messages, [{}]);
  const prefix = 'Content-Length: 2\r\nX-Filler: ', boundary = Buffer.from(prefix + 'x'.repeat(8192 - prefix.length) + '\r\n\r\n{}');
  for (const split of [8192, 8193, 8194, 8195, 8196]) {
    const received = [], parse = dapDecoder(value => received.push(value));
    parse(boundary.subarray(0, split)); parse(boundary.subarray(split)); assert.deepEqual(received, [{}]);
  }
});
