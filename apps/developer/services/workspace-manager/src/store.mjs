import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isWorkspacePath as safePath } from "../../workspace-agent/src/workspace-path.mjs";

const REVISION_RETENTION = 50;

export function createWorkspaceStore({ filename, guardWrite = () => {} }) {
  const db = new DatabaseSync(filename);
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS workspaces(owner_id TEXT NOT NULL,project_id TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(owner_id,project_id)); CREATE TABLE IF NOT EXISTS workspace_mutations(owner_id TEXT NOT NULL,project_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,request_hash TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(owner_id,project_id,idempotency_key)); CREATE TABLE IF NOT EXISTS workspace_revisions(owner_id TEXT NOT NULL,project_id TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL,source TEXT NOT NULL,restored_from INTEGER,created_at TEXT NOT NULL,PRIMARY KEY(owner_id,project_id,revision)); CREATE INDEX IF NOT EXISTS workspace_revision_history ON workspace_revisions(owner_id,project_id,revision DESC); CREATE TABLE IF NOT EXISTS workspace_approvals(owner_id TEXT NOT NULL,approval_id TEXT NOT NULL,action TEXT NOT NULL,project_id TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(owner_id,approval_id));",
  );
  db.exec("CREATE TABLE IF NOT EXISTS workspace_writers(owner_id TEXT NOT NULL,project_id TEXT NOT NULL,writer_token TEXT NOT NULL,session_id TEXT NOT NULL,PRIMARY KEY(owner_id,project_id));");
  db.exec("CREATE TABLE IF NOT EXISTS workspace_native_projects(owner_id TEXT NOT NULL,project_id TEXT NOT NULL,PRIMARY KEY(owner_id,project_id));");
  db.exec("CREATE TABLE IF NOT EXISTS workspace_save_intents(owner_id TEXT NOT NULL,project_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,expected_revision INTEGER NOT NULL,request_hash TEXT NOT NULL,payload TEXT NOT NULL,state TEXT NOT NULL,PRIMARY KEY(owner_id,project_id,idempotency_key)); CREATE UNIQUE INDEX IF NOT EXISTS workspace_save_one_pending ON workspace_save_intents(owner_id,project_id) WHERE state='pending';");
  db.exec("CREATE TABLE IF NOT EXISTS workspace_save_rejections(owner_id TEXT NOT NULL,project_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,request_hash TEXT NOT NULL,expected_revision INTEGER NOT NULL,observed_revision INTEGER NOT NULL,code TEXT NOT NULL,PRIMARY KEY(owner_id,project_id,idempotency_key));");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS workspace_save_one_unresolved ON workspace_save_intents(owner_id,project_id) WHERE state IN ('pending','rejected');");
  db.exec("CREATE TABLE IF NOT EXISTS workspace_terminal_writers(owner_id TEXT NOT NULL,project_id TEXT NOT NULL,session_id TEXT NOT NULL,writer_token TEXT NOT NULL,expected_revision INTEGER NOT NULL,state TEXT NOT NULL,PRIMARY KEY(owner_id,project_id,session_id)); CREATE UNIQUE INDEX IF NOT EXISTS workspace_terminal_one_active ON workspace_terminal_writers(owner_id,project_id) WHERE state='active'; CREATE TABLE IF NOT EXISTS workspace_terminal_commits(owner_id TEXT NOT NULL,project_id TEXT NOT NULL,session_id TEXT NOT NULL,writer_token TEXT NOT NULL,revision INTEGER NOT NULL,request_hash TEXT NOT NULL,PRIMARY KEY(owner_id,project_id,session_id));");
  function assertWritable(owner, project, writerToken, originalKey, originalHash) {
    const lease = db.prepare("SELECT writer_token FROM workspace_writers WHERE owner_id=? AND project_id=?").get(owner, project);
    const terminal = db.prepare("SELECT writer_token FROM workspace_terminal_writers WHERE owner_id=? AND project_id=? AND state='active'").get(owner, project);
    if (terminal && (!lease || lease.writer_token !== terminal.writer_token || terminal.writer_token !== writerToken))
      throw fault("The original terminal writer has not been retired.", "terminal_writer_unknown", 409);
    if (lease && lease.writer_token !== writerToken) throw fault("The native IDE owns this project's files. Stop and synchronize it first.", "core_writer_active", 409);
    if (!writerToken && db.prepare("SELECT 1 FROM workspace_native_projects WHERE owner_id=? AND project_id=?").get(owner, project))
      throw fault("This project's primary files live in the native IDE. Its original text import is retained and read only.", "core_native_project", 409);
    guardWrite(owner, project, writerToken);
    assertPendingSave(owner, project, originalKey, originalHash);
  }
  function claimWriterInTransaction(owner, project, { writerToken, sessionId, expectedRevision }) {
    if (!db.isTransaction) throw fault("Writer admission requires the shared native journal transaction.", "writer_transaction_required", 503);
    validateId(owner, "owner"); validateId(project, "project"); validateRevision(expectedRevision);
    assertPendingSave(owner, project);
    if (db.prepare("SELECT 1 FROM workspace_terminal_writers WHERE owner_id=? AND project_id=? AND state='active'").get(owner, project))
      throw fault("The original terminal writer has not been retired.", "terminal_writer_unknown", 409);
    if (!/^[a-f0-9]{64}$/.test(writerToken || "") || !/^[a-f0-9-]{36}$/.test(sessionId || "")) throw fault("Invalid writer admission.", "writer_identity_invalid", 400);
    const currentWriter = db.prepare("SELECT 1 FROM workspace_writers WHERE owner_id=? AND project_id=?").get(owner, project);
    if (currentWriter) throw fault("This project already has a protected writer.", "core_writer_active", 409);
    if (Number(read.get(owner, project)?.revision || 0) !== expectedRevision) throw fault("Project changed before writer admission.", "revision_conflict", 409);
    db.prepare("INSERT INTO workspace_writers VALUES(?,?,?,?)").run(owner, project, writerToken, sessionId);
  }
  function claimWriter(owner, project, options) {
    db.exec("BEGIN IMMEDIATE");
    try {
      claimWriterInTransaction(owner, project, options);
      db.exec("COMMIT");
    } catch (error) { rollback(); throw error; }
  }
  function releaseWriter(owner, project, writerToken) {
    const result = db.prepare("DELETE FROM workspace_writers WHERE owner_id=? AND project_id=? AND writer_token=? AND NOT EXISTS (SELECT 1 FROM workspace_terminal_writers WHERE owner_id=? AND project_id=? AND state='active')").run(owner, project, writerToken, owner, project);
    return Number(result.changes) === 1;
  }
  function claimTerminalWriter(owner, project, { writerToken, sessionId, expectedRevision }) {
    db.exec("BEGIN IMMEDIATE");
    try {
      assertWritable(owner, project);
      if (Number(read.get(owner, project)?.revision || 0) < 1) throw fault("A terminal needs an existing workspace.", "workspace_not_found", 404);
      claimWriterInTransaction(owner, project, { writerToken, sessionId, expectedRevision });
      if (mutation.get(owner, project, `terminal-${sessionId}`)) throw fault("Terminal identity was already used.", "terminal_identity_conflict", 409);
      db.prepare("INSERT INTO workspace_terminal_writers VALUES(?,?,?,?,?,?)").run(owner, project, sessionId, writerToken, expectedRevision, "active");
      db.exec("COMMIT");
    } catch (error) { rollback(); throw error; }
  }
  function terminalWriter(owner, project) {
    validateId(owner, "owner"); validateId(project, "project");
    const row = db.prepare("SELECT session_id,expected_revision FROM workspace_terminal_writers WHERE owner_id=? AND project_id=? AND state='active'").get(owner, project);
    return row ? { sessionId: row.session_id, expectedRevision: Number(row.expected_revision), state: "unknown" } : null;
  }
  function markNativeProject(owner, project, writerToken) {
    const lease = db.prepare("SELECT writer_token FROM workspace_writers WHERE owner_id=? AND project_id=?").get(owner, project);
    if (!lease || lease.writer_token !== writerToken) throw fault("Native project import requires its exact writer.", "writer_identity_invalid", 409);
    db.prepare("INSERT OR IGNORE INTO workspace_native_projects VALUES(?,?)").run(owner, project);
  }
  const read = db.prepare(
      "SELECT revision,payload,updated_at FROM workspaces WHERE owner_id=? AND project_id=?",
    ),
    readAllCurrent = db.prepare(
      "SELECT owner_id,project_id,revision,payload,updated_at FROM workspaces",
    ),
    mutation = db.prepare(
      "SELECT request_hash,revision FROM workspace_mutations WHERE owner_id=? AND project_id=? AND idempotency_key=?",
    ),
    insert = db.prepare(
      "INSERT INTO workspaces(owner_id,project_id,revision,payload,updated_at) VALUES(?,?,?,?,?)",
    ),
    update = db.prepare(
      "UPDATE workspaces SET revision=?,payload=?,updated_at=? WHERE owner_id=? AND project_id=? AND revision=?",
    ),
    record = db.prepare(
      "INSERT INTO workspace_mutations(owner_id,project_id,idempotency_key,request_hash,revision) VALUES(?,?,?,?,?)",
    ),
    insertRevision = db.prepare(
      "INSERT OR IGNORE INTO workspace_revisions(owner_id,project_id,revision,payload,digest,source,restored_from,created_at) VALUES(?,?,?,?,?,?,?,?)",
    ),
    readRevision = db.prepare(
      "SELECT revision,payload,digest,source,restored_from,created_at FROM workspace_revisions WHERE owner_id=? AND project_id=? AND revision=?",
    ),
    listRevisions = db.prepare(
      "SELECT revision,payload,digest,source,restored_from,created_at FROM workspace_revisions WHERE owner_id=? AND project_id=? ORDER BY revision DESC LIMIT ? OFFSET ?",
    ),
    countRevisions = db.prepare(
      "SELECT COUNT(*) count FROM workspace_revisions WHERE owner_id=? AND project_id=?",
    ),
    pruneRevisions = db.prepare(
      "DELETE FROM workspace_revisions WHERE owner_id=? AND project_id=? AND revision NOT IN (SELECT revision FROM workspace_revisions WHERE owner_id=? AND project_id=? ORDER BY revision DESC LIMIT ?)",
    ),
    getApproval = db.prepare(
      "SELECT action,project_id FROM workspace_approvals WHERE owner_id=? AND approval_id=?",
    ),
    insertApproval = db.prepare(
      "INSERT INTO workspace_approvals(owner_id,approval_id,action,project_id,created_at) VALUES(?,?,?,?,?)",
    );

  for (const row of readAllCurrent.all())
    insertRevision.run(
      row.owner_id,
      row.project_id,
      row.revision,
      row.payload,
      sha(row.payload),
      "legacy-backfill",
      null,
      row.updated_at,
    );

  function get(ownerId, projectId) {
    validateId(ownerId, "owner");
    validateId(projectId, "project");
    const row = read.get(ownerId, projectId);
    return row
      ? {
          revision: Number(row.revision),
          updatedAt: row.updated_at,
          ...JSON.parse(row.payload),
        }
      : null;
  }

  function put(ownerId, projectId, { expectedRevision, idempotencyKey, payload, writerToken }) {
    validateId(ownerId, "owner");
    validateId(projectId, "project");
    validateRevision(expectedRevision);
    validateIdempotencyKey(idempotencyKey);
    validatePayload(payload);
    const serialized = JSON.stringify(payload),
      requestHash = sha(`${expectedRevision}:${serialized}`);
    db.exec("BEGIN IMMEDIATE");
    try {
      assertWritable(ownerId, projectId, writerToken, idempotencyKey, requestHash);
      const priorIntent = db.prepare("SELECT expected_revision,request_hash,payload,state FROM workspace_save_intents WHERE owner_id=? AND project_id=? AND idempotency_key=?").get(ownerId, projectId, idempotencyKey);
      if (priorIntent && (!['pending', 'applied', 'rejected', 'rejected-acknowledged'].includes(priorIntent.state) || sha(`${priorIntent.expected_revision}:${priorIntent.payload}`) !== priorIntent.request_hash)) throw fault("Original workspace save record is invalid; it was preserved.", "workspace_save_unknown", 409);
      if (priorIntent && priorIntent.request_hash !== requestHash) throw fault("The operation key belongs to a different save.", priorIntent.state === "pending" ? "workspace_save_pending" : "idempotency_conflict", 409);
      if (priorIntent?.state === "rejected" || priorIntent?.state === "rejected-acknowledged") throw fault("This original save was already rejected.", "workspace_save_rejected", 409);
      const terminal = writerToken && db.prepare("SELECT session_id,expected_revision FROM workspace_terminal_writers WHERE owner_id=? AND project_id=? AND writer_token=? AND state='active'").get(ownerId, projectId, writerToken);
      if (terminal && (idempotencyKey !== `terminal-${terminal.session_id}` || expectedRevision !== Number(terminal.expected_revision))) throw fault("Terminal completion does not match the original writer.", "terminal_writer_identity_mismatch", 409);
      const replay = replayedMutation(
        ownerId,
        projectId,
        idempotencyKey,
        requestHash,
      );
      if (replay) {
        db.exec("COMMIT");
        return replay;
      }
      assertPendingSave(ownerId, projectId, idempotencyKey, requestHash);
      const current = read.get(ownerId, projectId),
        revision = Number(current?.revision || 0);
      if (revision !== expectedRevision) {
        if (priorIntent?.state === "pending") {
          db.prepare("INSERT INTO workspace_save_rejections VALUES(?,?,?,?,?,?,?)").run(ownerId, projectId, idempotencyKey, requestHash, expectedRevision, revision, "revision_conflict");
          db.prepare("UPDATE workspace_save_intents SET state='rejected' WHERE owner_id=? AND project_id=? AND idempotency_key=? AND state='pending'").run(ownerId, projectId, idempotencyKey);
          db.exec("COMMIT");
        }
        throw fault(
          "Workspace revision changed. Reload before saving.",
          "revision_conflict",
          409,
          { currentRevision: revision },
        );
      }
      const saved = writeRevision({
        ownerId,
        projectId,
        current,
        payload: serialized,
        source: "mutation",
        restoredFrom: null,
      });
      record.run(ownerId, projectId, idempotencyKey, requestHash, saved.revision);
      // A saved snapshot is not proof that the original terminal process ended.
      if (terminal) db.prepare("INSERT INTO workspace_terminal_commits VALUES(?,?,?,?,?,?)").run(ownerId, projectId, terminal.session_id, writerToken, saved.revision, requestHash);
      prune(ownerId, projectId);
      db.exec("COMMIT");
      return { ...saved, replayed: false };
    } catch (error) {
      rollback();
      throw error;
    }
  }

  function saveFile(ownerId, projectId, { expectedRevision, idempotencyKey, path, contents, writerToken }) {
    validateId(ownerId, "owner"); validateId(projectId, "project");
    validateRevision(expectedRevision); validateIdempotencyKey(idempotencyKey);
    if (!safePath(path) || typeof contents !== "string")
      throw fault("A normalized relative text file is required.", "invalid_workspace_file", 400);
    // Hash only the original intent in a separate domain. Merging into a later
    // snapshot must not change the identity of a retry after a lost response.
    const requestHash = sha(JSON.stringify({ domain: "YNX_WORKSPACE_FILE_SAVE_V1", expectedRevision, path, contents }));
    db.exec("BEGIN IMMEDIATE");
    try {
      assertWritable(ownerId, projectId, writerToken);
      const replay = replayedMutation(ownerId, projectId, idempotencyKey, requestHash);
      if (replay) { db.exec("COMMIT"); return replay; }
      assertPendingSave(ownerId, projectId);
      const current = read.get(ownerId, projectId);
      if (!current) throw fault("Workspace was not found.", "workspace_not_found", 404);
      const revision = Number(current.revision);
      if (revision !== expectedRevision)
        throw fault("Workspace revision changed. Reload before saving.", "revision_conflict", 409, { currentRevision: revision });
      const payload = JSON.parse(current.payload), parts = path.split("/"), parents = [];
      for (let index = 1; index < parts.length; index++) parents.push(parts.slice(0, index).join("/"));
      if (parents.some(parent => Object.hasOwn(payload.files, parent)) || payload.folders.includes(path) ||
          [...Object.keys(payload.files), ...payload.folders].some(existing => existing.startsWith(path + "/")))
        throw fault("A file and directory cannot occupy the same workspace path.", "workspace_path_conflict", 409);
      const next = { ...payload, files: { ...payload.files, [path]: contents }, folders: [...new Set([...payload.folders, ...parents])] };
      validatePayload(next);
      const saved = writeRevision({ ownerId, projectId, current, payload: JSON.stringify(next), source: "file-save", restoredFrom: null });
      record.run(ownerId, projectId, idempotencyKey, requestHash, saved.revision);
      prune(ownerId, projectId); db.exec("COMMIT");
      return { ...saved, replayed: false };
    } catch (error) { rollback(); throw error; }
  }

  function restore(
    ownerId,
    projectId,
    { expectedRevision, sourceRevision, idempotencyKey, approvalId },
  ) {
    validateId(ownerId, "owner");
    validateId(projectId, "project");
    validateRevision(expectedRevision);
    if (!Number.isInteger(sourceRevision) || sourceRevision < 1)
      throw fault(
        "A positive source revision is required.",
        "invalid_source_revision",
        400,
      );
    validateIdempotencyKey(idempotencyKey);
    validateApprovalId(approvalId);
    const requestHash = sha(`${expectedRevision}:restore:${sourceRevision}`);
    db.exec("BEGIN IMMEDIATE");
    try {
      assertWritable(ownerId, projectId);
      const replay = replayedMutation(
        ownerId,
        projectId,
        idempotencyKey,
        requestHash,
      );
      if (replay) {
        db.exec("COMMIT");
        return { ...replay, restoredFrom: sourceRevision };
      }
      assertPendingSave(ownerId, projectId);
      const current = read.get(ownerId, projectId),
        revision = Number(current?.revision || 0),
        source = readRevision.get(ownerId, projectId, sourceRevision);
      if (revision !== expectedRevision)
        throw fault(
          "Workspace revision changed after restore review.",
          "revision_conflict",
          409,
          { currentRevision: revision },
        );
      if (!source)
        throw fault(
          "The selected workspace revision is not retained.",
          "workspace_revision_not_found",
          404,
        );
      if (getApproval.get(ownerId, approvalId))
        throw fault(
          "This one-time restore approval was already consumed.",
          "approval_replayed",
          409,
        );
      insertApproval.run(
        ownerId,
        approvalId,
        "workspace-restore",
        projectId,
        new Date().toISOString(),
      );
      const saved = writeRevision({
        ownerId,
        projectId,
        current,
        payload: source.payload,
        source: "restore",
        restoredFrom: sourceRevision,
      });
      record.run(ownerId, projectId, idempotencyKey, requestHash, saved.revision);
      prune(ownerId, projectId);
      db.exec("COMMIT");
      return {
        ...saved,
        restoredFrom: sourceRevision,
        approval: "restore-workspace-once",
        replayed: false,
      };
    } catch (error) {
      rollback();
      throw error;
    }
  }

  function history(ownerId, projectId, cursor = 0, limit = 20) {
    validateId(ownerId, "owner");
    validateId(projectId, "project");
    cursor = Math.max(0, Number(cursor) || 0);
    limit = Math.max(1, Math.min(Number(limit) || 20, 50));
    const total = Number(countRevisions.get(ownerId, projectId).count),
      revisions = listRevisions
        .all(ownerId, projectId, limit, cursor)
        .map(revisionMetadata);
    return {
      revisions,
      cursor,
      nextCursor: cursor + revisions.length < total ? cursor + revisions.length : null,
      retention: {
        mode: "latest-revisions",
        maximumRevisions: REVISION_RETENTION,
        retainedRevisions: total,
      },
    };
  }

  function snapshot(ownerId, projectId, revision) {
    validateId(ownerId, "owner");
    validateId(projectId, "project");
    if (!Number.isInteger(revision) || revision < 1)
      throw fault(
        "A positive workspace revision is required.",
        "invalid_revision",
        400,
      );
    const row = readRevision.get(ownerId, projectId, revision);
    if (!row)
      throw fault(
        "The selected workspace revision is not retained.",
        "workspace_revision_not_found",
        404,
      );
    return revisionValue(row);
  }

  function mutationReceipt(ownerId, projectId, idempotencyKey) {
    validateId(ownerId, "owner");
    validateId(projectId, "project");
    validateIdempotencyKey(idempotencyKey);
    const row = mutation.get(ownerId, projectId, idempotencyKey);
    return row ? { revision: Number(row.revision), requestHash: row.request_hash } : null;
  }

  function pendingSaveIntent(ownerId, projectId) {
    validateId(ownerId, "owner"); validateId(projectId, "project");
    const row = db.prepare("SELECT idempotency_key,expected_revision,request_hash,payload,state FROM workspace_save_intents WHERE owner_id=? AND project_id=? AND state IN ('pending','rejected')").get(ownerId, projectId);
    if (!row) return null;
    let workspace;
    try {
      validateIdempotencyKey(row.idempotency_key); validateRevision(Number(row.expected_revision));
      workspace = JSON.parse(row.payload); validatePayload(workspace);
      if (sha(`${row.expected_revision}:${row.payload}`) !== row.request_hash) throw Error("intent hash mismatch");
    } catch { throw fault("Original workspace save record is invalid; it was preserved.", "workspace_save_unknown", 409); }
    return { idempotencyKey: row.idempotency_key, expectedRevision: Number(row.expected_revision), requestHash: row.request_hash, workspace, state: row.state, attempted: true };
  }

  function saveIntentOutcome(ownerId, projectId, idempotencyKey) {
    validateId(ownerId, "owner"); validateId(projectId, "project"); validateIdempotencyKey(idempotencyKey);
    const original = db.prepare("SELECT expected_revision,request_hash,payload,state FROM workspace_save_intents WHERE owner_id=? AND project_id=? AND idempotency_key=?").get(ownerId, projectId, idempotencyKey);
    if (!original) return null;
    if (sha(`${original.expected_revision}:${original.payload}`) !== original.request_hash) throw fault("Original workspace save record is invalid; it was preserved.", "workspace_save_unknown", 409);
    if (original.state === "pending") return { state: "unknown", idempotencyKey, expectedRevision: Number(original.expected_revision), requestHash: original.request_hash };
    if (original.state === "applied") return { state: "applied", idempotencyKey, expectedRevision: Number(original.expected_revision), requestHash: original.request_hash };
    const rejected = db.prepare("SELECT request_hash,expected_revision,observed_revision,code FROM workspace_save_rejections WHERE owner_id=? AND project_id=? AND idempotency_key=?").get(ownerId, projectId, idempotencyKey);
    if (!['rejected', 'rejected-acknowledged'].includes(original.state) || !rejected || rejected.request_hash !== original.request_hash || Number(rejected.expected_revision) !== Number(original.expected_revision) || rejected.code !== "revision_conflict" || !Number.isSafeInteger(Number(rejected.observed_revision)) || Number(rejected.observed_revision) <= Number(original.expected_revision)) throw fault("Original save rejection evidence is invalid; it was preserved.", "workspace_save_unknown", 409);
    return { state: "rejected", idempotencyKey, expectedRevision: Number(original.expected_revision), requestHash: original.request_hash, code: rejected.code, observedRevision: Number(rejected.observed_revision) };
  }

  function assertPendingSave(ownerId, projectId, originalKey, originalHash) {
    const pending = pendingSaveIntent(ownerId, projectId);
    if (!pending) return;
    if (originalKey === pending.idempotencyKey && originalHash === pending.requestHash) return;
    throw fault("An original workspace save is still unresolved.", "workspace_save_pending", 409);
  }

  function acknowledgeSaveRejection(ownerId, projectId, idempotencyKey, expectedHash) {
    validateId(ownerId, "owner"); validateId(projectId, "project"); validateIdempotencyKey(idempotencyKey);
    if (!/^[a-f0-9]{64}$/.test(expectedHash || "")) throw fault("Original save hash is required.", "workspace_save_schema", 400);
    db.exec("BEGIN IMMEDIATE");
    try {
      const outcome = saveIntentOutcome(ownerId, projectId, idempotencyKey);
      if (!outcome || outcome.state !== "rejected" || outcome.requestHash !== expectedHash) throw fault("Original save rejection is not confirmed.", "workspace_save_unknown", 409);
      db.prepare("UPDATE workspace_save_intents SET state='rejected-acknowledged' WHERE owner_id=? AND project_id=? AND idempotency_key=? AND state='rejected'").run(ownerId, projectId, idempotencyKey);
      db.exec("COMMIT"); return outcome;
    } catch (error) { rollback(); throw error; }
  }

  function prepareSaveIntent(ownerId, projectId, { expectedRevision, idempotencyKey, workspace }) {
    validateId(ownerId, "owner"); validateId(projectId, "project"); validateRevision(expectedRevision); validateIdempotencyKey(idempotencyKey); validatePayload(workspace);
    const payload = JSON.stringify(workspace), requestHash = sha(`${expectedRevision}:${payload}`);
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = db.prepare("SELECT expected_revision,request_hash,payload,state FROM workspace_save_intents WHERE owner_id=? AND project_id=? AND idempotency_key=?").get(ownerId, projectId, idempotencyKey);
      if (existing) {
        if (Number(existing.expected_revision) !== expectedRevision || existing.request_hash !== requestHash || existing.payload !== payload) throw fault("The operation key belongs to a different save.", "idempotency_conflict", 409);
        db.exec("COMMIT"); return { idempotencyKey, expectedRevision, requestHash, state: existing.state };
      }
      assertWritable(ownerId, projectId);
      if (pendingSaveIntent(ownerId, projectId)) throw fault("An original workspace save is still unresolved.", "workspace_save_pending", 409);
      if (Number(read.get(ownerId, projectId)?.revision || 0) !== expectedRevision) throw fault("Workspace revision changed before save preparation.", "revision_conflict", 409);
      db.prepare("INSERT INTO workspace_save_intents VALUES(?,?,?,?,?,?,?)").run(ownerId, projectId, idempotencyKey, expectedRevision, requestHash, payload, "pending");
      db.exec("COMMIT"); return { idempotencyKey, expectedRevision, requestHash, state: "pending" };
    } catch (error) { rollback(); throw error; }
  }

  function confirmSaveIntent(ownerId, projectId, idempotencyKey, expectedHash) {
    validateId(ownerId, "owner"); validateId(projectId, "project"); validateIdempotencyKey(idempotencyKey);
    if (!/^[a-f0-9]{64}$/.test(expectedHash || "")) throw fault("Original save hash is required.", "workspace_save_schema", 400);
    db.exec("BEGIN IMMEDIATE");
    try {
      const original = db.prepare("SELECT expected_revision,request_hash,payload,state FROM workspace_save_intents WHERE owner_id=? AND project_id=? AND idempotency_key=?").get(ownerId, projectId, idempotencyKey);
      if (!original) throw fault("Original save intent was not found.", "workspace_save_intent_not_found", 404);
      const receipt = mutation.get(ownerId, projectId, idempotencyKey), revision = Number(original.expected_revision) + 1;
      const stored = readRevision.get(ownerId, projectId, revision);
      if (original.request_hash !== expectedHash || !receipt || receipt.request_hash !== original.request_hash || Number(receipt.revision) !== revision || !stored || stored.payload !== original.payload || sha(`${original.expected_revision}:${original.payload}`) !== original.request_hash || sha(stored.payload) !== stored.digest) throw fault("Original save outcome remains unconfirmed.", "workspace_save_unknown", 409);
      db.prepare("UPDATE workspace_save_intents SET state='applied' WHERE owner_id=? AND project_id=? AND idempotency_key=?").run(ownerId, projectId, idempotencyKey);
      db.exec("COMMIT"); return { idempotencyKey, revision, requestHash: original.request_hash, state: "applied" };
    } catch (error) { rollback(); throw error; }
  }

  function replayedMutation(ownerId, projectId, idempotencyKey, requestHash) {
    const previous = mutation.get(ownerId, projectId, idempotencyKey);
    if (!previous) return null;
    if (previous.request_hash !== requestHash)
      throw fault(
        "Idempotency key was already used for a different mutation.",
        "idempotency_conflict",
        409,
      );
    const row = readRevision.get(ownerId, projectId, previous.revision),
      fallback = read.get(ownerId, projectId);
    if (!row && !fallback)
      throw fault("Workspace was not found.", "workspace_not_found", 404);
    if (!row && Number(fallback.revision) !== Number(previous.revision))
      throw fault(
        "The idempotent mutation result is outside retained workspace history.",
        "idempotency_replay_expired",
        409,
      );
    return {
      ...(row
        ? revisionValue(row)
        : {
            revision: Number(fallback.revision),
            updatedAt: fallback.updated_at,
            ...JSON.parse(fallback.payload),
          }),
      replayed: true,
    };
  }

  function writeRevision({
    ownerId,
    projectId,
    current,
    payload,
    source,
    restoredFrom,
  }) {
    const revision = Number(current?.revision || 0) + 1,
      now = new Date().toISOString();
    if (!Number.isSafeInteger(revision)) throw fault("Workspace revision cannot advance safely.", "revision_exhausted", 409);
    if (current) {
      const result = update.run(
        revision,
        payload,
        now,
        ownerId,
        projectId,
        current.revision,
      );
      if (result.changes !== 1)
        throw fault(
          "Workspace revision changed. Reload before saving.",
          "revision_conflict",
          409,
        );
    } else insert.run(ownerId, projectId, revision, payload, now);
    insertRevision.run(
      ownerId,
      projectId,
      revision,
      payload,
      sha(payload),
      source,
      restoredFrom,
      now,
    );
    return {
      revision,
      updatedAt: now,
      ...JSON.parse(payload),
    };
  }

  function prune(ownerId, projectId) {
    pruneRevisions.run(
      ownerId,
      projectId,
      ownerId,
      projectId,
      REVISION_RETENTION,
    );
  }

  function rollback() {
    try {
      db.exec("ROLLBACK");
    } catch {}
  }

  return {
    get,
    listProjects: owner => {
      validateId(owner, "owner");
      return db.prepare("SELECT project_id,revision,payload FROM workspaces WHERE owner_id=? ORDER BY updated_at DESC").all(owner).map(row => ({ projectId: row.project_id, revision: row.revision, name: JSON.parse(row.payload).name }));
    },
    put,
    saveFile,
    assertWritable,
    claimWriter,
    claimWriterInTransaction,
    claimTerminalWriter,
    terminalWriter,
    nativeJournalDatabase: () => db,
    releaseWriter,
    markNativeProject,
    storageMode: (owner, project) => db.prepare("SELECT 1 FROM workspace_native_projects WHERE owner_id=? AND project_id=?").get(owner, project) ? "native-volume" : "text-snapshot",
    restore,
    history,
    snapshot,
    mutationReceipt,
    pendingSaveIntent,
    saveIntentOutcome,
    acknowledgeSaveRejection,
    prepareSaveIntent,
    confirmSaveIntent,
    close: () => db.close(),
  };
}

