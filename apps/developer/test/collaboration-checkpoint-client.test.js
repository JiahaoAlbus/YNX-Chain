import assert from 'node:assert/strict';
import test from 'node:test';
import { acknowledgeCollaborationCheckpoint, parseCheckpointPreparations, prepareCollaborationCheckpoint, recoverCollaborationCheckpoint } from '../frontend/src/collaboration/checkpoint-recovery.ts';
import { createCollaborationUpdateLedger } from '../frontend/src/collaboration/update-ledger.ts';

test('checkpoint completion is dispatched once even if the response is lost or unauthorized', async () => {
  const originalFetch = globalThis.fetch; let attempts = 0;
  try {
    globalThis.fetch = async () => { attempts++; throw new Error('reply lost'); };
    await assert.rejects(recoverCollaborationCheckpoint('room', 'original-id'), /reply lost/); assert.equal(attempts, 1);
    attempts = 0; globalThis.fetch = async () => { attempts++; return new Response('{"error":"unauthorized"}', { status: 401 }); };
    await assert.rejects(recoverCollaborationCheckpoint('room', 'original-id'), /unauthorized/); assert.equal(attempts, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test('original checkpoint preparations are restored as unknown and never implicitly replayed', async () => {
  const id = '12345678-1234-4234-8234-123456789abc';
  assert.deepEqual(parseCheckpointPreparations({ operations: [{ operationId: id, status: 'unknown' }], more: false, completeForLegacyOperations: false }), [id]);
  assert.equal(parseCheckpointPreparations({ operations: [], more: true, completeForLegacyOperations: false }), null);
  const ledger = createCollaborationUpdateLedger(); assert.equal(ledger.restoreCheckpoint(id), true); assert.equal(ledger.isPaused(), true);
  assert.equal(ledger.resumeVerified([], { id, status: 'unknown' }), false);
  const originalFetch = globalThis.fetch; let attempts = 0;
  try {
    globalThis.fetch = async () => { attempts++; throw Error('reply lost'); };
    await assert.rejects(prepareCollaborationCheckpoint('room', id), /reply lost/); assert.equal(attempts, 1);
    attempts = 0; await assert.rejects(acknowledgeCollaborationCheckpoint('room', id), /reply lost/); assert.equal(attempts, 1);
  } finally { globalThis.fetch = originalFetch; }
});
