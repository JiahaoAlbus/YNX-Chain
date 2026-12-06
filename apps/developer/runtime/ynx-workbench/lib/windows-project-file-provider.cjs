'use strict';
const path = require('node:path').win32;
const { createHash } = require('node:crypto');

// Existing project files travel through the bound native host. Other runtime
// resources remain subject to the AppContainer's own filesystem permissions.
function projectProvider(disk, channel, root, fileErrors, watchOptions = {}) {
  if (!path.isAbsolute(root) || path.normalize(root) !== root) throw Error('The original project path is invalid.');
  const versions = new Map(), generations = new Map(), saving = new Map(), readSequences = new Map(), acceptedReads = new Map(), listeners = new Set(), watchErrors = new Set(), watches = new Set();
  // JavaScript Unicode lowercase is not Windows file identity. Only fold
  // ASCII for authority keys; broader folding is used solely to invalidate
  // possible aliases conservatively, never to authorize a different path.
  const authorityKey = value => value.replace(/[A-Z]/g, char => char.toLowerCase());
  let monitor = 'stopped', monitorQueue = Promise.resolve(), timer, retryTimer, retried = false, hasMonitored = false, disposed = false;
  const closeWaiters = new Set();
  function waitWhileOpen(promise) {
    if (disposed) return Promise.reject(Error('The original project provider is closed.'));
    return new Promise((resolve, reject) => {
      const onClose = () => reject(Error('The original project provider is closed.'));
      closeWaiters.add(onClose);
      Promise.resolve(promise).then(value => { closeWaiters.delete(onClose); if (disposed) onClose(); else resolve(value); }, error => { closeWaiters.delete(onClose); reject(error); });
    });
  }
  const emit = (listeners, value) => { for (const listener of [...listeners]) { try { listener(value); } catch {} } };
  const reportWatchError = () => { if (!disposed) { invalidateChanges({ overflow: true, changes: [] }); emit(watchErrors, undefined); } };
  function invalidateChanges(batch) {
    const paths = new Set(batch.changes.map(change => change.path.toLowerCase()));
    const known = new Set([...versions.keys(), ...readSequences.keys(), ...saving.keys()]);
    for (const key of known) {
      let candidate = key, changed = batch.overflow;
      while (!changed && candidate) { changed = paths.has(candidate.toLowerCase()); const slash = candidate.lastIndexOf('/'); candidate = slash < 0 ? '' : candidate.slice(0, slash); }
      if (changed) { versions.delete(key); generations.set(key, (generations.get(key) || 0) + 1); }
    }
  }
  function eventSubscription(set, originalEvent, listener, thisArg, disposables) {
    const callback = value => { if (!disposed) listener.call(thisArg, value); };
    const original = typeof originalEvent === 'function' ? originalEvent.call(disk, callback) : undefined;
    set.add(callback); let closed = false;
    const subscription = { dispose() { if (closed) return; closed = true; set.delete(callback); original?.dispose(); } };
    disposables?.push(subscription); return subscription;
  }
  function schedulePoll() {
    clearTimeout(timer);
    if (disposed || monitor !== 'running' || !watches.size) return;
    timer = setTimeout(() => { void poll(); }, watchOptions.intervalMs || 500); timer.unref?.();
  }
  function reconcileMonitor() {
    monitorQueue = monitorQueue.then(async () => {
      if ((!watches.size || disposed) && monitor === 'retrying') { clearTimeout(retryTimer); monitor = 'stopped'; }
      if ((!watches.size || disposed) && monitor === 'running') {
        clearTimeout(timer); monitor = 'stopping'; await channel.watchStop(); monitor = 'stopped';
      }
      if (!disposed && watches.size && monitor === 'stopped') {
        monitor = 'starting'; await channel.watchStart(); monitor = 'running';
        // Reads taken before this monitor was established may have missed a
        // change. Existing watchers also need a refresh after any gap.
        if (hasMonitored) reportWatchError(); else invalidateChanges({ overflow: true, changes: [] });
        hasMonitored = true;
      }
      schedulePoll();
    }).catch(error => {
      // Only a definite host rejection proves that watch-start did not leave
      // an original monitor running. A lost receipt is never replayed.
      const retry = monitor === 'starting' && error?.code === 'PROJECT_REQUEST_FAILED' && !retried;
      monitor = 'failed'; clearTimeout(timer); reportWatchError();
      if (retry && !disposed && watches.size) {
        retried = true; monitor = 'retrying';
        retryTimer = setTimeout(() => { if (!disposed && watches.size && monitor === 'retrying') { monitor = 'stopped'; void reconcileMonitor(); } }, watchOptions.retryMs ?? 1000);
        retryTimer.unref?.();
      }
    });
    return monitorQueue;
  }
  async function poll() {
    monitorQueue = monitorQueue.then(async () => {
      if (disposed || !watches.size || monitor !== 'running') return;
      const originalWatches = new Set(watches);
      const batch = await channel.watchPoll();
      if (!batch.overflow) retried = false;
      invalidateChanges(batch);
      if (disposed || !watches.size) return;
      const changes = [], seen = new Set(); let ambiguous = false;
      for (const change of batch.changes) for (const watch of watches) {
        if (!originalWatches.has(watch)) continue;
        const base = authorityKey(watch.relative), candidate = authorityKey(change.path);
        if (base && candidate !== base && !candidate.startsWith(base + '/')) {
          const foldedBase = base.toLowerCase(), foldedCandidate = candidate.toLowerCase();
          // A changed ancestor can remove or replace the watched directory.
          // Request a refresh rather than silently dropping that event; fold
          // conservatively because Windows path alias identity is uncertain.
          if (foldedCandidate === foldedBase || foldedCandidate.startsWith(foldedBase + '/') || foldedBase.startsWith(foldedCandidate + '/')) ambiguous = true;
          continue;
        }
        const tail = base ? change.path.slice(watch.relative.length).replace(/^\//, '') : change.path;
        if (!watch.recursive && tail.includes('/')) continue;
        const full = path.join(root, ...change.path.split('/')).replace(/\\/g, '/');
        if (watch.excludes.some(pattern => watchOptions.matches?.(change.path, pattern) || watchOptions.matches?.(full, pattern))) continue;
        const resource = tail ? watch.uri.resolve(tail) : watch.uri, key = resource.toString().toLowerCase() + ':' + change.type;
        if (!seen.has(key)) { seen.add(key); changes.push({ resource, type: change.type }); }
      }
      if (batch.overflow || ambiguous || batch.changes.length && [...watches].some(watch => !originalWatches.has(watch))) reportWatchError();
      if (changes.length) emit(listeners, changes);
    }).catch(async () => {
      const wasRunning = monitor === 'running'; monitor = 'failed'; clearTimeout(timer); reportWatchError();
      // A malformed event or local filtering error can leave the native
      // monitor alive even if the project channel itself remains open.
      if (wasRunning) try {
        await channel.watchStop();
        if (!disposed && watches.size && !retried) {
          retried = true; monitor = 'retrying';
          retryTimer = setTimeout(() => { if (!disposed && watches.size && monitor === 'retrying') { monitor = 'stopped'; void reconcileMonitor(); } }, watchOptions.retryMs ?? 1000);
          retryTimer.unref?.();
        } else if (disposed || !watches.size) monitor = 'stopped';
      } catch {}
    });
    await monitorQueue; void reconcileMonitor();
  }
  const generation = key => generations.get(key) || 0;
  function relative(uri) {
    const file = disk.toFilePath(uri), candidate = path.relative(root, file);
    if (candidate === '..' || candidate.startsWith('..\\') || path.isAbsolute(candidate)) return null;
    // win32.relative folds Unicode using JavaScript rules, which can claim
    // two distinct Windows names are the same project. Refuse ambiguity.
    if (authorityKey(path.normalize(file)) !== authorityKey(path.resolve(root, candidate || '.'))) throw Error('The original Windows project path casing cannot be confirmed.');
    if (candidate === '') return '';
    return candidate.replace(/\\/g, '/');
  }
  const metadata = value => ({ type: value.directory ? 2 : 1, size: value.size, ctime: value.ctime, mtime: value.mtime });
  async function projectRead(operation) {
    if (disposed) throw Error('The original project provider is closed.');
    try {
      const result = await operation();
      if (disposed) throw Error('The original project provider is closed.');
      return result;
    }
    catch (error) {
      if (error?.code === 'PROJECT_NOT_FOUND' && fileErrors) throw fileErrors.createFileSystemProviderError('Original project file was not found.', fileErrors.FileSystemProviderErrorCode.FileNotFound);
      throw error;
    }
  }
  const own = {
    onDidChangeFile(listener, thisArg, disposables) {
      return eventSubscription(listeners, disk.onDidChangeFile, listener, thisArg, disposables);
    },
    onFileWatchError(listener, thisArg, disposables) { return eventSubscription(watchErrors, disk.onFileWatchError, listener, thisArg, disposables); },
    watch(uri, options = {}) {
      const r = relative(uri); if (r === null) return disk.watch(uri, options);
      if (disposed || monitor === 'failed' || watches.size >= 64 || typeof uri.resolve !== 'function' || !Array.isArray(options.excludes || []) || (options.excludes || []).some(value => typeof value !== 'string') || (options.excludes?.length && !watchOptions.matches)) throw Error('Original project monitoring is unavailable.');
      const watch = { uri, relative: r, recursive: !!options.recursive, excludes: [...(options.excludes || [])] }; watches.add(watch); void reconcileMonitor();
      let closed = false; return { dispose() { if (closed) return; closed = true; watches.delete(watch); void reconcileMonitor(); } };
    },
    dispose() { if (disposed) return; disposed = true; for (const notify of closeWaiters) notify(); closeWaiters.clear(); watches.clear(); clearTimeout(timer); clearTimeout(retryTimer); void reconcileMonitor(); disk.dispose?.(); },
    async stat(uri) { const r = relative(uri); return r === null ? disk.stat(uri) : metadata(await projectRead(() => channel.stat(r))); },
    async readdir(uri) { const r = relative(uri); return r === null ? disk.readdir(uri) : (await projectRead(() => channel.list(r))).map(row => [row.name, row.stat.directory ? 2 : 1]); },
    async readFile(uri) {
      const r = relative(uri); if (r === null) return disk.readFile(uri);
      // A concurrently opening watch must bind its monitor before this read
      // establishes a version; otherwise initial startup invalidates the read.
      if (watches.size && (monitor === 'stopped' || monitor === 'starting')) await waitWhileOpen(monitorQueue);
      const key = authorityKey(r), active = [...saving].find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1];
      if (active) { const outcome = await waitWhileOpen(active); if (!outcome.success) throw outcome.error; }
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
      if (disposed) throw Error('The original project provider is closed.');
      if (options?.overwrite === false) throw Error('The original project file already exists.');
      const key = authorityKey(r), expected = versions.get(key); if (!expected || [...saving.keys()].some(name => name.toLowerCase() === key.toLowerCase())) throw Error('The original project file must be read before saving.');
      versions.delete(key); // A lost acknowledgement must never trigger an automatic replay.
      for (const name of new Set([...versions.keys(), ...readSequences.keys()])) if (name !== key && name.toLowerCase() === key.toLowerCase()) {
        versions.delete(name); generations.set(name, generation(name) + 1);
      }
      let finish, success = false, failure;
      saving.set(key, new Promise(resolve => { finish = resolve; })); generations.set(key, generation(key) + 1);
      const saveGeneration = generation(key);
      try {
        const bytes = Buffer.from(content), digest = createHash('sha256').update(bytes).digest('hex');
        const result = await channel.save(r, expected, bytes);
        if (!result || result.sha256 !== digest) throw Error('The original project save is unresolved.');
        if (!disposed && generation(key) === saveGeneration) versions.set(key, result.sha256);
        success = true;
      } catch (error) { failure = error; throw error; }
      finally { generations.set(key, generation(key) + 1); saving.delete(key); finish({ success, error: failure }); }
      // The isolated backend cannot receive the host disk watch event. Publish
      // the confirmed write once; an unknown receipt must never emit success.
      if (!disposed) emit(listeners, [{ resource: uri, type: 0 }]);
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
function bindWindowsProjectProvider(rebind, FileSystemProvider, DiskFileSystemProvider, channel, root, fileErrors, watchOptions) {
  rebind(FileSystemProvider).toDynamicValue(context => projectProvider(context.container.get(DiskFileSystemProvider), channel, root, fileErrors, watchOptions)).inSingletonScope();
}
module.exports = { projectProvider, bindWindowsProjectProvider };
