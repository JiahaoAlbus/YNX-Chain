import assert from 'node:assert/strict';
import test from 'node:test';
import { recoverCollaborationCheckpoint } from '../frontend/src/collaboration/checkpoint-recovery.ts';

test('checkpoint completion is dispatched once even if the response is lost or unauthorized', async () => {
  const originalFetch = globalThis.fetch; let attempts = 0;
  try {
    globalThis.fetch = async () => { attempts++; throw new Error('reply lost'); };
    await assert.rejects(recoverCollaborationCheckpoint('room', 'original-id'), /reply lost/); assert.equal(attempts, 1);
    attempts = 0; globalThis.fetch = async () => { attempts++; return new Response('{"error":"unauthorized"}', { status: 401 }); };
    await assert.rejects(recoverCollaborationCheckpoint('room', 'original-id'), /unauthorized/); assert.equal(attempts, 1);
  } finally { globalThis.fetch = originalFetch; }
});
