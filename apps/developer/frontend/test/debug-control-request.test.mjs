import test from 'node:test';
import assert from 'node:assert/strict';
import { createControlRequest } from '../src/debug/control-request.ts';

test('a control request cannot override a newer execution event', () => {
  const control = createControlRequest();
  assert.equal(control.begin(1), true); assert.equal(control.begin(2), false);
  assert.equal(control.settle(2), false); assert.equal(control.hasPending(), true);
  control.observeEvent(); assert.equal(control.settle(1), false);
  assert.equal(control.begin(3), true); assert.equal(control.settle(3), true);
  assert.equal(control.settle(3), false); assert.equal(control.hasPending(), false);
  assert.equal(control.begin(4), true); control.reset(); assert.equal(control.settle(4), false);
});
