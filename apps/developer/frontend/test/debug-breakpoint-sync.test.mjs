import test from 'node:test';
import assert from 'node:assert/strict';
import { createBreakpointSync } from '../src/debug/breakpoint-sync.ts';

test('changed breakpoints synchronize per file without repeating configurationDone', () => {
  const sync = createBreakpointSync();
  assert.equal(sync.initialize(), true); assert.equal(sync.initialize(), false);
  assert.equal(sync.changed('a.py', [2]), true); sync.markSent('a.py', [2]); sync.track(10); sync.markInitial();
  assert.equal(sync.changed('a.py', [2]), false);
  assert.equal(sync.changed('a.py', [3]), true);
  sync.markSent('a.py', [3]); sync.track(11); sync.markSent('b.py', [7]); sync.track(12);
  assert.equal(sync.finishRequest(11), false);
  assert.equal(sync.finishRequest(10), false);
  assert.equal(sync.finishRequest(12), true); assert.equal(sync.finishRequest(10), false);
  assert.equal(sync.changed('a.py', [3]), false);
  assert.equal(sync.changed('a.py', []), true);
  sync.reset(); assert.equal(sync.changed('a.py', [3]), true); assert.equal(sync.initialize(), true);
});
