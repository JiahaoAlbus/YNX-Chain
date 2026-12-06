const installed = new WeakSet();
const patchedSend = new WeakSet(), lastInput = new WeakMap(), activeInput = new WeakMap();
const blockedInput = new WeakSet();
const ownedCloses = new WeakMap();
const uncertainStarts = new WeakMap();
function logConnection(widget, level, message) {
  try { void Promise.resolve(widget.logger?.[level]?.(message)).catch(() => {}); } catch (_) {}
}
function getUncertainTerminalStart(widget) { return uncertainStarts.get(widget); }
function hasUncertainTerminalStart(widget) { return uncertainStarts.has(widget); }
function beginOwnedTerminalStart(widget) {
  if (uncertainStarts.has(widget)) throw uncertainStarts.get(widget);
  for (const record of ownedCloses.get(widget)?.values() || []) {
    if (record.state !== 'confirmed') throw Error('Original terminal close outcome is unresolved.');
  }
  ownedCloses.delete(widget);
}
function closeOwnedTerminal(widget, server, id, timeoutMs = 10000, requireExit = false, isOriginal = () => true) {
  if (!Number.isSafeInteger(id) || id < 0) return Promise.resolve();
  let attempts = ownedCloses.get(widget);
  if (!attempts) { attempts = new Map(); ownedCloses.set(widget, attempts); }
  if (!attempts.has(id)) {
    const record = { state: 'pending', requireExit };
    record.outcome = Promise.resolve().then(async () => {
      if (!requireExit) {
        try { const value = await server.close(id); record.state = 'confirmed'; return value; }
        catch (error) { record.state = 'unknown'; throw error; }
      }
      let subscription, connectionSubscription, proofFailure, firstFailure, resolveExit, rejectExit, timer, finished = false, failed = false, proofFailed = false, connectionLost = false;
      const exited = new Promise((resolve, reject) => { resolveExit = resolve; rejectExit = reject; });
      void exited.catch(() => {});
      const assertOriginal = () => { if (connectionLost || !isOriginal()) throw Error('Original terminal attachment changed before its exit was confirmed.'); };
      try {
        try {
          if (typeof widget.terminalWatcher?.onTerminalExit !== 'function') throw Error('Original terminal exit observation is unavailable.');
          subscription = widget.terminalWatcher.onTerminalExit(event => { if (event?.terminalId === id) { try { assertOriginal(); resolveExit(); } catch (error) { rejectExit(error); } } });
          if (!subscription || typeof subscription.dispose !== 'function') throw Error('Original terminal exit observation is unavailable.');
          if (typeof server.onDidCloseConnection === 'function') {
            connectionSubscription = server.onDidCloseConnection(() => { connectionLost = true; rejectExit(Error('Original terminal connection changed before its exit was confirmed.')); });
            if (!connectionSubscription || typeof connectionSubscription.dispose !== 'function') throw Error('Original terminal connection observation is unavailable.');
          }
        } catch (error) { proofFailed = true; proofFailure = error; }
        const operation = (async () => {
          assertOriginal(); const value = await server.close(id);
          if (proofFailed) throw proofFailure;
          // The close RPC only requests termination. A matching event from the
          // original terminal owner is required before admitting another start.
          if (!finished) { await exited; assertOriginal(); }
          return value;
        })();
        const value = await Promise.race([operation, new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Original terminal close acknowledgement timed out; its outcome is unconfirmed.')), timeoutMs);
        })]);
        record.state = 'confirmed'; return value;
      } catch (error) { record.state = 'unknown'; failed = true; firstFailure = error; throw error; }
      finally {
        finished = true; clearTimeout(timer);
        const disposalFailures = [];
        for (const observer of [subscription, connectionSubscription]) try { observer?.dispose?.(); } catch (error) { disposalFailures.push(error); }
        if (disposalFailures.length) { record.state = 'unknown'; if (failed) throw new AggregateError([firstFailure, ...disposalFailures], 'Original terminal close and observation cleanup are unconfirmed.', { cause: firstFailure }); if (disposalFailures.length > 1) throw new AggregateError(disposalFailures, 'Original terminal observation cleanup is unconfirmed.'); throw disposalFailures[0]; }
      }
    });
    attempts.set(id, record);
  }
  if (requireExit && !attempts.get(id).requireExit) return Promise.reject(Error('Original terminal exit observation was not started before its close request.'));
  return attempts.get(id).outcome;
}
function hasOwnedTerminalClose(widget, id) { return ownedCloses.get(widget)?.has(id) === true; }
function beginInputTracking(widget, current = () => true, finalCheck = () => true) {
  if (!patchedSend.has(widget.sendText) || widget.options?.isPseudoTerminal) return undefined;
  if (activeInput.has(widget)) throw Error('Original terminal input is already being tracked.');
  const ticket = { sequence: lastInput.get(widget)?.sequence || 0, current, finalCheck }; activeInput.set(widget, ticket); return ticket;
}
function endInputTracking(widget, ticket, confirmed = false) {
  if (!ticket) return;
  ticket.cancelled = !confirmed;
  if (activeInput.get(widget) === ticket) activeInput.delete(widget);
}
function cancelTrackedInput(widget, ticket) {
  if (!ticket || activeInput.get(widget) !== ticket) return;
  ticket.cancelled = true; blockedInput.add(widget);
}
async function confirmTrackedInput(widget, ticket, timeoutMs = 10000) {
  if (!ticket) return;
  const input = lastInput.get(widget);
  if (!input || input.sequence !== ticket.sequence + 1) throw Error('Original terminal input could not be identified.');
  let timer;
  try {
    await Promise.race([input.outcome, new Promise((_, reject) => {
      timer = setTimeout(() => { ticket.cancelled = true; reject(Error('Original terminal input timed out; its outcome is unconfirmed.')); }, timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}
let notify = () => {};
function setNotification(callback) { notify = callback; }
let messageLocale = () => undefined;
function setMessageLocale(callback) { messageLocale = callback; }
function terminalMessage(key) {
  const messages = {
    checking: ['Terminal output could not connect. Checking the original terminal before retry.', '终端输出连接失败。正在确认原终端状态，请稍后再重试。'],
    unconfirmed: ['Terminal cleanup is unconfirmed. Check the original terminal before retrying.', '终端清理结果未确认。请确认原终端状态后再重试。'],
    exited: ['The original terminal exited. Close this terminal and retry.', '原终端已退出。请关闭此终端后重试。'],
    retained: ['The original task was retained. Close this terminal and reconnect.', '原任务已保留。请关闭此终端后重新连接。'],
  };
  let locale; try { locale = messageLocale(); } catch (_) {}
  return messages[key][String(locale || '').toLowerCase().startsWith('zh') ? 1 : 0];
}
function installOn(prototype, timeoutMs = 10000) {
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const start = prototype.start;
  const pendingStarts = new WeakMap();
  const failedConnections = new WeakSet(), notifiedConnections = new WeakSet();
  const missingInputNotifications = new WeakSet();
  const reportFailure = (pending, reason) => {
    if (pending && notifiedConnections.has(pending)) return;
    if (pending) notifiedConnections.add(pending);
    try { void Promise.resolve(notify(reason)).catch(() => {}); } catch (_) {}
  };
  const reportInputFailure = (widget, pending) => {
    if (widget.isDisposed) return;
    if (pending) { reportFailure(pending, 'input'); return; }
    if (!missingInputNotifications.has(widget)) { missingInputNotifications.add(widget); reportFailure(undefined, 'input'); }
  };
  const protectInputChannel = (widget, pending, channel) => {
    const current = () => !widget.isDisposed && !widget.connectionClosed && widget.waitForConnection === pending && !failedConnections.has(pending);
    const failed = error => {
      failedConnections.add(pending);
      if (widget.waitForConnection === pending) reportInputFailure(widget, pending);
      return error;
    };
    return new Proxy(channel, { get(target, key) {
      if (key !== 'getWriteBuffer') {
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return () => {
        if (!current()) throw failed(Error('Original terminal input is unavailable or unconfirmed.'));
        let buffer;
        try { buffer = target.getWriteBuffer(); } catch (error) { throw failed(error); }
        if (!buffer || (typeof buffer !== 'object' && typeof buffer !== 'function')) throw failed(Error('Original terminal input buffer is unavailable.'));
        let wrapped, disposalStarted = false;
        const disposeOnce = () => {
          if (disposalStarted) return;
          disposalStarted = true;
          return buffer.dispose?.();
        };
        wrapped = new Proxy(buffer, { get(original, property) {
          if (property === 'dispose') return disposeOnce;
          const value = Reflect.get(original, property, original);
          if (typeof value !== 'function') return value;
          return (...args) => {
            try {
              if (property === 'commit' && !current()) throw Error('Original terminal input is unavailable or unconfirmed.');
              const result = value.apply(original, args);
              return result === original ? wrapped : result;
            } catch (error) {
              try { disposeOnce(); } catch (_) {}
              throw failed(error);
            }
          };
        } });
        return wrapped;
      };
    } });
  };
  const sendText = prototype.sendText;
  if (typeof sendText === 'function') { prototype.sendText = function (text) {
    if (this.options?.isPseudoTerminal) return sendText.call(this, text);
    const pending = this.waitForConnection, widget = this;
    if (blockedInput.has(widget)) { reportInputFailure(widget, pending); return; }
    const sequence = (lastInput.get(widget)?.sequence || 0) + 1;
    const ticket = activeInput.get(widget);
    if (!pending?.promise) {
      const outcome = Promise.reject(Error('Terminal input connection is unavailable.'));
      lastInput.set(widget, { sequence, outcome }); void outcome.catch(() => {});
      reportInputFailure(widget, undefined);
      return;
    }
    missingInputNotifications.delete(widget);
    // Keep the framework's void interface and exact single write, while
    // retaining the identity of the connection for which text was queued.
    const outcome = pending.promise.then(async connection => {
      if (ticket && !(await ticket.current())) throw Error('Original terminal input connection is unavailable.');
      if (widget.isDisposed || widget.connectionClosed || widget.waitForConnection !== pending || failedConnections.has(pending) || ticket?.cancelled) throw Error('Original terminal input connection is unavailable.');
      let buffer;
      try {
        buffer = connection.getWriteBuffer(); buffer.writeString(text);
        // No await may separate the final identity check and committing the
        // buffered input to the original channel.
        if (widget.isDisposed || widget.connectionClosed || widget.waitForConnection !== pending || failedConnections.has(pending) || ticket?.cancelled || ticket && !ticket.finalCheck())
          throw Error('Original terminal input identity is unavailable.');
        buffer.commit();
      }
      catch (error) {
        // Theia disposes a write buffer on commit; a rejected or failed
        // commit still owns a buffer and must release it explicitly.
        try { buffer?.dispose?.(); } catch (_) {}
        // Other callbacks can already be queued on this same connection.
        // Mark it before they run, even though reporting happens below.
        failedConnections.add(pending);
        throw error;
      }
    }).catch(error => {
      if (pending) failedConnections.add(pending);
      if (!widget.isDisposed && widget.waitForConnection === pending) reportFailure(pending, 'input');
      throw error;
    });
    lastInput.set(widget, { sequence, outcome }); void outcome.catch(() => {});
  }; patchedSend.add(prototype.sendText); }
  async function guardedStart(...args) {
    if (this.options?.isPseudoTerminal) return start.apply(this, args);
    const server = this.shellTerminalServer, widget = this;
    const started = Date.now();
    let failed = false, creationDispatched = false, attachmentStarted = false, startConnectionLost = false, startObserverActive = true;
    const startConnectionSubscription = typeof server.onDidCloseConnection === 'function' ? server.onDidCloseConnection(() => {
      if (!startObserverActive) return;
      startConnectionLost = true;
      const pending = widget.waitForConnection;
      if (attachmentStarted && pending?.promise) {
        failedConnections.add(pending); void pending.promise.catch(() => {});
        pending.reject?.(Error('Original terminal connection changed during startup.'));
      }
    }) : undefined;
    const checkStartConnection = () => {
      if (!startConnectionLost) return;
      const error = Error('Original terminal connection changed during startup; its outcome is unconfirmed.');
      if (!uncertainStarts.has(widget)) uncertainStarts.set(widget, error);
      throw error;
    };
    const ownAttach = Object.getOwnPropertyDescriptor(widget, 'attachTerminal'), originalAttach = widget.attachTerminal;
    const guardedAttach = typeof originalAttach === 'function' ? async function (id) {
      const actual = await originalAttach.call(this, id);
      // A late reply for an existing task must not connect after the window
      // closes. A newly created fallback still needs the owned cleanup path.
      if (widget.isDisposed && !creationDispatched) throw Error('Terminal was closed before attachment completed.');
      if (!creationDispatched && actual !== -1 && actual !== id) throw Error('Original terminal attachment identity changed.');
      return actual;
    } : undefined;
    const provider = this.connectionProvider;
    // Retained listen() drops openChannel rejection. Bridge it to the same
    // widget Deferred instead of leaving commands queued forever. Terminal
    // listen uses reconnect=false, so no reconnect registration is omitted.
    const connections = provider && typeof provider.openChannel === 'function' ? new Proxy(provider, { get(target, key) {
      if (key !== 'listen') return Reflect.get(target, key, target);
      return (path, handler, reconnect) => {
        if (reconnect) return target.listen(path, handler, reconnect);
        const pending = widget.waitForConnection;
        // The retained start calls connect before checking attach's -1
        // failure result. There is no process behind that channel: leave
        // start to emit its normal failure, and settle queued input now.
        if (widget.terminalId === -1) {
          failed = true;
          if (pending) {
            failedConnections.add(pending);
            void pending.promise.catch(() => {});
            pending.reject?.(Error('Terminal process was not found'));
          }
          return;
        }
        void target.openChannel(path, (openedPath, channel) => {
          if (failed || startConnectionLost || widget.isDisposed || widget.waitForConnection !== pending) { channel.close(); return; }
          handler(openedPath, protectInputChannel(widget, pending, channel));
        }).catch(error => pending?.reject(error));
      };
    }}) : undefined;
    // A short task may have exited already. Acknowledging attachment before
    // its output channel opens unregisters the retained backend ring buffer.
    const wrapped = new Proxy(server, { get(target, key) {
      if (key === 'create' || key === 'getProcessInfo') return (...values) => {
        checkStartConnection();
        if (key === 'create') creationDispatched = true;
        const result = target[key](...values);
        if (!creationDispatched) return result;
        let timer;
        return Promise.race([Promise.resolve(result), new Promise((_, reject) => {
          timer = setTimeout(() => {
            const error = Error(`Original terminal ${key === 'create' ? 'creation' : 'process information'} timed out; its outcome is unconfirmed.`);
            uncertainStarts.set(widget, error); reject(error);
          }, timeoutMs);
        })]).then(value => { checkStartConnection(); return value; }).finally(() => clearTimeout(timer));
      };
      if (key === 'attach') return async (...values) => {
        let attachTimer;
        try {
          checkStartConnection();
          const value = await Promise.race([Promise.resolve().then(() => { checkStartConnection(); return target.attach(...values); }), new Promise((_, reject) => {
            attachTimer = setTimeout(() => {
              const error = Error('Original terminal attach timed out; its outcome is unconfirmed.');
              uncertainStarts.set(widget, error); reject(error);
            }, timeoutMs);
          })]);
          checkStartConnection(); return value;
        } finally { clearTimeout(attachTimer); }
      };
      if (key !== 'onAttachAttempted') return Reflect.get(target, key, target);
      return async id => {
        attachmentStarted = true;
        const ownsProcess = typeof args[0] !== 'number' || creationDispatched;
        if (!ownsProcess && id !== -1 && args[0] !== id) throw Error('Original terminal attachment identity changed.');
        let timer, disposeListener;
        let firstFailure, connectionFailed = false;
        const cleanupFailures = [];
        const pending = widget.waitForConnection;
        try {
          if (widget.isDisposed) throw Error('Terminal was closed before output connected');
          if (startConnectionLost) throw Error('Original terminal connection changed before output connected.');
          if (!pending?.promise) throw Error('Terminal output connection was not created');
          await Promise.race([pending.promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('Terminal output connection timed out')), timeoutMs);
            if (widget.onDidDispose) disposeListener = widget.onDidDispose(() => reject(Error('Terminal was closed before output connected')));
          })]);
          if (widget.isDisposed) throw Error('Terminal was closed before output connected');
          if (startConnectionLost) throw Error('Original terminal connection changed before output connected.');
          logConnection(widget, 'info', `YNX_TERMINAL_CONNECTION id=${Number.isSafeInteger(id) ? id : -1} phase=connected elapsedMs=${Date.now() - started}`);
        } catch (error) {
          connectionFailed = true; firstFailure = error;
          failed = true;
          if (pending) failedConnections.add(pending);
          logConnection(widget, 'warn', `YNX_TERMINAL_CONNECTION id=${Number.isSafeInteger(id) ? id : -1} phase=failed elapsedMs=${Date.now() - started}`);
          try { if (!widget.isDisposed) widget.writeLine?.(terminalMessage('checking')); } catch (_) {}
          // Dismissal must not hold up failure cleanup or a later retry.
          reportFailure(pending);
          // An attachment to an existing process is not ownership of that
          // process. Only this start's freshly created shell can be closed.
          if (ownsProcess && Number.isSafeInteger(id) && id >= 0) {
            let closeTimer;
            try {
              await Promise.race([closeOwnedTerminal(widget, server, id, timeoutMs, true, () => !startConnectionLost && widget.terminalId === id && widget.shellTerminalServer === wrapped && widget.connectionProvider === (connections || provider) && widget.waitForConnection === pending), new Promise((_, reject) => {
                closeTimer = setTimeout(() => reject(Error('Original terminal close acknowledgement timed out; its outcome is unconfirmed.')), timeoutMs);
              })]);
            } catch (cleanup) { cleanupFailures.push(cleanup); }
            finally { clearTimeout(closeTimer); }
          }
        } finally {
          clearTimeout(timer);
          try { disposeListener?.dispose(); } catch (cleanup) { cleanupFailures.push(cleanup); }
          // Existing tasks retain their output until a channel actually
          // connects. A failed attachment does not own or retire that task.
          if (!connectionFailed || ownsProcess) {
            let acknowledgementTimer;
            try {
              await Promise.race([Promise.resolve().then(() => server.onAttachAttempted(id)), new Promise((_, reject) => {
                acknowledgementTimer = setTimeout(() => reject(Error('Terminal attachment acknowledgement timed out; its outcome is unconfirmed.')), timeoutMs);
              })]);
            } catch (cleanup) { cleanupFailures.push(cleanup); }
            finally { clearTimeout(acknowledgementTimer); }
          }
        }
        if (connectionFailed) {
          const message = terminalMessage(cleanupFailures.length ? 'unconfirmed' : ownsProcess ? 'exited' : 'retained');
          try { if (!widget.isDisposed) widget.writeLine?.(message); } catch (_) {}
        }
        if (connectionFailed && cleanupFailures.length) {
          const error = new AggregateError([firstFailure, ...cleanupFailures], 'Terminal connection failed and cleanup was not fully confirmed.', { cause: firstFailure });
          uncertainStarts.set(widget, error); throw error;
        }
        if (connectionFailed) throw firstFailure;
        if (cleanupFailures.length) { uncertainStarts.set(widget, cleanupFailures[0]); throw cleanupFailures[0]; }
      };
    }});
    try {
      this.shellTerminalServer = wrapped;
      if (connections) this.connectionProvider = connections;
      if (guardedAttach) this.attachTerminal = guardedAttach;
      return await start.apply(this, args);
    }
    catch (error) {
      // A create request may already have started a process even when its
      // response or the subsequent metadata lookup was lost.
      if (creationDispatched && !attachmentStarted && !uncertainStarts.has(widget)) uncertainStarts.set(widget, error);
      throw error;
    }
    finally {
      // A broken subscription may continue delivering after dispose throws.
      // It belongs to this start and must not touch a later connection.
      startObserverActive = false;
      try { startConnectionSubscription?.dispose?.(); } catch (_) { logConnection(widget, 'warn', 'Terminal connection observer could not be removed.'); }
      if (this.shellTerminalServer === wrapped) this.shellTerminalServer = server;
      if (this.connectionProvider === connections) this.connectionProvider = provider;
      if (guardedAttach && this.attachTerminal === guardedAttach) {
        if (ownAttach) Object.defineProperty(this, 'attachTerminal', ownAttach); else delete this.attachTerminal;
      }
    }
  }
  prototype.start = function (...args) {
    if (this.options?.isPseudoTerminal) return start.apply(this, args);
    const widget = this, previous = pendingStarts.get(widget);
    const run = () => {
      if (widget.isDisposed) return Promise.reject(Error('Terminal was closed before start'));
      if (uncertainStarts.has(widget)) return Promise.reject(uncertainStarts.get(widget));
      try { beginOwnedTerminalStart(widget); } catch (error) { return Promise.reject(error); }
      return guardedStart.apply(widget, args);
    };
    // Snapshot services only after the preceding attempt restored them. A
    // concurrent attempt otherwise captures proxies owned by an older start.
    const next = previous ? previous.catch(() => {}).then(run) : run();
    pendingStarts.set(widget, next);
    const clear = () => { if (pendingStarts.get(widget) === next) pendingStarts.delete(widget); };
    next.then(clear, clear);
    return next;
  };
}
function install() { installOn(require('@theia/terminal/lib/browser/terminal-widget-impl').TerminalWidgetImpl.prototype); }
module.exports = { install, installOn, setNotification, setMessageLocale, beginInputTracking, cancelTrackedInput, confirmTrackedInput, endInputTracking, closeOwnedTerminal, hasOwnedTerminalClose, getUncertainTerminalStart, hasUncertainTerminalStart, beginOwnedTerminalStart };
