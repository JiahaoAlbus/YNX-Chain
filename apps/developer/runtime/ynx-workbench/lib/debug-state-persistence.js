// The native host may terminate WebKit without a pagehide event. Persist debug
// presentation state explicitly while the backend is alive, without stopping
// contributions or touching running sessions.
const loads = new WeakMap();
const installed = new WeakSet();
const configurationSaves = new WeakSet();
const configurationRestores = new WeakSet(), selections = new WeakMap(), restoringSelection = new WeakSet(), latestConfigurationLoad = new WeakMap();
function trackLoad(prototype) {
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const original = prototype.load;
  prototype.load = function (...args) {
    const record = {};
    loads.set(this, record);
    record.promise = Promise.resolve().then(() => original.apply(this, args)).then(value => { record.succeeded = true; return value; });
    // Theia's startup contribution does not await these promises. Keep failures
    // observable by the close barrier without an unhandled rejection.
    record.promise.catch(() => {});
    return record.promise;
  };
}
// The pinned manager applies its saved selection after asynchronous storage
// returns. A choice made while that read is pending belongs to the user.
function guardConfigurationRestore(prototype, options) {
  if (configurationRestores.has(prototype)) return;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'current');
  if (!descriptor?.get || !descriptor?.set || !descriptor.configurable || typeof prototype.load !== 'function' ||
      typeof prototype.find !== 'function' || typeof prototype.resolveRecentDynamicOptionsFromData !== 'function')
    throw Error('Review the retained debug configuration restore contract.');
  configurationRestores.add(prototype);
  Object.defineProperty(prototype, 'current', { ...descriptor, set(value) {
    // Consume only the restore's own assignment. A synchronous change event
    // may select another configuration before the original setter returns.
    if (!restoringSelection.delete(this)) selections.set(this, (selections.get(this) || 0) + 1);
    return descriptor.set.call(this, value);
  } });
  prototype.load = async function () {
    const token = {}; latestConfigurationLoad.set(this, token);
    const priorSelection = selections.has(this), version = selections.get(this) || 0;
    await this.initialized;
    const data = await this.storage.getData('debug.configurations', {});
    if (latestConfigurationLoad.get(this) !== token) return;
    this.resolveRecentDynamicOptionsFromData(data.recentDynamicOptions);
    if (priorSelection || (selections.get(this) || 0) !== version) return;
    let selected;
    if (options.isConfiguration(data.current)) {
      data.current.name = data.current.name ?? data.current.configuration?.name;
      selected = this.find(data.current.configuration, data.current.workspaceFolderUri, data.current.providerType);
    } else if (options.isCompound(data.current)) {
      selected = this.find(data.current.name, data.current.workspaceFolderUri);
    } else return;
    restoringSelection.add(this);
    try { this.current = selected; } finally { restoringSelection.delete(this); }
  };
}
function trackConfigurationSave(prototype) {
  if (configurationSaves.has(prototype)) return;
  configurationSaves.add(prototype);
  const original = prototype.save;
  prototype.save = function (...args) {
    // The pinned manager skips its storage write when both fields are empty,
    // leaving a previous selection to be restored on the next launch.
    if (loads.get(this)?.succeeded && this.current == null && Array.isArray(this.recentDynamicOptionsTracker) && !this.recentDynamicOptionsTracker.length)
      return this.storage.setData('debug.configurations', {});
    return original.apply(this, args);
  };
}
async function persistDebugState(managers, assertCurrent = () => {}) {
  const savedLoads = new Map();
  const listeners = [];
  let changed = false;
  const dispose = () => { for (const listener of listeners.splice(0)) listener.dispose(); };
  const assertSavedLoads = () => {
    assertCurrent();
    for (const [manager, record] of savedLoads) if (loads.get(manager) !== record) throw Error('Debug state was restored again during window close. Review it before closing.');
    if (changed) throw Error('Debug state changed during window close. Review it before closing.');
  };
  assertSavedLoads.dispose = dispose;
  try {
    for (const manager of managers) {
      assertSavedLoads();
      let record = loads.get(manager);
      // Closing before this contribution started must preserve its saved state.
      if (!record) { savedLoads.set(manager, undefined); continue; }
      while (record) {
        await record.promise;
        assertCurrent();
        if (record === loads.get(manager)) break;
        record = loads.get(manager);
      }
      assertSavedLoads();
      savedLoads.set(manager, record);
      // Theia serializes these managers synchronously, but the following storage
      // flush and session shutdown are asynchronous. Keep the saved snapshot
      // valid until the host is actually allowed to close the window.
      if (typeof manager.onDidChange === 'function') listeners.push(manager.onDidChange(() => { changed = true; }));
      await manager.save();
      assertSavedLoads();
    }
    return assertSavedLoads;
  } catch (error) { dispose(); throw error; }
}
function install() {
  trackLoad(require('@theia/debug/lib/browser/breakpoint/breakpoint-manager').BreakpointManager.prototype);
  trackLoad(require('@theia/debug/lib/browser/debug-watch-manager').DebugWatchManager.prototype);
  const configuration = require('@theia/debug/lib/browser/debug-configuration-manager').DebugConfigurationManager.prototype;
  guardConfigurationRestore(configuration, require('@theia/debug/lib/browser/debug-session-options').DebugSessionOptions);
  trackLoad(configuration); trackConfigurationSave(configuration);
}
module.exports = { trackLoad, trackConfigurationSave, guardConfigurationRestore, persistDebugState, install };
