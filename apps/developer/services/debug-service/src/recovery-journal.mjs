import { DatabaseSync } from 'node:sqlite';

// Records are inserted before dispatch and removed only for the exact session
// after its owner has verified cleanup. A record from an earlier process is
// deliberately unknown; a missing record says nothing about legacy sessions.
export function createDebugRecoveryJournal(filename) {
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS debug_recovery(owner_id TEXT NOT NULL, project_id TEXT NOT NULL, session_id TEXT NOT NULL, PRIMARY KEY(owner_id,project_id), UNIQUE(session_id)); CREATE TABLE IF NOT EXISTS debug_cleanup_receipts(owner_id TEXT NOT NULL, project_id TEXT NOT NULL, session_id TEXT PRIMARY KEY)");
  const read = db.prepare('SELECT session_id FROM debug_recovery WHERE owner_id=? AND project_id=?');
  const insert = db.prepare('INSERT INTO debug_recovery(owner_id,project_id,session_id) VALUES(?,?,?)');
  const remove = db.prepare('DELETE FROM debug_recovery WHERE owner_id=? AND project_id=? AND session_id=?');
  const receipt = db.prepare('SELECT 1 FROM debug_cleanup_receipts WHERE owner_id=? AND project_id=? AND session_id=?');
  const receiptById = db.prepare('SELECT 1 FROM debug_cleanup_receipts WHERE session_id=?');
  const insertReceipt = db.prepare('INSERT INTO debug_cleanup_receipts(owner_id,project_id,session_id) VALUES(?,?,?)');
  const count = db.prepare('SELECT COUNT(*) AS count FROM debug_recovery');
  return {
    count() { return Number(count.get().count); },
    pending(owner, project) { return read.get(owner, project)?.session_id; },
    hasReceipt(owner, project, session) { return Boolean(receipt.get(owner, project, session)); },
    begin(owner, project, session) { if (receiptById.get(session)) throw Error('Debug session identity was already completed.'); insert.run(owner, project, session); },
    complete(owner, project, session) {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (Number(remove.run(owner, project, session).changes) !== 1) throw Error('Original debug recovery identity changed.');
        insertReceipt.run(owner, project, session);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close() { db.close(); },
  };
}
