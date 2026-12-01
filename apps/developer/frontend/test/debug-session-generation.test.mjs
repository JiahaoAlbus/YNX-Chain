import test from 'node:test';
import assert from 'node:assert/strict';
import { createDebugGeneration } from '../src/debug/session-generation.ts';

test('a delayed debug start or event cannot act after project change or a newer session', async () => {
  const generation = createDebugGeneration();
  let release;
  const health = new Promise(resolve => { release = resolve; });
  const old = generation.begin(), launched = [];
  const delayed = health.then(() => { if (old()) launched.push('old'); });
  generation.invalidate();
  const current = generation.begin();
  release(); await delayed;
  assert.deepEqual(launched, []);
  assert.equal(old(), false);
  assert.equal(current(), true);
  generation.invalidate();
  assert.equal(current(), false);
});
