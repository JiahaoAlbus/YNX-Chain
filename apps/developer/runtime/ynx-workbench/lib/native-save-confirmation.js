'use strict';
const { Minimatch } = require('minimatch');
const { FileUri } = require('@theia/core/lib/common/file-uri');
const { readProjectContext } = require('./bounded-project-context');
const { acquireNativeWatch } = require('./native-watch-readiness');

// The pinned framework save command starts the save service without awaiting
// it. Native callers need the original completion before acknowledging Save.
const installed = new WeakSet();
const installedAll = new WeakSet();
const installedDebug = new WeakSet();
const installedDebugTask = new WeakSet();
const installedFileWatch = new WeakSet();
const debugFileBindings = new WeakMap();
function installFileWatchGuard(prototype) {
  if (installedFileWatch.has(prototype)) return;
  if (typeof prototype.doWatch !== 'function') throw Error('Review the file watcher contract.');
  const original = prototype.doWatch;
  prototype.doWatch = async function(resource, ...args) {
    try { return await original.call(this, resource, ...args); }
    catch (error) {
      if (resource?.scheme === 'file') {
        try { Promise.resolve(this.watcherErrorHandler?.handleError()).catch(() => {}); } catch {}
      }
      throw error;
    }
  };
  installedFileWatch.add(prototype);
}
function bindDebugFileChanges(manager, fileService, contextApi) {
  if (!manager || typeof fileService?.onDidFilesChange !== 'function') throw Error('File change observation is unavailable.');
  const previous = debugFileBindings.get(manager); if (previous) previous.active = false;
  const binding = { fileService, contextApi, watcherErrorHandler: fileService.watcherErrorHandler, active: true }; debugFileBindings.set(manager, binding);
  return () => { binding.active = false; if (debugFileBindings.get(manager) === binding) debugFileBindings.delete(manager); };
}
function installDebugTaskGuard(prototype, isDirty, getSaveable) {
  if (installedDebugTask.has(prototype)) return;
  if (typeof prototype.runTask !== 'function' || typeof isDirty !== 'function' || typeof getSaveable !== 'function') throw Error('Review the debug prelaunch task contract.');
  const original = prototype.runTask; installedDebugTask.add(prototype);
  prototype.runTask = async function(...args) {
    // Theia calls runTask even without a configured pre-launch task. There is
    // no task interval to observe in that case; preserve its normal shortcut.
    if (args[2] !== true || !args[1]) return original.apply(this, args);
    const before = this.shell?.widgets;
    if (!Array.isArray(before)) throw Error('Editor save state is unavailable.');
    const prior = new Map(before.map(widget => [widget, isDirty(widget)]));
    const observers = [], observed = new Set(), resources = new Map(); let changed = false, result, failed = false, failure, observationFailed = false, observationFailure, nativeFence = false, taskDispatched = false;
    try {
      const observe = (widget, added) => {
        if (added && isDirty(widget)) changed = true;
        const uri = widget?.editor?.uri;
        if (added && nativeFence && taskDispatched && uri?.scheme === 'file' && !resources.has(uri.toString())) changed = true;
        if (uri && typeof uri.toString === 'function') resources.set(uri.toString(), uri);
        const saveable = getSaveable(widget);
        if (typeof saveable?.onContentChanged !== 'function' || observed.has(saveable)) return;
        observed.add(saveable);
        const observer = saveable.onContentChanged(() => { changed = true; });
        if (typeof observer?.dispose !== 'function') throw Error('Editor change observation is unavailable.');
        observers.push(observer);
      };
      for (const widget of new Set(before)) observe(widget, false);
      if (typeof this.shell?.onDidAddWidget !== 'function') throw Error('Editor change observation is unavailable.');
      const added = this.shell.onDidAddWidget(widget => {
        try { observe(widget, true); }
        catch (error) { if (!observationFailed) { observationFailed = true; observationFailure = error; } }
      });
      if (typeof added?.dispose !== 'function') throw Error('Editor change observation is unavailable.');
      observers.unshift(added);
      const current = this.shell.widgets;
      if (!Array.isArray(current)) throw Error('Editor save state is unavailable.');
      for (const widget of current) if (!prior.has(widget)) observe(widget, true);
      const binding = debugFileBindings.get(this);
      if (!binding?.active) throw Error('File change observation is unavailable.');
      const fileObserver = binding.fileService.onDidFilesChange(event => {
        try {
          if (typeof event?.contains !== 'function') throw Error('Invalid file change event.');
          for (const uri of resources.values()) if (event.contains(uri)) { changed = true; break; }
        } catch (error) { if (!observationFailed) { observationFailed = true; observationFailure = error; } }
      });
      if (typeof fileObserver?.dispose !== 'function') throw Error('File change observation is unavailable.');
      observers.unshift(fileObserver);
      const assertWatcher = () => {
        if (resources.size && (!binding.watcherErrorHandler || binding.fileService.watcherErrorHandler !== binding.watcherErrorHandler || binding.watcherErrorHandler.watchHandlesExhausted !== false))
          throw Error('The original file watcher is unavailable or reported an error.');
        for (const uri of resources.values()) {
          if (uri.scheme !== 'file') continue;
          if (typeof binding.fileService.resolveWatcherExcludes !== 'function') throw Error('File watcher exclusions are unavailable.');
          const resolved = binding.fileService.resolveWatcherExcludes(uri, []);
          if (!Array.isArray(resolved) || resolved.some(pattern => typeof pattern !== 'string')) throw Error('File watcher exclusions are unavailable.');
          const patterns = [...resolved];
          // A preference change does not rewrite existing subscriptions. The
          // open file may still use its earlier exclusions, or be covered by
          // a recursive parent's earlier watcher.
          const active = binding.fileService.activeWatchers;
          if (active instanceof Map) for (const entry of active.values()) {
            if (entry?.resource?.toString() !== uri.toString()) continue;
            const visited = new Set(); let current = entry;
            while (current) {
              if (visited.has(current)) throw Error('File watcher exclusions are unavailable.');
              visited.add(current);
              const prior = current.options?.excludes;
              if (!Array.isArray(prior) || prior.some(pattern => typeof pattern !== 'string')) throw Error('File watcher exclusions are unavailable.');
              patterns.push(...prior); current = current.subsumingParent;
            }
          }
          const matchers = patterns.map(pattern => new Minimatch(pattern, { dot: true }));
          let file = FileUri.fsPath(uri);
          while (file) {
            if (matchers.some(matcher => matcher.match(file))) {
              const message = 'An open source file is excluded from file monitoring. Review files.watcherExclude and reopen the file before running the pre-launch task.';
              try { Promise.resolve(this.messageService?.warn(message)).catch(() => {}); } catch {}
              throw Error(message);
            }
            const slash = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
            if (slash <= 0) break;
            file = file.slice(0, slash);
          }
        }
      };
      assertWatcher();
      let originalContext; const watches = new Map();
      const readContext = () => readProjectContext(binding.contextApi, 1000);
      const sameContext = value => value && ['mode', 'platform', 'workspace', 'workspaceUri', 'projectId', 'instanceId'].every(key => value[key] === originalContext[key]);
      if (binding.contextApi) {
        originalContext = await readContext();
        if (!binding.active) throw Error('File change observation is unavailable.');
        if (!originalContext || !['local', 'hosted'].includes(originalContext.mode)) throw Error('The original project context is unavailable.');
        if (originalContext.mode === 'local' && typeof originalContext.platform !== 'string') throw Error('The original project context is unavailable.');
        nativeFence = originalContext.mode === 'local' && originalContext.platform === 'darwin';
        if (nativeFence) {
          if (typeof originalContext.workspace !== 'string' || typeof originalContext.instanceId !== 'string') throw Error('The original project context is unavailable.');
          for (const uri of resources.values()) if (uri.scheme === 'file' && !watches.has(uri.toString())) {
            const watch = await acquireNativeWatch(binding.fileService, uri); watches.set(uri.toString(), watch); observers.unshift(watch);
          }
          if (!binding.active || !sameContext(await readContext())) throw Error('The original project context changed before the pre-launch task.');
          for (const uri of resources.values()) if (uri.scheme === 'file' && !watches.has(uri.toString())) throw Error('The original file watch identity changed.');
          for (const watch of watches.values()) watch.verify();
          assertWatcher();
        }
      }
      taskDispatched = true;
      result = await original.apply(this, args);
      if (result === true) {
        if (!binding.active) throw Error('File change observation is unavailable.');
        if (nativeFence) {
          if (!sameContext(await readContext())) throw Error('The original project context changed during the pre-launch task.');
          for (const watch of watches.values()) watch.verify();
        }
        assertWatcher();
        if (observationFailed) throw Error('Editor change observation is unavailable.', { cause: observationFailure });
        const after = this.shell?.widgets;
        if (!Array.isArray(after)) throw Error('Editor save state is unavailable.');
        if (changed || [...before, ...after].some(widget => isDirty(widget) && !prior.get(widget))) {
          try { Promise.resolve(this.messageService?.warn('An editor changed while the pre-launch task ran. Debugging did not start; review the task and editor before retrying.')).catch(() => {}); } catch {}
          result = false;
        }
      }
    } catch (error) { failed = true; failure = error; }
    const cleanup = [];
    for (const observer of observers) try { observer.dispose(); } catch (error) { cleanup.push(error); }
    if (failed) {
      if (cleanup.length) throw new AggregateError([failure, ...cleanup], 'Pre-launch task and editor observation cleanup failed.', { cause: failure });
      throw failure;
    }
    if (cleanup.length) throw new AggregateError(cleanup, 'Editor observation cleanup failed.');
    return result;
  };
}
function createDebugLaunchObservation(manager, isDirty, getSaveable) {
  const observers = [], seen = new Set(); let changed = false, observationFailed = false, observationFailure, armed = false;
  const observe = widget => {
    const saveable = getSaveable?.(widget);
    if (!saveable || seen.has(saveable) || typeof saveable.onContentChanged !== 'function') return;
    seen.add(saveable);
    const observer = saveable.onContentChanged(() => { changed = true; });
    if (typeof observer?.dispose !== 'function') throw Error('Editor change observation is unavailable.');
    observers.push(observer);
  };
  return {
    arm() {
      const before = manager.shell?.widgets;
      if (!Array.isArray(before)) throw Error('Editor save state is unavailable.');
      for (const widget of before) observe(widget);
      if (typeof manager.shell.onDidAddWidget === 'function') {
        const observer = manager.shell.onDidAddWidget(widget => { try { observe(widget); if (isDirty(widget)) changed = true; } catch (error) { if (!observationFailed) { observationFailed = true; observationFailure = error; } } });
        if (typeof observer?.dispose !== 'function') throw Error('Editor change observation is unavailable.');
        observers.push(observer);
      }
      const current = manager.shell?.widgets;
      if (!Array.isArray(current)) throw Error('Editor save state is unavailable.');
      for (const widget of current) { observe(widget); if (!before.includes(widget) && isDirty(widget)) changed = true; }
      armed = true;
    },
    permitted() {
      if (!armed || observationFailed) throw Error('Editor change observation is unavailable.', { cause: observationFailure });
      const widgets = manager.shell?.widgets;
      if (!Array.isArray(widgets)) throw Error('Editor save state is unavailable.');
      if (!changed && !widgets.some(widget => isDirty(widget))) return true;
      try { Promise.resolve(manager.messageService?.warn('Editor changes appeared after the debug save. Save them before starting debug.')).catch(() => {}); } catch {}
      return false;
    },
    cleanup() { const failures=[]; for(const observer of observers) try{observer.dispose();}catch(error){failures.push(error);} return failures; },
  };
}
function installDebugSaveAll(prototype, isDirty, getSaveable) {
  if (installedDebug.has(prototype)) return;
  if (typeof prototype.saveAll !== 'function' || typeof isDirty !== 'function') throw Error('Review the debug save confirmation contract.');
  const original = prototype.saveAll; installedDebug.add(prototype);
  prototype.saveAll = async function(...args) {
    const before = this.shell?.widgets;
    if (!Array.isArray(before)) throw Error('Editor save state is unavailable.');
    const saved = await original.apply(this, args);
    const notify = () => { try { Promise.resolve(this.messageService?.warn('Some editor changes remain unsaved. Save or close them before starting debug.')).catch(() => {}); } catch {} };
    if (saved !== true) { notify(); return saved; }
    const after = this.shell?.widgets;
    if (!Array.isArray(after)) throw Error('Editor save state is unavailable.');
    if ([...before, ...after].some(widget => isDirty(widget))) {
      notify();
      return false;
    }
    return true;
  };
  const resolve = prototype.resolveConfiguration;
  if (typeof resolve === 'function') prototype.resolveConfiguration = async function(options, ...args) {
    const requiresSave = !options?.configuration?.parentSessionId && !options?.configuration?.suppressSaveBeforeStart;
    if (!requiresSave) return resolve.call(this, options, ...args);
    const observers = [], observed = new Set(); let changed = false, observationFailure, observationFailed = false;
    const observe = widget => {
      const saveable = getSaveable?.(widget);
      if (!saveable || observed.has(saveable) || typeof saveable.onContentChanged !== 'function') return;
      observed.add(saveable);
      const observer = saveable.onContentChanged(() => { changed = true; });
      if (typeof observer?.dispose !== 'function') throw Error('Editor change observation is unavailable.');
      observers.push(observer);
    };
    let result, failure, failed = false;
    try {
      const before = this.shell?.widgets;
      if (!Array.isArray(before)) throw Error('Editor save state is unavailable.');
      for (const widget of before) observe(widget);
      if (typeof this.shell.onDidAddWidget === 'function') {
        const observer = this.shell.onDidAddWidget(widget => { try { observe(widget); if (isDirty(widget)) changed = true; } catch (error) { if (!observationFailed) { observationFailed = true; observationFailure = error; } } });
        if (typeof observer?.dispose !== 'function') throw Error('Editor change observation is unavailable.');
        observers.push(observer);
      }
      const current = this.shell?.widgets;
      if (!Array.isArray(current)) throw Error('Editor save state is unavailable.');
      for (const widget of current) { observe(widget); if (!before.includes(widget) && isDirty(widget)) changed = true; }
      result = await resolve.call(this, options, ...args);
      if (observationFailed) throw Error('Editor change observation is unavailable.', { cause: observationFailure });
    } catch (error) {
      failed = true; failure = error;
    } finally {
      const cleanup = [];
      for (const observer of observers) try { observer.dispose(); } catch (error) { cleanup.push(error); }
      if (cleanup.length) throw new AggregateError(failed ? [failure, ...cleanup] : cleanup, 'Debug configuration observation cleanup failed.', failed ? { cause: failure } : undefined);
    }
    if (failed) throw failure;
    if (!requiresSave || !result?.configuration) return result;
    const widgets = this.shell?.widgets;
    if (!Array.isArray(widgets)) throw Error('Editor save state is unavailable.');
    if (changed || widgets.some(widget => isDirty(widget))) {
      try { Promise.resolve(this.messageService?.warn('Editor changes appeared after the debug save. Save them before starting debug.')).catch(() => {}); } catch {}
      return undefined;
    }
    return result;
  };
  const start = prototype.startConfiguration;
  if (typeof start === 'function') prototype.startConfiguration = async function(options, ...args) {
    if (options?.configuration?.parentSessionId || options?.configuration?.suppressSaveBeforeStart) return start.call(this, options, ...args);
    const manager = this, observation = createDebugLaunchObservation(this, isDirty, getSaveable);
    // The wrapper is per launch: callbacks and the service itself retain the
    // original manager identity, while only this call's task and dispatch are
    // checked. Concurrent launches do not share observation state.
    const scoped = new Proxy(manager, { get(target, key) {
      if (key === 'saveAll') return async (...values) => { const saved = await target.saveAll(...values); if (saved === true) observation.arm(); return saved; };
      if (key === 'runTask') return async (...values) => { if (!observation.permitted()) return false; const result = await target.runTask(...values); if (!result) return result; return observation.permitted() ? result : false; };
      if (key === 'debug') return { createDebugSession: (...values) => { if (!observation.permitted()) throw Error('Editor changes appeared after the debug save.'); return target.debug.createDebugSession(...values); } };
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    let result, failure, failed = false;
    try { result = await start.call(scoped, options, ...args); } catch (error) { failed = true; failure = error; }
    const cleanup = observation.cleanup();
    if (cleanup.length) throw new AggregateError(failed ? [failure, ...cleanup] : cleanup, 'Debug launch observation cleanup failed.', failed ? { cause: failure } : undefined);
    if (failed) throw failure;
    return result;
  };
  const compound = prototype.startCompound;
  if (typeof compound === 'function') prototype.startCompound = async function(options, ...args) {
    if (!options?.compound?.preLaunchTask) return compound.call(this, options, ...args);
    const manager = this, observation = createDebugLaunchObservation(this, isDirty, getSaveable);
    let requiresSave = false, armed = false;
    const scoped = new Proxy(manager, { get(target, key) {
      if (key === 'getCompoundConfigurations') return (...values) => {
        const configurations = target.getCompoundConfigurations(...values);
        requiresSave = configurations.some(value => !value?.configuration?.parentSessionId && !value?.configuration?.suppressSaveBeforeStart);
        return configurations;
      };
      if (key === 'runTask') return async (...values) => {
        if (requiresSave) { if (await target.saveAll() !== true) return false; observation.arm(); armed = true; if (!observation.permitted()) return false; }
        const result = await target.runTask(...values);
        if (!result || !armed) return result;
        return observation.permitted() ? result : false;
      };
      if (key === 'startConfiguration') return (...values) => {
        if (armed && !observation.permitted()) return Promise.resolve(undefined);
        if (!armed) return target.startConfiguration(...values);
        // A child can await its own configuration or confirmation after the
        // shared build. Keep the compound's original input observation active
        // up to that child's dispatch, including children that skip saving.
        const child = new Proxy(target, { get(owner, childKey) {
          if (childKey === 'runTask') return async (...taskArgs) => { if (!observation.permitted()) return false; const result = await owner.runTask(...taskArgs); if (!result) return result; return observation.permitted() ? result : false; };
          if (childKey === 'debug') return { createDebugSession: (...sessionArgs) => { if (!observation.permitted()) throw Error('Editor changes appeared after the compound pre-launch task.'); return owner.debug.createDebugSession(...sessionArgs); } };
          const value = Reflect.get(owner, childKey, owner); return typeof value === 'function' ? value.bind(owner) : value;
        } });
        return target.startConfiguration.call(child, ...values);
      };
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    let result, failure, failed = false;
    try { result = await compound.call(scoped, options, ...args); } catch (error) { failed = true; failure = error; }
    const cleanup = observation.cleanup();
    if (cleanup.length) throw new AggregateError(failed ? [failure, ...cleanup] : cleanup, 'Compound debug observation cleanup failed.', failed ? { cause: failure } : undefined);
    if (failed) throw failure;
    return result;
  };
}
function installSaveAll(prototype, isDirty) {
  if (installedAll.has(prototype)) return;
  if (typeof prototype.saveAll !== 'function' || typeof isDirty !== 'function') throw Error('Review the framework save-all confirmation contract.');
  const original = prototype.saveAll; installedAll.add(prototype);
  prototype.saveAll = async function(options) {
    const before = this.widgets;
    const originalEditors = before.filter(widget => isDirty(widget)).map(widget => ({ widget, editor: widget?.editor, document: widget?.editor?.document }));
    await original.call(this, options);
    if (originalEditors.some(({widget, editor, document}) => widget?.isDisposed || editor && (widget.editor !== editor || editor.document !== document)) ||
        [...before, ...this.widgets].some(widget => isDirty(widget))) throw Error('Some original editor changes remain unconfirmed.');
    return true;
  };
}
function install(prototype, isDirty) {
  if (!prototype) {
    prototype = require('@theia/core/lib/browser/common-frontend-contribution').CommonFrontendContribution.prototype;
    isDirty = require('@theia/core/lib/browser/saveable').Saveable.isDirty;
    installSaveAll(require('@theia/core/lib/browser/shell/application-shell').ApplicationShell.prototype, isDirty);
    installDebugSaveAll(require('@theia/debug/lib/browser/debug-session-manager').DebugSessionManager.prototype, isDirty, require('@theia/core/lib/browser/saveable').Saveable.get);
    installDebugTaskGuard(require('@theia/debug/lib/browser/debug-session-manager').DebugSessionManager.prototype, isDirty, require('@theia/core/lib/browser/saveable').Saveable.get);
    installFileWatchGuard(require('@theia/filesystem/lib/browser/file-service').FileService.prototype);
  }
  if (installed.has(prototype)) return;
  if (typeof prototype.save !== 'function' || typeof isDirty !== 'function') throw Error('Review the framework save confirmation contract.');
  installed.add(prototype);
  prototype.save = async function(options) {
    const widget = this.shell.currentWidget;
    const editor = widget?.editor, document = editor?.document;
    const saved = await this.saveResourceService.save(widget, options);
    if (this.shell.currentWidget !== widget || widget?.isDisposed ||
        editor && (widget.editor !== editor || editor.document !== document) || isDirty(widget))
      throw Error('The original editor still has unconfirmed changes.');
    return saved;
  };
}
module.exports = { install, installSaveAll, installDebugSaveAll, installDebugTaskGuard, installFileWatchGuard, bindDebugFileChanges };
