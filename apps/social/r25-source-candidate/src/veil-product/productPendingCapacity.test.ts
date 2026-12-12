import assert from 'node:assert/strict';
import test from 'node:test';
import { VeilProductController, retainPendingOriginals, settlePendingOriginal, type VeilPendingOriginal } from './productController';
import type { VeilProductCommand, VeilProductResult } from './productModel';

// Structural public controller fixtures only, not native grants or M1 acceptance.
const view = (account = 'public-account-a') => ({
  kind: 'AUTHORIZED', messageWindow: { mode: 'latest', anchorMessageId: null, hasEarlier: false }, accountViewRef: account, viewRevision: 'public-view-a',
  profile: { displayName: 'Public QA', publicIdentifier: 'public-qa' },
  conversations: [{ id: 'public-conversation', title: 'Public QA', preview: '', unreadCount: 0 }],
  messages: [], activeConversationId: 'public-conversation',
  contacts: [], contactRequests: [], moments: [], devices: [], audiences: [], recoveries: [],
  actions: ['sendMessage', 'openConversation', 'reviewRecovery'], localAi: 'unsupported',
});
const send = (id: number): VeilProductCommand => ({
  type: 'sendMessage', viewRevision: 'public-view-a', conversationId: 'public-conversation',
  body: 'Public QA message ' + id, replyToMessageId: null,
});
function refresh(c: VeilProductController, account = 'public-account-a') {
  const read = c.beginRead(); assert.ok(read);
  assert.equal(c.completeRead(read, { context: read.context, snapshot: view(account) })?.kind, 'AUTHORIZED');
  c.release(read);
}
function ready() { const c = new VeilProductController(); c.activate(); refresh(c); return c; }
function enqueue(c: VeilProductController, id: number, disposition: 'queued' | 'unknown' = 'unknown') {
  const lease = c.beginExecute(send(id), id); assert.ok(lease, 'new draft must be admitted: ' + id);
  const originalOperationRef = 'public-original-' + id;
  assert.equal(c.completeExecute(lease, { context: lease.context, result: {
    kind: 'pending', disposition, originalOperationRef,
  } })?.kind, 'pending');
  c.release(lease);
  return originalOperationRef;
}
function review(c: VeilProductController, result: Extract<VeilProductResult, { kind: 'originalReview' }>) {
  const lease = c.beginExecute({ type: 'reviewRecovery', originalOperationRef: result.originalOperationRef });
  assert.ok(lease);
  assert.deepEqual(c.completeExecute(lease, { context: lease.context, result }), result);
  c.release(lease);
}
const resolutions = [
  { disposition: 'queued', resolution: 'confirmed', nextStep: 'none' },
  { disposition: 'unknown', resolution: 'confirmed', nextStep: 'none' },
  { disposition: 'unknown', resolution: 'aborted', nextStep: 'new-draft' },
] as const;
for (const outcome of resolutions) {
  test('bounded recovery continues after 128 ' + outcome.disposition + '/' + outcome.resolution + ' sends', () => {
    const c = ready();
    for (let id = 0; id < 256; id++) {
      const ref = enqueue(c, id, outcome.disposition);
      const pending = c.getSnapshot().pending;
      assert.equal(pending.length, Math.min(id + 1, 128));
      assert.equal(pending.at(-1)?.originalOperationRef, ref);
      assert.equal(pending.at(-1)?.draftRevision, id);
      assert.deepEqual(pending.at(-1)?.command, send(id));
      assert.equal(c.beginExecute(send(id + 1), id + 1), null);
      review(c, { kind: 'originalReview', originalOperationRef: ref, resolution: outcome.resolution, nextStep: outcome.nextStep });
      assert.equal(c.getSnapshot().pending.at(-1)?.draftRevision, id); // UI can finish the matching draft.
      assert.equal(c.getSnapshot().pending.at(-1)?.resolution, outcome.resolution);
      assert.equal(c.canExecute('sendMessage'), false); // Resolution alone cannot grant a new view.
      refresh(c);
      assert.equal(c.canExecute('sendMessage'), true, 'terminal rows must not exhaust admission at ' + (id + 1));
      assert.equal(c.getSnapshot().busy, false); // No automatic retry or new dispatch.
    }
    const rows = c.getSnapshot().pending;
    assert.equal(rows.length, 128);
    assert.equal(rows[0]?.originalOperationRef, 'public-original-128');
    assert.ok(Object.isFrozen(rows));
    assert.ok(rows.every(row => Object.isFrozen(row) && Object.isFrozen(row.command)));
  });
}

