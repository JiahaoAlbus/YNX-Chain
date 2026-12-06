'use strict';
const installed = new WeakSet();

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
    Promise.resolve(request).then(id => {
      if (handle.disposed) { try { unwatch(id); } catch {} }
      else handle.watcherId = id;
    }, error => {
      if (!handle.disposed) report(error);
      else console.error('A retired disk file watch request failed:', error);
    });
    this.toDispose.push(handle); return handle;
  };
  installed.add(prototype);
}
module.exports = { install };
