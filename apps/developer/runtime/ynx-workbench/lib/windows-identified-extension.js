'use strict';
const { readProjectContext } = require('./bounded-project-context');
const { projectRelative, canonicalBytes, base64, validDigest, validLease } = require('./windows-identified-editor');

// workspace.fs.writeFile carries no prior-read revision. Bind this individual
// write to the file observed when the write begins; it does not establish what
// an extension may have read earlier.
function install(prototype, context, rpc, helpers) {
  const original = prototype.$writeFile;
  if (typeof original !== 'function') throw Error('The original extension file service is unavailable.');
  const wrapped = async function (rawUri, content) {
    const uri = helpers.toUri(rawUri);
    if (uri.scheme !== 'file') return original.call(this, rawUri, content);
    // Snapshot the IPC payload before any asynchronous context lookup.
    const replacement = content?.buffer instanceof Uint8Array && content.buffer.byteLength <= 16 * 1024 * 1024 ? new Uint8Array(content.buffer) : undefined;
    const observed = await readProjectContext(context, 1000);
    const binding = observed && { mode: observed.mode, platform: observed.platform, workspace: observed.workspace, workspaceUri: observed.workspaceUri, projectId: observed.projectId };
    const relative = projectRelative(uri, binding);
    if (relative === null) return original.call(this, rawUri, replacement ? helpers.wrap(replacement) : content);
    if (!replacement) throw Error('Invalid original project file content.');
    const hash = async bytes => Array.from(new Uint8Array(await helpers.crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
    let lease, dispatched = false;
    try {
      let row;
      try { row = await rpc.read(relative); }
      catch (error) { if (helpers.isNotFound?.(error)) throw helpers.fileError('missing', error); if (helpers.isDenied?.(error)) throw helpers.fileError('denied', error); throw error; }
      lease = row?.lease;
      if (!row || !validLease(lease) || !validDigest(row.sha256)) throw Error('The original project file identity is invalid.');
      const originalBytes = canonicalBytes(row.content);
      if (await hash(originalBytes) !== row.sha256) throw Error('The original project file content did not match its receipt.');
      const expected = await hash(replacement);
      const current = await readProjectContext(context, 1000);
      if (!current || Object.keys(binding).some(key => current[key] !== binding[key]) || projectRelative(uri, current) !== relative) throw Error('The original local project changed before the extension write.');
      dispatched = true;
      let result;
      try { result = await rpc.save(relative, row.sha256, lease, base64(replacement)); }
      catch (error) { if (helpers.isConflict?.(error)) throw Error('The project file changed before the extension write. No write was made.', { cause: error }); if (helpers.isDenied?.(error)) throw helpers.fileError('denied', error); throw error; }
      if (!result || !validLease(result.lease) || result.lease === lease || result.sha256 !== expected) throw Error('The original extension write is unresolved.');
      // The write is already confirmed. A release failure must not turn it
      // into a failed write that an extension might automatically repeat.
      try { void Promise.resolve(rpc.release(result.lease)).catch(() => {}); } catch {}
      return undefined;
    } finally {
      if (!dispatched && validLease(lease)) try { await rpc.release(lease); } catch {}
    }
  };
  prototype.$writeFile = wrapped;
  return () => { if (prototype.$writeFile === wrapped) prototype.$writeFile = original; };
}
module.exports = { install };
