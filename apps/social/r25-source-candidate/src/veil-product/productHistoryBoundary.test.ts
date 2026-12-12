import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeExecuteReply, decodeSnapshotReply, isProductMutation, ownProductCommandDraft, type VeilCallContext } from './productBoundary';
import { validateProductCommand, type VeilAuthorizedSnapshot, type VeilProductCommand } from './productModel';
import { VeilProductController } from './productController';

// Public boundary/controller controls only. No native Source, device grant,
// signature, account injection, private key or actual user-flow qualification.
const view = (): VeilAuthorizedSnapshot => ({
  kind: 'AUTHORIZED', accountViewRef: 'public-account', viewRevision: 'public-view',
  profile: { displayName: 'Public user', publicIdentifier: 'public-user' },
  conversations: [{ id: 'room-a', title: 'A', preview: '', unreadCount: 2 }, { id: 'room-b', title: 'B', preview: '', unreadCount: 0 }],
  messages: [], activeConversationId: 'room-a',
  messageWindow: { mode: 'latest', anchorMessageId: null, hasEarlier: false },
  contacts: [], blockedContacts: [], contactRequests: [], moments: [], devices: [], audiences: [], recoveries: [],
  actions: ['openConversation', 'searchLocalMessages', 'viewStoredMessage', 'markConversationRead'], localAi: 'unsupported',
});
const search = (): Extract<VeilProductCommand, { type: 'searchLocalMessages' }> => ({ type: 'searchLocalMessages', viewRevision: 'public-view', query: 'needle', beforeMessageId: null });
const locate = (): Extract<VeilProductCommand, { type: 'viewStoredMessage' }> => ({ type: 'viewStoredMessage', viewRevision: 'public-view', conversationId: 'room-b', messageId: 'outside-current-window' });
const contextFor = (command: VeilProductCommand): VeilCallContext => ({ callId: 1, epoch: 1, action: command.type, accountViewRef: 'public-account', viewRevision: 'public-view' });
const rows = (count = 1) => Array.from({ length: count }, (_, i) => ({ messageId: `historical-${i}`, conversationId: 'room-b', title: 'B', excerpt: 'A historical needle' }));
const page = (matches = rows(), nextBeforeMessageId: string | null = null) => ({ kind: 'messageSearch', query: 'needle', matches, nextBeforeMessageId, completion: 'read', originalOperationRef: null });
function anchored(): VeilAuthorizedSnapshot {
  return { ...view(), activeConversationId: 'room-b', viewRevision: 'next-view',
    messageWindow: { mode: 'anchored', anchorMessageId: 'outside-current-window', hasEarlier: true },
    messages: [{ id: 'outside-current-window', conversationId: 'room-b', senderLabel: 'B', body: 'Original historical message', direction: 'incoming', submission: 'confirmed', delivery: 'unconfirmed', attachments: [] }],
    actions: ['openConversation', 'searchLocalMessages', 'viewStoredMessage'],
  };
}
function ready() {
  const c = new VeilProductController(); c.activate(); const read = c.beginRead(); assert.ok(read);
  assert.equal(c.completeRead(read, { context: read.context, snapshot: view() })?.kind, 'AUTHORIZED'); c.release(read); return c;
}
const readContext: VeilCallContext = { callId: 1, epoch: 1, action: 'readSnapshot', accountViewRef: null, viewRevision: null };

