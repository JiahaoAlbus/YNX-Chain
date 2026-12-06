'use strict';
const { ParcelWatcherOptions } = require('@theia/filesystem/lib/node/parcel-watcher/parcel-options');
const { FileSystemWatcherService } = require('@theia/filesystem/lib/common/filesystem-watcher-protocol');
const { createParcelFileSystemWatcherService } = require('@theia/filesystem/lib/node/filesystem-backend-module');
const readyServices = new WeakSet();

function requireNativeWatcherReadiness(service) {
  if (readyServices.has(service)) return service;
  if (typeof service?.watchFileChanges !== 'function' || typeof service?.unwatchFileChanges !== 'function' || !(service.watcherHandles instanceof Map))
    throw Error('Review the local watcher readiness contract.');
  const original = service.watchFileChanges;
  service.watchFileChanges = async function(...args) {
    const id = await original.apply(this, args), handle = this.watcherHandles.get(id);
    try {
      if (!handle?.watcher?.whenStarted || typeof handle.watcher.whenStarted.then !== 'function') throw Error('Native file watcher readiness is unavailable.');
      if (await handle.watcher.whenStarted !== true || this.watcherHandles.get(id) !== handle) throw Error('Native file watcher did not start or was retired.');
      return id;
    } catch (error) {
      if (this.watcherHandles.get(id) === handle) {
        try { await this.unwatchFileChanges(id); }
        catch (cleanup) { throw new AggregateError([error, cleanup], 'Native file watcher and cleanup failed.', { cause: error }); }
      }
      throw error;
    }
  };
  readyServices.add(service); return service;
}

function bindLocalFilesystemWatcher(rebind, environment = process.env, platform = process.platform) {
  if (platform !== 'darwin' || environment.YNX_WORKSPACE_MODE !== 'local') return;
  // FSEvents can subscribe successfully yet emit no changes on mounted Data
  // volumes. Parcel's native kqueue backend observes the selected filesystem
  // directly. Keep Theia's dispatcher, reference counts, excludes and errors;
  // do not translate volume paths or synthesize file changes from UI commands.
  rebind(ParcelWatcherOptions).toConstantValue({ backend: 'kqueue' });
  // The retained 1.76 child entry parses `watchOptions`, but its constructor
  // consumes `parcelOptions`. Use Theia's supported in-process factory so the
  // actual native subscription receives the DI options. Parcel still uses its
  // own native worker; no polling, wider filesystem grants or new IPC channel.
  rebind(FileSystemWatcherService).toDynamicValue(context => requireNativeWatcherReadiness(createParcelFileSystemWatcherService(context))).inSingletonScope();
}

module.exports = { bindLocalFilesystemWatcher, requireNativeWatcherReadiness };
