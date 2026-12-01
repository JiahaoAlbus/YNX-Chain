// A reservation is persisted before local PTY launch. It is an UNKNOWN
// operation until the original owner verifies shutdown and synchronization.
export function createLocalReservations(db) {
  db.exec('CREATE TABLE IF NOT EXISTS terminal_local_reservations(owner_id TEXT NOT NULL, project_id TEXT NOT NULL, session_id TEXT NOT NULL UNIQUE, workspace_directory TEXT NOT NULL, PRIMARY KEY(owner_id, project_id))');
  const insert = db.prepare('INSERT INTO terminal_local_reservations(owner_id,project_id,session_id,workspace_directory) VALUES(?,?,?,?)');
  const lookup = db.prepare('SELECT session_id,workspace_directory FROM terminal_local_reservations WHERE owner_id=? AND project_id=?');
  const list = db.prepare('SELECT project_id,session_id FROM terminal_local_reservations WHERE owner_id=?');
  const bySession = db.prepare('SELECT session_id FROM terminal_local_reservations WHERE owner_id=? AND session_id=?');
  const remove = db.prepare('DELETE FROM terminal_local_reservations WHERE owner_id=? AND project_id=? AND session_id=?');
  return {
    reserve(owner, project, session, directory) {
      if (typeof owner !== 'string' || !owner || !/^[A-Za-z0-9_-]{1,160}$/.test(project || '') || !/^[0-9a-f-]{36}$/.test(session || '') || !/^terminal-[A-Za-z0-9]+$/.test(directory || '')) throw Error('Invalid local terminal reservation.');
      try { insert.run(owner, project, session, directory); }
      catch (cause) {
        if (lookup.get(owner, project)) throw Object.assign(new Error('A prior local terminal for this project requires recovery.'), { code: 'terminal_recovery_required', status: 409, cause });
        throw cause;
      }
    },
    assertAvailable(owner, project) {
      if (lookup.get(owner, project)) throw Object.assign(new Error('A prior local terminal for this project requires recovery.'), { code: 'terminal_recovery_required', status: 409 });
    },
    list(owner) {
      return list.all(owner).map(row => {
        if (!/^[A-Za-z0-9_-]{1,160}$/.test(row.project_id || '') || !/^[0-9a-f-]{36}$/.test(row.session_id || '')) throw Error('Local terminal reservation is invalid.');
        return { projectId: row.project_id, sessionId: row.session_id, status: 'recovery', originalUnavailable: true, startedAt: null, lastActivityAt: null, replayBytes: 0, environmentRevision: null };
      });
    },
    hasSession(owner, session) { return Boolean(bySession.get(owner, session)); },
    complete(owner, project, session, recordReceipt) {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (Number(remove.run(owner, project, session).changes) !== 1) throw Error('Original local terminal reservation is missing.');
        recordReceipt(); db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
}
