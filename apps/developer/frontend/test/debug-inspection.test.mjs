import test from 'node:test';
import assert from 'node:assert/strict';
import { createDebugInspection, createVariableRequests, hasVariablePagingCounts, releaseFailedVariableRequest, variableRequestArguments } from '../src/debug/inspection.ts';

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

test('failed variable requests release only their own pending reference for retry', () => {
  const requests = createVariableRequests(), scopes = new Set([77, 88]);
  requests.track(1, null, 0, 77); requests.track(2, 100, 200); requests.track(3, 200);
  releaseFailedVariableRequest(1, requests, scopes);
  assert.deepEqual([...scopes], [88]);
  releaseFailedVariableRequest(2, requests, scopes);
  assert.equal(requests.hasPending(100), false);
  assert.equal(requests.hasPending(200), true);
  assert.equal(requests.take(2), undefined);
  requests.track(4, 100, 200);
  assert.deepEqual(requests.take(4), { reference: 100, offset: 200 });
});

test('paging is selected from per-variable or scope counts, not adapter initialize response', () => {
  assert.equal(hasVariablePagingCounts({ indexedVariables: 250 }), true);
  assert.equal(hasVariablePagingCounts({ namedVariables: 0 }), true);
  assert.equal(hasVariablePagingCounts({}), false);
  assert.equal(hasVariablePagingCounts({ indexedVariables: -1 }), false);
  assert.equal(hasVariablePagingCounts({ indexedVariables: 1.5 }), false);
  assert.deepEqual(variableRequestArguments(42, true, 200), { variablesReference: 42, start: 200, count: 200 });
  assert.deepEqual(variableRequestArguments(42, false, 200), { variablesReference: 42 });
});

test('nested variable responses stay bound to their requested reference and frame', () => {
  const requests = createVariableRequests();
  requests.track(10, null, 200, 77); requests.track(11, 100, 200); requests.track(12, 200);
  assert.equal(requests.hasPending(100), true);
  assert.deepEqual(requests.take(12), { reference: 200, offset: 0 });
  assert.deepEqual(requests.take(10), { reference: null, offset: 200, scopeReference: 77 });
  assert.equal(requests.hasPending(100), true);
  assert.deepEqual(requests.take(11), { reference: 100, offset: 200 });
  requests.track(13, 100, 400);
  requests.reset();
  assert.equal(requests.take(13), undefined);
  assert.equal(requests.hasPending(100), false);
});
