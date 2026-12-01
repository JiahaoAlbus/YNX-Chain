import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createWorkspaceStore } from '../services/workspace-manager/src/store.mjs';
import { createCollaborationService } from '../services/collaboration-service/src/service.mjs';
import { applyLocalCollaborationFiles, readCollaborationFiles } from '../frontend/src/collaboration/document.ts';
import { createCollaborationUpdateLedger, inspectCollaborationCheckpoint, inspectCollaborationUpdates } from '../frontend/src/collaboration/update-ledger.ts';
import { parseCollaborationUpdateIntents } from '../frontend/src/collaboration/update-intent.ts';

function inbox(socket) {
  const queued = [], waiters = [];
  socket.on('message', raw => {
    const value = JSON.parse(String(raw)), index = waiters.findIndex(waiter => waiter.predicate(value));
    if (index < 0) queued.push(value);
    else { const [waiter] = waiters.splice(index, 1); clearTimeout(waiter.timer); waiter.resolve(value); }
  });
  return predicate => {
    const index = queued.findIndex(predicate);
    if (index >= 0) return Promise.resolve(queued.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, timer: setTimeout(() => { const at = waiters.indexOf(waiter); if (at >= 0) waiters.splice(at, 1); reject(new Error('Timed out waiting for collaboration message')); }, 3000) };
      waiters.push(waiter);
    });
  };
}

