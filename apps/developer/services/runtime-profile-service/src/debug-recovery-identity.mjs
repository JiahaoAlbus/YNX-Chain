import { createHash } from 'node:crypto';
import { validateTerminalIdentity } from './lxd-terminal-session.mjs';

// A debug directory is selected only from the exact context recorded before
// dispatch. Legacy terminal contexts continue to use the project directory.
export function debugRecoveryOperation(record, lease, runtimeId, owner) {
  if (!record.terminal_context) return undefined;
  let context;
  try { context = JSON.parse(record.terminal_context); } catch { throw Error('Recovery context is invalid; original data is retained.'); }
  if (!context || typeof context !== 'object' || Array.isArray(context)) throw Error('Recovery context is invalid; original data is retained.');
  if (context.kind === undefined) {
    let identity;
    try { identity = validateTerminalIdentity(context.terminalIdentity); } catch { throw Error('Recovery context is invalid; original data is retained.'); }
    if (typeof owner !== 'string' || identity.ownerHash !== createHash('sha256').update(owner).digest('hex') || identity.runtimeId !== runtimeId ||
        identity.projectId !== record.project_id || context.projectId !== record.project_id || context.containerName !== lease.container_name || context.sessionId !== identity.sessionId)
      throw Error('Recovery context is invalid; original data is retained.');
    return undefined;
  }
  if (context.kind !== 'debug' || context.version !== 1 || !/^[a-f0-9]{24}$/.test(context.operationId || '') || !/^[0-9a-f-]{36}$/.test(context.sessionId || '') ||
      context.runtimeId !== runtimeId || context.projectId !== record.project_id || context.containerName !== lease.container_name ||
      !['python', 'rust', 'go', 'node'].includes(context.language) || typeof context.activePath !== 'string' ||
      context.activePath.split('/').some(part => !part || part === '.' || part === '..') || /[\\\x00-\x1f]/.test(context.activePath))
    throw Error('Debug recovery identity changed; original data is retained.');
  return context.operationId;
}
