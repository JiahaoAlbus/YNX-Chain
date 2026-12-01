import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import * as Y from "yjs";
import { createWorkspaceStore } from "../../workspace-manager/src/store.mjs";
import { createCollaborationService } from "../src/service.mjs";

const PROTOCOL = "ynx-code-collaboration-v1";

async function fixture(t, files = { "src/main.ts": "export const value = 1;\n" }) {
  const root = await mkdtemp(join(tmpdir(), "ynx-code-collab-test-"));
  const workspaceStore = createWorkspaceStore({ filename: join(root, "workspaces.sqlite") });
  workspaceStore.put("owner-a", "shared-project", { expectedRevision: 0, idempotencyKey: "seed-project-1", payload: { name: "Shared project", folders: ["src"], files, open: ["src/main.ts"], active: "src/main.ts" } });
  const collaborationFile=join(root,"collaboration.sqlite"),service = createCollaborationService({ filename: collaborationFile, workspaceStore, ownerForRequest: request => request.headers["x-owner"] || null, maxConnections: 8, maxRoomConnections: 4 });
  const server = createServer((request, response) => service.handler(request, response).then(handled => { if (!handled) response.writeHead(404).end(); }));
  server.on("upgrade", (request, socket, head) => { if (!service.handleUpgrade(request, socket, head)) socket.destroy(); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await service.close(); await new Promise(resolve => server.close(resolve)); workspaceStore.close(); await rm(root, { recursive: true, force: true }); });
  return { base: `http://127.0.0.1:${server.address().port}`, workspaceStore, service, collaborationFile };
}

test("prototype-named existing files survive a shared edit and durable checkpoint", async t => {
  const files = Object.fromEntries([["src/main.ts", "start"], ["__proto__", "original"], ["constructor", "constructor text"]]);
  const { base, workspaceStore, collaborationFile } = await fixture(t, files);
  const created = await request(base, "owner-a", "/runtime/collaboration/rooms", { projectId: "shared-project" });
  const peer = await connect(base, "owner-a", created.value.roomId); t.after(() => peer.websocket.close());
  const ready = await peer.inbox(value => value.type === "ready"), doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(ready.update, "base64"));
  assert.equal(doc.getText("file:__proto__").toString(), "original");
  let update; doc.once("update", value => { update = value; });
  doc.getText("file:__proto__").insert(8, " edited");
  peer.websocket.send(JSON.stringify({ type: "update", update: Buffer.from(update).toString("base64") }));
  assert.equal((await peer.inbox(value => value.type === "ack" || value.type === "error")).type, "ack");
  peer.websocket.send(JSON.stringify({ type: "checkpoint" }));
  await peer.inbox(value => value.type === "checkpoint");
  const saved = workspaceStore.get("owner-a", "shared-project").files;
  assert.equal(Object.hasOwn(saved, "__proto__"), true); assert.equal(saved.__proto__, "original edited");
  assert.equal(saved.constructor, "constructor text");
  const recovered = createCollaborationService({ filename: collaborationFile, workspaceStore, ownerForRequest: request => request.headers["x-owner"] || null });
  const server = createServer((request, response) => recovered.handler(request, response).then(handled => { if (!handled) response.writeHead(404).end(); }));
  server.on("upgrade", (request, socket, head) => { if (!recovered.handleUpgrade(request, socket, head)) socket.destroy(); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await recovered.close(); await new Promise(resolve => server.close(resolve)); });
  const restoredPeer = await connect(`http://127.0.0.1:${server.address().port}`, "owner-a", created.value.roomId); t.after(() => restoredPeer.websocket.close());
  const restoredReady = await restoredPeer.inbox(value => value.type === "ready"), restoredDoc = new Y.Doc();
  Y.applyUpdate(restoredDoc, Buffer.from(restoredReady.update, "base64"));
  assert.equal(restoredDoc.getText("file:__proto__").toString(), "original edited");
  assert.equal(restoredDoc.getText("file:constructor").toString(), "constructor text");
  restoredDoc.destroy(); doc.destroy();
});

test("a real database write failure retains the unconfirmed update and refuses later room operations", { timeout: 15000 }, async t => {
  const { base, collaborationFile, workspaceStore } = await fixture(t);
  const created = await request(base, "owner-a", "/runtime/collaboration/rooms", { projectId: "shared-project" });
  const peer = await connect(base, "owner-a", created.value.roomId); t.after(() => peer.websocket.close());
  const ready = await peer.inbox(value => value.type === "ready"), doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(ready.update, "base64"));
  let update; doc.once("update", value => { update = value; }); doc.getText("file:src/main.ts").insert(0, "unconfirmed ");
  const operationId = randomUUID();
  const blocker = new DatabaseSync(collaborationFile); blocker.exec("BEGIN IMMEDIATE");
  try {
    peer.websocket.send(JSON.stringify({ type: "update", operationId, update: Buffer.from(update).toString("base64") }));
    const failure = await peer.inbox(value => value.type === "error" || value.type === "ack", 10000);
    assert.equal(failure.type, "error"); assert.equal(failure.code, "collaboration_storage_unconfirmed");
  } finally { blocker.exec("ROLLBACK"); blocker.close(); }
  const lookup = await request(base, "owner-a", `/runtime/collaboration/rooms/${created.value.roomId}/operations/${operationId}`, undefined, "GET");
  assert.equal(lookup.value.status, "unknown");
  peer.websocket.send(JSON.stringify({ type: "checkpoint" }));
  const blocked = await peer.inbox(value => value.type === "checkpoint" || value.type === "error");
  assert.equal(blocked.type, "error"); assert.equal(blocked.code, "collaboration_storage_unconfirmed");
  const reconnect = await connect(base, "owner-a", created.value.roomId); t.after(() => reconnect.websocket.close());
  const admission = await reconnect.inbox(value => value.type === "ready" || value.type === "error");
  assert.equal(admission.type, "error"); assert.equal(admission.code, "collaboration_storage_unconfirmed");
  assert.equal(workspaceStore.get("owner-a", "shared-project").files["src/main.ts"], "export const value = 1;\n");
  assert.match(doc.getText("file:src/main.ts").toString(), /^unconfirmed /); doc.destroy();
});

