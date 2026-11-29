import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./web.go', import.meta.url), 'utf8');
const script = source.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'Explorer script exists');

test('Explorer script parses and guards snapshot changes', () => {
  assert.doesNotThrow(() => new Function(script));
  const selected = script.match(/function sameHistorySnapshot\(first, next\)\s*\{[\s\S]*?\n\s*\}/)?.[0];
  assert.ok(selected, 'snapshot comparison is present');
  const same = vm.runInNewContext(`(${selected})`);
  const first = {cursorVersion: 2, snapshotHeight: '9007199254740993', snapshotBlockHash: 'abc'};
  assert.equal(same(first, {...first}), true);
  assert.equal(same(first, {...first, snapshotHeight: '9007199254740994'}), false);
  assert.equal(same(first, {...first, snapshotBlockHash: 'reorg'}), false);
  assert.equal(same(first, {cursorVersion: 2}), false);
  assert.equal(same(first, {cursorVersion: 1}), false);
  assert.equal(same({cursorVersion: 1}, {cursorVersion: 1}), true);
});

test('cursor failure requests a restart without automatic replay', () => {
  const selected = script.match(/function restartHistoryError\(error\)\s*\{[^\n]*\}/)?.[0];
  assert.ok(selected, 'restart detection is present');
  const needsRestart = vm.runInNewContext(`(${selected})`);
  for (const code of ['invalid_cursor', 'legacy_cursor_expired', 'snapshot_changed']) assert.equal(needsRestart({code}), true);
  assert.equal(needsRestart({code: 'indexer_unavailable'}), false);
  assert.match(script, /transactionCursor = '';\s*\$\('olderTransactions'\)\.hidden = true/);
  assert.match(script, /currentDetail\.activity = \{\.\.\.currentDetail\.activity,nextCursor:''\}/);
});

test('v4 snapshot comparison requires the same height, hash and 64-hex root', () => {
  const selected=script.match(/function sameHistorySnapshot\(first, next\)\s*\{[\s\S]*?\n\s*\}/)?.[0];
  const same=vm.runInNewContext(`(${selected})`);
  const base={cursorVersion:4,snapshotHeight:'9007199254740993',snapshotBlockHash:'block-1',snapshotContentRoot:'a'.repeat(64)};
  assert.equal(same(base,{...base}),true);
  for(const change of [{snapshotHeight:'9007199254740994'},{snapshotBlockHash:'block-2'},{snapshotContentRoot:'b'.repeat(64)},{snapshotContentRoot:'A'.repeat(64)},{snapshotContentRoot:undefined},{cursorVersion:3},{cursorVersion:99}]) assert.equal(same(base,{...base,...change}),false);
  assert.equal(same({cursorVersion:3},{cursorVersion:3}),false);
  assert.equal(same({cursorVersion:99},{cursorVersion:99}),false);
  assert.equal(same({cursorVersion:1},{cursorVersion:1}),true);
  assert.equal(same({},{ }),true);
  assert.equal(same({cursorVersion:0},{cursorVersion:1}),true);
});

test('null empty pages are accepted only for terminal legacy history', () => {
  const same = script.match(/function sameHistorySnapshot\(first, next\)\s*\{[\s\S]*?\n\s*\}/)?.[0];
  const initial = script.match(/(function validInitialHistoryPage\(page\)\s*\{[\s\S]*?\n\s*\})\s*function restartHistoryError/)?.[1];
  assert.ok(same && initial);
  const valid = vm.runInNewContext(`${same}\n${initial}\nvalidInitialHistoryPage`);
  assert.equal(valid({cursorVersion:1,transactions:null}), true);
  assert.equal(valid({transactions:null}), true);
  for (const page of [
    {cursorVersion:1,transactions:null,nextCursor:'next'},
    {cursorVersion:1,transactions:null,snapshotHeight:'1'},
    {cursorVersion:2,transactions:null},
    {cursorVersion:3,transactions:null},
    {cursorVersion:4,transactions:null},
    {cursorVersion:99,transactions:null},
    {cursorVersion:1},
  ]) assert.equal(valid(page), false);
});
