import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readOriginalFile } from '../src/features/cross-chain/cctp-history.mjs';

test('original cross-chain history rejects invalid UTF-8 without replacing the original bytes', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ynx-cctp-history-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history.json');
  const corrupt = Buffer.concat([Buffer.from('{"note":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  await writeFile(file, corrupt);
  await assert.rejects(readOriginalFile(file), { code: 'CCTP_STORE_INVALID' });
  assert.deepEqual(await readFile(file), corrupt);
});

test('original cross-chain history accepts valid UTF-8', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ynx-cctp-history-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history.json'), original = '{"note":"历史"}';
  await writeFile(file, original);
  assert.equal(await readOriginalFile(file), original);
  await writeFile(file, '\ufeff' + original);
  assert.equal(await readOriginalFile(file), '\ufeff' + original);
});
