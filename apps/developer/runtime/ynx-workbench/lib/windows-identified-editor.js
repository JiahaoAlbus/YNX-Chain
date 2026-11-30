'use strict';
const { readProjectContext } = require('./bounded-project-context');

// Derive only a relative project path. The native owner validates it again.
function projectRelative(uri, context) {
  if (!context || !['hosted', 'core', 'local'].includes(context.mode) || context.mode === 'local' && typeof context.platform !== 'string') throw Error('The original project context is unavailable.');
  if (context.mode !== 'local' || context.platform !== 'win32' || uri.scheme !== 'file') return null;
  if (!context.workspaceUri) throw Error('The original Windows project binding is unavailable.');
  let target, root;
  try { target = new URL(uri.toString()); root = new URL(context.workspaceUri); } catch { throw Error('The original Windows project binding is invalid.'); }
  if (target.protocol !== 'file:' || root.protocol !== 'file:' || root.search || root.hash || target.search || target.hash) throw Error('The original Windows project binding is invalid.');
  if (target.host.toLowerCase() !== root.host.toLowerCase()) return null;
  let a, b; try { a = decodeURIComponent(target.pathname); b = decodeURIComponent(root.pathname).replace(/\/+$/, ''); } catch { throw Error('The original Windows project binding is invalid.'); }
  const actualParts = a.split('/'), rootParts = b.split('/');
  if (actualParts.length <= rootParts.length) return null;
  // JavaScript's Unicode case folding is not Windows filesystem identity.
  // Accept ASCII drive/path case changes, but require exact non-ASCII root
  // characters until the native owner can compare those names directly.
  for (let i = 0; i < rootParts.length; i++) {
    const actual = actualParts[i], expected = rootParts[i];
    if (actual === expected) continue;
    const asciiFold = value => value.replace(/[A-Z]/g, char => char.toLowerCase());
    if (asciiFold(actual) === asciiFold(expected)) continue;
    if ((/[^\x00-\x7f]/.test(actual) || /[^\x00-\x7f]/.test(expected)) && actual.toLowerCase() === expected.toLowerCase())
      throw Error('The original Windows project path casing cannot be confirmed.');
    return null;
  }
  const relative = actualParts.slice(rootParts.length).join('/');
  if (!relative || relative.includes('\\') || relative.split('/').some(part => !part || part === '.' || part === '..')) throw Error('The original project file path is invalid.');
  return relative;
}
function canonicalBytes(encoded) {
  if (typeof encoded !== 'string' || encoded.length % 4 || encoded.length > Math.ceil(16 * 1024 * 1024 / 3) * 4) throw Error('Invalid original file content.');
  const raw = atob(encoded); if (btoa(raw) !== encoded) throw Error('Invalid original file content.');
  const bytes = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i); return bytes;
}
function base64(bytes) {
  let value = ''; for (let offset = 0; offset < bytes.length; offset += 8192) value += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(value);
}
// Only a user-selected action creates a copy. A lost copy receipt stays
// unknown, and is not automatically repeated for the same original editor.
function createConflictNotifier(messages, drafts, classify = {}, context) {
  const pending = new Map(), unknown = new Set(); let stopped = false;
  function notify(uri, text, binding) {
    const key = uri.toString().toLowerCase(); if (stopped || pending.has(key) || unknown.has(key)) return;
    let attempted = false;
    const task = Promise.resolve().then(() => messages.warn('The project file changed. Your current editor remains open with its changes.', 'Open Recovery Copy')).then(async choice => {
      if (stopped || choice !== 'Open Recovery Copy') return;
      const verifyProject = context ? async () => {
        const current = await readProjectContext(context, 1000);
        if (stopped || !binding?.projectId || !current || Object.keys(binding).some(key => current[key] !== binding[key])) throw Error('The original project changed.');
      } : undefined;
      if (verifyProject) await verifyProject();
      attempted = true; await drafts.createRecoveryCopy(text, uri.path.base, binding?.projectId, verifyProject);
      try { void Promise.resolve(messages.info('A recovery copy was backed up and opened. Your original editor remains open.')).catch(() => {}); } catch {}
    }).catch(error => {
      if (attempted && !classify.isRetryableError?.(error) && !classify.isConflictError?.(error)) unknown.add(key);
      if (!stopped) try { void Promise.resolve(messages.warn(attempted && unknown.has(key) ? 'The recovery copy result is unconfirmed. Keep the original editor open and review retained drafts.' : 'The recovery copy could not be opened. Your original editor remains open.')).catch(() => {}); } catch {}
    }).finally(() => { if (pending.get(key) === task) pending.delete(key); });
    pending.set(key, task);
  }
  return { notify, dispose() { stopped = true; } };
}
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validLease = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);