test("a new service refuses mismatched durable workspace and room revisions", async t => {
  const { base, collaborationFile, workspaceStore } = await fixture(t);
  const created = await request(base, "owner-a", "/runtime/collaboration/rooms", { projectId: "shared-project" });
  const original = await connect(base, "owner-a", created.value.roomId); t.after(() => original.websocket.close());
  await original.inbox(value => value.type === "ready");
  const current = workspaceStore.get("owner-a", "shared-project"), { revision, updatedAt, ...payload } = current;
  workspaceStore.put("owner-a", "shared-project", { expectedRevision: revision, idempotencyKey: "independent-update-1", payload: { ...payload, name: "Updated outside room" } });
  const recovered = createCollaborationService({ filename: collaborationFile, workspaceStore, ownerForRequest: request => request.headers["x-owner"] || null });
  const server = createServer((request, response) => recovered.handler(request, response).then(handled => { if (!handled) response.writeHead(404).end(); }));
  server.on("upgrade", (request, socket, head) => { if (!recovered.handleUpgrade(request, socket, head)) socket.destroy(); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await recovered.close(); await new Promise(resolve => server.close(resolve)); });
  const peer = await connect(`http://127.0.0.1:${server.address().port}`, "owner-a", created.value.roomId); t.after(() => peer.websocket.close());
  const result = await peer.inbox(value => value.type === "ready" || value.type === "error");
  assert.equal(result.type, "error"); assert.equal(result.code, "collaboration_checkpoint_stale");
  assert.equal(workspaceStore.get("owner-a", "shared-project").name, "Updated outside room");
});

test("an update receipt remains queryable by original identity after a lost response", async t => {
  const { base, collaborationFile, workspaceStore } = await fixture(t);
  const created = await request(base, "owner-a", "/runtime/collaboration/rooms", { projectId: "shared-project" });
  const writer = await connect(base, "owner-a", created.value.roomId), observer = await connect(base, "owner-a", created.value.roomId);
  t.after(() => { writer.websocket.close(); observer.websocket.close(); });
  const ready = await writer.inbox(value => value.type === "ready"); await observer.inbox(value => value.type === "ready");
  const doc = new Y.Doc(); Y.applyUpdate(doc, Buffer.from(ready.update, "base64"));
  let update; doc.once("update", value => { update = value; }); doc.getText("file:src/main.ts").insert(0, "edit ");
  const operationId = randomUUID(), digest = createHash("sha256").update(update).digest("hex");
  writer.websocket.send(JSON.stringify({ type: "update", operationId, update: Buffer.from(update).toString("base64") }));
  // An independent peer observes the operation while the writer ignores its reply.
  await observer.inbox(value => value.type === "update"); writer.websocket.close();
  const recovered = createCollaborationService({ filename: collaborationFile, workspaceStore, ownerForRequest: request => request.headers["x-owner"] || null });
  const server = createServer((request, response) => recovered.handler(request, response).then(handled => { if (!handled) response.writeHead(404).end(); }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await recovered.close(); await new Promise(resolve => server.close(resolve)); });
  const target = `http://127.0.0.1:${server.address().port}`, path = `/runtime/collaboration/rooms/${created.value.roomId}/operations/${operationId}`;
  const result = await request(target, "owner-a", path, undefined, "GET");
  assert.equal(result.response.status, 200); assert.equal(result.value.status, "confirmed");
  assert.equal(result.value.operationId, operationId); assert.equal(result.value.updateSha256, digest);
  const missing = await request(target, "owner-a", `/runtime/collaboration/rooms/${created.value.roomId}/operations/${randomUUID()}`, undefined, "GET");
  assert.equal(missing.value.status, "unknown");
  const unauthorized = await request(target, "stranger", path, undefined, "GET"); assert.equal(unauthorized.response.status, 403);
  doc.destroy();
});

