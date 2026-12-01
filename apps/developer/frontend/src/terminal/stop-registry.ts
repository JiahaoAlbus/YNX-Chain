type Session = { sessionId: string; runtimeId?: string | null };
const preparations = new Map<string, () => Promise<void>>();
const key = (projectId: string, session: Session) => JSON.stringify([projectId, session.runtimeId || null, session.sessionId]);

// Registry entries exist only while the owning connection is mounted.
export function registerOriginalTerminalStop(projectId: string, session: Session, prepare: () => Promise<void>): () => void {
  const id = key(projectId, session);
  if (preparations.has(id)) throw Error('The original terminal connection is already registered.');
  preparations.set(id, prepare);
  return () => { if (preparations.get(id) === prepare) preparations.delete(id); };
}

export async function prepareRuntimeTerminalStop(projectId: string, session: Session, check: () => void): Promise<void> {
  try { check(); return; } catch (original) {
    const prepare = preparations.get(key(projectId, session));
    if (!prepare) throw original;
    await prepare();
    check();
  }
}