test('full cross-account unknown budget stays closed until an exact original is confirmed', () => {
  const c = ready();
  for (let id = 0; id < 128; id++) {
    refresh(c, 'public-account-' + id); enqueue(c, id);
  }
  const retained = c.getSnapshot().pending;
  refresh(c, 'public-new-account');
  assert.equal(c.beginExecute(send(128), 128), null);
  assert.equal(c.canExecute('openConversation'), true);
  assert.equal(c.beginExecute({ type: 'reviewRecovery', originalOperationRef: 'public-original-0' }), null);
  assert.equal(c.getSnapshot().pending, retained);
  refresh(c, 'public-account-0');
  review(c, { kind: 'originalReview', originalOperationRef: 'public-original-0', resolution: 'unresolved', nextStep: 'review-only' });
  refresh(c, 'public-new-account'); assert.equal(c.beginExecute(send(128), 128), null);
  refresh(c, 'public-account-0');
  review(c, { kind: 'originalReview', originalOperationRef: 'public-original-0', resolution: 'confirmed', nextStep: 'none' });
  refresh(c, 'public-new-account');
  enqueue(c, 128);
  assert.equal(c.getSnapshot().pending.length, 128);
  for (let id = 1; id < 128; id++) {
    const row = c.getSnapshot().pending.find(item => item.originalOperationRef === 'public-original-' + id);
    assert.equal(row, retained[id]); // Same immutable unknown, command and draft binding.
  }
  assert.equal(c.getSnapshot().pending.some(item => item.originalOperationRef === 'public-original-0'), false);
  c.deactivate(); c.activate(); refresh(c, 'public-new-account');
  assert.equal(c.beginExecute(send(129), 129), null); // Remount cannot bypass the newest unknown.
});

function row(id: number): VeilPendingOriginal {
  return {
    accountViewRef: 'public-account-a', viewRevision: 'public-view-a', localCallId: id + 1,
    action: 'sendMessage', command: send(id), draftRevision: id,
    originalOperationRef: 'public-original-' + id, disposition: 'unknown',
    resolution: 'unresolved', nextStep: 'review-only',
  };
}
function fullBudget() {
  let rows: readonly VeilPendingOriginal[] = [];
  for (let id = 0; id < 128; id++) rows = retainPendingOriginals(rows, row(id));
  return rows;
}
test('retention reclaims only one terminal row and keeps blocking aborts and associations', () => {
  let rows = fullBudget();
  rows = settlePendingOriginal(rows, 'public-account-a', {
    kind: 'originalReview', originalOperationRef: 'public-original-1', resolution: 'aborted', nextStep: 'none',
  });
  rows = settlePendingOriginal(rows, 'public-account-a', {
    kind: 'originalReview', originalOperationRef: 'public-original-2', resolution: 'confirmed', nextStep: 'none',
  });
  assert.throws(() => retainPendingOriginals(rows, { ...row(2), command: send(999) }), /VEIL_PENDING_ASSOCIATION_INVALID/);
  const next = retainPendingOriginals(rows, row(128));
  assert.equal(next.length, 128);
  assert.equal(rows.length, 128);
  assert.equal(rows[2]?.resolution, 'confirmed');
  assert.equal(next[0], rows[0]); assert.equal(next[1], rows[1]);
  assert.equal(next[1]?.nextStep, 'none');
  for (let id = 3; id < 128; id++) assert.equal(next[id - 1], rows[id]);
  assert.equal(next.at(-1)?.originalOperationRef, 'public-original-128');
  assert.ok(Object.isFrozen(next));
});

test('unresolved or blocked-abort rows never become capacity, and malformed overflow stays rejected', () => {
  let rows = fullBudget();
  rows = settlePendingOriginal(rows, 'public-account-a', {
    kind: 'originalReview', originalOperationRef: 'public-original-0', resolution: 'aborted', nextStep: 'none',
  });
  const same = rows;
  assert.throws(() => retainPendingOriginals(rows, row(128)), /VEIL_PENDING_BUDGET_EXCEEDED/);
  assert.equal(rows, same);
  assert.equal(retainPendingOriginals(rows, row(1)), rows);
  assert.equal(rows[0]?.resolution, 'aborted');
  assert.equal(rows[1]?.resolution, 'unresolved');
  assert.throws(() => retainPendingOriginals([...rows, { ...row(128), resolution: 'confirmed', nextStep: 'none' }], row(129)), /VEIL_PENDING_BUDGET_EXCEEDED/);
});
