'use strict';
const path = require('node:path').win32;
const { createHash } = require('node:crypto');

// Existing project files travel through the bound native host. Other runtime
// resources remain subject to the AppContainer's own filesystem permissions.
function projectProvider(disk, channel, root, fileErrors) {
  if (!path.isAbsolute(root) || path.normalize(root) !== root) throw Error('The original project path is invalid.');
  const versions = new Map(), generations = new Map(), saving = new Map(), readSequences = new Map(), acceptedReads = new Map(), listeners = new Set();
  const generation = key => generations.get(key) || 0;
  function relative(uri) {
    const file = disk.toFilePath(uri), candidate = path.relative(root, file);
    if (candidate === '') return '';
    if (candidate === '..' || candidate.startsWith('..\\') || path.isAbsolute(candidate)) return null;
    return candidate.replace(/\\/g, '/');
  }
  const metadata = value => ({ type: value.directory ? 2 : 1, size: value.size, ctime: value.ctime, mtime: value.mtime });
  async function projectRead(operation) {
    try { return await operation(); }
    catch (error) {
      if (error?.code === 'PROJECT_NOT_FOUND' && fileErrors) throw fileErrors.createFileSystemProviderError('Original project file was not found.', fileErrors.FileSystemProviderErrorCode.FileNotFound);
      throw error;
    }
  }
  const own = {
    onDidChangeFile(listener, thisArg, disposables) {
      const callback = changes => listener.call(thisArg, changes);
      const original = typeof disk.onDidChangeFile === 'function' ? disk.onDidChangeFile(callback) : undefined;
      listeners.add(callback); let disposed = false;
      const subscription = { dispose() { if (disposed) return; disposed = true; listeners.delete(callback); original?.dispose(); } };
      disposables?.push(subscription); return subscription;
    },
    async stat(uri) { const r = relative(uri); return r === null ? disk.stat(uri) : metadata(await projectRead(() => channel.stat(r))); },
    async readdir(uri) { const r = relative(uri); return r === null ? disk.readdir(uri) : (await projectRead(() => channel.list(r))).map(row => [row.name, row.stat.directory ? 2 : 1]); },
    async readFile(uri) {
      const r = relative(uri); if (r === null) return disk.readFile(uri);
      const key = r.toLowerCase(), active = saving.get(key);
      if (active) { const outcome = await active; if (!outcome.success) throw outcome.error; }
      const sequence = (readSequences.get(key) || 0) + 1; readSequences.set(key, sequence);
      const before = generation(key);
      const value = await projectRead(() => channel.read(r));
      if (saving.has(key) || before !== generation(key)) throw Error('The original project file changed during reading.');
      const accepted = acceptedReads.get(key) || 0;
      if (sequence < accepted && versions.get(key) !== value.sha256) throw Error('The original project file changed during reading.');
      if (sequence > accepted) { acceptedReads.set(key, sequence); versions.set(key, value.sha256); }
      return value.content;
    },
    async writeFile(uri, content, options) {
      const r = relative(uri); if (r === null) return disk.writeFile(uri, content, options);
      if (options?.overwrite === false) throw Error('The original project file already exists.');
      const key = r.toLowerCase(), expected = versions.get(key); if (!expected || saving.has(key)) throw Error('The original project file must be read before saving.');
      versions.delete(key); // A lost acknowledgement must never trigger an automatic replay.
      let finish, success = false, failure;
      saving.set(key, new Promise(resolve => { finish = resolve; })); generations.set(key, generation(key) + 1);
      try {
        const bytes = Buffer.from(content), digest = createHash('sha256').update(bytes).digest('hex');
        const result = await channel.save(r, expected, bytes);
        if (!result || result.sha256 !== digest) throw Error('The original project save is unresolved.');
        versions.set(key, result.sha256); success = true;
      } catch (error) { failure = error; throw error; }
      finally { generations.set(key, generation(key) + 1); saving.delete(key); finish({ success, error: failure }); }
      // The isolated backend cannot receive the host disk watch event. Publish
      // the confirmed write once; an unknown receipt must never emit success.
      for (const listener of [...listeners]) { try { listener([{ resource: uri, type: 0 }]); } catch {} }
    },
    async access(uri, mode) { const r = relative(uri); if (r === null) return disk.access(uri, mode); await projectRead(() => channel.stat(r)); },
    async delete(uri, options) { if (relative(uri) !== null) throw Error('Project deletion is unavailable through this channel.'); return disk.delete(uri, options); },
    async mkdir(uri) { if (relative(uri) !== null) throw Error('Project creation is unavailable through this channel.'); return disk.mkdir(uri); },
    async rename(from, to, options) { if (relative(from) !== null || relative(to) !== null) throw Error('Project rename is unavailable through this channel.'); return disk.rename(from, to, options); },
    async copy(from, to, options) { if (relative(from) !== null || relative(to) !== null) throw Error('Project copy is unavailable through this channel.'); return disk.copy(from, to, options); },
  };
  return new Proxy(disk, { get(target, key) {
    if (key === 'capabilities') return target.capabilities & ~(4 | 8 | 16 | 4096 | 33554432);
    if (Object.hasOwn(own, key)) return own[key];
    const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
  } });
}
function bindWindowsProjectProvider(rebind, FileSystemProvider, DiskFileSystemProvider, channel, root, fileErrors) {
  rebind(FileSystemProvider).toDynamicValue(context => projectProvider(context.container.get(DiskFileSystemProvider), channel, root, fileErrors)).inSingletonScope();
}
module.exports = { projectProvider, bindWindowsProjectProvider };
