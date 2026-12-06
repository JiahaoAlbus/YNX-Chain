// Keep VS Code extension disposal semantics separate from the framework's
// internal cancellation policy. Disposing a source releases listeners; only
// explicit cancellation requests should cancel pending extension results.
const constructors = new WeakMap();
const emptyToken = Object.freeze({
  isCancellationRequested: false,
  onCancellationRequested: () => ({ dispose() {} }),
});
const testApis = new WeakSet();
const controllers = new WeakSet();
const runLifecycles = new WeakMap();
const debugApis = new WeakSet();
const testDebugAttempts = new Map();
const localDebugApis = new WeakSet();
exports.adaptLocalDebugging = (api, environment = process.env) => {
  const debug = api.debug;
  if (environment.YNX_WORKSPACE_MODE !== 'local' || !environment.YNX_DEBUG_SOCKET ||
      !/^[a-f0-9]{64}$/.test(environment.YNX_DEBUG_CREDENTIAL || '') ||
      environment.YNX_DEBUG_PROJECT !== environment.YNX_LOCAL_PROJECT_ID ||
      Object.keys(environment).some(key => key.startsWith('YNX_CORE_')) ||
      !debug?.registerDebugAdapterDescriptorFactory || localDebugApis.has(debug)) return;
  localDebugApis.add(debug);
  const createPythonTerminal = require('./python-terminal-creation').createPythonTerminalFactory(api);
  const register = debug.registerDebugAdapterDescriptorFactory;
  debug.registerDebugAdapterDescriptorFactory = function (type, factory) {
    if (!['debugpy', 'python'].includes(type)) return register.call(this, type, factory);
    let retired = false;
    const launches = new Set();
    const registration = register.call(this, type, {
      async createDebugAdapterDescriptor(session, executable) {
        if (retired) throw Error('Python debug adapter factory was retired');
        if (session.configuration?.request !== 'launch') return factory.createDebugAdapterDescriptor(session, executable);
        let abortDescriptor, stopTransport, stopError;
        const cancelled = new Promise((_, reject) => { abortDescriptor = reject; });
        const stop = force => {
          if (stopTransport) stopTransport(force);
          else {
            stopError ||= Error(force ? 'Python debug adapter factory was retired' : 'Python debug session was cancelled');
            abortDescriptor(stopError);
          }
        };
        const termination = debug.onDidTerminateDebugSession?.(ended => { if (ended.id === session.id) stop(false); });
        const cleanup = () => { launches.delete(stop); termination?.dispose(); };
        launches.add(stop);
        let descriptor;
        try {
          descriptor = await Promise.race([cancelled, Promise.resolve().then(() => {
            if (stopError) throw stopError;
            return factory.createDebugAdapterDescriptor(session, executable);
          })]);
          if (stopError) throw stopError;
          if (!descriptor?.command || !Array.isArray(descriptor.args)) throw Error('Local Python launch requires the reviewed debugpy executable');
          if (session.configuration.console === 'externalTerminal') throw Error('External Python debug terminals are not supported by the local sandbox; select internalConsole or integratedTerminal');
        } catch (error) {
          cleanup();
          throw error;
        }
        const { connect } = require('node:net');
        const { randomUUID } = require('node:crypto');
        const emitter = new api.EventEmitter(), writes = new api.EventEmitter(), exits = new api.EventEmitter();
        let socket;
        try { socket = connect(environment.YNX_DEBUG_SOCKET); socket.setEncoding('utf8'); }
        catch (error) { cleanup(); socket?.destroy(); throw error; }
        let ready = false, disposed = false, startDispatched = false, graceful = false, terminationPublished = false, cleanupProven = false, supervisorFinal = false, cleanupWarned = false, buffer = '', terminal, terminalExited = false, terminalRequest;
        let terminalCapability, terminalClosed = false, terminalResultPublished = false, terminalFinishDispatched = false, terminalAbandonment, terminalAdmissionPending = false, terminalAdmissionTimer, terminalCleanupWarned = false, deferredTermination, drainTimer, processing = Promise.resolve();
        let terminalBound = false, ptyOpened = false, ptyActivating = false, ptyStarted = false, pendingDimensions, pendingInputBytes = 0, inputHighSurrogate = '';
        const pendingInput = [];
        const terminalSize = value => {
          if (!Number.isSafeInteger(value?.columns) || !Number.isSafeInteger(value?.rows) || value.columns < 1 || value.rows < 1) return undefined;
          return { columns: Math.min(value.columns, 1000), rows: Math.min(value.rows, 1000) };
        };
        const pending = new Map();
        const publishTermination = event => { if (!terminationPublished) { terminationPublished = true; emitter.fire(event || { type: 'event', seq: 0, event: 'terminated' }); } };
        const send = message => {
          if (disposed) return;
          if (socket.destroyed || socket.writableEnded) throw Error('Python debug transport closed before sending the message');
          const frame = JSON.stringify(message) + '\n', limit = 8 * 1024 * 1024;
          // Match the supervisor's RPC limit and never replay a write whose
          // transport acceptance became uncertain after dispatch.
          if (Buffer.byteLength(frame) > limit) throw Error('Python debug message exceeded its bound');
          if (socket.writableLength > limit) throw Error('Python debug transport backlog exceeded its bound');
          socket.write(frame);
          if (socket.writableLength > limit) throw Error('Python debug transport backlog exceeded its bound');
        };
        const sendTerminalInput = data => {
          for (let start = 0; start < data.length;) {
            if (socket.destroyed) throw Error('Python debug transport closed during terminal input');
            if (socket.writableLength > 8 * 1024 * 1024) throw Error('Python terminal input transport backlog exceeded its bound');
            let end = Math.min(start + 65536, data.length);
            if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1]) && /[\uDC00-\uDFFF]/.test(data[end])) end--;
            send({ op: 'input', data: data.slice(start, end) }); start = end;
            if (socket.destroyed) throw Error('Python debug transport closed during terminal input');
            if (socket.writableLength > 8 * 1024 * 1024) throw Error('Python terminal input transport backlog exceeded its bound');
          }
        };
        const startOwnedPty = () => {
          if (disposed || terminalClosed || !terminalBound || !ptyOpened || ptyActivating || ptyStarted) return;
          ptyActivating = true;
          void Promise.resolve().then(() => api.commands.executeCommand('ynx.debug.terminal.activate', terminalCapability)).then(accepted => {
            if (disposed || terminalClosed) return;
            if (accepted !== true) throw Error('The owned Python terminal activation was not accepted');
            if (socket.destroyed) throw Error('Python debug transport closed before terminal activation');
            ptyStarted = true;
            send({ op: 'terminal', requestSeq: terminalRequest.seq });
            if (pendingDimensions) send({ op: 'resize', ...pendingDimensions });
            for (const data of pendingInput.splice(0)) sendTerminalInput(data);
            pendingInputBytes = 0;
          }).catch(fail);
        };
        let resolve, reject;
        const preparation = new Promise((ok, fail) => { resolve = ok; reject = fail; });
        const timeout = setTimeout(() => fail(Error('Local Python supervisor did not admit this session')), 10000);
        const releaseTerminal = () => { writes.dispose(); exits.dispose(); };
        const reportTerminalCleanup = error => {
          if (terminalCleanupWarned) return; terminalCleanupWarned = true;
          try { console.error('Python terminal cleanup:', error); } catch {}
          try { Promise.resolve(api.window?.showErrorMessage?.('Python terminal cleanup is unconfirmed. Check the original session before retrying.')).catch(() => {}); } catch {}
        };
        const abandonTerminal = (unusedCreation = false) => {
          if (!terminalCapability || terminalResultPublished || terminalClosed) return Promise.resolve();
          // A prepare reply can arrive after dispose, when no capability was
          // available to retire yet. Abandon exactly that late owned creation.
          return terminalAbandonment ||= Promise.resolve().then(async () => {
              const accepted = await api.commands.executeCommand(unusedCreation ? 'ynx.debug.terminal.cancelCreation' : 'ynx.debug.terminal.abandon', terminalCapability);
              if (unusedCreation && accepted !== true) throw Error('Python terminal creation cancellation is unconfirmed.');
            })
            .catch(reportTerminalCleanup).finally(releaseTerminal);
        };
        const reportUnconfirmedStop = error => {
          if (cleanupWarned) return; cleanupWarned = true;
          try { console.error('Python debug cleanup:', error); } catch {}
          try { Promise.resolve(api.window?.showErrorMessage?.('Python debug cleanup is unconfirmed. Check the original session before retrying.')).catch(() => {}); } catch {}
        };
        const requestStop = () => {
          if (!startDispatched) { if (!socket.destroyed) socket.end(); return; }
          // The supervisor sends exit only after confirmed cleanup. An error or
          // lost connection may already follow a cleanup attempt; do not replay it.
          if (cleanupProven) { if (!socket.destroyed) socket.end(); return; }
          if (supervisorFinal || socket.destroyed || socket.writableEnded) { reportUnconfirmedStop(Error('The original Python cleanup result is unavailable.')); if (!socket.destroyed && !socket.writableEnded) socket.end(); return; }
          let remaining = buffer, settled = false, timer;
          const finish = error => {
            if (settled) return; settled = true; clearTimeout(timer); socket.off('data', onData); socket.off('close', onClose);
            if (error) reportUnconfirmedStop(error); else cleanupProven = true;
            if (!socket.destroyed) socket.end();
          };
          const onClose = () => finish(Error('Python debug stop response was not received'));
          const onData = chunk => {
            remaining += chunk; if (Buffer.byteLength(remaining) > 8 * 1024 * 1024) return finish(Error('Invalid Python debug stop response'));
            for (let end; (end = remaining.indexOf('\n')) >= 0;) {
              const line = remaining.slice(0, end); remaining = remaining.slice(end + 1);
              let message; try { message = JSON.parse(line); } catch { return finish(Error('Invalid Python debug stop response')); }
              // Natural exit can win the race with the explicit stop reply.
              // The supervisor publishes exit only after its cleanup succeeds.
              if (message.kind === 'stop-result' || message.kind === 'exit') return finish();
              if (message.kind === 'error') return finish(Error('Python debug cleanup is unconfirmed'));
            }
          };
          socket.on('data', onData); socket.once('close', onClose);
          timer = setTimeout(() => finish(Error('Python debug stop response timed out')), 22000); timer.unref?.();
          try { socket.write(JSON.stringify({ op: 'stop' }) + '\n'); } catch (error) { finish(error); }
        };
        const dispose = (force = false) => {
          if (!force && terminal && !terminalExited && graceful) {
            // A normal DAP termination can precede the PTY's final data/exit.
            // Keep its transport alive for a bounded drain, not forever.
            drainTimer ||= setTimeout(() => fail(Error('Python terminal exit was not received after debugger termination')), 5000);
            return;
          }
          if (disposed) return; disposed = true;
          requestStop();
          pendingInput.length = 0; pendingInputBytes = 0; inputHighSurrogate = '';
          if (!graceful) testDebugAttempts.get(session.configuration.__ynxTestAdapterRequest)?.cancel();
          clearTimeout(timeout); clearTimeout(drainTimer); cleanup();
          // Result widgets are user-owned after process completion. Disposing
          // the adapter must not discard their transcript or actual exit code.
          if (!terminal || terminalClosed) releaseTerminal();
          if (terminalCapability && terminalAdmissionPending) {
            terminalAdmissionTimer = setTimeout(() => reportTerminalCleanup(Error('Python terminal creation admission is unconfirmed.')), 1500);
            terminalAdmissionTimer.unref?.();
          }
          if (terminalCapability && !terminalResultPublished && !terminalClosed && !terminalFinishDispatched && !terminalAdmissionPending) {
            // No finish request was dispatched, so this unfinished widget can
            // still be retired. A dispatched request may already have applied.
            void abandonTerminal();
          }
          emitter.dispose();
        };
        function fail(error) {
          if (disposed) { console.error('Python debug late session error:', error); return; }
          let detail = 'The original Python debug outcome is unconfirmed.';
          try { if (typeof error?.message === 'string' && error.message) detail = error.message; } catch {}
          try { console.error('Python debug session failure:', error); } catch {}
          clearTimeout(timeout);
          testDebugAttempts.get(session.configuration.__ynxTestAdapterRequest)?.fail(error);
          if (!ready) reject(error);
          else {
            for (const message of pending.values()) emitter.fire({ type: 'response', seq: 0, request_seq: message.seq, command: message.command, success: false, message: detail });
            pending.clear();
            emitter.fire({ type: 'event', seq: 0, event: 'output', body: { category: 'stderr', output: `Local Python debug session: ${detail}\n` } });
            publishTermination();
          }
          dispose(true);
        }
        socket.once('connect', () => { if (disposed) return; startDispatched = true; try {
          if (socket.destroyed || socket.writableEnded) throw Error('Python debug transport closed before session start');
          send({ op: 'start', credential: environment.YNX_DEBUG_CREDENTIAL,
            projectId: environment.YNX_DEBUG_PROJECT, requestId: randomUUID(), command: descriptor.command, args: descriptor.args, options: descriptor.options });
        } catch (error) { fail(error); } });
        socket.on('error', fail);
        socket.on('close', () => {
          // Socket close can precede completion of async bind/finish handlers.
          // Publish all already-received tail/exit messages before teardown.
          processing = processing.then(() => { if (!disposed) { if (graceful) dispose(); else fail(Error('Python debug adapter connection closed')); } }).catch(fail);
        });
        socket.on('data', chunk => {
          if (disposed) return;
          buffer += chunk;
          if (Buffer.byteLength(buffer) > 8 * 1024 * 1024) return fail(Error('Python debug message exceeded its bound'));
          for (let end; (end = buffer.indexOf('\n')) >= 0;) {
            const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
            processing = processing.then(async () => {
              if (disposed) return;
              const message = JSON.parse(line);
              if (message.kind === 'ready') {
                clearTimeout(timeout); ready = true;
                resolve(new api.DebugAdapterInlineImplementation({
                  onDidSendMessage: emitter.event,
                  handleMessage(message) { if (disposed) return; if (message.type === 'request') pending.set(message.seq, message); try {
                    if (socket.destroyed || socket.writableEnded) throw Error('Python debug transport closed before sending the request');
                    send({ op: 'dap', message });
                  } catch (error) { fail(error); } }, dispose,
                }));
              } else if (message.kind === 'dap') {
                const dap = message.message;
                if (dap.type === 'response') pending.delete(dap.request_seq);
                if (dap.type === 'request' && dap.command === 'runInTerminal') {
                  if (terminalRequest || dap.arguments?.kind !== 'integrated' || !api.window?.createTerminal) throw Error('Unsupported Python terminal request');
                  terminalRequest = dap;
                  if (!api.commands?.executeCommand) throw Error('The owned Python terminal lifecycle bridge is missing');
                  try { terminalCapability = await api.commands.executeCommand('ynx.debug.terminal.prepare', session.id); }
                  catch (error) {
                    if (disposed && error?.code === 'UNKNOWN') {
                      try { Promise.resolve(api.window?.showErrorMessage?.('Python terminal preparation is unconfirmed. Check the original session before retrying.')).catch(() => {}); } catch {}
                    }
                    throw error;
                  }
                  if (disposed) { await abandonTerminal(); return; }
                  let admitted;
                  terminalAdmissionPending = true;
                  try { admitted = await api.commands.executeCommand('ynx.debug.terminal.beginCreation', terminalCapability); }
                  catch (error) { if (disposed) void abandonTerminal(); throw error; }
                  finally { terminalAdmissionPending = false; clearTimeout(terminalAdmissionTimer); }
                  if (admitted !== true) { if (disposed) void abandonTerminal(); throw Error('The original Python terminal creation was not admitted'); }
                  if (disposed) { await abandonTerminal(true); return; }
                  terminal = createPythonTerminal(terminalCapability, { name: dap.arguments.title || 'Python Debug', pty: {
                    onDidWrite: writes.event, onDidClose: exits.event,
                    open(dimensions) { ptyOpened = true; const size = terminalSize(dimensions); if (size) pendingDimensions = size; startOwnedPty(); },
                    close() { terminalClosed = true; releaseTerminal(); if (!disposed && !terminalExited) { graceful = false; publishTermination(); dispose(true); } },
                    handleInput(data) {
                      if (disposed || terminalClosed || terminalExited) return;
                      if (socket.destroyed) { fail(Error('Python debug transport closed before terminal input')); return; }
                      if (typeof data !== 'string') { fail(Error('Python terminal input is invalid')); return; }
                      if (!data) return;
                      data = inputHighSurrogate + data;
                      const bytes = Buffer.byteLength(data);
                      if (bytes > 8 * 1024 * 1024 || !ptyStarted && pendingInputBytes + bytes > 1048576) { fail(Error('Python terminal input exceeded its bound')); return; }
                      inputHighSurrogate = /[\uD800-\uDBFF]$/.test(data) ? data.slice(-1) : '';
                      if (inputHighSurrogate) data = data.slice(0, -1);
                      if (!data) return;
                      if (ptyStarted) { try { sendTerminalInput(data); } catch (error) { fail(error); } return; }
                      pendingInput.push(data); pendingInputBytes += Buffer.byteLength(data);
                    },
                    setDimensions(dimensions) {
                      const size = terminalSize(dimensions); if (!size) return;
                      pendingDimensions = size;
                      if (ptyStarted && !terminalExited && !disposed && !terminalClosed) {
                        if (socket.destroyed) { fail(Error('Python debug transport closed before terminal resize')); return; }
                        try { send({ op: 'resize', ...size }); } catch (error) { fail(error); }
                      }
                    },
                  } });
                  if (disposed) return;
                  const terminalId = await terminal.id.promise;
                  if (disposed) return;
                  const bound = await api.commands.executeCommand('ynx.debug.terminal.bind', terminalCapability, terminalId);
                  if (disposed) return;
                  if (bound !== true) throw Error('The owned Python terminal binding was not accepted');
                  terminalBound = true; startOwnedPty();
                  terminal.show();
                } else {
                  if (dap.type === 'event' && dap.event === 'terminated') {
                    graceful = true;
                    if (terminal && !terminalExited) { deferredTermination = dap; dispose(); return; }
                  }
                  if (dap.type === 'event' && dap.event === 'terminated') publishTermination(dap); else emitter.fire(dap);
                }
              } else if (message.kind === 'terminalData') {
                writes.fire(message.data);
              } else if (message.kind === 'terminalExit') {
                terminalExited = true; clearTimeout(drainTimer);
                if (!terminalClosed) {
                  // Older hosts can send node-pty's exitCode 0 with a signal.
                  // A signalled process has no observed ordinary exit code.
                  const signalled = message.signal !== undefined && message.signal !== null && message.signal !== 0;
                  const exitCode = signalled ? undefined : message.exitCode;
                  terminalFinishDispatched = true;
                  let accepted, failed = false, originalError, finishTimer;
                  try {
                    accepted = await Promise.race([
                      Promise.resolve().then(() => api.commands.executeCommand('ynx.debug.terminal.finish', terminalCapability, exitCode)),
                      new Promise(resolve => { finishTimer = setTimeout(() => resolve(false), 1500); }),
                    ]);
                  }
                  catch (error) { failed = true; originalError = error; }
                  finally { clearTimeout(finishTimer); }
                  if (disposed) return;
                  if (accepted !== true) {
                    let timer;
                    try {
                      accepted = await Promise.race([
                        Promise.resolve().then(() => api.commands.executeCommand('ynx.debug.terminal.status', terminalCapability, exitCode)),
                        new Promise(resolve => { timer = setTimeout(() => resolve(false), 1500); }),
                      ]);
                    } catch { accepted = false; }
                    finally { clearTimeout(timer); }
                  }
                  if (disposed) return;
                  if (accepted !== true) {
                    if (failed) {
                      // Keep the original failure for diagnostics while making
                      // the unresolved terminal outcome visible to the user.
                      emitter.fire({ type: 'event', seq: 0, event: 'output', body: { category: 'stderr', output: 'Python terminal exit acknowledgement is unconfirmed. Check the original terminal.\n' } });
                      throw originalError;
                    }
                    throw Error('Python terminal exit acknowledgement is unconfirmed.');
                  }
                  terminalResultPublished = true;
                }
                if (deferredTermination) { const event = deferredTermination; deferredTermination = undefined; publishTermination(event); }
              }
              else if (message.kind === 'stderr' || message.kind === 'warning') emitter.fire({ type: 'event', seq: 0, event: 'output', body: { category: 'stderr', output: message.data || message.message + '\n' } });
              else if (message.kind === 'error') { supervisorFinal = true; fail(Error(message.message)); }
              else if (message.kind === 'exit') {
                supervisorFinal = true; cleanupProven = true;
                if (pending.size || !graceful) fail(Error(`Python adapter exited before session completed (${message.code ?? message.signal})`));
                else {
                  if (terminal && !terminalExited) { deferredTermination ||= { type: 'event', seq: 0, event: 'terminated' }; dispose(); }
                  else { publishTermination(); dispose(); }
                }
              }
            }).catch(fail);
          }
        });
        stopTransport = force => {
          if (!ready) reject(Error(force ? 'Python debug adapter factory was retired' : 'Python debug session was cancelled'));
          dispose(force);
        };
        return preparation;
      },
    });
    return { dispose() {
      if (retired) return;
      retired = true;
      try { registration.dispose(); }
      finally { for (const stop of launches) stop(true); }
    } };
  };
};
const localJsApis = new WeakSet();
exports.adaptLocalJsDebugging = (api, environment = process.env) => {
  const debug = api.debug;
  if (environment.YNX_WORKSPACE_MODE !== 'local' || !environment.YNX_JS_DEBUG_SOCKET ||
      !/^[a-f0-9]{64}$/.test(environment.YNX_JS_DEBUG_CREDENTIAL || '') ||
      environment.YNX_JS_DEBUG_PROJECT !== environment.YNX_LOCAL_PROJECT_ID ||
      !environment.YNX_JS_DEBUG_LAUNCHER || !environment.YNX_JS_DEBUG_NODE ||
      Object.keys(environment).some(key => key.startsWith('YNX_CORE_')) ||
      !debug?.registerDebugConfigurationProvider || localJsApis.has(debug)) return;
  localJsApis.add(debug);
  const launches = new Map(), pendingCleanup = new Set(), cleanupErrors = [], register = debug.registerDebugConfigurationProvider;
  const request = message => new Promise((ok, bad) => {
    const socket = require('node:net').connect(environment.YNX_JS_DEBUG_SOCKET); socket.setEncoding('utf8'); let buffer = '', settled = false;
    const timer = setTimeout(() => { socket.destroy(); bad(Error('Local JavaScript supervisor did not admit this launch')); }, 5000);
    const done = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); socket.end(); error ? bad(error) : ok(value); };
    socket.once('connect', () => socket.write(JSON.stringify({ ...message, credential: environment.YNX_JS_DEBUG_CREDENTIAL, projectId: environment.YNX_LOCAL_PROJECT_ID }) + '\n'));
    socket.on('error', error => done(error)); socket.on('close', () => done(Error('Local JavaScript supervisor closed before admission')));
    socket.on('data', data => { buffer += data; if (Buffer.byteLength(buffer) > 65536) return done(Error('Invalid JavaScript admission response')); const end = buffer.indexOf('\n'); if (end < 0) return; try { const value = JSON.parse(buffer.slice(0, end)); done(value.kind === 'error' ? Error(value.message) : undefined, value); } catch (error) { done(error); } });
  });
  function release(id) {
    const record = launches.get(id); if (!record) return;
    if (record.cleanup) return record.cleanup;
    clearTimeout(record.timer); record.observation?.dispose();
    const task = request({ op: 'cancel', launchId: id }).then(result => {
      if (result.kind !== 'cancelled' || result.retirementConfirmed !== true) throw Error('Original JavaScript cancellation is unconfirmed');
      if (launches.get(id) === record) launches.delete(id);
    });
    record.cleanup = task; pendingCleanup.add(task);
    task.then(() => pendingCleanup.delete(task), error => { record.cleanupError = error; pendingCleanup.delete(task); cleanupErrors.push(error); }); return task;
  }
  function reconcileCleanup(id, record) {
    if (!record.cleanupError) return Promise.resolve();
    if (record.statusQuery) return record.statusQuery;
    // A query never resends the original cancellation. Only this supervisor's
    // positive retirement record can release the uncertain launch.
    record.statusQuery = request({ op: 'status', launchId: id }).then(result => {
      if (result.kind === 'status' && result.status === 'retired' && launches.get(id) === record) launches.delete(id);
    }).catch(() => {}).finally(() => { record.statusQuery = undefined; });
    return record.statusQuery;
  }
  let singleTargetNotice = false;
  const childChoice = configuration => ({ explicit: Object.prototype.hasOwnProperty.call(configuration || {}, 'autoAttachChildProcesses'), value: configuration?.autoAttachChildProcesses });
  const notify = (method, message) => {
    // VS Code notification promises settle when dismissed. Informational and
    // error reporting must never hold the resolver or cancellation open.
    try { Promise.resolve(api.window?.[method]?.(message)).catch(error => console.error('JavaScript launch notification:', error)); }
    catch (error) { console.error('JavaScript launch notification:', error); }
  };
  const notifySingleTarget = () => {
    if (singleTargetNotice) return;
    if (!api.window?.showInformationMessage) throw Error('This local launch supports one Node process. Choose autoAttachChildProcesses: false explicitly to proceed.');
    singleTargetNotice = true;
    notify('showInformationMessage', 'Local JavaScript debugging currently supports one Node process. Child-process debugging remains unavailable in this profile.');
  };
  const resolveOrCancel = async task => {
    try { return await task(); }
    catch (error) {
      // Theia logs a thrown resolver error and continues with its previous
      // configuration. Null explicitly stops the native resolver chain.
      notify('showErrorMessage', 'Local JavaScript launch: ' + error.message);
      return null;
    }
  };
  function finishObservedLaunch(id, record) {
    if (launches.get(id) !== record || !record.session || !record.ended || record.finishing) return;
    record.finishing = true;
    if (record.ended.error || record.ended.cancelled) notify('showErrorMessage', record.ended.error || 'JavaScript launch did not complete normally. Check Terminal and retry.');
    else if (record.ended.signal) notify('showErrorMessage', 'JavaScript program terminated by signal ' + record.ended.signal);
    else if (record.ended.code === null) notify('showErrorMessage', 'JavaScript program exit status is unknown. Check Terminal.');
    else if (record.ended.code) notify('showErrorMessage', 'JavaScript program exited with code ' + record.ended.code);
    const task = Promise.resolve().then(() => {
      if (launches.get(id) === record) return debug.stopDebugging(record.session);
    });
    pendingCleanup.add(task);
    task.then(() => pendingCleanup.delete(task), error => { pendingCleanup.delete(task); cleanupErrors.push(error); notify('showErrorMessage', 'JavaScript session cleanup failed. Stop the session and retry.'); });
  }
  async function configure(configuration, choice) {
    if (!configuration || configuration.request !== 'launch' || configuration.__pendingTargetId) return configuration;
    await Promise.all([...launches].map(([id,record]) => reconcileCleanup(id,record)));
    if (configuration.__ynxJsLaunch) { const existing=launches.get(configuration.__ynxJsLaunch);if (!existing) throw Error('Unknown local JavaScript launch correlation');if(existing.cleanup)throw Error('The original JavaScript session cleanup is unconfirmed.');return configuration; }
    if ([...launches.values()].some(record => record.cleanup)) throw Error('The original JavaScript session cleanup is unconfirmed. Check it before starting another.');
    const runtime = configuration.runtimeExecutable;
    if (runtime && runtime !== 'node' && runtime !== environment.YNX_JS_DEBUG_NODE) throw Error('Select the bundled Node runtime for supervised local JavaScript debugging. Custom runtime configuration was retained.');
    if (configuration.runtimeArgs && (!Array.isArray(configuration.runtimeArgs) || configuration.runtimeArgs.some(value => typeof value !== 'string'))) throw Error('Invalid JavaScript runtime arguments');
    if (choice.explicit && choice.value !== undefined && typeof choice.value !== 'boolean') throw Error('Invalid explicit child-process debugging configuration');
    if (choice.explicit && choice.value === true) throw Error('Child-process debugging requires separate supervised endpoints; use a single Node launch in this local profile.');
    if (!choice.explicit && configuration.autoAttachChildProcesses === true && !singleTargetNotice) {
      await notifySingleTarget();
    }
    if (launches.size >= 8) throw Error('Too many local JavaScript launches are pending. End a current session and retry.');
    // Bind the original identity before dispatch so a lost acknowledgement is
    // queried rather than guessed absent or sent again.
    const originalId = require('node:crypto').randomUUID();
    let prepared;
    try {
      prepared = await request({ op: 'prepare', launchId: originalId, console: configuration.console || 'internalConsole', noDebug: configuration.noDebug === true, program: configuration.program, cwd: configuration.cwd });
      if (prepared.kind !== 'prepared' || prepared.launchId !== originalId) throw Error('Invalid JavaScript launch admission');
    } catch (error) {
      launches.set(originalId, { cleanup: Promise.resolve(), cleanupError: error, uncertainPrepare: true });
      throw Error('The original JavaScript preparation is unconfirmed. Check it before starting another.', { cause: error });
    }
    const timer = setTimeout(() => { release(prepared.launchId)?.catch(error => console.error('JavaScript launch expiry:', error)); }, 30000); timer.unref?.();
    const record = { timer };
    launches.set(prepared.launchId, record);
    if (configuration.noDebug === true && configuration.console === 'integratedTerminal') {
      try {
        record.observation = await require('./local-js-launch-observer').observeLocalJsLaunch(environment, prepared.launchId, result => {
          if (launches.get(prepared.launchId) !== record) return;
          record.ended = result;
          finishObservedLaunch(prepared.launchId, record);
        });
      } catch (error) { await release(prepared.launchId); throw error; }
    }
    const mapping = prepared.sourceMapping;
    if (mapping && (configuration.localRoot || configuration.remoteRoot) && (configuration.localRoot !== mapping.localRoot || configuration.remoteRoot !== mapping.remoteRoot)) { await release(prepared.launchId); throw Error('Existing localRoot/remoteRoot conflicts with this verified local project alias. Configuration was retained.'); }
    // The supervised noDebug target has no Inspector connection. The official
    // default captures console calls through CDP and discards process stdout;
    // select its native stdio capture so ordinary Run retains actual output.
    return { ...configuration, ...(configuration.noDebug === true ? { outputCapture: 'std' } : {}), ...(!configuration.localRoot && !configuration.remoteRoot && mapping ? mapping : {}), runtimeExecutable: environment.YNX_JS_DEBUG_LAUNCHER, autoAttachChildProcesses: false, __ynxJsLaunch: prepared.launchId,
      env: { ...(configuration.env || {}), YNX_JS_DEBUG_SOCKET: environment.YNX_JS_DEBUG_SOCKET, YNX_JS_DEBUG_CREDENTIAL: environment.YNX_JS_DEBUG_CREDENTIAL,
        YNX_JS_DEBUG_LAUNCH: prepared.launchId, YNX_LOCAL_PROJECT_ID: environment.YNX_LOCAL_PROJECT_ID, YNX_WORKSPACE_MODE: 'local' } };
  }
  debug.registerDebugConfigurationProvider = function (type, provider, trigger) {
    if (!['node', 'pwa-node'].includes(type)) return register.call(this, type, provider, trigger);
    const original = provider.resolveDebugConfigurationWithSubstitutedVariables;
    const wrapper = Object.create(provider);
    wrapper.resolveDebugConfiguration = (...args) => resolveOrCancel(async () => {
      const choice = childChoice(args[1]);
      const result = provider.resolveDebugConfiguration ? await provider.resolveDebugConfiguration.apply(provider, args) : args[1];
      if (!result || result.request !== 'launch' || result.__pendingTargetId) return result;
      if (choice.explicit && choice.value !== undefined && typeof choice.value !== 'boolean') throw Error('Invalid explicit child-process debugging configuration');
      if (choice.explicit && choice.value === true) throw Error('Child-process debugging requires separate supervised endpoints; use a single Node launch in this local profile.');
      if (!choice.explicit && result.autoAttachChildProcesses === true) await notifySingleTarget();
      // Select the supported default before returning through RPC. WeakMap
      // metadata is lost when Theia serializes the resolved configuration.
      return { ...result, autoAttachChildProcesses: false };
    });
    wrapper.resolveDebugConfigurationWithSubstitutedVariables = (...args) => resolveOrCancel(async () => {
      const choice = childChoice(args[1]);
      const configuration = original ? await original.apply(provider, args) : args[1];
      return configure(configuration, choice);
    });
    return register.call(this, type, wrapper, trigger);
  };
  const registerFactory = debug.registerDebugAdapterDescriptorFactory;
  if (registerFactory) debug.registerDebugAdapterDescriptorFactory = function (type, factory) {
    if (!['node', 'pwa-node'].includes(type)) return registerFactory.call(this, type, factory);
    const wrapper = Object.create(factory);
    wrapper.createDebugAdapterDescriptor = async (...args) => {
      try { return await factory.createDebugAdapterDescriptor.apply(factory, args); }
      catch (error) { await release(args[0]?.configuration?.__ynxJsLaunch)?.catch(cleanup => console.error('JavaScript descriptor cleanup:', cleanup)); throw error; }
    };
    return registerFactory.call(this, type, wrapper);
  };
  debug.onDidStartDebugSession?.(session => {
    const record = launches.get(session.configuration?.__ynxJsLaunch);
    if (record) { clearTimeout(record.timer); record.session = session; finishObservedLaunch(session.configuration.__ynxJsLaunch, record); }
  });
  debug.onDidTerminateDebugSession?.(session => {
    release(session.configuration?.__ynxJsLaunch)?.catch(error => console.error('JavaScript debug cleanup:', error));
  });
  return {
    async whenIdle() { while (pendingCleanup.size) await Promise.allSettled([...pendingCleanup]); if ([...launches.values()].some(record => record.uncertainPrepare)) throw Error('Original JavaScript preparation remains unconfirmed'); if (cleanupErrors.length) throw new AggregateError(cleanupErrors.splice(0), 'Local JavaScript debug cleanup failed'); },
    async dispose() { for (const id of [...launches.keys()]) release(id); await this.whenIdle(); }
  };
};
let debugRequestId = 0;
function adaptTestDebugging(debug) {
  if (!debug?.registerDebugAdapterTrackerFactory || debugApis.has(debug)) return;
  debugApis.add(debug);
  const start = debug.startDebugging;
  debug.startDebugging = function (folder, configuration, options) {
    const run = options?.testRun, lifecycle = runLifecycles.get(run);
    if (!lifecycle) return start.call(this, folder, configuration, options);
    if (run.ended || run.token.isCancellationRequested) return Promise.resolve(false);
    // An ephemeral correlation key, never a permission or persisted identity.
    // Named launch configurations cannot carry it; their false/reject path is
    // still handled, but tracker correlation requires the normal config object.
    const key = `${run.id}:${++debugRequestId}`;
    let registration, endListener, closed = false, launched = false;
    const release = () => {
      closed = true; testDebugAttempts.delete(key); registration?.dispose(); endListener?.dispose();
    };
    const fail = error => { if (!closed) { release(); lifecycle.fail(error); } };
    try {
      if (configuration && typeof configuration === 'object') {
        configuration = { ...configuration, __ynxTestAdapterRequest: key };
        testDebugAttempts.set(key, { fail, cancel() { if (!closed) { release(); lifecycle.cancel(); } } });
        registration = debug.registerDebugAdapterTrackerFactory('*', {
          createDebugAdapterTracker(session) {
            if (closed || session.configuration?.__ynxTestAdapterRequest !== key) return;
            return {
              onDidSendMessage(message) {
                if (message.type !== 'response' || !['initialize', 'launch', 'attach'].includes(message.command)) return;
                if (message.success === false) fail(new Error(message.message || `Debug adapter ${message.command} failed`));
                else if (message.success === true && (message.command === 'launch' || message.command === 'attach')) launched = true;
              },
              onError: fail,
              onExit() {
                // Theia 1.76 drops exit code/signal. A connection closed before
                // launch is authoritative failure; after launch preserve normal
                // test-result pipe draining and the extension's own end().
                if (!launched) fail(new Error('Debug adapter connection closed before launch completed'));
                else release();
              },
            };
          },
        });
      }
      endListener = run.onDidEnd(release);
      const result = start.call(this, folder, configuration, options);
      return Promise.resolve(result).then(value => {
        if (!value) fail(new Error('Debug session could not be started'));
        return value;
      }, error => { fail(error); throw error; });
    } catch (error) { fail(error); throw error; }
  };
}
exports.adaptTestController = (controller, Source, reportBeforeRunFailure = () => {}) => {
  if (controllers.has(controller)) return controller;
  controllers.add(controller);
  const requests = new Map();
  const testIdentities = new WeakMap();
  const observedCollections = new WeakSet();
  const observeCollection = collection => {
    if (!collection || typeof collection.add !== 'function' || observedCollections.has(collection)) return;
    observedCollections.add(collection); const add = collection.add;
    collection.add = function (item, ...args) {
      const visited = new WeakSet();
      const retire = value => {
        if (!value || typeof value !== 'object' || visited.has(value)) return;
        visited.add(value); testIdentities.delete(value);
        if (value.children && typeof value.children.forEach === 'function') {
          observeCollection(value.children); value.children.forEach(retire);
        }
      };
      // A provider may refresh a collection by adding the same object again.
      // Retire its identity only when this is an actual attachment change.
      const unchanged = item && typeof item === 'object' && typeof this.get === 'function' && this.get(item.id) === item;
      if (!unchanged) retire(item);
      return add.call(this, item, ...args);
    };
  };
  observeCollection(controller.items);
  const identityFor = item => {
    let id = testIdentities.get(item);
    if (!id) { id = require('node:crypto').randomUUID(); testIdentities.set(item, id); }
    return id;
  };
  // Preserve an opaque identity alongside the framework's ordinary test
  // delta. Legacy clients ignore the extra property and keep their path API.
  const mapDelta = controller.mapDelta;
  if (typeof mapDelta === 'function') controller.mapDelta = function (delta) {
    const mapped = mapDelta.call(this, delta);
    mapped.__ynxTestProtocol = 1;
    const annotate = (item, value) => {
      if (!item || !value || typeof item !== 'object' || !Array.isArray(item.path) || typeof item.children?.forEach !== 'function') return;
      if (this.items.find(item.path) !== item) return;
      value.__ynxTestItemV1 = identityFor(item);
      if (Array.isArray(value.children)) {
        const children = new Map(); item.children.forEach(child => children.set(child.id, child));
        for (const child of value.children) annotate(children.get(child.id), child);
      }
    };
    annotate(delta.value, mapped.value); return mapped;
  };
  // Weak tombstones retain cancellation/failure for late async createTestRun.
  const requestEntries = new WeakMap();
  let disposed = false;
  let cancellationDepth = 0;
  const createRun = controller.createTestRun;
  controller.createTestRun = function (request, ...args) {
    const entry = requestEntries.get(request), standaloneReceipts = entry ? undefined : new WeakMap();
    if (standaloneReceipts && Array.isArray(request?.include)) {
      const visited = new WeakSet();
      const capture = item => {
        if (!item || typeof item !== 'object' || visited.has(item)) return;
        visited.add(item);
        try {
          if (!Array.isArray(item.path) || controller.items.find(item.path) !== item) return;
          standaloneReceipts.set(item, identityFor(item)); item.children?.forEach?.(capture);
        } catch { /* Unverifiable items remain unbound. */ }
      };
      for (const item of request.include) capture(item);
    }
    const run = createRun.call(this, request, ...args);
    const end = run.end;
    const states = new Map();
    const receiptFor = item => {
      const receipts = entry ? (entry.protectedSelection ? entry.selectedReceipts : undefined) : standaloneReceipts;
      if (!receipts || !item || typeof item !== 'object') return undefined;
      let receipt = receipts.get(item);
      if (receipt) return receipt;
      // Tests discovered during a run can still be bound on their first
      // event, provided that exact object is currently attached to the tree.
      try {
        if (!Array.isArray(item.path) || controller.items.find(item.path) !== item) return null;
        receipt = identityFor(item); receipts.set(item, receipt); return receipt;
      } catch { return null; }
    };
    const update = run.updateTestState;
    run.updateTestState = function (item, state) {
      if (!this.ended) {
        states.set(item, state.state);
        const receipt = receiptFor(item);
        if (receipt !== undefined) state.__ynxTestItemV1 = receipt;
      }
      return update.call(this, item, state);
    };
    const output = run.appendOutput;
    run.appendOutput = function (...values) {
      if (!this.ended) {
        const receipt = receiptFor(values[2]);
        if (receipt === undefined) return output.apply(this, values);
        const batcher = this.changeBatcher, change = batcher?.changeOccurred, owner = this;
        if (typeof change !== 'function') throw Error('Original test output batching is unavailable.');
        const descriptor = Object.getOwnPropertyDescriptor(batcher, 'changeOccurred'); let annotated = false;
        const beforeFlush = function (...args) {
          if (!annotated) {
            annotated = true;
            const last = owner.testOutputDeltas?.at(-1);
            if (last?.itemPath) last.__ynxTestItemV1 = receipt;
          }
          return change.apply(this, args);
        };
        Object.defineProperty(batcher, 'changeOccurred', { configurable: true, writable: true, value: beforeFlush });
        try { return output.apply(this, values); }
        finally {
          if (batcher.changeOccurred === beforeFlush) {
            if (descriptor) Object.defineProperty(batcher, 'changeOccurred', descriptor);
            else delete batcher.changeOccurred;
          }
        }
      }
    };
    run.end = function () {
      if (this.ended) return;
      end.call(this);
      // The installed framework exposes this event but does not fire it.
      this.onDidEndEmitter.fire();
    };
    const createdAfterRetirement = !!entry?.finished;
    const finish = (error, failed = false) => {
      if (run.ended) return;
      if (failed) {
        const message = { message: error instanceof Error ? error.message : String(error) };
        run.appendOutput(`Test execution error: ${message.message}\r\n`);
        // State values are the retained framework's Queued/Running. Never
        // overwrite completed tests or pretend a cancellation is a failure.
        for (const [item, state] of states) if (state === 1 || state === 2) run.errored(item, message);
        // A provider can fail before reporting some explicitly selected
        // tests. Preserve all reported states and attribute the provider
        // error only to still-owned items whose state is absent. With several
        // runs the request does not identify which run owns an unseen item.
        if (!createdAfterRetirement && entry?.runCount === 1 && Array.isArray(request?.include)) {
          const seen = new Set(), excluded = Array.isArray(request.exclude) ? request.exclude : [];
          for (const item of request.include) {
            const path = item?.path;
            if (!Array.isArray(path) || seen.has(item) || states.has(item) || controller.items.find(path) !== item) continue;
            if (excluded.some(value => Array.isArray(value?.path) && value.path.length <= path.length && value.path.every((part, index) => path[index] === part))) continue;
            seen.add(item); run.errored(item, message);
          }
        }
      }
      run.end();
    };
    runLifecycles.set(run, { fail(error) { if (entry) entry.finish(error, true); else { finish(error, true); run.cancel(); } }, cancel() { if (entry) entry.finish(); else { finish(); run.cancel(); } } });
    if (entry) {
      entry.hadRun = true;
      entry.runCount = (entry.runCount || 0) + 1;
      entry.runs.add(run);
      run.onDidEnd(() => {
        entry.runs.delete(run);
        // Native activeRuns is keyed by request, so an intermediate run end
        // must not remove another live run created for that same request.
        const remaining = [...entry.runs].find(value => !value.ended);
        if (remaining) controller.activeRuns.set(request, remaining);
        if (entry.settled && !entry.runs.size) entry.release();
      });
      entry.finishRun.set(run, finish);
      if (entry.finished) {
        run.cancel();
        finish(entry.error, entry.failed);
      }
    } else if (disposed) {
      run.cancel(); finish();
    }
    return run;
  };
  const runForUI = controller.runTestsForUI;
  controller.runTestsForUI = function (...args) {
    if (disposed) return;
    const report = error => { try { Promise.resolve(reportBeforeRunFailure(error)).catch(() => {}); } catch {} };
    const profile = this.getProfile(args[0]);
    if (!profile) { report(Error('The test profile changed before dispatch; refresh the test list. No tests were started')); return; }
    // Theia otherwise drops unresolved paths and runs a partial selection,
    // or silently removes a missing exclusion from the original request.
    const selectedReceipts = new WeakMap(); let protectedSelection = false;
    try {
      const included = args[2], excluded = args[3];
      const normalize = (paths, selected = false) => {
        if (!Array.isArray(paths)) throw Error('Invalid test paths');
        return paths.map(path => {
          if (!Array.isArray(path) || !path.length) throw Error('Invalid test path');
          let segments = path, receipt; const tail = path[path.length - 1];
          if (tail && typeof tail === 'object' && !Array.isArray(tail)) {
            if (Object.keys(tail).length !== 1 || typeof tail.__ynxTestItemV1 !== 'string') throw Error('Invalid test identity');
            receipt = tail.__ynxTestItemV1; segments = path.slice(0, -1);
          }
          if (!segments.length || segments.some(part => typeof part !== 'string')) throw Error('Invalid test path');
          const item = this.items.find(segments);
          if (!item || (receipt !== undefined && testIdentities.get(item) !== receipt)) throw Error('Test identity changed');
          // Legacy callers supply paths only. They cannot prove what the
          // frontend originally selected, but results can still be bound to
          // the exact host objects resolved at dispatch time.
          if (selected) {
            protectedSelection = true; const visited = new WeakSet();
            const capture = value => {
              if (!value || typeof value !== 'object' || visited.has(value)) return;
              visited.add(value);
              if (!Array.isArray(value.path) || this.items.find(value.path) !== value) return;
              selectedReceipts.set(value, identityFor(value));
              value.children?.forEach?.(capture);
            };
            capture(item);
          }
          return segments;
        });
      };
      args[2] = normalize(included, true); args[3] = normalize(excluded);
    } catch (error) { report(Error('The test selection changed or could not be verified; no tests were started', { cause: error })); return; }
    const handler = profile.runHandler;
    const wrapped = (request) => {
      const source = new Source();
      const entry = { source, selectedReceipts, protectedSelection, runs: new Set(), finishRun: new WeakMap(), settled: false, finished: disposed, failed: false, error: undefined,
        finish(error, failed = false) {
          if (entry.finished) return;
          entry.finished = true; entry.error = error; entry.failed = failed;
          // Seal results before notifying cancellation listeners, which may
          // synchronously end runs or create another run.
          cancellationDepth++;
          try {
            const live = [...entry.runs];
            for (const run of live) entry.finishRun.get(run)(error, failed);
            source.cancel();
            for (const run of live) run.cancel();
          } finally {
            cancellationDepth--; entry.release();
          }
        }, release() {
        if (cancellationDepth || requests.get(request) !== entry) return;
        requests.delete(request); source.dispose();
      } };
      requests.set(request, entry);
      requestEntries.set(request, entry);
      try {
        const result = handler.call(profile, request, source.token);
        const settled = () => {
          entry.settled = true;
          if (!entry.runs.size) entry.release();
        };
        if (result?.then) result.then(settled, error => {
          console.error(error);
          if (!entry.finished && !entry.hadRun) {
            report(error);
          }
          entry.finish(error, true); settled();
        });
        else settled();
        return result;
      } catch (error) {
        entry.finish(error, true);
        entry.settled = true;
        if (!entry.runs.size) entry.release();
        throw error;
      }
    };
    profile.runHandler = wrapped;
    try { return runForUI.apply(this, args); }
    finally { if (profile.runHandler === wrapped) profile.runHandler = handler; }
  };
  const cancelRun = controller.cancelRun;
  controller.cancelRun = function (runId) {
    const targets = [...requests.values()].filter(entry => runId === undefined ||
      [...entry.runs].some(run => run.id === runId));
    cancellationDepth++;
    try {
      if (runId === undefined || !targets.length || [...this.activeRuns.values()].some(run => run.id === runId)) {
        cancelRun.call(this, runId);
      } else {
        // Several native runs can share one request, but only the latest is
        // present in the framework map. Select the actual owned run by ID.
        for (const entry of targets) for (const run of entry.runs) if (run.id === runId) run.cancel();
      }
      targets.forEach(entry => {
        // Native cancellation comes first, preserving adapter process cleanup.
        entry.source.cancel(); entry.finish();
      });
    } finally {
      cancellationDepth--;
      targets.forEach(entry => { if (!entry.runs.size) entry.release(); });
    }
  };
  const dispose = controller.dispose;
  controller.dispose = function () {
    disposed = true;
    this.cancelRun();
    [...requests.values()].forEach(entry => entry.release());
    return dispose.call(this);
  };
  return controller;
};
exports.adaptApi = api => {
  const NativeSource = api.CancellationTokenSource;
  let CompatibleSource = constructors.get(NativeSource);
  if (!CompatibleSource) {
    CompatibleSource = class extends NativeSource {
      cancel() {
        if (this._token === emptyToken) return;
        super.cancel();
      }
      dispose(cancel = false) {
        if (cancel) this.cancel();
        this._parentListener?.dispose();
        if (!this._token) this._token = emptyToken;
        else this._token.dispose?.();
      }
    };
    constructors.set(NativeSource, CompatibleSource);
  }
  api.CancellationTokenSource = CompatibleSource;
  exports.adaptLocalDebugging(api);
  exports.adaptLocalJsDebugging(api);
  adaptTestDebugging(api.debug);
  if (api.tests && !testApis.has(api.tests)) {
    testApis.add(api.tests);
    const create = api.tests.createTestController;
    api.tests.createTestController = function (...args) {
      return exports.adaptTestController(create.apply(this, args), CompatibleSource, error => {
        const detail = error?.message || String(error);
        return api.window?.showErrorMessage?.(`Test provider failed before reporting a run: ${detail}. Check the original test state before retrying.`);
      });
    };
  }
  return api;
};

exports.doInitialization = (apiFactory, plugin) => {
  // This owned file is copied beside the framework's sealed initializer.
  // Delegate plugin attribution, CJS/ESM loading and version metadata intact.
  require('./plugin-vscode-init').doInitialization(
    owner => exports.adaptApi(apiFactory(owner)), plugin);
};