function revisionMetadata(row) {
  const payload = JSON.parse(row.payload);
  return {
    revision: Number(row.revision),
    createdAt: row.created_at,
    source: row.source,
    restoredFrom: row.restored_from == null ? null : Number(row.restored_from),
    digest: row.digest,
    name: payload.name,
    files: Object.keys(payload.files).length,
    bytes: Buffer.byteLength(JSON.stringify(payload.files)),
  };
}

function revisionValue(row) {
  return {
    revision: Number(row.revision),
    updatedAt: row.created_at,
    source: row.source,
    restoredFrom: row.restored_from == null ? null : Number(row.restored_from),
    digest: row.digest,
    ...JSON.parse(row.payload),
  };
}

function validateId(value, label) {
  if (typeof value !== "string" || !/^[-A-Za-z0-9_]{1,160}$/.test(value))
    throw fault(`Invalid ${label} identifier.`, `invalid_${label}`, 400);
}

function validateRevision(value) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw fault(
      "A non-negative expected revision is required.",
      "invalid_revision",
      400,
    );
}

function validateIdempotencyKey(value) {
  if (typeof value !== "string" || !/^[-A-Za-z0-9_]{8,160}$/.test(value))
    throw fault(
      "A valid idempotency key is required.",
      "invalid_idempotency_key",
      400,
    );
}

