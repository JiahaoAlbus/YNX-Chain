import { createSessionLifecycle, closeWebSockets } from "../../workspace-agent/src/session-lifecycle.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { WebSocketServer } from "ws";
import * as Y from "yjs";

const PROTOCOL = "ynx-code-collaboration-v1";
const ROLES = new Set(["editor", "reviewer", "viewer", "terminal"]);
const WRITERS = new Set(["owner", "editor"]);
const SAFE_PATH = /^[A-Za-z0-9_./ +@-]+$/;

export function createCollaborationService(options) {
  const { workspaceStore, ownerForRequest, filename } = options;
  const maxConnections = bounded(options.maxConnections, 256, 1, 4096);
  const maxRoomConnections = bounded(options.maxRoomConnections, 32, 1, 256);
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS collaboration_resources(room_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, project_id TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(owner_id,project_id));
    CREATE TABLE IF NOT EXISTS collaboration_acl(room_id TEXT NOT NULL, subject_id TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(room_id,subject_id), FOREIGN KEY(room_id) REFERENCES collaboration_resources(room_id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS collaboration_invites(invite_hash TEXT PRIMARY KEY, room_id TEXT NOT NULL, role TEXT NOT NULL, expires_at INTEGER NOT NULL, consumed_by TEXT, consumed_at TEXT, FOREIGN KEY(room_id) REFERENCES collaboration_resources(room_id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS collaboration_documents(room_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, paths_json TEXT NOT NULL, state BLOB NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(room_id) REFERENCES collaboration_resources(room_id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS collaboration_operations(room_id TEXT NOT NULL, operation_id TEXT NOT NULL, subject_id TEXT NOT NULL, update_sha256 TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(room_id,operation_id), FOREIGN KEY(room_id) REFERENCES collaboration_resources(room_id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS collaboration_update_intents(room_id TEXT NOT NULL, operation_id TEXT NOT NULL, subject_id TEXT NOT NULL, update_sha256 TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(room_id,operation_id), FOREIGN KEY(room_id) REFERENCES collaboration_resources(room_id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS collaboration_checkpoint_preparations(room_id TEXT NOT NULL, operation_id TEXT NOT NULL, subject_id TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(room_id,operation_id), FOREIGN KEY(room_id) REFERENCES collaboration_resources(room_id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS collaboration_checkpoint_intents(room_id TEXT NOT NULL, operation_id TEXT NOT NULL, subject_id TEXT NOT NULL, expected_revision INTEGER NOT NULL, request_hash TEXT NOT NULL, state TEXT NOT NULL, completed_revision INTEGER, PRIMARY KEY(room_id,operation_id), FOREIGN KEY(room_id) REFERENCES collaboration_resources(room_id) ON DELETE CASCADE);
    CREATE UNIQUE INDEX IF NOT EXISTS collaboration_checkpoint_one_pending ON collaboration_checkpoint_intents(room_id) WHERE state='pending';`);
  const hasDocumentHash = () => db.prepare("PRAGMA table_info(collaboration_checkpoint_intents)").all().some(column => column.name === "document_hash");
  if (!hasDocumentHash()) try { db.exec("ALTER TABLE collaboration_checkpoint_intents ADD COLUMN document_hash TEXT"); }
  catch (error) { if (!hasDocumentHash()) throw error; }
  const statements = {
    resourceByOwner: db.prepare("SELECT room_id,owner_id,project_id FROM collaboration_resources WHERE owner_id=? AND project_id=?"),
    resourceById: db.prepare("SELECT room_id,owner_id,project_id FROM collaboration_resources WHERE room_id=?"),
    insertResource: db.prepare("INSERT INTO collaboration_resources(room_id,owner_id,project_id,created_at) VALUES(?,?,?,?)"),
    access: db.prepare("SELECT role FROM collaboration_acl WHERE room_id=? AND subject_id=?"),
    listAccess: db.prepare("SELECT subject_id,role,created_at FROM collaboration_acl WHERE room_id=? ORDER BY created_at,subject_id"),
    grant: db.prepare("INSERT INTO collaboration_acl(room_id,subject_id,role,created_at) VALUES(?,?,?,?) ON CONFLICT(room_id,subject_id) DO UPDATE SET role=excluded.role"),
    revoke: db.prepare("DELETE FROM collaboration_acl WHERE room_id=? AND subject_id=? AND role<>'owner'"),
    invite: db.prepare("INSERT INTO collaboration_invites(invite_hash,room_id,role,expires_at) VALUES(?,?,?,?)"),
    inviteByHash: db.prepare("SELECT invite_hash,room_id,role,expires_at,consumed_by FROM collaboration_invites WHERE invite_hash=?"),
    consume: db.prepare("UPDATE collaboration_invites SET consumed_by=?,consumed_at=? WHERE invite_hash=? AND consumed_by IS NULL"),
    document: db.prepare("SELECT revision,paths_json,state FROM collaboration_documents WHERE room_id=?"),
    saveDocument: db.prepare("INSERT INTO collaboration_documents(room_id,revision,paths_json,state,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(room_id) DO UPDATE SET revision=excluded.revision,paths_json=excluded.paths_json,state=excluded.state,updated_at=excluded.updated_at"),
    operation: db.prepare("SELECT subject_id,update_sha256,created_at FROM collaboration_operations WHERE room_id=? AND operation_id=?"),
    insertOperation: db.prepare("INSERT INTO collaboration_operations(room_id,operation_id,subject_id,update_sha256,created_at) VALUES(?,?,?,?,?)"),
    updateIntent: db.prepare("SELECT subject_id,update_sha256,state FROM collaboration_update_intents WHERE room_id=? AND operation_id=?"),
    unresolvedUpdates: db.prepare("SELECT operation_id,update_sha256 FROM collaboration_update_intents WHERE room_id=? AND subject_id=? AND state IN ('pending','completed') ORDER BY created_at,operation_id LIMIT 129"),
    insertUpdateIntent: db.prepare("INSERT INTO collaboration_update_intents(room_id,operation_id,subject_id,update_sha256,state,created_at) VALUES(?,?,?,?,'pending',?)"),
    completeUpdateIntent: db.prepare("UPDATE collaboration_update_intents SET state='completed' WHERE room_id=? AND operation_id=? AND subject_id=? AND update_sha256=? AND state='pending'"),
    acknowledgeUpdateIntent: db.prepare("UPDATE collaboration_update_intents SET state='acknowledged' WHERE room_id=? AND operation_id=? AND subject_id=? AND state='completed'"),
    checkpointPreparation: db.prepare("SELECT subject_id,state FROM collaboration_checkpoint_preparations WHERE room_id=? AND operation_id=?"),
    unresolvedCheckpointPreparations: db.prepare("SELECT operation_id FROM collaboration_checkpoint_preparations WHERE room_id=? AND subject_id=? AND state IN ('prepared','dispatched') ORDER BY created_at,operation_id LIMIT 2"),
    insertCheckpointPreparation: db.prepare("INSERT INTO collaboration_checkpoint_preparations(room_id,operation_id,subject_id,state,created_at) VALUES(?,?,?,'prepared',?)"),
    dispatchCheckpointPreparation: db.prepare("UPDATE collaboration_checkpoint_preparations SET state='dispatched' WHERE room_id=? AND operation_id=? AND subject_id=? AND state='prepared'"),
    acknowledgeCheckpointPreparation: db.prepare("UPDATE collaboration_checkpoint_preparations SET state='acknowledged' WHERE room_id=? AND operation_id=? AND subject_id=? AND state='dispatched'"),
    checkpoint: db.prepare("SELECT subject_id,expected_revision,request_hash,state,completed_revision,document_hash FROM collaboration_checkpoint_intents WHERE room_id=? AND operation_id=?"),
    pendingCheckpoint: db.prepare("SELECT operation_id FROM collaboration_checkpoint_intents WHERE room_id=? AND state='pending'"),
    insertCheckpoint: db.prepare("INSERT INTO collaboration_checkpoint_intents(room_id,operation_id,subject_id,expected_revision,request_hash,document_hash,state) VALUES(?,?,?,?,?,?,'pending')"),
    completeCheckpoint: db.prepare("UPDATE collaboration_checkpoint_intents SET state='completed',completed_revision=? WHERE room_id=? AND operation_id=? AND state='pending'"),
  };
  const lifecycle = createSessionLifecycle();
  let dbClosed = false;
  const rooms = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

  async function handler(request, response) {
    const url = new URL(request.url, `http://${request.headers.host || "127.0.0.1"}`);
    if (!url.pathname.startsWith("/runtime/collaboration/")) return false;
    const subject = ownerForRequest(request);
    if (!subject) return json(response, 401, { error: "A canonical product session is required.", code: "collaboration_session_required" }), true;
    try {
      if (url.pathname === "/runtime/collaboration/rooms" && request.method === "POST") {
        const body = await readJson(request);
        if (!validId(body.projectId)) throw fault("A valid project is required.", "invalid_project", 400);
        if (!workspaceStore.get(subject, body.projectId)) throw fault("Workspace was not found.", "workspace_not_found", 404);
        const value = ensureResource(subject, body.projectId);
        return json(response, 200, { protocolVersion: PROTOCOL, roomId: value.room_id, projectId: value.project_id, role: "owner" }), true;
      }
      const checkpointAcknowledgeMatch = url.pathname.match(/^\/runtime\/collaboration\/rooms\/([-A-Za-z0-9_]{1,160})\/checkpoint-preparations\/([0-9a-f-]{36})\/acknowledge$/i);
      if (checkpointAcknowledgeMatch && request.method === "POST") {
        const resource = requireAccess(checkpointAcknowledgeMatch[1], subject), operationId = checkpointAcknowledgeMatch[2];
        if (!validOperationId(operationId)) throw fault("Invalid checkpoint identity.", "invalid_collaboration_update", 400);
        db.exec("BEGIN IMMEDIATE");
        try { acknowledgeOriginalCheckpoint(resource, subject, operationId); db.exec("COMMIT"); }
        catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
        return json(response, 200, { operationId, status: "acknowledged" }), true;
      }
      const checkpointPreparationsMatch = url.pathname.match(/^\/runtime\/collaboration\/rooms\/([-A-Za-z0-9_]{1,160})\/checkpoint-preparations$/);
      if (checkpointPreparationsMatch && request.method === "GET") {
        const resource = requireAccess(checkpointPreparationsMatch[1], subject), rows = statements.unresolvedCheckpointPreparations.all(resource.room_id, subject);
        return json(response, 200, { operations: rows.slice(0, 1).map(row => ({ operationId: row.operation_id, status: "unknown" })), more: rows.length > 1, completeForLegacyOperations: false }), true;
      }
      if (checkpointPreparationsMatch && request.method === "POST") {
        const resource = requireAccess(checkpointPreparationsMatch[1], subject);
        if (!WRITERS.has(resource.role)) throw fault("This collaboration role cannot prepare checkpoints.", "collaboration_read_only", 403);
        const body = await readJson(request);
        if (!body || Object.keys(body).join() !== "operationId" || !validOperationId(body.operationId)) throw fault("Invalid checkpoint preparation.", "invalid_collaboration_update", 400);
        db.exec("BEGIN IMMEDIATE");
        try {
          if (rooms.get(resource.room_id)?.unconfirmed || statements.pendingCheckpoint.get(resource.room_id)) throw storageUnconfirmed();
          if (statements.checkpoint.get(resource.room_id, body.operationId) || statements.checkpointPreparation.get(resource.room_id, body.operationId)) throw fault("This checkpoint identity already exists; query it instead of preparing again.", "collaboration_operation_exists", 409);
          if (statements.unresolvedCheckpointPreparations.all(resource.room_id, subject).length) throw fault("An original checkpoint must be reconciled first.", "collaboration_checkpoint_pending", 409);
          statements.insertCheckpointPreparation.run(resource.room_id, body.operationId, subject, new Date().toISOString()); db.exec("COMMIT");
        } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
        return json(response, 201, { operationId: body.operationId, status: "prepared" }), true;
      }
      const updateAcknowledgeMatch = url.pathname.match(/^\/runtime\/collaboration\/rooms\/([-A-Za-z0-9_]{1,160})\/update-intents\/([0-9a-f-]{36})\/acknowledge$/i);
      if (updateAcknowledgeMatch && request.method === "POST") {
        const resource = requireAccess(updateAcknowledgeMatch[1], subject), operationId = updateAcknowledgeMatch[2], body = await readJson(request);
        if (!validOperationId(operationId) || !body || Object.keys(body).join() !== "updateSha256" || typeof body.updateSha256 !== "string" || !/^[0-9a-f]{64}$/.test(body.updateSha256)) throw fault("Invalid original update receipt.", "invalid_collaboration_update", 400);
        db.exec("BEGIN IMMEDIATE");
        try {
          const intent = statements.updateIntent.get(resource.room_id, operationId), receipt = statements.operation.get(resource.room_id, operationId);
          if (!intent || intent.subject_id !== subject || intent.update_sha256 !== body.updateSha256 || !["completed", "acknowledged"].includes(intent.state) || !receipt || receipt.subject_id !== subject || receipt.update_sha256 !== body.updateSha256) throw fault("The original update receipt is unavailable or different.", "collaboration_operation_unknown", 409);
          if (intent.state === "completed" && Number(statements.acknowledgeUpdateIntent.run(resource.room_id, operationId, subject).changes) !== 1) throw fault("The original update receipt changed.", "collaboration_operation_unknown", 409);
          db.exec("COMMIT");
        } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
        return json(response, 200, { operationId, updateSha256: body.updateSha256, status: "acknowledged" }), true;
      }
      const updateIntentsMatch = url.pathname.match(/^\/runtime\/collaboration\/rooms\/([-A-Za-z0-9_]{1,160})\/update-intents$/);
      if (updateIntentsMatch && request.method === "GET") {
        const resource = requireAccess(updateIntentsMatch[1], subject), rows = statements.unresolvedUpdates.all(resource.room_id, subject);
        return json(response, 200, { operations: rows.slice(0, 128).map(row => ({ operationId: row.operation_id, updateSha256: row.update_sha256, status: "unknown" })), more: rows.length > 128, completeForLegacyOperations: false }), true;
      }
      if (updateIntentsMatch && request.method === "POST") {
        const resource = requireAccess(updateIntentsMatch[1], subject);
        if (!WRITERS.has(resource.role)) throw fault("This collaboration role cannot prepare updates.", "collaboration_read_only", 403);
        const body = await readJson(request);
        if (!body || Object.keys(body).sort().join() !== "operationId,updateSha256" || !validOperationId(body.operationId) || typeof body.updateSha256 !== "string" || !/^[0-9a-f]{64}$/.test(body.updateSha256)) throw fault("Invalid collaboration update intent.", "invalid_collaboration_update", 400);
        db.exec("BEGIN IMMEDIATE");
        try {
          if (rooms.get(resource.room_id)?.unconfirmed || statements.pendingCheckpoint.get(resource.room_id)) throw storageUnconfirmed();
          if (statements.operation.get(resource.room_id, body.operationId) || statements.updateIntent.get(resource.room_id, body.operationId)) throw fault("This operation identity already exists; query it instead of preparing again.", "collaboration_operation_exists", 409);
          if (statements.unresolvedUpdates.all(resource.room_id, subject).length >= 128) throw fault("Original collaboration updates must be reconciled before preparing more.", "collaboration_updates_pending", 409);
          statements.insertUpdateIntent.run(resource.room_id, body.operationId, subject, body.updateSha256, new Date().toISOString()); db.exec("COMMIT");
        } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
        return json(response, 201, { operationId: body.operationId, updateSha256: body.updateSha256, status: "prepared" }), true;
      }
      const checkpointRecoveryMatch = url.pathname.match(/^\/runtime\/collaboration\/rooms\/([-A-Za-z0-9_]{1,160})\/checkpoints\/([0-9a-f-]{36})\/recover$/i);
      if (checkpointRecoveryMatch && request.method === "POST") {
        const resource = requireAccess(checkpointRecoveryMatch[1], subject), operationId = checkpointRecoveryMatch[2];
        if (!validOperationId(operationId) || !WRITERS.has(resource.role)) throw fault("Checkpoint recovery is not authorized.", "collaboration_forbidden", 403);
        const result = recoverCheckpoint(resource, subject, operationId);
        return json(response, 200, result), true;
      }
      const checkpointMatch = url.pathname.match(/^\/runtime\/collaboration\/rooms\/([-A-Za-z0-9_]{1,160})\/checkpoints\/([0-9a-f-]{36})$/i);
      if (checkpointMatch && request.method === "GET") {
        const resource = requireAccess(checkpointMatch[1], subject), operationId = checkpointMatch[2];
        if (!validOperationId(operationId)) throw fault("Invalid collaboration checkpoint identity.", "invalid_collaboration_update", 400);
        const intent = statements.checkpoint.get(resource.room_id, operationId);
        if (!intent) return json(response, 200, { operationId, status: "unknown" }), true;
        if (intent.subject_id !== subject && resource.owner_id !== subject) throw fault("This checkpoint belongs to another collaborator.", "collaboration_forbidden", 403);
        const receipt = workspaceStore.mutationReceipt(resource.owner_id, resource.project_id, `collab-${operationId}`);
        if (!receipt) return json(response, 200, { operationId, status: "unknown" }), true;
        if (receipt.requestHash !== intent.request_hash || receipt.revision !== Number(intent.expected_revision) + 1) return json(response, 200, { operationId, status: "mismatch" }), true;
        if (intent.state === "completed" && Number(intent.completed_revision) === receipt.revision) return json(response, 200, { operationId, status: "confirmed", revision: receipt.revision }), true;
        return json(response, 200, { operationId, status: "workspace-confirmed-room-unknown", revision: receipt.revision }), true;
      }
      const operationMatch = url.pathname.match(/^\/runtime\/collaboration\/rooms\/([-A-Za-z0-9_]{1,160})\/operations\/([0-9a-f-]{36})$/i);
      if (operationMatch && request.method === "GET") {
        const resource = requireAccess(operationMatch[1], subject), operationId = operationMatch[2];
        if (!validOperationId(operationId)) throw fault("Invalid collaboration update identity.", "invalid_collaboration_update", 400);
        const receipt = statements.operation.get(resource.room_id, operationId);
        if (!receipt) return json(response, 200, { operationId, status: "unknown" }), true;
        if (receipt.subject_id !== subject && resource.owner_id !== subject) throw fault("This operation belongs to another collaborator.", "collaboration_forbidden", 403);
        return json(response, 200, { operationId, status: "confirmed", updateSha256: receipt.update_sha256, createdAt: receipt.created_at }), true;
      }
      const roomMatch = url.pathname.match(/^\/runtime\/collaboration\/rooms\/([-A-Za-z0-9_]{1,160})$/);
      if (roomMatch && request.method === "GET") {
        const resource = requireAccess(roomMatch[1], subject);
        return json(response, 200, {
          protocolVersion: PROTOCOL,
          roomId: resource.room_id,
          projectId: resource.project_id,
          role: resource.role,
          ...(resource.role === "owner" ? { members: members(resource.room_id) } : {}),
        }), true;
      }
      const memberMatch = url.pathname.match(/^\/runtime\/collaboration\/rooms\/([-A-Za-z0-9_]{1,160})\/members\/([-A-Za-z0-9_]{1,160})$/);
      if (memberMatch && request.method === "DELETE") {
        const resource = statements.resourceById.get(memberMatch[1]);
        if (!resource || resource.owner_id !== subject)
          throw fault("Only the workspace owner can revoke collaborators.", "collaboration_forbidden", 403);
        if (url.searchParams.get("approval") !== "revoke-member-once")
          throw fault("Revocation requires one-time approval.", "collaboration_revoke_approval_required", 403);
        const memberId = memberMatch[2], access = statements.access.get(resource.room_id, memberId);
        if (!access) throw fault("Collaboration member was not found.", "collaboration_member_not_found", 404);
        if (access.role === "owner") throw fault("Room owner access cannot be revoked.", "collaboration_owner_revoke_forbidden", 409);
        statements.revoke.run(resource.room_id, memberId);
        disconnectSubject(resource.room_id, memberId);
        return json(response, 200, {
          protocolVersion: PROTOCOL,
          roomId: resource.room_id,
          revokedSubject: memberId,
          members: members(resource.room_id),
        }), true;
      }
      if (url.pathname === "/runtime/collaboration/invites" && request.method === "POST") {
        const body = await readJson(request), resource = statements.resourceById.get(body.roomId);
        if (!resource || resource.owner_id !== subject) throw fault("Only the workspace owner can invite collaborators.", "collaboration_forbidden", 403);
        if (!ROLES.has(body.role)) throw fault("A supported collaboration role is required.", "invalid_collaboration_role", 400);
        const minutes = bounded(body.expiresMinutes, 60, 5, 24 * 60), token = randomBytes(32).toString("base64url"), expiresAt = Date.now() + minutes * 60_000;
        statements.invite.run(hashToken(token), resource.room_id, body.role, expiresAt);
        return json(response, 201, { protocolVersion: PROTOCOL, token, roomId: resource.room_id, role: body.role, expiresAt: new Date(expiresAt).toISOString(), singleUse: true }), true;
      }
      if (url.pathname === "/runtime/collaboration/invites/redeem" && request.method === "POST") {
        const body = await readJson(request);
        if (typeof body.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.token)) throw fault("A valid invitation token is required.", "invalid_collaboration_invite", 400);
        const digest = hashToken(body.token), invite = statements.inviteByHash.get(digest);
        if (!invite || invite.consumed_by || invite.expires_at < Date.now()) throw fault("Invitation is invalid, expired or already used.", "collaboration_invite_unavailable", 410);
        db.exec("BEGIN IMMEDIATE");
        try {
          const current = statements.inviteByHash.get(digest);
          if (!current || current.consumed_by || current.expires_at < Date.now()) throw fault("Invitation is invalid, expired or already used.", "collaboration_invite_unavailable", 410);
          statements.grant.run(current.room_id, subject, current.role, new Date().toISOString());
          if (statements.consume.run(subject, new Date().toISOString(), digest).changes !== 1) throw fault("Invitation was already used.", "collaboration_invite_unavailable", 410);
          db.exec("COMMIT");
          const resource = statements.resourceById.get(current.room_id);
          return json(response, 200, { protocolVersion: PROTOCOL, roomId: current.room_id, projectId: resource.project_id, role: current.role }), true;
        } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
      }
      return json(response, 404, { error: "Collaboration route was not found.", code: "collaboration_route_not_found" }), true;
    } catch (error) {
      return json(response, error.status || 400, { error: error.message || "Collaboration request failed.", code: error.code || "collaboration_request_failed" }), true;
    }
  }

  function handleUpgrade(request, socket, head) {
    const url = new URL(request.url, `http://${request.headers.host || "127.0.0.1"}`);
    if (url.pathname !== "/runtime/collaboration") return false;
    const subject = ownerForRequest(request), roomId = url.searchParams.get("roomId");
    let resource;
    try { resource = subject && sameOrigin(request) && request.headers["sec-websocket-protocol"] === PROTOCOL ? requireAccess(roomId, subject) : null; } catch {}
    const roomConnections = resource ? [...wss.clients].filter(client => client.roomId === resource.room_id).length : maxRoomConnections;
    if (!lifecycle.accepting() || !resource || wss.clients.size >= maxConnections || roomConnections >= maxRoomConnections) { reject(socket); return true; }
    wss.handleUpgrade(request, socket, head, websocket => wss.emit("connection", websocket, request, { subject, resource }));
    return true;
  }

  wss.on("connection", (websocket, _request, identity) => lifecycle.start(() => connect(websocket, identity)).catch(error => { send(websocket, { type: "error", code: error.code || "collaboration_start_failed", message: error.message || "Collaboration could not start." }); websocket.close(1011, "Collaboration start failed"); }));

  async function connect(websocket, { subject, resource }) {
    const room = await loadRoom(resource), clientId = randomUUID(), role = resource.role;
    websocket.roomId = room.roomId; websocket.clientId = clientId; websocket.subject = subject; websocket.role = role;
    room.clients.set(clientId, { websocket, subject, role, presence: null });
    send(websocket, { type: "ready", protocolVersion: PROTOCOL, roomId: room.roomId, clientId, role, revision: room.revision, paths: [...room.paths], participants: [...room.clients.entries()].map(([id, client]) => ({ clientId: id, role: client.role, ...(client.presence?.name ? { name: client.presence.name } : {}) })), update: Buffer.from(Y.encodeStateAsUpdate(room.document)).toString("base64") });
    broadcast(room, { type: "presence", action: "join", clientId, role }, clientId);
    websocket.on("message", raw => lifecycle.start(() => message(room, websocket, raw)).catch(error => send(websocket, { type: "error", code: error.code || "collaboration_message_failed", message: error.message || "Collaboration message failed." })));
    websocket.on("close", () => leave(room, clientId));
    websocket.on("error", () => leave(room, clientId));
  }

  async function message(room, websocket, raw) {
    const currentAccess = statements.access.get(room.roomId, websocket.subject);
    if (!currentAccess || currentAccess.role !== websocket.role) {
      websocket.close(4003, "Collaboration access revoked");
      throw fault("Collaboration access was revoked.", "collaboration_access_revoked", 403);
    }
    if (room.unconfirmed) throw storageUnconfirmed();
    let value;
    try { value = JSON.parse(String(raw)); } catch { throw fault("Collaboration messages must be JSON.", "invalid_collaboration_message", 400); }
    if (value.type === "update") {
      if (!WRITERS.has(websocket.role)) throw fault("This collaboration role cannot edit files.", "collaboration_read_only", 403);
      if (value.operationId !== undefined && !validOperationId(value.operationId)) throw fault("Invalid collaboration update identity.", "invalid_collaboration_update", 400);
      if (value.operationId !== undefined && statements.operation.get(room.roomId, value.operationId)) throw fault("This collaboration operation already has a receipt; query it instead of sending it again.", "collaboration_operation_exists", 409);
      const update = decodeUpdate(value.update), candidate = new Y.Doc(); candidate.getMap("paths"); for (const path of room.paths) candidate.getText(`file:${path}`);
      Y.applyUpdate(candidate, Y.encodeStateAsUpdate(room.document)); Y.applyUpdate(candidate, update); materializeRootTypes(candidate); const nextPaths = validateDocument(candidate);
      const updateSha256 = createHash("sha256").update(update).digest("hex");
      try {
        db.exec("BEGIN IMMEDIATE"); assertRoomPreimage(room);
        const intent = value.operationId === undefined ? null : statements.updateIntent.get(room.roomId, value.operationId);
        if (intent && (intent.subject_id !== websocket.subject || intent.update_sha256 !== updateSha256 || intent.state !== "pending")) throw Error("The update differs from its original intent.");
        persistRoom({ ...room, document: candidate, paths: nextPaths });
        if (value.operationId !== undefined) statements.insertOperation.run(room.roomId, value.operationId, websocket.subject, updateSha256, new Date().toISOString());
        if (intent && Number(statements.completeUpdateIntent.run(room.roomId, value.operationId, websocket.subject, updateSha256).changes) !== 1) throw Error("The original update intent changed.");
        db.exec("COMMIT");
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch {}
        room.unconfirmed = { kind: "update", operationId: value.operationId, updateSha256, document: candidate, paths: nextPaths, cause: error }; throw storageUnconfirmed(error);
      }
      room.document = candidate; room.paths = nextPaths;
      broadcast(room, { type: "update", clientId: websocket.clientId, update: Buffer.from(update).toString("base64") }, websocket.clientId);
      return send(websocket, { type: "ack", operation: "update", ...(value.operationId === undefined ? {} : { operationId: value.operationId }), stateVector: Buffer.from(Y.encodeStateVector(room.document)).toString("base64") });
    }
    if (value.type === "ack-receipt") {
      if (!validOperationId(value.operationId)) throw fault("Invalid collaboration update identity.", "invalid_collaboration_update", 400);
      const intent = statements.updateIntent.get(room.roomId, value.operationId), receipt = statements.operation.get(room.roomId, value.operationId);
      if (!intent || intent.subject_id !== websocket.subject || intent.state !== "completed" || !receipt || receipt.subject_id !== websocket.subject || receipt.update_sha256 !== intent.update_sha256) throw fault("The original update receipt is unavailable.", "collaboration_operation_unknown", 409);
      if (Number(statements.acknowledgeUpdateIntent.run(room.roomId, value.operationId, websocket.subject).changes) !== 1) throw fault("The original update receipt changed.", "collaboration_operation_unknown", 409);
      return send(websocket, { type: "receipt-ack", operationId: value.operationId });
    }
    if (value.type === "checkpoint-receipt") {
      if (!validOperationId(value.operationId)) throw fault("Invalid checkpoint identity.", "invalid_collaboration_update", 400);
      db.exec("BEGIN IMMEDIATE");
      try { acknowledgeOriginalCheckpoint({ room_id: room.roomId, owner_id: room.ownerId, project_id: room.projectId }, websocket.subject, value.operationId); db.exec("COMMIT"); }
      catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
      return send(websocket, { type: "checkpoint-receipt-ack", operationId: value.operationId });
    }
    if (value.type === "presence") {
      const presence = validatePresence(value, room.paths); room.clients.get(websocket.clientId).presence = presence;
      return broadcast(room, { type: "presence", action: "update", clientId: websocket.clientId, role: websocket.role, ...presence }, websocket.clientId);
    }
    if (value.type === "chat") {
      if (typeof value.text !== "string" || !value.text.trim() || Buffer.byteLength(value.text) > 2000) throw fault("Chat message is invalid.", "invalid_collaboration_chat", 400);
      return broadcast(room, { type: "chat", clientId: websocket.clientId, role: websocket.role, text: value.text.trim(), sentAt: new Date().toISOString() });
    }
    if (value.type === "checkpoint") {
      if (!WRITERS.has(websocket.role)) throw fault("This collaboration role cannot checkpoint files.", "collaboration_read_only", 403);
      if (value.operationId !== undefined && !validOperationId(value.operationId)) throw fault("Invalid collaboration checkpoint identity.", "invalid_collaboration_update", 400);
      const current = workspaceStore.get(room.ownerId, room.projectId);
      if (!current || current.revision !== room.revision) throw fault("Workspace revision changed outside this room. Reload before checkpointing.", "revision_conflict", 409);
      const { revision: _revision, updatedAt: _updatedAt, ...payload } = current;
      payload.files = Object.fromEntries([...room.paths].map(path => [path, room.document.getText(`file:${path}`).toString()]));
      payload.folders = foldersFromPaths([...room.paths]);
      payload.open = payload.open.filter(path => room.paths.has(path));
      if (!room.paths.has(payload.active)) payload.active = payload.open[0] || [...room.paths][0];
      const operationId = value.operationId, requestHash = createHash("sha256").update(`${room.revision}:${JSON.stringify(payload)}`).digest("hex");
      if (operationId !== undefined && statements.checkpoint.get(room.roomId, operationId)) throw fault("This checkpoint already has an original operation; query it instead of sending it again.", "collaboration_operation_exists", 409);
      let saved;
      try {
        db.exec("BEGIN IMMEDIATE"); assertRoomPreimage(room);
        if (operationId !== undefined) {
          const preparation = statements.checkpointPreparation.get(room.roomId, operationId);
          if (preparation && (preparation.subject_id !== websocket.subject || preparation.state !== "prepared" || Number(statements.dispatchCheckpointPreparation.run(room.roomId, operationId, websocket.subject).changes) !== 1)) throw Error("Original checkpoint preparation changed.");
          statements.insertCheckpoint.run(room.roomId, operationId, websocket.subject, room.revision, requestHash, documentFingerprint(statements.document.get(room.roomId))); db.exec("COMMIT");
        }
        saved = workspaceStore.put(room.ownerId, room.projectId, { expectedRevision: room.revision, idempotencyKey: `collab-${operationId || randomUUID()}`, payload });
        if (operationId !== undefined) { db.exec("BEGIN IMMEDIATE"); assertRoomPreimage(room, operationId); }
        persistRoom({ ...room, revision: saved.revision });
        if (operationId !== undefined && Number(statements.completeCheckpoint.run(saved.revision, room.roomId, operationId).changes) !== 1) throw Error("Original checkpoint intent changed.");
        db.exec("COMMIT");
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch {}
        room.unconfirmed = { kind: "checkpoint", operationId, requestHash, payload, saved, cause: error }; throw storageUnconfirmed(error);
      }
      room.revision = saved.revision;
      broadcast(room, { type: "checkpoint", revision: room.revision, clientId: websocket.clientId, ...(value.operationId === undefined ? {} : { operationId: value.operationId }) });
      return;
    }
    throw fault("Unsupported collaboration operation.", "invalid_collaboration_message", 400);
  }

  async function loadRoom(resource) {
    if (statements.pendingCheckpoint.get(resource.room_id)) throw storageUnconfirmed();
    if (rooms.has(resource.room_id)) { const room = rooms.get(resource.room_id); if (room.unconfirmed) throw storageUnconfirmed(); return room; }
    const snapshot = workspaceStore.get(resource.owner_id, resource.project_id);
    if (!snapshot) throw fault("Workspace was not found.", "workspace_not_found", 404);
    const document = new Y.Doc(), persisted = statements.document.get(resource.room_id), paths = new Set(Object.keys(snapshot.files)); document.getMap("paths"); for (const path of paths) document.getText(`file:${path}`);
    if (persisted) {
      if (Number(persisted.revision) !== snapshot.revision) throw fault("Collaboration and workspace revisions differ; both records are retained.", "collaboration_checkpoint_stale", 409);
      const savedPaths = JSON.parse(persisted.paths_json); if (!Array.isArray(savedPaths) || savedPaths.some(path => !paths.has(path))) throw fault("Collaboration checkpoint no longer matches the workspace.", "collaboration_checkpoint_stale", 409);
      Y.applyUpdate(document, new Uint8Array(persisted.state));
    } else { const pathMap = document.getMap("paths"); for (const [path, content] of Object.entries(snapshot.files)) { pathMap.set(path, true); document.getText(`file:${path}`).insert(0, content); } }
    materializeRootTypes(document); const activePaths = validateDocument(document);
    const room = { roomId: resource.room_id, ownerId: resource.owner_id, projectId: resource.project_id, revision: persisted ? Number(persisted.revision) : snapshot.revision, document, paths: activePaths, clients: new Map() };
    rooms.set(room.roomId, room);
    if (!persisted) try {
      db.exec("BEGIN IMMEDIATE");
      if (statements.document.get(room.roomId)) throw Error("Collaboration document appeared during initialization.");
      persistRoom(room); db.exec("COMMIT");
    } catch (error) { try { db.exec("ROLLBACK"); } catch {} room.unconfirmed = { kind: "load", document, cause: error }; throw storageUnconfirmed(error); }
    return room;
  }

  function ensureResource(owner, projectId) {
    let resource = statements.resourceByOwner.get(owner, projectId); if (resource) return resource;
    const roomId = randomUUID(), now = new Date().toISOString();
    db.exec("BEGIN IMMEDIATE"); try { statements.insertResource.run(roomId, owner, projectId, now); statements.grant.run(roomId, owner, "owner", now); db.exec("COMMIT"); } catch (error) { try { db.exec("ROLLBACK"); } catch {} resource = statements.resourceByOwner.get(owner, projectId); if (!resource) throw error; }
    return resource || statements.resourceById.get(roomId);
  }
  function requireAccess(roomId, subject) { if (!validId(roomId)) throw fault("A valid collaboration room is required.", "invalid_collaboration_room", 400); const resource = statements.resourceById.get(roomId), access = resource && statements.access.get(roomId, subject); if (!resource || !access) throw fault("Collaboration access was not granted.", "collaboration_forbidden", 403); return { ...resource, role: access.role }; }
  function members(roomId) { return statements.listAccess.all(roomId).map(row => ({ subjectId: row.subject_id, role: row.role, grantedAt: row.created_at })); }
  function disconnectSubject(roomId, subject) { const room = rooms.get(roomId); if (!room) return; for (const client of room.clients.values()) if (client.subject === subject) { send(client.websocket, { type: "access-revoked", roomId }); client.websocket.close(4003, "Collaboration access revoked"); } }
  function persistRoom(room) { statements.saveDocument.run(room.roomId, room.revision, JSON.stringify([...room.paths]), Buffer.from(Y.encodeStateAsUpdate(room.document)), new Date().toISOString()); }
  function acknowledgeOriginalCheckpoint(resource, subject, operationId) {
    const preparation = statements.checkpointPreparation.get(resource.room_id, operationId), intent = statements.checkpoint.get(resource.room_id, operationId);
    if (!preparation || preparation.subject_id !== subject || !["dispatched", "acknowledged"].includes(preparation.state) || !intent || intent.subject_id !== subject || intent.state !== "completed") throw fault("The original checkpoint receipt is unavailable.", "collaboration_operation_unknown", 409);
    const receipt = workspaceStore.mutationReceipt(resource.owner_id, resource.project_id, `collab-${operationId}`);
    if (!receipt || receipt.requestHash !== intent.request_hash || receipt.revision !== Number(intent.expected_revision) + 1 || receipt.revision !== Number(intent.completed_revision)) throw fault("The original checkpoint receipt differs.", "collaboration_operation_unknown", 409);
    if (preparation.state === "dispatched" && Number(statements.acknowledgeCheckpointPreparation.run(resource.room_id, operationId, subject).changes) !== 1) throw fault("The original checkpoint receipt changed.", "collaboration_operation_unknown", 409);
  }
  function documentFingerprint(row) {
    if (!row) throw Error("Original collaboration document is unavailable.");
    const stateHash = createHash("sha256").update(row.state).digest("hex");
    return createHash("sha256").update(JSON.stringify([Number(row.revision), row.paths_json, stateHash])).digest("hex");
  }
  function recoverCheckpoint(resource, subject, operationId) {
    const workspaceDb = workspaceStore.nativeJournalDatabase(); let workspaceLocked = false, collaborationLocked = false;
    try {
      db.exec("BEGIN IMMEDIATE"); collaborationLocked = true;
      const intent = statements.checkpoint.get(resource.room_id, operationId);
      if (!intent || (intent.subject_id !== subject && resource.owner_id !== subject)) throw fault("Original checkpoint is unavailable.", "collaboration_recovery_unknown", 409);
      if (!["pending", "completed"].includes(intent.state)) throw fault("Original checkpoint evidence is incomplete.", "collaboration_recovery_unknown", 409);
      workspaceDb.exec("BEGIN IMMEDIATE"); workspaceLocked = true;
      const receipt = workspaceStore.mutationReceipt(resource.owner_id, resource.project_id, `collab-${operationId}`);
      if (!receipt || receipt.requestHash !== intent.request_hash || receipt.revision !== Number(intent.expected_revision) + 1)
        throw fault("Original workspace receipt is unavailable or different.", "collaboration_recovery_unknown", 409);
      if (intent.state === "completed") {
        if (Number(intent.completed_revision) !== receipt.revision) throw fault("Checkpoint receipt differs.", "collaboration_recovery_unknown", 409);
        db.exec("COMMIT"); collaborationLocked = false; workspaceDb.exec("ROLLBACK"); workspaceLocked = false;
        return { operationId, status: "confirmed", revision: receipt.revision };
      }
      if (!/^[0-9a-f]{64}$/.test(intent.document_hash || "")) throw fault("Original checkpoint evidence is incomplete.", "collaboration_recovery_unknown", 409);
      const snapshot = workspaceStore.get(resource.owner_id, resource.project_id), row = statements.document.get(resource.room_id);
      if (!snapshot || snapshot.revision !== receipt.revision || !row || Number(row.revision) !== Number(intent.expected_revision) || documentFingerprint(row) !== intent.document_hash)
        throw fault("Checkpoint evidence changed or is incomplete; both records are retained.", "collaboration_recovery_unknown", 409);
      const { revision: _revision, updatedAt: _updatedAt, ...payload } = snapshot;
      if (createHash("sha256").update(`${intent.expected_revision}:${JSON.stringify(payload)}`).digest("hex") !== intent.request_hash)
        throw fault("The saved workspace does not match the original checkpoint.", "collaboration_recovery_unknown", 409);
      const changed = db.prepare("UPDATE collaboration_documents SET revision=? WHERE room_id=? AND revision=?").run(receipt.revision, resource.room_id, intent.expected_revision);
      if (Number(changed.changes) !== 1 || Number(statements.completeCheckpoint.run(receipt.revision, resource.room_id, operationId).changes) !== 1)
        throw fault("Checkpoint records changed during recovery.", "collaboration_recovery_unknown", 409);
      db.exec("COMMIT"); collaborationLocked = false;
      workspaceDb.exec("ROLLBACK"); workspaceLocked = false;
      const cached = rooms.get(resource.room_id);
      if (cached?.unconfirmed?.kind === "checkpoint" && cached.unconfirmed.operationId === operationId &&
          documentFingerprint({ revision: cached.revision, paths_json: JSON.stringify([...cached.paths]), state: Y.encodeStateAsUpdate(cached.document) }) === intent.document_hash) {
        cached.revision = receipt.revision; delete cached.unconfirmed;
      }
      return { operationId, status: "confirmed", revision: receipt.revision };
    } catch (error) {
      if (collaborationLocked) try { db.exec("ROLLBACK"); } catch {}
      if (workspaceLocked) try { workspaceDb.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }
  function assertRoomPreimage(room, allowedCheckpoint) {
    const pending = statements.pendingCheckpoint.get(room.roomId);
    if (pending && pending.operation_id !== allowedCheckpoint) throw Error("A previous collaboration checkpoint remains unconfirmed.");
    const persisted = statements.document.get(room.roomId);
    if (!persisted || Number(persisted.revision) !== room.revision || persisted.paths_json !== JSON.stringify([...room.paths]) || !Buffer.from(persisted.state).equals(Buffer.from(Y.encodeStateAsUpdate(room.document))))
      throw Error("The durable collaboration document changed; both versions are retained.");
  }
  function storageUnconfirmed(cause) { return Object.assign(fault("Collaboration storage is unconfirmed; the room is paused and its state retained.", "collaboration_storage_unconfirmed", 503), cause === undefined ? {} : { cause }); }
  function leave(room, clientId) { if (!room.clients.delete(clientId)) return; broadcast(room, { type: "presence", action: "leave", clientId }); }
  function broadcast(room, value, except) { for (const [clientId, client] of room.clients) if (clientId !== except) send(client.websocket, value); }
  function drain() { return lifecycle.drain(() => closeWebSockets(wss)); }
  async function close() { await drain(); if (!dbClosed) { dbClosed = true; db.close(); } }
  return { handler, handleUpgrade, drain, close, status: () => ({ rooms: rooms.size, connections: wss.clients.size, ...lifecycle.status(), maxConnections, maxRoomConnections }) };

}

function materializeRootTypes(document) { document.getMap("paths"); for (const name of document.share.keys()) if (name.startsWith("file:") && safePath(name.slice(5))) document.getText(name); }
function validateDocument(document) { const pathMap = document.getMap("paths"), paths = new Set(), fileRoots = new Set(); let bytes = 0; for (const [name, type] of document.share) { if (name === "paths") { if (!(type instanceof Y.Map)) throw fault("CRDT path index is invalid.", "invalid_collaboration_update", 400); continue; } if (!name.startsWith("file:") || !safePath(name.slice(5)) || !(type instanceof Y.Text)) throw fault("CRDT update addressed an unauthorized document.", "invalid_collaboration_update", 400); fileRoots.add(name.slice(5)); } for (const [path, active] of pathMap) { if (active !== true || !safePath(path) || !fileRoots.has(path)) throw fault("CRDT path index is invalid.", "invalid_collaboration_update", 400); paths.add(path); bytes += Buffer.byteLength(document.getText(`file:${path}`).toString()); } if (!paths.size || paths.size > 256) throw fault("Collaborative workspace has an invalid file count.", "invalid_collaboration_update", 400); if (bytes > 2 * 1024 * 1024) throw fault("Collaborative workspace exceeds 2 MiB.", "collaboration_workspace_too_large", 413); return paths; }
function validatePresence(value, paths) { if (!paths.has(value.path) || !Number.isInteger(value.anchor) || !Number.isInteger(value.head) || value.anchor < 0 || value.head < 0 || value.anchor > 10_000_000 || value.head > 10_000_000) throw fault("Cursor presence is invalid.", "invalid_collaboration_presence", 400); return { path: value.path, anchor: value.anchor, head: value.head, name: typeof value.name === "string" ? value.name.slice(0, 80) : "Collaborator" }; }
function decodeUpdate(value) { if (typeof value !== "string" || value.length > 192 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw fault("CRDT update is invalid.", "invalid_collaboration_update", 400); const bytes = Buffer.from(value, "base64"); if (!bytes.length || bytes.length > 128 * 1024) throw fault("CRDT update is invalid.", "invalid_collaboration_update", 400); return new Uint8Array(bytes); }
function sameOrigin(request) { try { const origin = new URL(String(request.headers.origin || "")), host = String(request.headers["x-forwarded-host"] || request.headers.host || "").split(",")[0].trim(); return origin.host === host && (request.headers["sec-fetch-site"] === undefined || request.headers["sec-fetch-site"] === "same-origin"); } catch { return false; } }
function send(websocket, value) { if (websocket.readyState === 1) websocket.send(JSON.stringify(value)); }
function reject(socket) { socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); socket.destroy(); }
function json(response, status, value) { response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }); response.end(JSON.stringify(value)); }
async function readJson(request) { const chunks = []; let size = 0; for await (const chunk of request) { size += chunk.length; if (size > 64 * 1024) throw fault("Collaboration request is too large.", "collaboration_request_too_large", 413); chunks.push(chunk); } try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw fault("Collaboration request must be JSON.", "invalid_collaboration_request", 400); } }
function validId(value) { return typeof value === "string" && /^[-A-Za-z0-9_]{1,160}$/.test(value); }
function validOperationId(value) { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function safePath(value) { return typeof value === "string" && value.length > 0 && value.length <= 240 && !value.startsWith("/") && !value.includes("\\") && !value.split("/").some(part => !part || part === "." || part === "..") && SAFE_PATH.test(value); }
function foldersFromPaths(paths) { const folders = new Set(); for (const path of paths) { const parts = path.split("/").slice(0, -1); for (let index = 1; index <= parts.length; index++) folders.add(parts.slice(0, index).join("/")); } return [...folders].sort(); }
function hashToken(token) { return createHash("sha256").update(token).digest("hex"); }
function bounded(value, fallback, min, max) { const number = Number(value || fallback); return Number.isInteger(number) && number >= min && number <= max ? number : fallback; }
function fault(message, code, status) { return Object.assign(new Error(message), { code, status }); }
