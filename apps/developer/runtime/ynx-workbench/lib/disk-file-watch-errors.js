'use strict';
const installed = new WeakSet(), serverInstalled = new WeakSet();
const watchReady = Symbol('YNX original native watcher readiness');

// DiskFileSystemProvider returns its watch handle before the underlying
// watcher is allocated. Forward a rejected allocation through its existing
// error emitter, while retaining the original handle and late-dispose behavior.
function install(prototype) {
  if (installed.has(prototype)) return;
  if (typeof prototype.watch !== 'function') throw Error('Review the disk file watch contract.');
  prototype.watch = function(resource, options) {
    const provider = this, service = this.watcher;
    const report = error => { console.error('The original disk file watch request failed:', error); provider.onFileWatchErrorEmitter.fire(); };
    const unwatch = id => {
      try { Promise.resolve(service.unwatchFileChanges(id)).catch(report); }
      catch (error) { report(error); throw error; }
    };
    const handle = {
      disposed: false, watcherId: undefined,
      dispose() {
        if (this.disposed) return;
        this.disposed = true;
        if (this.watcherId !== undefined) unwatch(this.watcherId);
      }
    };
    const request = service.watchFileChanges(resource.toString(), { ignored: options.excludes });
    const ready = Promise.resolve(request).then(id => {
      if (handle.disposed) { unwatch(id); throw Error('The original native watch was retired before startup.'); }
      if (!Number.isSafeInteger(id) || id < 0) throw Error('The original native watch identity is unavailable.');
      handle.watcherId = id; return id;
    }, error => {
      if (!handle.disposed) report(error);
      else console.error('A retired disk file watch request failed:', error);
      throw error;
    });
    void ready.catch(() => {});
    Object.defineProperty(handle, watchReady, { value: ready });
    this.toDispose.push(handle); return handle;
  };
  installed.add(prototype);
}

function installServer(prototype) {
  if (serverInstalled.has(prototype)) return;
  if (typeof prototype.watch !== 'function') throw Error('Review the file provider watch contract.');
  const original = prototype.watch;
  prototype.watch = async function(id, ...args) {
    await original.call(this, id, ...args);
    const handle = this.watchers?.get(id);
    if (!handle || !handle[watchReady]) throw Error('The original native watch was retired or its readiness is unavailable.');
    try {
      await handle[watchReady];
      if (this.watchers.get(id) !== handle || handle.disposed) throw Error('The original native watch was retired before acknowledgement.');
      return { ynxNativeWatchReady: 1 };
    } catch (error) {
      if (this.watchers.get(id) === handle) {
        try { await this.unwatch(id); }
        catch (cleanup) { throw new AggregateError([error, cleanup], 'Native file watch acknowledgement and cleanup failed.', { cause: error }); }
      }
      throw error;
    }
  };
  serverInstalled.add(prototype);
}
module.exports = { install, installServer };
