// The native host may terminate WebKit without a pagehide event. Persist debug
// presentation state explicitly while the backend is alive, without stopping
// contributions or touching running sessions.
const loads = new WeakMap();
const installed = new WeakSet();
const configurationSaves = new WeakSet();
const configurationRestores = new WeakSet(), selections = new WeakMap(), restoringSelection = new WeakSet(), latestConfigurationLoad = new WeakMap();
const watchRestores = new WeakSet(), watchClears = new WeakMap(), latestWatchLoad = new WeakMap();
const breakpointRestores = new WeakSet(), breakpointClears = new WeakMap(), breakpointEmptyFiles = new WeakMap(), breakpointEmptyKinds = new WeakMap(), breakpointEnabledChanges = new WeakMap(), breakpointBulkEnable = new WeakMap(), latestBreakpointLoad = new WeakMap(), exceptionEdits = new WeakMap();
const exceptionSessions = new WeakSet(), exceptionRequests = new WeakMap();
function guardExceptionSession(prototype) {
  if (exceptionSessions.has(prototype)) return;
  if (typeof prototype.sendExceptionBreakpoints !== 'function') throw Error('Review the debug exception session contract.');
  exceptionSessions.add(prototype);
  const send = async function() {
    if (this.toDispose?.disposed) return;
    // Exception filters are contributed by individual adapters. A concurrent
    // session must never receive filters contributed only by another adapter.
    const toSend = this.breakpoints.getExceptionBreakpoints().filter(bp => bp.enabled && bp.isEnabledForSession(this.id));
    const filters = [], filterOptions = this.capabilities.supportsExceptionFilterOptions ? [] : undefined, updates = new Map();
    for (const bp of toSend) {
      if (filterOptions) filterOptions.push({ filterId: bp.origin.raw.filter, condition: bp.origin.condition });
      else filters.push(bp.origin.raw.filter);
    }
    try {
      const result = await this.sendRequest('setExceptionBreakpoints', { filters, filterOptions });
      result.body?.breakpoints?.forEach((bp, index) => toSend[index] && updates.set(toSend[index].id, bp));
    } catch (error) {
      this.logger.error('Failed to set exception breakpoints:', error);
      const message = error?.message ? `${error.message}` : 'Failed to set exception breakpoints.';
      toSend.forEach(bp => updates.set(bp.id, { verified: false, message }));
    }
    this.breakpoints.updateSessionData(this.id, this.capabilities, updates);
  };
  prototype.sendExceptionBreakpoints = function() {
    // A later setting must not overtake an earlier request at the adapter.
    // Read the current settings only when this request is ready to be sent.
    const previous = exceptionRequests.get(this);
    const current = previous ? previous.catch(() => {}).then(() => send.call(this)) : send.call(this);
    exceptionRequests.set(this, current);
    current.finally(() => { if (exceptionRequests.get(this) === current) exceptionRequests.delete(this); }).catch(() => {});
    if (previous && typeof this.toDispose?.onDispose === 'function') {
      let subscription;
      const closed = new Promise(resolve => {
        subscription = this.toDispose.onDispose(resolve);
        if (this.toDispose.disposed) resolve();
      });
      return Promise.race([current, closed]).finally(() => subscription?.dispose());
    }
    return current;
  };
}
function guardBreakpointRestore(prototype, URI, DebugExceptionBreakpoint) {
  if (breakpointRestores.has(prototype)) return;
  const removeAll = prototype.removeBreakpoints, set = prototype.setBreakpoints, update = prototype.updateBreakpoint, enable = prototype.enableBreakpoint, enabled = Object.getOwnPropertyDescriptor(prototype, 'breakpointsEnabled');
  if (typeof prototype.load !== 'function' || typeof removeAll !== 'function' || typeof set !== 'function' || typeof update !== 'function' || typeof enable !== 'function' || !enabled?.get || !enabled?.set || !enabled.configurable || !URI || !DebugExceptionBreakpoint) throw Error('Review the retained breakpoint restore contract.');
  const matchesException = require('@theia/debug/lib/browser/breakpoint/breakpoint-marker').ExceptionBreakpoint.matches;
  breakpointRestores.add(prototype);
  if (typeof prototype.doUpdateExceptionBreakpointVisibility !== 'function') throw Error('Review the exception breakpoint visibility contract.');
  prototype.doUpdateExceptionBreakpointVisibility = function(sessionId) {
    // A different adapter must not remove stored filters from the next save.
    // The debug view and protocol still filter by the active session identity.
    for (const bp of this.exceptionBreakpoints) {
      if (bp.isEnabledForSession(sessionId)) bp.setPersistentVisibility(true);
    }
  };
  const markExceptionEdit = (bp, field) => { let edits = exceptionEdits.get(bp); if (!edits) { edits = new Set(); exceptionEdits.set(bp, edits); } edits.add(field); };
  prototype.enableBreakpoint = function(bp, value) { if (this.exceptionBreakpoints.includes(bp)) markExceptionEdit(bp, 'enabled'); return enable.call(this, bp, value); };
  prototype.updateBreakpoint = function(bp, values) {
    if (!this.exceptionBreakpoints.includes(bp) || !values || !Object.hasOwn(values, 'condition')) return update.call(this, bp, values);
    markExceptionEdit(bp, 'condition');
    // Exception conditions live on the marker itself, whereas source and
    // function conditions are stored in raw DAP breakpoint fields.
    const { condition, ...rest } = values; bp.origin.condition = condition;
    if (Object.keys(rest).length) return update.call(this, bp, rest);
    this.fireBreakpointChanged(bp);
  };
  prototype.removeBreakpoints = function(...args) { breakpointClears.set(this, (breakpointClears.get(this) || 0) + 1); return removeAll.apply(this, args); };
  prototype.setBreakpoints = function(uri, values) {
    if (Array.isArray(values) && values.length === 0) { let files = breakpointEmptyFiles.get(this); if (!files) { files = new Map(); breakpointEmptyFiles.set(this, files); } files.set(uri.toString(), (files.get(uri.toString()) || 0) + 1); }
    return set.call(this, uri, values);
  };
  const kinds = [['functionBreakpoints','setFunctionBreakpoints'], ['instructionBreakpoints','setInstructionBreakpoints'], ['dataBreakpoints','setDataBreakpoints']];
  const setters = new Map();
  for (const [kind, name] of kinds) {
    const original = prototype[name]; if (typeof original !== 'function') throw Error('Review the retained breakpoint restore contract.'); setters.set(kind, original);
    prototype[name] = function(values) {
      if (Array.isArray(values) && values.length === 0) { let empty = breakpointEmptyKinds.get(this); if (!empty) { empty = new Map(); breakpointEmptyKinds.set(this, empty); } empty.set(kind, (empty.get(kind) || 0) + 1); }
      return original.call(this, values);
    };
  }
  if (typeof prototype.enableAllBreakpoints !== 'function' || typeof prototype.doEnableBreakpoint !== 'function') throw Error('Review the retained breakpoint enable contract.');
  prototype.enableAllBreakpoints = function(value) {
    breakpointBulkEnable.set(this, value);
    for (const uriString of this.getUris()) {
      const uri = new URI(uriString), breakpoints = this.getBreakpoints(uri); let changed = false;
      for (const bp of breakpoints) if (this.doEnableBreakpoint(bp, value)) changed = true;
      if (changed) { this.fireOnDidChangeMarkers(uri); this.onDidChangeBreakpointsEmitter.fire({ uri, added: [], removed: [], changed: [...breakpoints] }); }
    }
    for (const [kind, uriName, emitterName] of [['functionBreakpoints','FUNCTION_URI','onDidChangeFunctionBreakpointsEmitter'], ['instructionBreakpoints','INSTRUCTION_URI','onDidChangeInstructionBreakpointsEmitter'], ['dataBreakpoints','DATA_URI','onDidChangeDataBreakpointsEmitter']]) {
      let changed = false; for (const bp of this[kind]) if (bp.origin.enabled !== value) { bp.origin.enabled = value; changed = true; }
      if (changed) { const uri = this.constructor[uriName]; this.fireOnDidChangeMarkers(uri); this[emitterName].fire({ uri, added: [], removed: [], changed: [...this[kind]] }); }
    }
  };
  Object.defineProperty(prototype, 'breakpointsEnabled', { ...enabled, set(value) { breakpointEnabledChanges.set(this, (breakpointEnabledChanges.get(this) || 0) + 1); return enabled.set.call(this, value); } });
  prototype.load = async function() {
    const token = {}, clearedBeforeLoad = breakpointClears.has(this), clearVersion = breakpointClears.get(this) || 0, enabledVersion = breakpointEnabledChanges.get(this) || 0;
    const emptyBefore = new Map(breakpointEmptyFiles.get(this) || []), kindsBefore = new Map(breakpointEmptyKinds.get(this) || []), baseline = new Map(), categoryBaseline = new Map();
    for (const uri of this.getUris()) baseline.set(uri, new Set(this.getBreakpoints(new URI(uri)).map(bp => bp.id)));
    for (const [kind] of [...kinds, ['exceptionBreakpoints']]) categoryBaseline.set(kind, new Set(this[kind].map(bp => bp.id)));
    latestBreakpointLoad.set(this, token);
    const data = await this.storage.getData('breakpoints', { breakpointsEnabled: true, breakpoints: {} });
    const current = () => latestBreakpointLoad.get(this) === token;
    const restoreOrdinary = () => !clearedBeforeLoad && (breakpointClears.get(this) || 0) === clearVersion;
    if (!current()) return;
    if (!breakpointEnabledChanges.has(this) && enabledVersion === 0) this._breakpointsEnabled = data.breakpointsEnabled;
    for (const value in data.breakpoints) {
      if (!current()) return;
      if (!restoreOrdinary()) break;
      // An explicit empty list is a user clear, including when no restored
      // breakpoint was visible yet. Do not resurrect saved items for it.
      if ((breakpointEmptyFiles.get(this)?.get(value) || 0) !== (emptyBefore.get(value) || 0)) continue;
      const uri = new URI(value), live = this.getBreakpoints(uri), liveIds = new Set(live.map(bp => bp.id)), removed = new Set([...(baseline.get(value) || [])].filter(id => !liveIds.has(id)));
      const positions = new Set(live.map(bp => `${bp.origin.raw.line}:${bp.origin.raw.column ?? 0}`));
      const saved = data.breakpoints[value].filter(bp => !removed.has(bp.id) && !liveIds.has(bp.id) && !positions.has(`${bp.raw.line}:${bp.raw.column ?? 0}`)).map(bp => breakpointBulkEnable.has(this) ? { ...bp, enabled: breakpointBulkEnable.get(this) } : bp);
      set.call(this, uri, [...saved, ...live.map(bp => bp.origin)]);
    }
    if (!current()) return;
    for (const [kind] of kinds) {
      if (!current()) return;
      if (!restoreOrdinary()) break;
      if (!data[kind] || (breakpointEmptyKinds.get(this)?.get(kind) || 0) !== (kindsBefore.get(kind) || 0)) continue;
      const live = this[kind], ids = new Set(live.map(bp => bp.id)), removed = new Set([...categoryBaseline.get(kind)].filter(id => !ids.has(id)));
      setters.get(kind).call(this, [...data[kind].filter(bp => !ids.has(bp.id) && !removed.has(bp.id)).map(bp => breakpointBulkEnable.has(this) ? { ...bp, enabled: breakpointBulkEnable.get(this) } : bp), ...live.map(bp => bp.origin)]);
    }
    if (current() && data.exceptionBreakpoints) {
      const live = this.exceptionBreakpoints, ids = new Set(live.map(bp => bp.id)), removed = new Set([...categoryBaseline.get('exceptionBreakpoints')].filter(id => !ids.has(id)));
      const saved = data.exceptionBreakpoints.filter(bp => !ids.has(bp.id) && !removed.has(bp.id)), restored = [];
      for (const bp of saved) {
        const candidates = live.filter(value => matchesException(value.origin.raw, bp.raw));
        const duplicates = saved.filter(value => matchesException(value.raw, bp.raw));
        if (candidates.length === 1 && duplicates.length === 1) {
          const existing = candidates[0];
          // Preserve the active session-bound object; a deliberate edit made
          // during loading has priority over the older stored configuration.
          const edits = exceptionEdits.get(existing);
          if (!edits?.has('enabled')) existing.origin.enabled = bp.enabled;
          if (!edits?.has('condition')) existing.origin.condition = bp.condition;
          existing.setPersistentVisibility(true);
        } else {
          const entry = DebugExceptionBreakpoint.create(bp, this.getBreakpointOptions());
          // Stored entries were visible when saved; retain them even if no
          // debug session starts before the next workspace save.
          entry.setPersistentVisibility(true);
          restored.push(entry);
        }
      }
      this.exceptionBreakpoints = [...restored, ...live];
      this.fireOnDidChangeMarkers(this.constructor.EXCEPTION_URI);
    }
  };
}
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
    if (watchRestores.has(prototype) || breakpointRestores.has(prototype)) {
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
  guardExceptionSession(require('@theia/debug/lib/browser/debug-session').DebugSession.prototype);
  const breakpoint = require('@theia/debug/lib/browser/breakpoint/breakpoint-manager').BreakpointManager.prototype;
  guardBreakpointRestore(breakpoint, require('@theia/core/lib/common/uri').default, require('@theia/debug/lib/browser/view/debug-exception-breakpoint').DebugExceptionBreakpoint); trackLoad(breakpoint);
  const watch = require('@theia/debug/lib/browser/debug-watch-manager').DebugWatchManager.prototype;
  guardWatchRestore(watch); trackLoad(watch);
  const configuration = require('@theia/debug/lib/browser/debug-configuration-manager').DebugConfigurationManager.prototype;
  guardConfigurationRestore(configuration, require('@theia/debug/lib/browser/debug-session-options').DebugSessionOptions);
  trackLoad(configuration); trackConfigurationSave(configuration);
}
module.exports = { trackLoad, trackConfigurationSave, guardConfigurationRestore, guardWatchRestore, guardBreakpointRestore, guardExceptionSession, persistDebugState, install };
