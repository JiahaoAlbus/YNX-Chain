import test from 'node:test';
import assert from 'node:assert/strict';
import { createDebugInspection } from '../src/debug/inspection.ts';

test('switching stack frames and resuming discard late inspection replies', () => {
  const inspection = createDebugInspection();
  inspection.track(1); inspection.track(2);
  assert.equal(inspection.accept(1), true);
  assert.equal(inspection.accept(1), false);
  inspection.reset(); inspection.track(3);
  assert.equal(inspection.accept(2), false);
  assert.equal(inspection.accept(3), true);
  inspection.track(4); inspection.reset();
  assert.equal(inspection.accept(4), false);
});
