import { DatabaseSync } from 'node:sqlite';

// Records are inserted before dispatch and removed only for the exact session
// after its owner has verified cleanup. A record from an earlier process is
// deliberately unknown; a missing record says nothing about legacy sessions.
export function createDebugRecoveryJournal(filename) {
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS debug_recovery(owner_id TEXT NOT NULL, project_id TEXT NOT NULL, session_id TEXT NOT NULL, PRIMARY KEY(owner_id,project_id), UNIQUE(session_id))");
  const read = db.prepare('SELECT session_id FROM debug_recovery WHERE owner_id=? AND project_id=?');
  const insert = db.prepare('INSERT INTO debug_recovery(owner_id,project_id,session_id) VALUES(?,?,?)');
  const remove = db.prepare('DELETE FROM debug_recovery WHERE owner_id=? AND project_id=? AND session_id=?');
  const count = db.prepare('SELECT COUNT(*) AS count FROM debug_recovery');
  return {
    count() { return Number(count.get().count); },
    pending(owner, project) { return read.get(owner, project)?.session_id; },
    begin(owner, project, session) { insert.run(owner, project, session); },
    complete(owner, project, session) {
      if (Number(remove.run(owner, project, session).changes) !== 1) throw Error('Original debug recovery identity changed.');
    },
    close() { db.close(); },
  };
}
