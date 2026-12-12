import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { decodeExecuteReply, decodeSnapshotReply, ownCallContext, ownProductCommand, type VeilCallContext } from './productBoundary';
import type { VeilProductCommand } from './productModel';

// Exact PUBLIC outputs produced by the real owned Kotlin component/JSON codec.
// This is cross-language DTO validation, not a native grant or installed chat.
function sample(name: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(new URL(`./fixtures/kotlin-history/${name}.json`, import.meta.url), 'utf8'));
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
for (const name of ['PUBLIC_HISTORY_SEARCH', 'PUBLIC_HISTORY_WINDOW_V2', 'PUBLIC_HISTORY_PAGE_FIRST', 'PUBLIC_HISTORY_PAGE_LAST']) {
  test(`actual Kotlin ${name} decodes with required nullable fields and exact context`, () => {
    const raw = sample(name), context = ownCallContext(raw.context as VeilCallContext), command = ownProductCommand(raw.command as VeilProductCommand);
    // The handoff wrapper retains the request alongside the real reply. The
    // production reply itself contains only context/result; keep that boundary.
    const result = decodeExecuteReply({ context: raw.context, result: raw.result }, context, command);
    assert.ok(result.kind === 'messageSearch' || result.kind === 'snapshot');
    if (result.kind === 'messageSearch') {
      assert.equal(result.originalOperationRef, null);
      assert.ok(result.matches.length <= 50);
      if (name === 'PUBLIC_HISTORY_PAGE_FIRST') assert.equal(result.nextBeforeMessageId, result.matches.at(-1)?.messageId);
      else assert.equal(result.nextBeforeMessageId, null);
    }
  });
}
test('actual Kotlin latest projection preserves explicit null anchor under the new strict schema', () => {
  const snapshot = sample('PUBLIC_UNREAD_PROJECTION_V2');
  const context = ownCallContext({ callId: 1, epoch: 1, action: 'readSnapshot', accountViewRef: null, viewRevision: null });
  const result = decodeSnapshotReply({ context, snapshot }, context);
  assert.equal(result.kind, 'AUTHORIZED');
  if (result.kind === 'AUTHORIZED') assert.deepEqual(result.messageWindow, { mode: 'latest', anchorMessageId: null, hasEarlier: false });
});
test('actual Kotlin nullable initial snapshot retains context and active-conversation nulls', () => {
  const raw = sample('PUBLIC_NULLABLE_SNAPSHOT_V2'), context = ownCallContext(raw.context as VeilCallContext);
  const result = decodeSnapshotReply(raw, context);
  assert.equal(result.kind, 'AUTHORIZED');
  if (result.kind === 'AUTHORIZED') assert.equal(result.activeConversationId, null);
});