test('history commands are local reads with exact nullable cursor and scalar query validation', () => {
  assert.equal(validateProductCommand(search()), null); assert.equal(validateProductCommand(locate()), null);
  assert.equal(isProductMutation(search()), false); assert.equal(isProductMutation(locate()), false);
  for (const query of ['', ' needle', 'needle ', 'a\nb', 'a\u0085b', '\ud800', 'x'.repeat(257)]) {
    assert.equal(validateProductCommand({ ...search(), query })?.code, 'INPUT_INVALID');
  }
  assert.equal(validateProductCommand({ ...search(), query: '你好' }), null);
  assert.equal(validateProductCommand({ ...search(), beforeMessageId: '\ud800' })?.code, 'INPUT_INVALID');
  assert.equal(validateProductCommand({ type: 'searchLocalMessages', viewRevision: 'public-view', query: 'needle' } as VeilProductCommand)?.code, 'INPUT_INVALID');
  assert.equal(validateProductCommand({ ...search(), callerGrant: true } as VeilProductCommand)?.code, 'INPUT_INVALID');
});
test('command ownership does not execute getters or accept authority-looking fields', () => {
  let called = false;
  assert.throws(() => ownProductCommandDraft({ get type() { called = true; return 'searchLocalMessages'; } } as VeilProductCommand));
  assert.equal(called, false);
  assert.throws(() => ownProductCommandDraft({ ...search(), approved: true } as VeilProductCommand));
});
test('bounded search result is immutable, read-only and correlated with the exact query', () => {
  const command = search(), context = contextFor(command), raw = page();
  const result = decodeExecuteReply({ context, result: raw }, context, command);
  assert.equal(result.kind, 'messageSearch'); assert.ok(Object.isFrozen(result));
  if (result.kind !== 'messageSearch') throw new Error('Expected public search control');
  assert.ok(Object.isFrozen(result.matches)); assert.ok(Object.isFrozen(result.matches[0]));
  assert.equal(result.originalOperationRef, null); assert.equal(result.completion, 'read');
  const sourceRow = raw.matches[0], decodedRow = result.matches[0];
  assert.ok(sourceRow); assert.ok(decodedRow);
  sourceRow.excerpt = 'later mutation'; assert.equal(decodedRow.excerpt, 'A historical needle');
});
test('search result refuses missing required nullable keys rather than repairing a bad encoder', () => {
  const command = search(), context = contextFor(command);
  const { nextBeforeMessageId: _cursor, ...withoutCursor } = page();
  const { originalOperationRef: _ref, ...withoutRef } = page();
  for (const result of [withoutCursor, withoutRef, { ...page(), completion: 'confirmed' }, { ...page(), originalOperationRef: 'not-a-read' }, { ...page(), query: 'different' }]) {
    assert.throws(() => decodeExecuteReply({ context, result }, context, command));
  }
});
test('search pages reject overflow, duplicate ids, foreign cursor, bad text and partial pages claiming more', () => {
  const command = search(), context = contextFor(command);
  const decode = (result: unknown) => decodeExecuteReply({ context, result }, context, command);
  assert.equal(decode(page(rows(50), 'historical-49')).kind, 'messageSearch');
  const row = rows()[0]; assert.ok(row);
  for (const result of [page(rows(51)), page([row, row]), page(rows(50), 'foreign'), page(rows(3), 'historical-2'), page([{ ...row, excerpt: 'x'.repeat(513) }]), page([{ ...row, excerpt: '\ud800' }])]) assert.throws(() => decode(result));
});
test('search completion cannot cross account, view, epoch, call or command kind', () => {
  const command = search(), expected = contextFor(command);
  for (const context of [{ ...expected, accountViewRef: 'another' }, { ...expected, viewRevision: 'another' }, { ...expected, epoch: 2 }, { ...expected, callId: 2 }]) assert.throws(() => decodeExecuteReply({ context, result: page() }, expected, command));
  const other = { type: 'openConversation', viewRevision: 'public-view', conversationId: 'room-a' } as const;
  assert.throws(() => decodeExecuteReply({ context: contextFor(other), result: page() }, contextFor(other), other));
});
test('new windows require exact nullable metadata and real anchored last-message association', () => {
  const decode = (snapshot: unknown) => decodeSnapshotReply({ context: readContext, snapshot }, readContext);
  assert.equal(decode(view()).kind, 'AUTHORIZED'); assert.equal(decode(anchored()).kind, 'AUTHORIZED');
  const { messageWindow: _window, ...missing } = view();
  for (const snapshot of [missing, { ...view(), messageWindow: { mode: 'latest', hasEarlier: false } }, { ...view(), messageWindow: { mode: 'latest', anchorMessageId: 'not-null', hasEarlier: false } }, { ...anchored(), messageWindow: { mode: 'anchored', anchorMessageId: 'foreign', hasEarlier: true } }, { ...anchored(), actions: ['markConversationRead'] }]) assert.throws(() => decode(snapshot));
});
test('stored-message navigation accepts unloaded target in a known route but requires exact anchored result', () => {
  const c = ready(), command = locate(), lease = c.beginExecute(command); assert.ok(lease);
  const value = c.completeExecute(lease, { context: lease.context, result: { kind: 'snapshot', snapshot: anchored(), completion: 'read', originalOperationRef: null } });
  assert.equal(value?.kind, 'snapshot'); c.release(lease);
  assert.equal(c.getSnapshot().pending.length, 0); assert.equal(c.canExecute('markConversationRead'), false);
  const context = contextFor(command);
  assert.throws(() => decodeExecuteReply({ context, result: { kind: 'snapshot', snapshot: { ...anchored(), messageWindow: { mode: 'latest', anchorMessageId: null, hasEarlier: false } }, completion: 'read', originalOperationRef: null } }, context, command));
});
test('return to latest must receive latest native state, not only clear local history state', () => {
  const command = { type: 'openConversation', viewRevision: 'public-view', conversationId: 'room-b' } as const, context = contextFor(command);
  assert.throws(() => decodeExecuteReply({ context, result: { kind: 'snapshot', snapshot: anchored(), completion: 'read', originalOperationRef: null } }, context, command));
});
test('search invalidation retains no made-up native original and rejects stale publication', () => {
  const c = ready(), command = search(), lease = c.beginExecute(command); assert.ok(lease);
  c.deactivate(); assert.equal(c.completeExecute(lease, { context: lease.context, result: page() }), null);
  c.release(lease); assert.equal(c.getSnapshot().pending.length, 0); assert.equal(c.getSnapshot().busy, false);
});
