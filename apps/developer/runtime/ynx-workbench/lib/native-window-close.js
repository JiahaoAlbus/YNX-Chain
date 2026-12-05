// The native host asks the normal framework shutdown service to resolve dirty
// editors and extension vetoes before destroying its window or backend.
function storeCloseLayout(layout, application) {
  if (!layout?.storeLayout) return;
  if (!layout.logger || typeof layout.storePerspectiveLayouts !== 'function') return layout.storeLayout(application);
  // The pinned Theia restorer logs and swallows synchronous serialization
  // failures, then can clear previously saved layouts. Keep its normal
  // serializer and storage calls, but propagate those errors during close.
  const facade = Object.create(layout), logger = layout.logger;
  let serializing = true;
  const guardedLogger = Object.create(logger);
  for (const level of ['warn', 'error']) Object.defineProperty(guardedLogger, level, { value(...args) {
    logger[level]?.(...args);
    if (serializing) throw args[1] ?? Error(String(args[0]));
  } });
  Object.defineProperty(facade, 'logger', { value: guardedLogger });
  try { return layout.storeLayout.call(facade, application); }
  finally { serializing = false; }
}
class NativeWindowClose {
  constructor(windows, target = window, layout, storage, persistDebugState, getDebugManager, debugStopTimeout = 5000, context, flushDrafts, contextTimeoutMs = 1000, retryDelayMs = 1000, closeTimeoutMs = 55000, checkCloseSafety, notifyFailure) { Object.assign(this, { windows, target, layout, storage, persistDebugState, getDebugManager, debugStopTimeout, context, flushDrafts, contextTimeoutMs, retryDelayMs, closeTimeoutMs, checkCloseSafety, notifyFailure }); this.debugStops = new WeakMap(); this.retryCount = 0; }
  onStart(application) {
    if(this.stopped || this.close) return;
    if(this.starting) return this.starting;
    if(this.retryTimer !== undefined) { clearTimeout(this.retryTimer); this.retryTimer = undefined; }
    const bridge = this.target.webkit?.messageHandlers?.ynxLocalWorkbench;
    if (bridge) return this.install(application, bridge);
    if (!this.target.chrome?.webview || !this.context) return;
    const readContext = async () => {
      const value = await require('./bounded-project-context').readProjectContext(this.context, this.contextTimeoutMs);
      if (value?.mode === 'hosted' || value?.mode === 'core' || value?.mode === 'local' && typeof value.platform === 'string' && value.platform) return value;
      throw Error('Original Windows project context is invalid.');
    };
    const starting = Promise.resolve().then(readContext).catch(error => {
      if (this.stopped) throw error;
      return readContext();
    }).then(value => {
      if (!this.stopped && value?.mode === 'local' && value.platform === 'win32') this.install(application);
    });
    this.starting = starting;
    void starting.then(() => {
      if (this.starting === starting) this.starting = undefined;
      this.retryCount = 0;
    }, () => {
      if (this.starting === starting) this.starting = undefined;
      if (this.stopped || this.close || this.retryTimer !== undefined) return;
      const delay = Math.min(this.retryDelayMs * 2 ** Math.min(this.retryCount++, 10), 30000);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        if (!this.stopped) Promise.resolve(this.onStart(application)).catch(() => {});
      }, delay);
    });
    return starting;
  }
  install(application, bridge) {
    this.initialized = this.layoutReady === true;
    this.canStoreLayout = this.layout?.shouldStoreLayout !== false;
    // Closing an editor during startup must not replace its saved layout with
    // the still-empty shell. The framework also stores layout on shutdown.
    if (this.layout && !this.initialized) this.layout.shouldStoreLayout = false;
    const { StopReason } = require('@theia/core/lib/common/frontend-application-state');
    this.close = async (requestId, nativeGate = false) => {
      if(this.stopped) return false;
      if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId)) return;
      if (bridge && nativeGate === true && this.pendingClose && this.pendingClose.requestId !== requestId) {
        bridge.postMessage({ action: 'close-result', requestId, accepted: false }); return false;
      }
      if (!this.pendingClose) {
        const entry = { expired: false, previousAllowVetoes: this.windows.allowVetoes, requestId, guarded: !!bridge && nativeGate === true };
        const notify = reason => {
          if (this.stopped || entry.notified) return;
          entry.notified = true;
          try { Promise.resolve(this.notifyFailure?.(reason)).catch(() => {}); } catch { /* Notification must not alter the close decision. */ }
        };
        let expire;
        const deadline = new Promise(resolve => { expire = resolve; });
        entry.expire = () => {
          if (entry.expired) return;
          entry.expired = true; clearTimeout(entry.timer);
          notify('timeout');
          if (entry.phaseResolve) { const reply = entry.phaseResolve; entry.phaseResolve = undefined; reply(false); }
          if (typeof entry.previousAllowVetoes === 'boolean') this.windows.allowVetoes = entry.previousAllowVetoes;
          expire(false);
        };
        entry.pause = () => { clearTimeout(entry.timer); entry.timer = undefined; };
        entry.arm = () => { entry.pause(); entry.timer = setTimeout(entry.expire, this.closeTimeoutMs); };
        entry.operation = (async () => {
        let committed = false, verifyDebugState;
        try {
          const current=()=>{if(this.stopped || entry.expired)throw Error('The original window close is no longer active.');};
          if (this.flushDrafts) { await this.flushDrafts(); current(); }
          if (this.initialized) { await storeCloseLayout(this.layout, application); current(); } await this.storage?.flush?.(); current();
          // A guarded host pauses its own deadline before acknowledging this
          // phase. Without that acknowledgement, never open a late prompt.
          if (entry.guarded) {
            const permit = new Promise(resolve => { entry.phaseResolve = resolve; });
            bridge.postMessage({ action: 'close-phase', requestId: entry.requestId, phase: 'interactive' });
            if (!await permit) throw Error('Native close confirmation was not acknowledged.');
            current();
          }
          // The shutdown service may be waiting for a person's save/discard
          // decision. Timing out cannot cancel that interactive decision.
          entry.pause();
          let safe;
          try { safe = await this.windows.isSafeToShutDown(StopReason.Close); }
          finally {
            try { if (entry.guarded && !this.stopped) bridge.postMessage({ action: 'close-phase', requestId: entry.requestId, phase: 'background' }); }
            finally { if (!entry.expired && !this.stopped) entry.arm(); }
          }
          current();
          if (!safe) return false;
          verifyDebugState = await this.persistDebugState?.(current); current();
          const verifyDebug = () => { if (typeof verifyDebugState === 'function') verifyDebugState(); };
          if (this.initialized) { await storeCloseLayout(this.layout, application); current(); }
          if (this.flushDrafts) { await this.flushDrafts(); current(); }
          await this.storage?.flush?.(); current(); verifyDebug(); this.checkCloseSafety?.();
          await this.stopDebugSessions(current); current(); verifyDebug(); this.checkCloseSafety?.();
          committed = true;
        } catch { if (!entry.expired) notify('failed'); }
        finally {
          try { verifyDebugState?.dispose?.(); }
          catch { committed = false; if (!entry.expired) notify('failed'); }
          // DefaultWindowService consumes its veto permission on approval.
          // Persistence is part of this same close transaction: if it fails,
          // continued editing must receive the ordinary dirty-file veto again.
          if (!committed && typeof entry.previousAllowVetoes === 'boolean') this.windows.allowVetoes = entry.previousAllowVetoes;
        }
        return committed;
        })();
        entry.arm();
        entry.reply = Promise.race([entry.operation, deadline]); this.pendingClose = entry;
        void entry.operation.then(() => { clearTimeout(entry.timer); if (this.pendingClose === entry) this.pendingClose = undefined; }, () => { clearTimeout(entry.timer); if (this.pendingClose === entry) this.pendingClose = undefined; });
      }
      const pending = this.pendingClose;
      const accepted = await pending.reply;
      if(this.stopped) return false;
      if (bridge) bridge.postMessage({ action: 'close-result', requestId, accepted: accepted === true });
      return accepted === true;
    };
    if (bridge) {
      this.phaseAck = requestId => {
        const entry = this.pendingClose;
        if (!entry || !entry.guarded || entry.expired || entry.requestId !== requestId || !entry.phaseResolve) return false;
        const reply = entry.phaseResolve; entry.phaseResolve = undefined; reply(true); return true;
      };
      this.target.__ynxLocalCloseGateAck = this.phaseAck;
      this.target.__ynxLocalWorkbenchClose = this.close;
    }
    else this.target.__ynxWindowsWorkbenchClose = this.close;
  }
  async stopDebugSessions(current = () => {}) {
    const manager = this.getDebugManager?.();
    if (!manager) return;
    const deadline = async operation => {
      let timer;
      try { return await Promise.race([operation, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Debug session did not confirm shutdown')), this.debugStopTimeout);
      })]); } finally { clearTimeout(timer); }
    };
    for (const session of [...manager.sessions]) {
      current();
      if(this.stopped) throw Error('The original window has stopped.');
      if (!manager.sessions.includes(session)) continue;
      let disposed;
      const removed = new Promise(resolve => { disposed = manager.onDidDestroyDebugSession(value => { if (value === session) resolve(); }); });
      const alreadyStopping = session.isStopping;
      try {
        let original = this.debugStops.get(session);
        if (original || !alreadyStopping) {
          // Keep the adapter alive until it acknowledges disconnect and has
          // reaped its launched target. Attach only detaches from the target.
          session.isStopping = true;
          if (!original) {
            original = { disconnect: Promise.resolve().then(() => session.sendRequest('disconnect', { restart: false, terminateDebuggee: session.configuration.request === 'launch' }, this.debugStopTimeout)) };
            this.debugStops.set(session, original);
          }
          await deadline(original.disconnect);
          current();
          if(this.stopped) throw Error('The original window has stopped.');
          if (manager.sessions.includes(session)) {
            original.terminate ||= Promise.resolve().then(() => manager.debug.terminateDebugSession(session.id));
            await deadline(original.terminate); current();
          }
        }
        if (manager.sessions.includes(session)) { await deadline(removed); current(); }
      } catch (error) {
        if (!alreadyStopping && manager.sessions.includes(session)) session.isStopping = false;
        throw error;
      } finally { disposed?.dispose(); }
    }
    if (manager.sessions.length) throw Error('A debug session started during shutdown');
  }
  onDidInitializeLayout() {
    this.layoutReady = true;
    if (this.initialized === false) {
      this.initialized = true;
      if (this.layout) this.layout.shouldStoreLayout = this.canStoreLayout;
    }
  }
  onStop() { this.stopped = true; this.pendingClose?.expire(); if(this.retryTimer !== undefined) { clearTimeout(this.retryTimer); this.retryTimer = undefined; } if (this.target.__ynxLocalCloseGateAck === this.phaseAck) delete this.target.__ynxLocalCloseGateAck; if (this.target.__ynxLocalWorkbenchClose === this.close) delete this.target.__ynxLocalWorkbenchClose; if (this.target.__ynxWindowsWorkbenchClose === this.close) delete this.target.__ynxWindowsWorkbenchClose; }
}
module.exports = { NativeWindowClose };
