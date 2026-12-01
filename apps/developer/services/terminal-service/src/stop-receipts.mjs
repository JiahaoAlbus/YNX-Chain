// This table shares the workspace store's synchronous, durable SQLite handle.
// Only the service that observed original process exit and cleanup may write it.
export function createTerminalStopReceipts(db) {
  db.exec('CREATE TABLE IF NOT EXISTS terminal_stop_receipts(owner_id TEXT NOT NULL, project_id TEXT NOT NULL, session_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, input_seal TEXT)');
  const byId = db.prepare('SELECT owner_id,project_id,revision,input_seal FROM terminal_stop_receipts WHERE session_id=?');
  const insert = db.prepare('INSERT INTO terminal_stop_receipts(owner_id,project_id,session_id,revision,input_seal) VALUES(?,?,?,?,?)');
  function normalize(owner, project, session, revision, seal) {
    if (typeof owner !== 'string' || !owner || typeof project !== 'string' || !project || !/^[0-9a-f-]{36}$/.test(session || '') || !Number.isSafeInteger(revision) || revision < 1 || (seal != null && !/^[0-9a-f-]{36}$/.test(seal))) throw Error('Invalid terminal stop receipt identity.');
    return { owner, project, session, revision, seal: seal ?? null };
  }
  return {
    record(owner, project, session, revision, seal) {
      const value = normalize(owner, project, session, revision, seal), prior = byId.get(session);
      if (prior) {
        if (prior.owner_id !== value.owner || prior.project_id !== value.project || Number(prior.revision) !== value.revision || prior.input_seal !== value.seal) throw Error('Original terminal stop receipt conflicts and remains retained.');
        return;
      }
      insert.run(value.owner, value.project, value.session, value.revision, value.seal);
    },
    find(owner, session) {
      const row = byId.get(session);
      if (!row || row.owner_id !== owner) return undefined;
      return normalize(row.owner_id, row.project_id, session, Number(row.revision), row.input_seal);
    },
  };
}
