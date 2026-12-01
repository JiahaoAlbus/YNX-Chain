import test from 'node:test';
import assert from 'node:assert/strict';
import { createDebugInspection, createVariableRequests } from '../src/debug/inspection.ts';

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

test('nested variable responses stay bound to their requested reference and frame', () => {
  const requests = createVariableRequests();
  requests.track(10, null); requests.track(11, 100, 200); requests.track(12, 200);
  assert.equal(requests.hasPending(100), true);
  assert.deepEqual(requests.take(12), { reference: 200, offset: 0 });
  assert.deepEqual(requests.take(10), { reference: null, offset: 0 });
  assert.equal(requests.hasPending(100), true);
  assert.deepEqual(requests.take(11), { reference: 100, offset: 200 });
  requests.track(13, 100, 400);
  requests.reset();
  assert.equal(requests.take(13), undefined);
  assert.equal(requests.hasPending(100), false);
});