// Attach the capability to this particular FileResource, not to a path-global
// map: another editor's read must never authorize this editor's save.
function protectResource(resource, relative, rpc, helpers) {
  let lease, digest, bytes, encoding, uncertain = false, closed = false;
  const service = resource.fileService, originalDispose = resource.dispose.bind(resource), originalUpdate = resource.updateSavingContentChanges.bind(resource);
  const hash = async value => Array.from(new Uint8Array(await helpers.crypto.subtle.digest('SHA-256', value)), b => b.toString(16).padStart(2, '0')).join('');
  async function verifyProject() { if (helpers.verifyProject) await helpers.verifyProject(); }
  async function release(token) { if (token) { await verifyProject(); await rpc.release(token); } }
  async function metadata() {
    let timer;
    try {
      const stat = await Promise.race([service.resolve(resource.uri, { resolveMetadata: true }), new Promise(resolve => { timer = setTimeout(() => resolve(undefined), 1000); })]);
      return Number.isFinite(stat?.mtime) ? stat.mtime : 0;
    } catch { return 0; } finally { clearTimeout(timer); }
  }
  async function read(options, asStream) {
    const unlock = await resource.writingLock.acquire(); let acquired;
    try {
      if (closed || uncertain) throw Error('The original project file is unavailable; review the retained save before retrying.');
      await verifyProject();
      let row;
      try { row = await rpc.read(relative); }
      catch (error) { if (helpers.isNotFound?.(error)) throw helpers.notFound(resource.uri, error); if (helpers.isDenied?.(error)) throw helpers.denied(resource.uri, error); throw error; }
      acquired = row?.lease;
      if (!row || !validLease(acquired) || !validDigest(row.sha256)) throw Error('The original file identity is invalid.');
      const content = canonicalBytes(row.content);
      if (await hash(content) !== row.sha256) throw Error('The original file content does not match its identity receipt.');
      const binary = helpers.BinaryBuffer.wrap(content);
      const detected = await service.encodingService.detectEncoding(binary, !!service.preferences?.['files.autoGuessEncoding']);
      if (resource.acceptTextOnly && detected.seemsBinary) {
        if (!await resource.shouldOpenAsText('The file is either binary or uses an unsupported text encoding.')) throw Error('The original file was not opened as text.');
        resource.acceptTextOnly = false;
      }
      const chosen = await service.getReadEncoding(resource.uri, { encoding: options?.encoding || encoding }, detected.encoding);
      const text = service.encodingService.decode(binary, chosen);
      const modified = await metadata();
      if (closed) throw Error('The original editor closed while reading.');
      await verifyProject();
      if (lease) await release(lease);
      lease = acquired; acquired = undefined; digest = row.sha256; bytes = content; encoding = chosen;
      resource._version = { etag: `ynx:${lease}`, mtime: modified, encoding };
      return asStream ? helpers.toStream(text, parts => parts.join('')) : text;
    } finally {
      if (acquired && validLease(acquired)) try { await release(acquired); } catch {}
      unlock();
    }
  }
  async function write(content, options) {
    const unlock = await resource.writingLock.acquire();
    try {
      if (closed || uncertain || !lease || !digest) throw Error('The original project file must be read before saving.');
      await verifyProject();
      const text = typeof content === 'string' ? content : helpers.readableToString(content);
      const warnConflict = () => { try { helpers.onConflict?.(resource.uri, text, helpers.projectBinding); } catch {} };
      if (options?.version && options.version.etag !== resource._version?.etag) { warnConflict(); throw Error('The original editor version changed.'); }
      const wanted = await service.getEncodingForResource(resource.uri, options?.encoding || encoding);
      const outputEncoding = await service.encodingService.toResourceEncoding(wanted, { overwriteEncoding: options?.overwriteEncoding, read: async length => bytes.subarray(0, length) });
      const encoded = await service.encodingService.encodeStream(text, outputEncoding);
      const output = encoded instanceof helpers.BinaryBuffer ? encoded : helpers.BinaryBufferReadable.toBuffer(encoded);
      if (output.byteLength > 16 * 1024 * 1024) throw Error('The original project file exceeds its size limit.');
      const contentBytes = new Uint8Array(output.buffer), expectedOutput = await hash(contentBytes), oldLease = lease;
      await verifyProject();
      // Once sent, the previous one-use capability must never be replayed.
      lease = undefined; uncertain = true;
      let receipt;
      try { receipt = await rpc.save(relative, digest, oldLease, base64(contentBytes)); }
      catch (error) {
        if (helpers.isConflict?.(error)) { uncertain = false; warnConflict(); throw Error('The project file changed. Your editor changes remain open; review the original file before saving again.', { cause: error }); }
        if (helpers.isDenied?.(error)) { uncertain = false; throw helpers.denied(resource.uri, error, 'write'); }
        throw error;
      }
      if (!receipt || !validLease(receipt.lease) || receipt.lease === oldLease || receipt.sha256 !== expectedOutput) throw Error('The original identified save is unresolved.');
      lease = receipt.lease; digest = receipt.sha256; bytes = contentBytes; encoding = outputEncoding.encoding; uncertain = false;
      resource._version = { etag: `ynx:${lease}`, mtime: await metadata(), encoding };
    } finally { unlock(); }
  }
  resource.readContents = options => read(options, false);
  resource.readStream = options => read(options, true);
  resource.doWrite = write;
  resource.updateSavingContentChanges = () => { originalUpdate(); delete resource.saveContentChanges; };
  resource.updateSavingContentChanges();
  resource.dispose = () => {
    if (closed) return; closed = true; originalDispose();
    void resource.writingLock.acquire().then(async unlock => { try { const token = lease; lease = undefined; await release(token); } catch {} finally { unlock(); } });
  };
  return resource;
}
// Theia tries another resolver when one throws. Return a blocked resource
// instead when project binding is unknown, so it cannot silently choose a
// different path-only resource for a potentially local project file.
function blockResource(resource, reason) {
  const update = resource.updateSavingContentChanges.bind(resource);
  const blocked = async () => { throw Error('The original project binding is unavailable; file access was not attempted.', { cause: reason }); };
  resource.readContents = blocked; resource.readStream = blocked; resource.doWrite = blocked;
  resource.updateSavingContentChanges = () => { update(); delete resource.saveContentChanges; };
  resource.updateSavingContentChanges();
  return resource;
}
function install(resolver, context, rpc, helpers) {
  const original = resolver.resolve.bind(resolver);
  const wrapped = async uri => {
    if (uri.scheme !== 'file') return original(uri);
    let relative, binding;
    try {
      const current = await readProjectContext(context, 1000); relative = projectRelative(uri, current);
      if (relative !== null) binding = { mode: current.mode, platform: current.platform, workspace: current.workspace, workspaceUri: current.workspaceUri, projectId: current.projectId };
    }
    catch (error) { return blockResource(await original(uri), error); }
    const resource = await original(uri);
    const verifyProject = async () => {
      const current = await readProjectContext(context, 1000);
      if (!current || Object.keys(binding).some(key => current[key] !== binding[key])) throw Error('The original local project changed.');
    };
    return relative === null ? resource : protectResource(resource, relative, rpc, { ...helpers, projectBinding: binding, verifyProject });
  };
  resolver.resolve = wrapped;
  return () => { if (resolver.resolve === wrapped) resolver.resolve = original; };
}
module.exports = { projectRelative, canonicalBytes, base64, validDigest, validLease, protectResource, blockResource, createConflictNotifier, install };
