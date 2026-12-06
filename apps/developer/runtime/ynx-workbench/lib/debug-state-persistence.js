// The native host may terminate WebKit without a pagehide event. Persist debug
// presentation state explicitly while the backend is alive, without stopping
// contributions or touching running sessions.
const loads = new WeakMap();
const installed = new WeakSet();
const configurationSaves = new WeakSet();
const configurationRestores = new WeakSet(), selections = new WeakMap(), restoringSelection = new WeakSet(), latestConfigurationLoad = new WeakMap();
const watchRestores = new WeakSet(), watchClears = new WeakMap(), latestWatchLoad = new WeakMap();
function guardWatchRestore(prototype) {
  if (watchRestores.has(prototype)) return;
  const clear = prototype.removeWatchExpressions;
  if (typeof prototype.load !== 'function' || typeof clear !== 'function' || typeof prototype.addWatchExpression !== 'function') throw Error('Review the retained debug watch restore contract.');
  watchRestores.add(prototype);
  prototype.removeWatchExpressions = function(...args) {
    watchClears.set(this, (watchClears.get(this) || 0) + 1);
    return clear.apply(this, args);
  };
  prototype.load = async function() {
    const token = {}, clearedBeforeLoad = watchClears.has(this), version = watchClears.get(this) || 0;
    latestWatchLoad.set(this, token);
    const state = await this.storage.getData(this.storageKey, { expressions: [] });
    if (clearedBeforeLoad || latestWatchLoad.get(this) !== token || (watchClears.get(this) || 0) !== version) return;
    for (const expression of state.expressions) {
      if (latestWatchLoad.get(this) !== token || (watchClears.get(this) || 0) !== version) return;
      this.addWatchExpression(expression);
    }
  };
}
function trackLoad(prototype) {
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const original = prototype.load;
  prototype.load = function (...args) {
    const record = {};
    loads.set(this, record);
    // Capture the watch clear generation at the call boundary. Deferring its
    // load to a microtask would miss a clear immediately after load() returns.
    let start;
    if (watchRestores.has(prototype)) {
      try { start = Promise.resolve(original.apply(this, args)); } catch (error) { start = Promise.reject(error); }
    } else start = Promise.resolve().then(() => original.apply(this, args));
    record.promise = start.then(value => { record.succeeded = true; return value; });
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
// Reuse the pinned Theia serializer with a private sink: transient marker
// notifications need not change any of the data that actually gets saved.
function breakpointSnapshot(manager) {
  let count = 0, snapshot;
  const facade = Object.create(manager);
  Object.defineProperty(facade, 'storage', { value: { setData(key, value) {
    if (key !== 'breakpoints' || ++count !== 1) throw Error('Unexpected breakpoint persistence contract.');
    snapshot = JSON.stringify(value);
  } } });
  const result = manager.save.call(facade);
  if (count !== 1 || typeof snapshot !== 'string' || result !== undefined) throw Error('Unexpected breakpoint persistence contract.');
  return snapshot;
}
async function persistDebugState(managers, assertCurrent = () => {}) {
  const savedLoads = new Map();
  const savedBreakpoints = new Map();
  const listeners = [];
  let changed = false;
  const dispose = () => {
    let failed = false, firstFailure;
    for (const listener of listeners.splice(0)) {
      try { listener.dispose(); }
      catch (error) { if (!failed) { failed = true; firstFailure = error; } }
    }
    if (failed) throw firstFailure;
  };
  const assertSavedLoads = () => {
    assertCurrent();
    for (const [manager, record] of savedLoads) if (loads.get(manager) !== record) throw Error('Debug state was restored again during window close. Review it before closing.');
    if (changed) throw Error('Debug state changed during window close. Review it before closing.');
    for (const [manager, state] of savedBreakpoints) {
      if (state.dirty) {
        if (breakpointSnapshot(manager) !== state.snapshot) throw Error('Breakpoints changed during window close. Review them before closing.');
        state.dirty = false;
      }
    }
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
      if (typeof manager.onDidChangeMarkers === 'function') {
        const state = { snapshot: breakpointSnapshot(manager), dirty: false };
        savedBreakpoints.set(manager, state);
        listeners.push(manager.onDidChangeMarkers(() => { state.dirty = true; }));
      }
      await manager.save();
      assertSavedLoads();
    }
    return assertSavedLoads;
  } catch (error) {
    try { dispose(); } catch { /* Preserve the original persistence failure. */ }
    throw error;
  }
}
function install() {
  trackLoad(require('@theia/debug/lib/browser/breakpoint/breakpoint-manager').BreakpointManager.prototype);
  const watch = require('@theia/debug/lib/browser/debug-watch-manager').DebugWatchManager.prototype;
  guardWatchRestore(watch); trackLoad(watch);
  const configuration = require('@theia/debug/lib/browser/debug-configuration-manager').DebugConfigurationManager.prototype;
  guardConfigurationRestore(configuration, require('@theia/debug/lib/browser/debug-session-options').DebugSessionOptions);
  trackLoad(configuration); trackConfigurationSave(configuration);
}
module.exports = { trackLoad, trackConfigurationSave, guardConfigurationRestore, guardWatchRestore, persistDebugState, install };
