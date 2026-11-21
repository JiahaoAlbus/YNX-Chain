'use strict';
const path = require('node:path').win32;

// Existing project files travel through the bound native host. Other runtime
// resources remain subject to the AppContainer's own filesystem permissions.
function projectProvider(disk, channel, root) {
  if (!path.isAbsolute(root) || path.normalize(root) !== root) throw Error('The original project path is invalid.');
  const versions = new Map();
  function relative(uri) {
    const file = disk.toFilePath(uri), candidate = path.relative(root, file);
    if (candidate === '') return '';
    if (candidate === '..' || candidate.startsWith('..\\') || path.isAbsolute(candidate)) return null;
    return candidate.replace(/\\/g, '/');
  }
  const metadata = value => ({ type: value.directory ? 2 : 1, size: value.size, ctime: value.ctime, mtime: value.mtime });
  const own = {
    async stat(uri) { const r = relative(uri); return r === null ? disk.stat(uri) : metadata(await channel.stat(r)); },
    async readdir(uri) { const r = relative(uri); return r === null ? disk.readdir(uri) : (await channel.list(r)).map(row => [row.name, row.stat.directory ? 2 : 1]); },
    async readFile(uri) { const r = relative(uri); if (r === null) return disk.readFile(uri); const value = await channel.read(r); versions.set(r.toLowerCase(), value.sha256); return value.content; },
    async writeFile(uri, content, options) {
      const r = relative(uri); if (r === null) return disk.writeFile(uri, content, options);
      if (options?.overwrite === false) throw Error('The original project file already exists.');
      const key = r.toLowerCase(), expected = versions.get(key); if (!expected) throw Error('The original project file must be read before saving.');
      versions.delete(key); // A lost acknowledgement must never trigger an automatic replay.
      const result = await channel.save(r, expected, Buffer.from(content));
      if (!result || !/^[a-f0-9]{64}$/.test(result.sha256 || '')) throw Error('The original project save is unresolved.');
      versions.set(key, result.sha256);
    },
    async access(uri, mode) { const r = relative(uri); if (r === null) return disk.access(uri, mode); await channel.stat(r); },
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
function bindWindowsProjectProvider(rebind, FileSystemProvider, DiskFileSystemProvider, channel, root) {
  rebind(FileSystemProvider).toDynamicValue(context => projectProvider(context.container.get(DiskFileSystemProvider), channel, root)).inSingletonScope();
}
module.exports = { projectProvider, bindWindowsProjectProvider };
