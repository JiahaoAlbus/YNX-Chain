import test from 'node:test';
import assert from 'node:assert/strict';
import { createBreakpointSync } from '../src/debug/breakpoint-sync.ts';

test('serializes each file and waits for its latest breakpoints before configuration', () => {
  const sync = createBreakpointSync();
  assert.equal(sync.initialize(), true); assert.equal(sync.initialize(), false);
  sync.markSent('a.py', [2], 10); sync.markInitial();
  assert.equal(sync.changed('a.py', [3]), false);
  assert.equal(sync.changed('b.py', [7]), true); sync.markSent('b.py', [7], 11);
  assert.equal(sync.finishRequest(11), true); assert.equal(sync.claimConfiguration(), false);
  assert.equal(sync.finishRequest(10), true); assert.equal(sync.changed('a.py', [3]), true);
  sync.markSent('a.py', [3], 12); assert.equal(sync.claimConfiguration(), false);
  assert.equal(sync.finishRequest(12), true); assert.equal(sync.claimConfiguration(), true);
  assert.equal(sync.finishRequest(10), false); assert.equal(sync.claimConfiguration(), false);
  assert.equal(sync.changed('a.py', [3]), false);
  sync.markSent('a.py', [4], 13); assert.equal(sync.changed('a.py', [5]), false);
  assert.equal(sync.finishRequest(13), true); assert.equal(sync.changed('a.py', [5]), true);
  sync.reset(); assert.equal(sync.changed('a.py', [3]), true); assert.equal(sync.initialize(), true);
});
