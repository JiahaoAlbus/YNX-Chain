import assert from 'node:assert/strict';
import test from 'node:test';
import { acknowledgeCollaborationUpdate, parseCollaborationUpdateIntents, prepareCollaborationUpdate } from '../frontend/src/collaboration/update-intent.ts';
import { createCollaborationUpdateLedger, inspectCollaborationUpdates } from '../frontend/src/collaboration/update-ledger.ts';

test('update preparation is sent once and requires the exact original receipt', async () => {
  const original = globalThis.fetch; let attempts = 0;
  try {
    globalThis.fetch = async () => { attempts++; throw new Error('reply lost'); };
    await assert.rejects(prepareCollaborationUpdate('room', 'operation', 'digest'), /reply lost/); assert.equal(attempts, 1);
    attempts = 0; globalThis.fetch = async () => { attempts++; return new Response(JSON.stringify({ status: 'prepared', operationId: 'other', updateSha256: 'digest' }), { status: 201 }); };
    await assert.rejects(prepareCollaborationUpdate('room', 'operation', 'digest'), /did not match/); assert.equal(attempts, 1);
    attempts = 0; globalThis.fetch = async (_url, init) => { attempts++; assert.equal(JSON.parse(init.body).operationId, 'operation'); return new Response(JSON.stringify({ status: 'prepared', operationId: 'operation', updateSha256: 'digest' }), { status: 201 }); };
    await prepareCollaborationUpdate('room', 'operation', 'digest'); assert.equal(attempts, 1);
  } finally { globalThis.fetch = original; }
});

test('reopened original intents retain unknown status and can be checked without update bytes', async () => {
  const id = '12345678-1234-4234-8234-123456789abc', digest = 'a'.repeat(64);
  const intents = parseCollaborationUpdateIntents({ operations: [{ operationId: id, updateSha256: digest, status: 'unknown' }], more: false, completeForLegacyOperations: false });
  const ledger = createCollaborationUpdateLedger(); assert.equal(ledger.restoreIntents(intents), true); assert.equal(ledger.isPaused(), true);
  const result = await inspectCollaborationUpdates(ledger.snapshot(), async operationId => ({ status: 'confirmed', operationId, updateSha256: digest }), async () => { throw Error('original bytes must not be invented'); });
  assert.deepEqual(result, [{ id, status: 'confirmed' }]); assert.equal(ledger.pendingCount(), 1);
  assert.equal(parseCollaborationUpdateIntents({ operations: [], more: true, completeForLegacyOperations: false }), null);
  assert.equal(parseCollaborationUpdateIntents({ operations: [], more: false, completeForLegacyOperations: true }), null);
});

test('receipt acknowledgement is sent once and validates the exact original identity', async () => {
  const original = globalThis.fetch; let attempts = 0;
  try {
    globalThis.fetch = async () => { attempts++; throw Error('reply lost'); };
    await assert.rejects(acknowledgeCollaborationUpdate('room', 'operation', 'digest'), /reply lost/); assert.equal(attempts, 1);
    attempts = 0; globalThis.fetch = async () => { attempts++; return new Response(JSON.stringify({ status: 'acknowledged', operationId: 'wrong', updateSha256: 'digest' }), { status: 200 }); };
    await assert.rejects(acknowledgeCollaborationUpdate('room', 'operation', 'digest'), /unconfirmed/); assert.equal(attempts, 1);
  } finally { globalThis.fetch = original; }
});
