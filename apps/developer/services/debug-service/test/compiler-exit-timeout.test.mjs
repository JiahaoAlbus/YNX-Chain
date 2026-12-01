import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run } from '../src/service.mjs';

test('compiler timeout never signals a parent whose exit has already been observed', { timeout: 10000 }, async t => {
  if (process.platform === 'win32') { t.skip('Requires Unix process groups'); return; }
  const root = await mkdtemp(join(tmpdir(), 'ynx-compiler-exit-')), marker = join(root, 'child-finished');
  const grandchild = `setTimeout(()=>require('node:fs').writeFileSync(process.env.FIXTURE_MARKER,'done'),1200)`;
  const parent = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:['ignore','inherit','ignore'],detached:true});c.unref();setTimeout(()=>process.exit(0),30)`;
  const originalKill = process.kill, signals = [];
  process.kill = (...args) => { signals.push(args); throw Object.assign(Error('fixture prevents signaling'), { code: 'ESRCH' }); };
  try {
    const result = await run({ command: process.execPath, args: ['-e', parent], cwd: root, env: { ...process.env, FIXTURE_MARKER: marker } }, 400).then(value => ({ value }), error => ({ error }));
    assert.deepEqual(signals, []);
    assert.equal(result.error?.code, 'debug_compiler_unconfirmed');
  } finally {
    process.kill = originalKill;
    for (let i = 0; i < 300; i++) { try { if (await readFile(marker, 'utf8') === 'done') break; } catch {} await new Promise(resolve => setTimeout(resolve, 10)); }
    await rm(root, { recursive: true, force: true });
  }
});

test('compiler timeout still stops the live fixture process', { timeout: 10000 }, async () => {
  const result = await run({ command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: tmpdir(), env: process.env }, 150);
  assert.equal(result.code, 124);
});