function validateApprovalId(value) {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw fault(
      "A unique restore approval identifier is required.",
      "approval_id_required",
      403,
    );
}

function validatePayload(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof value.name !== "string" ||
    value.name.length > 160 ||
    !value.files ||
    typeof value.files !== "object" ||
    Array.isArray(value.files) ||
    !Array.isArray(value.folders) ||
    !Array.isArray(value.open) ||
    typeof value.active !== "string"
  )
    throw fault("Invalid workspace snapshot.", "invalid_workspace_snapshot", 400);
  const paths = [
    ...Object.keys(value.files),
    ...value.folders,
    ...value.open,
    value.active,
  ].filter(Boolean);
  if (
    Object.keys(value.files).length > 256 ||
    Buffer.byteLength(JSON.stringify(value.files)) > 2 * 1024 * 1024 ||
    paths.some((path) => !safePath(path))
  )
    throw fault(
      "Workspace snapshot exceeds its path, file or size boundary.",
      "invalid_workspace_snapshot",
      400,
    );
  if (Object.values(value.files).some((content) => typeof content !== "string"))
    throw fault(
      "Workspace files must contain text.",
      "invalid_workspace_snapshot",
      400,
    );
}

function sha(value) {
  return createHash("sha256").update(value).digest("hex");
}

function fault(message, code, status, extra = {}) {
  return Object.assign(new Error(message), { code, status, ...extra });
}