test("a write-ahead update identity survives a service reopen without implying dispatch", async t => {
  const { base, collaborationFile, workspaceStore } = await fixture(t);
  const created = await request(base, 'owner-a', '/runtime/collaboration/rooms', { projectId: 'shared-project' });
  const peer = await connect(base, 'owner-a', created.value.roomId); t.after(() => peer.websocket.close());
  const ready = await peer.inbox(value => value.type === 'ready'), doc = new Y.Doc(); Y.applyUpdate(doc, Buffer.from(ready.update, 'base64'));
  let update; doc.once('update', value => { update = value; }); doc.getText('file:src/main.ts').insert(0, 'pending ');
  const operationId = randomUUID(), updateSha256 = createHash('sha256').update(update).digest('hex'), path = `/runtime/collaboration/rooms/${created.value.roomId}/update-intents`;
  const prepared = await request(base, 'owner-a', path, { operationId, updateSha256 }); assert.equal(prepared.response.status, 201);
  const recovered = createCollaborationService({ filename: collaborationFile, workspaceStore, ownerForRequest: request => request.headers['x-owner'] || null });
  const server = createServer((request, response) => recovered.handler(request, response).then(handled => { if (!handled) response.writeHead(404).end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(async () => { await recovered.close(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`, listed = await request(origin, 'owner-a', path, undefined, 'GET');
  assert.deepEqual(listed.value.operations.map(value => ({ operationId: value.operationId, status: value.status, updateSha256: value.updateSha256 })), [{ operationId, status: 'unknown', updateSha256 }]);
  const lookup = await request(origin, 'owner-a', `/runtime/collaboration/rooms/${created.value.roomId}/operations/${operationId}`, undefined, 'GET'); assert.equal(lookup.value.status, 'unknown');
  peer.websocket.send(JSON.stringify({ type: 'update', operationId, update: Buffer.from(update).toString('base64') }));
  const ack = await peer.inbox(value => value.type === 'ack' || value.type === 'error'); assert.equal(ack.type, 'ack'); assert.equal(ack.operationId, operationId);
  const completed = await request(origin, 'owner-a', `/runtime/collaboration/rooms/${created.value.roomId}/operations/${operationId}`, undefined, 'GET'); assert.equal(completed.value.status, 'confirmed'); assert.equal(completed.value.updateSha256, updateSha256);
  const awaitingReceipt = await request(origin, 'owner-a', path, undefined, 'GET'); assert.equal(awaitingReceipt.value.operations.length, 1);
  peer.websocket.send(JSON.stringify({ type: 'ack-receipt', operationId }));
  const received = await peer.inbox(value => value.type === 'receipt-ack' || value.type === 'error'); assert.equal(received.type, 'receipt-ack'); assert.equal(received.operationId, operationId);
  const reconciled = await request(origin, 'owner-a', path, undefined, 'GET'); assert.deepEqual(reconciled.value.operations, []); assert.equal(reconciled.value.completeForLegacyOperations, false);
  doc.destroy();
});

test("a prepared checkpoint survives a service reopen without claiming it ran", async t => {
  const { base, collaborationFile, workspaceStore } = await fixture(t);
  const created = await request(base, 'owner-a', '/runtime/collaboration/rooms', { projectId: 'shared-project' });
  const operationId = randomUUID(), path = `/runtime/collaboration/rooms/${created.value.roomId}/checkpoint-preparations`;
  assert.equal((await request(base, 'owner-a', path, { operationId })).response.status, 201);
  const recovered = createCollaborationService({ filename: collaborationFile, workspaceStore, ownerForRequest: request => request.headers['x-owner'] || null });
  const server = createServer((request, response) => recovered.handler(request, response).then(handled => { if (!handled) response.writeHead(404).end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(async () => { await recovered.close(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`, list = await request(origin, 'owner-a', path, undefined, 'GET');
  assert.deepEqual(list.value.operations, [{ operationId, status: 'unknown' }]);
  assert.equal((await request(origin, 'owner-a', `/runtime/collaboration/rooms/${created.value.roomId}/checkpoints/${operationId}`, undefined, 'GET')).value.status, 'unknown');
  assert.equal(workspaceStore.get('owner-a', 'shared-project').revision, 1);
  const peer = await connect(base, 'owner-a', created.value.roomId); t.after(() => peer.websocket.close()); await peer.inbox(value => value.type === 'ready');
  peer.websocket.send(JSON.stringify({ type: 'checkpoint', operationId })); const checkpoint = await peer.inbox(value => value.type === 'checkpoint' || value.type === 'error'); assert.equal(checkpoint.type, 'checkpoint');
  assert.equal((await request(origin, 'owner-a', path, undefined, 'GET')).value.operations.length, 1);
  peer.websocket.send(JSON.stringify({ type: 'checkpoint-receipt', operationId })); const acknowledged = await peer.inbox(value => value.type === 'checkpoint-receipt-ack' || value.type === 'error'); assert.equal(acknowledged.type, 'checkpoint-receipt-ack');
  assert.deepEqual((await request(origin, 'owner-a', path, undefined, 'GET')).value.operations, []);
});

test("a dispatched update cannot replace its original write-ahead digest", async t => {
  const { base } = await fixture(t), created = await request(base, 'owner-a', '/runtime/collaboration/rooms', { projectId: 'shared-project' });
  const peer = await connect(base, 'owner-a', created.value.roomId); t.after(() => peer.websocket.close());
  const ready = await peer.inbox(value => value.type === 'ready'), doc = new Y.Doc(); Y.applyUpdate(doc, Buffer.from(ready.update, 'base64'));
  let update; doc.once('update', value => { update = value; }); doc.getText('file:src/main.ts').insert(0, 'edited ');
  const operationId = randomUUID(), path = `/runtime/collaboration/rooms/${created.value.roomId}/update-intents`;
  assert.equal((await request(base, 'owner-a', path, { operationId, updateSha256: '0'.repeat(64) })).response.status, 201);
  peer.websocket.send(JSON.stringify({ type: 'update', operationId, update: Buffer.from(update).toString('base64') }));
  const result = await peer.inbox(value => value.type === 'ack' || value.type === 'error'); assert.equal(result.type, 'error');
  const lookup = await request(base, 'owner-a', `/runtime/collaboration/rooms/${created.value.roomId}/operations/${operationId}`, undefined, 'GET'); assert.equal(lookup.value.status, 'unknown');
  const retained = await request(base, 'owner-a', path, undefined, 'GET'); assert.equal(retained.value.operations[0].updateSha256, '0'.repeat(64)); doc.destroy();
});

test("a stale service instance cannot replace a newer durable collaboration document", async t => {
  const { base, collaborationFile, workspaceStore } = await fixture(t);
  const created = await request(base, "owner-a", "/runtime/collaboration/rooms", { projectId: "shared-project" });
  const first = await connect(base, "owner-a", created.value.roomId); t.after(() => first.websocket.close());
  const firstReady = await first.inbox(value => value.type === "ready"), firstDoc = new Y.Doc(); Y.applyUpdate(firstDoc, Buffer.from(firstReady.update, "base64"));
  const other = createCollaborationService({ filename: collaborationFile, workspaceStore, ownerForRequest: request => request.headers["x-owner"] || null });
  const server = createServer((request, response) => other.handler(request, response).then(handled => { if (!handled) response.writeHead(404).end(); }));
  server.on("upgrade", (request, socket, head) => { if (!other.handleUpgrade(request, socket, head)) socket.destroy(); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(async () => { await other.close(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`, stale = await connect(origin, "owner-a", created.value.roomId); t.after(() => stale.websocket.close());
  const staleReady = await stale.inbox(value => value.type === "ready"), staleDoc = new Y.Doc(); Y.applyUpdate(staleDoc, Buffer.from(staleReady.update, "base64"));
  let firstUpdate; firstDoc.once("update", update => { firstUpdate = update; }); firstDoc.getText("file:src/main.ts").insert(0, "first ");
  first.websocket.send(JSON.stringify({ type: "update", operationId: randomUUID(), update: Buffer.from(firstUpdate).toString("base64") }));
  assert.equal((await first.inbox(value => value.type === "ack" || value.type === "error")).type, "ack");
  let staleUpdate; staleDoc.once("update", update => { staleUpdate = update; }); staleDoc.getText("file:src/main.ts").insert(0, "stale ");
  const operationId = randomUUID(); stale.websocket.send(JSON.stringify({ type: "update", operationId, update: Buffer.from(staleUpdate).toString("base64") }));
  const result = await stale.inbox(value => value.type === "ack" || value.type === "error");
  assert.equal(result.type, "error"); assert.equal(result.code, "collaboration_storage_unconfirmed");
  const lookup = await request(origin, "owner-a", `/runtime/collaboration/rooms/${created.value.roomId}/operations/${operationId}`, undefined, "GET"); assert.equal(lookup.value.status, "unknown");
  const durable = new DatabaseSync(collaborationFile, { readOnly: true });
  const row = durable.prepare("SELECT state FROM collaboration_documents WHERE room_id=?").get(created.value.roomId), recovered = new Y.Doc(); Y.applyUpdate(recovered, new Uint8Array(row.state));
  assert.match(recovered.getText("file:src/main.ts").toString(), /^first /); assert.doesNotMatch(recovered.getText("file:src/main.ts").toString(), /^stale /);
  durable.close(); firstDoc.destroy(); staleDoc.destroy(); recovered.destroy();
});

test("a failed receipt insert rolls back the candidate document in the same transaction", async t => {
  const { base, collaborationFile } = await fixture(t);
  const created = await request(base, "owner-a", "/runtime/collaboration/rooms", { projectId: "shared-project" });
  const peer = await connect(base, "owner-a", created.value.roomId); t.after(() => peer.websocket.close());
  const ready = await peer.inbox(value => value.type === "ready"), doc = new Y.Doc(); Y.applyUpdate(doc, Buffer.from(ready.update, "base64"));
  const injection = new DatabaseSync(collaborationFile); injection.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON collaboration_operations BEGIN SELECT RAISE(ABORT, 'test receipt failure'); END");
  let update; doc.once("update", value => { update = value; }); doc.getText("file:src/main.ts").insert(0, "candidate ");
  const operationId = randomUUID(); peer.websocket.send(JSON.stringify({ type: "update", operationId, update: Buffer.from(update).toString("base64") }));
  const result = await peer.inbox(value => value.type === "ack" || value.type === "error");
  assert.equal(result.type, "error"); assert.equal(result.code, "collaboration_storage_unconfirmed");
  const stored = injection.prepare("SELECT state FROM collaboration_documents WHERE room_id=?").get(created.value.roomId), durable = new Y.Doc(); Y.applyUpdate(durable, new Uint8Array(stored.state));
  assert.equal(durable.getText("file:src/main.ts").toString(), "export const value = 1;\n");
  assert.equal(injection.prepare("SELECT COUNT(*) AS count FROM collaboration_operations WHERE room_id=? AND operation_id=?").get(created.value.roomId, operationId).count, 0);
  injection.close(); doc.destroy(); durable.destroy();
});

test("a partially committed checkpoint is queryable without dispatching it again", async t => {
  const { base, collaborationFile, workspaceStore } = await fixture(t);
  const created = await request(base, "owner-a", "/runtime/collaboration/rooms", { projectId: "shared-project" });
  const peer = await connect(base, "owner-a", created.value.roomId); t.after(() => peer.websocket.close()); await peer.inbox(value => value.type === "ready");
  const injection = new DatabaseSync(collaborationFile);
  injection.exec("CREATE TRIGGER fail_checkpoint BEFORE UPDATE OF revision ON collaboration_documents WHEN NEW.revision > OLD.revision BEGIN SELECT RAISE(ABORT, 'test checkpoint failure'); END");
  const operationId = randomUUID(), preparations = `/runtime/collaboration/rooms/${created.value.roomId}/checkpoint-preparations`;
  assert.equal((await request(base, "owner-a", preparations, { operationId })).response.status, 201);
  peer.websocket.send(JSON.stringify({ type: "checkpoint", operationId }));
  const failure = await peer.inbox(value => value.type === "checkpoint" || value.type === "error"); assert.equal(failure.type, "error"); assert.equal(failure.code, "collaboration_storage_unconfirmed");
  assert.equal(workspaceStore.get("owner-a", "shared-project").revision, 2);
  const path = `/runtime/collaboration/rooms/${created.value.roomId}/checkpoints/${operationId}`;
  const partial = await request(base, "owner-a", path, undefined, "GET");
  assert.equal(partial.value.status, "workspace-confirmed-room-unknown"); assert.equal(partial.value.revision, 2);
  const missing = await request(base, "owner-a", `/runtime/collaboration/rooms/${created.value.roomId}/checkpoints/${randomUUID()}`, undefined, "GET"); assert.equal(missing.value.status, "unknown");
  const recovered = createCollaborationService({ filename: collaborationFile, workspaceStore, ownerForRequest: request => request.headers["x-owner"] || null });
  const server = createServer((request, response) => recovered.handler(request, response).then(handled => { if (!handled) response.writeHead(404).end(); }));
  server.on("upgrade", (request, socket, head) => { if (!recovered.handleUpgrade(request, socket, head)) socket.destroy(); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(async () => { await recovered.close(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`, afterRestart = await request(origin, "owner-a", path, undefined, "GET");
  assert.equal(afterRestart.value.status, "workspace-confirmed-room-unknown");
  assert.deepEqual((await request(origin, "owner-a", preparations, undefined, "GET")).value.operations, [{ operationId, status: "unknown" }]);
  const blocked = await connect(origin, "owner-a", created.value.roomId); t.after(() => blocked.websocket.close());
  const admission = await blocked.inbox(value => value.type === "ready" || value.type === "error"); assert.equal(admission.code, "collaboration_storage_unconfirmed");
  injection.exec("DROP TRIGGER fail_checkpoint");
  const before = workspaceStore.get("owner-a", "shared-project");
  const completion = await request(origin, "owner-a", `${path}/recover`, {}, "POST");
  assert.equal(completion.response.status, 200); assert.equal(completion.value.status, "confirmed"); assert.equal(completion.value.revision, 2);
  assert.deepEqual(workspaceStore.get("owner-a", "shared-project"), before);
  assert.equal((await request(origin, "owner-a", `${preparations}/${operationId}/acknowledge`, {}, "POST")).value.status, "acknowledged");
  assert.deepEqual((await request(origin, "owner-a", preparations, undefined, "GET")).value.operations, []);
  const alreadyConfirmed = await request(origin, "owner-a", `${path}/recover`, {}, "POST");
  assert.equal(alreadyConfirmed.value.status, "confirmed"); assert.deepEqual(workspaceStore.get("owner-a", "shared-project"), before);
  const confirmed = await request(origin, "owner-a", path, undefined, "GET"); assert.equal(confirmed.value.status, "confirmed");
  const reopened = await connect(origin, "owner-a", created.value.roomId); t.after(() => reopened.websocket.close());
  const restored = await reopened.inbox(value => value.type === "ready" || value.type === "error"); assert.equal(restored.type, "ready"); assert.equal(restored.revision, 2);
  injection.close();
});

test("checkpoint recovery refuses changed workspace, replaced document, or missing original fingerprint", async t => {
  for (const scenario of ['workspace', 'document', 'legacy']) await t.test(scenario, async t => {
    const { base, collaborationFile, workspaceStore } = await fixture(t);
    const created = await request(base, 'owner-a', '/runtime/collaboration/rooms', { projectId: 'shared-project' });
    const peer = await connect(base, 'owner-a', created.value.roomId); t.after(() => peer.websocket.close()); await peer.inbox(value => value.type === 'ready');
    const injection = new DatabaseSync(collaborationFile); t.after(() => injection.close());
    injection.exec("CREATE TRIGGER fail_checkpoint BEFORE UPDATE OF revision ON collaboration_documents WHEN NEW.revision > OLD.revision BEGIN SELECT RAISE(ABORT, 'test checkpoint failure'); END");
    const operationId = randomUUID(); peer.websocket.send(JSON.stringify({ type: 'checkpoint', operationId }));
    assert.equal((await peer.inbox(value => value.type === 'error' || value.type === 'checkpoint')).type, 'error'); injection.exec('DROP TRIGGER fail_checkpoint');
    if (scenario === 'workspace') {
      const current = workspaceStore.get('owner-a', 'shared-project'), { revision, updatedAt, ...payload } = current;
      workspaceStore.put('owner-a', 'shared-project', { expectedRevision: revision, idempotencyKey: 'independent-update-1', payload: { ...payload, name: 'Newer workspace' } });
    } else if (scenario === 'document') {
      const row = injection.prepare('SELECT state FROM collaboration_documents WHERE room_id=?').get(created.value.roomId);
      injection.prepare('UPDATE collaboration_documents SET state=? WHERE room_id=?').run(Buffer.concat([Buffer.from(row.state), Buffer.from([0])]), created.value.roomId);
    } else injection.prepare('UPDATE collaboration_checkpoint_intents SET document_hash=NULL WHERE room_id=? AND operation_id=?').run(created.value.roomId, operationId);
    const before = workspaceStore.get('owner-a', 'shared-project'), path = `/runtime/collaboration/rooms/${created.value.roomId}/checkpoints/${operationId}`;
    const response = await request(base, 'owner-a', `${path}/recover`, {}, 'POST');
    assert.equal(response.response.status, 409); assert.equal(response.value.code, 'collaboration_recovery_unknown');
    assert.deepEqual(workspaceStore.get('owner-a', 'shared-project'), before);
    assert.equal((await request(base, 'owner-a', path, undefined, 'GET')).value.status, 'workspace-confirmed-room-unknown');
  });
});

async function request(base, owner, path, body, method = "POST") {
  const response = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", "x-owner": owner }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { response, value: await response.json() };
}
async function connect(base, owner, roomId, origin = base) {
  const url = `${base.replace("http", "ws")}/runtime/collaboration?roomId=${encodeURIComponent(roomId)}`;
  const websocket = new WebSocket(url, PROTOCOL, { headers: { origin, "x-owner": owner } });
  const inbox = messageInbox(websocket);
  await new Promise((resolve, reject) => { websocket.once("open", resolve); websocket.once("error", reject); });
  return { websocket, inbox };
}
function messageInbox(websocket) {
  const queue = [], waiters = [];
  websocket.on("message", raw => { const value = JSON.parse(String(raw)), index = waiters.findIndex(item => item.predicate(value)); if (index >= 0) { const [waiter] = waiters.splice(index, 1); clearTimeout(waiter.timer); waiter.resolve(value); } else queue.push(value); });
  return function next(predicate = () => true, timeout = 3000) { const index = queue.findIndex(predicate); if (index >= 0) return Promise.resolve(queue.splice(index, 1)[0]); return new Promise((resolve, reject) => { const waiter = { predicate, resolve, timer: setTimeout(() => { const at = waiters.indexOf(waiter); if (at >= 0) waiters.splice(at, 1); reject(new Error(`Timed out waiting for collaboration message; queued=${queue.map(value => `${value.type}:${value.code || value.action || ""}`).join(",")}`)); }, timeout) }; waiters.push(waiter); }); };
}

test("one-time ACL invitation enables real CRDT editing, presence, chat and revision checkpoint", async t => {
  const { base, workspaceStore, service, collaborationFile } = await fixture(t);
  const created = await request(base, "owner-a", "/runtime/collaboration/rooms", { projectId: "shared-project" });
  assert.equal(created.response.status, 200); assert.equal(created.value.role, "owner");
  const invited = await request(base, "owner-a", "/runtime/collaboration/invites", { roomId: created.value.roomId, role: "editor", expiresMinutes: 5 });
  assert.equal(invited.response.status, 201); assert.equal(invited.value.singleUse, true);
  const redeemed = await request(base, "editor-b", "/runtime/collaboration/invites/redeem", { token: invited.value.token });
  assert.equal(redeemed.response.status, 200); assert.equal(redeemed.value.role, "editor");
  const replay = await request(base, "other-c", "/runtime/collaboration/invites/redeem", { token: invited.value.token });
  assert.equal(replay.response.status, 410);

  const owner = await connect(base, "owner-a", created.value.roomId), editor = await connect(base, "editor-b", created.value.roomId);
  t.after(() => { owner.websocket.close(); editor.websocket.close(); });
  const ownerReady = await owner.inbox(value => value.type === "ready"), editorReady = await editor.inbox(value => value.type === "ready");
  assert.equal(ownerReady.role, "owner"); assert.equal(editorReady.role, "editor"); assert.deepEqual(editorReady.paths, ["src/main.ts"]);
  const ownerDoc = new Y.Doc(), editorDoc = new Y.Doc();
  Y.applyUpdate(ownerDoc, Buffer.from(ownerReady.update, "base64")); Y.applyUpdate(editorDoc, Buffer.from(editorReady.update, "base64"));
  let incremental; editorDoc.once("update", update => { incremental = update; });
  const text = editorDoc.getText("file:src/main.ts"); editorDoc.transact(() => { text.delete(0, text.length); text.insert(0, "export const value = 42;\n"); });
  editor.websocket.send(JSON.stringify({ type: "update", update: Buffer.from(incremental).toString("base64") }));
  const updateOutcome = await editor.inbox(value => value.type === "ack" || value.type === "error"); assert.equal(updateOutcome.type, "ack", JSON.stringify(updateOutcome));
  const remoteUpdate = await owner.inbox(value => value.type === "update"); Y.applyUpdate(ownerDoc, Buffer.from(remoteUpdate.update, "base64"));
  assert.equal(ownerDoc.getText("file:src/main.ts").toString(), "export const value = 42;\n");
  let createUpdate; editorDoc.once("update", update => { createUpdate = update; }); editorDoc.transact(() => { editorDoc.getMap("paths").set("src/shared.ts", true); editorDoc.getText("file:src/shared.ts").insert(0, "export const shared = true;\n"); });
  editor.websocket.send(JSON.stringify({ type: "update", update: Buffer.from(createUpdate).toString("base64") }));
  assert.equal((await editor.inbox(value => value.type === "ack" || value.type === "error")).type, "ack");
  Y.applyUpdate(ownerDoc, Buffer.from((await owner.inbox(value => value.type === "update")).update, "base64"));
  assert.equal(ownerDoc.getText("file:src/shared.ts").toString(), "export const shared = true;\n");
  editor.websocket.send(JSON.stringify({ type: "presence", path: "src/main.ts", anchor: 24, head: 24, name: "Editor B" }));
  assert.equal((await owner.inbox(value => value.type === "presence" && value.action === "update")).name, "Editor B");
  owner.websocket.send(JSON.stringify({ type: "chat", text: "Ready for review" }));
  assert.equal((await editor.inbox(value => value.type === "chat")).text, "Ready for review");
  editor.websocket.send(JSON.stringify({ type: "checkpoint" }));
  const checkpoint = await owner.inbox(value => value.type === "checkpoint"); assert.equal(checkpoint.revision, 2);
  assert.equal(workspaceStore.get("owner-a", "shared-project").files["src/main.ts"], "export const value = 42;\n");
  assert.equal(workspaceStore.get("owner-a", "shared-project").files["src/shared.ts"], "export const shared = true;\n");
  assert.equal(service.status().connections, 2);
  const recoveredService=createCollaborationService({filename:collaborationFile,workspaceStore,ownerForRequest:request=>request.headers["x-owner"]||null,maxConnections:4,maxRoomConnections:4}),recoveredServer=createServer((request,response)=>recoveredService.handler(request,response).then(handled=>{if(!handled)response.writeHead(404).end()}));recoveredServer.on("upgrade",(request,socket,head)=>{if(!recoveredService.handleUpgrade(request,socket,head))socket.destroy()});await new Promise(resolve=>recoveredServer.listen(0,"127.0.0.1",resolve));t.after(async()=>{await recoveredService.close();await new Promise(resolve=>recoveredServer.close(resolve))});const recoveredBase=`http://127.0.0.1:${recoveredServer.address().port}`,recovered=await connect(recoveredBase,"owner-a",created.value.roomId);t.after(()=>recovered.websocket.close());const recoveredReady=await recovered.inbox(value=>value.type==="ready"),recoveredDoc=new Y.Doc();Y.applyUpdate(recoveredDoc,Buffer.from(recoveredReady.update,"base64"));assert.equal(recoveredDoc.getText("file:src/shared.ts").toString(),"export const shared = true;\n");
});

test("viewer updates and cross-origin sockets fail closed", async t => {
  const { base } = await fixture(t), created = await request(base, "owner-a", "/runtime/collaboration/rooms", { projectId: "shared-project" });
  const invited = await request(base, "owner-a", "/runtime/collaboration/invites", { roomId: created.value.roomId, role: "viewer", expiresMinutes: 5 });
  await request(base, "viewer-b", "/runtime/collaboration/invites/redeem", { token: invited.value.token });
  const viewer = await connect(base, "viewer-b", created.value.roomId); t.after(() => viewer.websocket.close());
  const ready = await viewer.inbox(value => value.type === "ready"), doc = new Y.Doc(); Y.applyUpdate(doc, Buffer.from(ready.update, "base64"));
  let update; doc.once("update", value => { update = value; }); doc.getText("file:src/main.ts").insert(0, "blocked");
  viewer.websocket.send(JSON.stringify({ type: "update", update: Buffer.from(update).toString("base64") }));
  assert.equal((await viewer.inbox(value => value.type === "error")).code, "collaboration_read_only");
  const bad = new WebSocket(`${base.replace("http", "ws")}/runtime/collaboration?roomId=${created.value.roomId}`, PROTOCOL, { headers: { origin: "https://attacker.invalid", "x-owner": "owner-a" } });
  const status = await new Promise(resolve => { bad.once("unexpected-response", (_request, response) => resolve(response.statusCode)); bad.once("error", () => resolve(0)); });
  assert.equal(status, 403);
});

test("owner revocation closes active sockets and prevents reconnect", async t => {
  const { base } = await fixture(t),
    created = await request(base, "owner-a", "/runtime/collaboration/rooms", { projectId: "shared-project" }),
    invited = await request(base, "owner-a", "/runtime/collaboration/invites", { roomId: created.value.roomId, role: "editor", expiresMinutes: 5 });
  await request(base, "editor-b", "/runtime/collaboration/invites/redeem", { token: invited.value.token });
  const access = await request(base, "owner-a", `/runtime/collaboration/rooms/${created.value.roomId}`, undefined, "GET");
  assert.deepEqual(access.value.members.map(member => [member.subjectId, member.role]), [["owner-a", "owner"], ["editor-b", "editor"]]);
  const editorAccess = await request(base, "editor-b", `/runtime/collaboration/rooms/${created.value.roomId}`, undefined, "GET");
  assert.equal(editorAccess.value.members, undefined);
  const editor = await connect(base, "editor-b", created.value.roomId);
  await editor.inbox(value => value.type === "ready");
  const unapproved = await request(base, "owner-a", `/runtime/collaboration/rooms/${created.value.roomId}/members/editor-b`, undefined, "DELETE");
  assert.equal(unapproved.response.status, 403);
  const closeCode = new Promise(resolve => editor.websocket.once("close", resolve));
  const revoked = await request(base, "owner-a", `/runtime/collaboration/rooms/${created.value.roomId}/members/editor-b?approval=revoke-member-once`, undefined, "DELETE");
  assert.equal(revoked.response.status, 200);
  assert.deepEqual(revoked.value.members.map(member => member.subjectId), ["owner-a"]);
  assert.equal((await editor.inbox(value => value.type === "access-revoked")).roomId, created.value.roomId);
  assert.equal(await closeCode, 4003);
  const denied = await request(base, "editor-b", `/runtime/collaboration/rooms/${created.value.roomId}`, undefined, "GET");
  assert.equal(denied.response.status, 403);
  const reconnect = new WebSocket(
    `${base.replace("http", "ws")}/runtime/collaboration?roomId=${created.value.roomId}`,
    PROTOCOL,
    { headers: { origin: base, "x-owner": "editor-b" } },
  );
  const reconnectStatus = await new Promise(resolve => {
    reconnect.once("unexpected-response", (_request, response) => resolve(response.statusCode));
    reconnect.once("error", () => resolve(0));
  });
  assert.equal(reconnectStatus, 403);
});

test("concurrent editors converge and per-room connection capacity is enforced",async t=>{const{base}=await fixture(t),created=await request(base,"owner-a","/runtime/collaboration/rooms",{projectId:"shared-project"});for(const editor of ["editor-b","editor-c"]){const invited=await request(base,"owner-a","/runtime/collaboration/invites",{roomId:created.value.roomId,role:"editor",expiresMinutes:5});await request(base,editor,"/runtime/collaboration/invites/redeem",{token:invited.value.token})}const owner=await connect(base,"owner-a",created.value.roomId),first=await connect(base,"editor-b",created.value.roomId),second=await connect(base,"editor-c",created.value.roomId);t.after(()=>{owner.websocket.close();first.websocket.close();second.websocket.close()});const ready=await Promise.all([owner.inbox(value=>value.type==="ready"),first.inbox(value=>value.type==="ready"),second.inbox(value=>value.type==="ready")]),documents=ready.map(value=>{const doc=new Y.Doc();Y.applyUpdate(doc,Buffer.from(value.update,"base64"));return doc}),updates=[];documents[1].once("update",value=>updates[0]=value);documents[1].getText("file:src/main.ts").insert(0,"// editor B\n");documents[2].once("update",value=>updates[1]=value);documents[2].getText("file:src/main.ts").insert(documents[2].getText("file:src/main.ts").length,"// editor C\n");first.websocket.send(JSON.stringify({type:"update",update:Buffer.from(updates[0]).toString("base64")}));second.websocket.send(JSON.stringify({type:"update",update:Buffer.from(updates[1]).toString("base64")}));assert.equal((await first.inbox(value=>value.type==="ack"||value.type==="error")).type,"ack");assert.equal((await second.inbox(value=>value.type==="ack"||value.type==="error")).type,"ack");for(let index=0;index<2;index++)Y.applyUpdate(documents[0],Buffer.from((await owner.inbox(value=>value.type==="update")).update,"base64"));const merged=documents[0].getText("file:src/main.ts").toString();assert.match(merged,/editor B/);assert.match(merged,/editor C/);const fourth=await connect(base,"owner-a",created.value.roomId);t.after(()=>fourth.websocket.close());const fourthReady=await fourth.inbox(value=>value.type==="ready"),fourthDoc=new Y.Doc();Y.applyUpdate(fourthDoc,Buffer.from(fourthReady.update,"base64"));assert.equal(fourthDoc.getText("file:src/main.ts").toString(),merged);const fifth=new WebSocket(`${base.replace("http","ws")}/runtime/collaboration?roomId=${created.value.roomId}`,PROTOCOL,{headers:{origin:base,"x-owner":"owner-a"}}),status=await new Promise(resolve=>{fifth.once("unexpected-response",(_request,response)=>resolve(response.statusCode));fifth.once("error",()=>resolve(0))});assert.equal(status,403)});