test('two real collaboration clients converge on concurrent incremental edits and checkpoint', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-incremental-collab-'));
  const workspaceStore = createWorkspaceStore({ filename: join(root, 'workspace.sqlite') });
  workspaceStore.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: 'seed-project-1', payload: { name: 'Project', folders: ['src'], files: { 'src/main.ts': 'abcdef' }, open: ['src/main.ts'], active: 'src/main.ts' } });
  const service = createCollaborationService({ filename: join(root, 'collaboration.sqlite'), workspaceStore, ownerForRequest: request => request.headers['x-owner'] || null });
  const server = createServer((request, response) => service.handler(request, response).then(handled => { if (!handled) response.writeHead(404).end(); }));
  server.on('upgrade', (request, socket, head) => { if (!service.handleUpgrade(request, socket, head)) socket.destroy(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await service.close(); await new Promise(resolve => server.close(resolve)); workspaceStore.close(); await rm(root, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${origin}/runtime/collaboration/rooms`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-owner': 'owner-a' }, body: JSON.stringify({ projectId: 'project-a' }) });
  assert.equal(response.status, 200); const { roomId } = await response.json();
  async function connect() {
    const socket = new WebSocket(`${origin.replace('http', 'ws')}/runtime/collaboration?roomId=${encodeURIComponent(roomId)}`, 'ynx-code-collaboration-v1', { headers: { origin, 'x-owner': 'owner-a' } });
    const next = inbox(socket); await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    const ready = await next(value => value.type === 'ready'), doc = new Y.Doc(); Y.applyUpdate(doc, Buffer.from(ready.update, 'base64'));
    t.after(() => { socket.close(); doc.destroy(); }); return { socket, next, doc, clientId: ready.clientId, ledger: createCollaborationUpdateLedger() };
  }
  const first = await connect(), second = await connect(); let firstUpdate, secondUpdate;
  first.doc.once('update', update => { firstUpdate = update; }); second.doc.once('update', update => { secondUpdate = update; });
  applyLocalCollaborationFiles(first.doc, { 'src/main.ts': 'abXcdef' });
  applyLocalCollaborationFiles(second.doc, { 'src/main.ts': 'abcdeYf' });
  async function prepare(operationId, update) {
    const updateSha256 = createHash('sha256').update(update).digest('hex');
    const response = await fetch(`${origin}/runtime/collaboration/rooms/${roomId}/update-intents`, { method: 'POST', headers: { 'x-owner': 'owner-a', 'content-type': 'application/json' }, body: JSON.stringify({ operationId, updateSha256 }) });
    assert.equal(response.status, 201); assert.equal((await response.json()).updateSha256, updateSha256);
  }
  for (const [peer, update] of [[first, firstUpdate], [second, secondUpdate]]) {
    peer.operationId = randomUUID(); assert.equal(peer.ledger.stage(update, peer.operationId), true); await prepare(peer.operationId, update); peer.socket.send(JSON.stringify({ type: 'update', operationId: peer.operationId, update: Buffer.from(update).toString('base64') }));
  }
  for (const peer of [first, second]) { const ack = await peer.next(value => value.type === 'ack' || value.type === 'error'); assert.equal(ack.type, 'ack'); assert.equal(ack.operationId, peer.operationId); assert.equal(peer.ledger.acknowledge(ack.operationId), true); peer.socket.send(JSON.stringify({ type: 'ack-receipt', operationId: ack.operationId })); assert.equal((await peer.next(value => value.type === 'receipt-ack' || value.type === 'error')).type, 'receipt-ack'); }
  for (const peer of [first, second]) Y.applyUpdate(peer.doc, Buffer.from((await peer.next(value => value.type === 'update')).update, 'base64'));
  assert.equal(readCollaborationFiles(first.doc)['src/main.ts'], 'abXcdeYf');
  assert.deepEqual(readCollaborationFiles(first.doc), readCollaborationFiles(second.doc));
  const checkpointId = randomUUID(); assert.equal(first.ledger.beginCheckpoint(checkpointId), true);
  const preparedCheckpoint = await fetch(`${origin}/runtime/collaboration/rooms/${roomId}/checkpoint-preparations`, { method: 'POST', headers: { 'x-owner': 'owner-a', 'content-type': 'application/json' }, body: JSON.stringify({ operationId: checkpointId }) }); assert.equal(preparedCheckpoint.status, 201);
  first.socket.send(JSON.stringify({ type: 'checkpoint', operationId: checkpointId }));
  const checkpoint = await first.next(value => value.type === 'checkpoint'); assert.equal(checkpoint.clientId, first.clientId);
  assert.equal(checkpoint.operationId, checkpointId); assert.equal(first.ledger.acknowledgeCheckpoint(checkpoint.operationId), true); assert.equal(first.ledger.hasCheckpoint(), false);
  first.socket.send(JSON.stringify({ type: 'checkpoint-receipt', operationId: checkpointId })); assert.equal((await first.next(value => value.type === 'checkpoint-receipt-ack' || value.type === 'error')).type, 'checkpoint-receipt-ack');
  const checkpointReceipt = await fetch(`${origin}/runtime/collaboration/rooms/${roomId}/checkpoints/${checkpointId}`, { headers: { 'x-owner': 'owner-a' } });
  assert.equal(checkpointReceipt.status, 200); assert.equal(inspectCollaborationCheckpoint(checkpointId, await checkpointReceipt.json()).status, 'confirmed');
  assert.equal(workspaceStore.get('owner-a', 'project-a').files['src/main.ts'], 'abXcdeYf');
  let lastUpdate; first.doc.once('update', update => { lastUpdate = update; });
  applyLocalCollaborationFiles(first.doc, { 'src/main.ts': 'abXcdeYf!' });
  const lastId = randomUUID(); assert.equal(first.ledger.stage(lastUpdate, lastId), true);
  await prepare(lastId, lastUpdate);
  first.socket.send(JSON.stringify({ type: 'update', operationId: lastId, update: Buffer.from(lastUpdate).toString('base64') }));
  await second.next(value => value.type === 'update'); first.ledger.pause();
  const inspected = await inspectCollaborationUpdates(first.ledger.snapshot(), async id => {
    const receipt = await fetch(`${origin}/runtime/collaboration/rooms/${roomId}/operations/${id}`, { headers: { 'x-owner': 'owner-a' } });
    assert.equal(receipt.status, 200); return receipt.json();
  }, async bytes => createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(inspected, [{ id: lastId, status: 'confirmed' }]);
  assert.equal(first.ledger.pendingCount(), 1); assert.equal(first.ledger.isPaused(), true);
  const reopenedList = await fetch(`${origin}/runtime/collaboration/rooms/${roomId}/update-intents`, { headers: { 'x-owner': 'owner-a' } });
  const reopened = createCollaborationUpdateLedger(); assert.equal(reopened.restoreIntents(parseCollaborationUpdateIntents(await reopenedList.json())), true);
  const reopenedResult = await inspectCollaborationUpdates(reopened.snapshot(), async id => (await fetch(`${origin}/runtime/collaboration/rooms/${roomId}/operations/${id}`, { headers: { 'x-owner': 'owner-a' } })).json(), async () => { throw Error('no original bytes in reopened client'); });
  assert.deepEqual(reopenedResult, [{ id: lastId, status: 'confirmed' }]);
  const acknowledged = await fetch(`${origin}/runtime/collaboration/rooms/${roomId}/update-intents/${lastId}/acknowledge`, { method: 'POST', headers: { 'x-owner': 'owner-a', 'content-type': 'application/json' }, body: JSON.stringify({ updateSha256: createHash('sha256').update(lastUpdate).digest('hex') }) });
  assert.equal(acknowledged.status, 200); assert.equal((await acknowledged.json()).status, 'acknowledged');
  const outstanding = await fetch(`${origin}/runtime/collaboration/rooms/${roomId}/update-intents`, { headers: { 'x-owner': 'owner-a' } }); assert.deepEqual((await outstanding.json()).operations, []);
  assert.equal(first.ledger.resumeVerified(inspected), true); first.socket.close();
  assert.equal(reopened.resumeVerified(reopenedResult), true);
  const reconnected = await connect();
  assert.equal(readCollaborationFiles(reconnected.doc)['src/main.ts'], 'abXcdeYf!');
  assert.equal(first.ledger.pendingCount(), 0);
});
