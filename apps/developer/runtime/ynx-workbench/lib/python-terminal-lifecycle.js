'use strict';
const URI = require('@theia/core/lib/common/uri').default;
const { PythonTerminalWidget } = require('./python-terminal-widget');
const { readProjectContext } = require('./bounded-project-context');
const COMMANDS = Object.freeze({ prepare: 'ynx.debug.terminal.prepare', beginCreation: 'ynx.debug.terminal.beginCreation', cancelCreation: 'ynx.debug.terminal.cancelCreation', bind: 'ynx.debug.terminal.bind', activate: 'ynx.debug.terminal.activate', finish: 'ynx.debug.terminal.finish', status: 'ynx.debug.terminal.status', abandon: 'ynx.debug.terminal.abandon' });
const launchIdentity = session => [session?.configuration?.type, session?.configuration?.request, session?.configuration?.program, session?.configuration?.cwd, session?.options?.workspaceFolderUri];
const sameLaunch = (session, identity) => launchIdentity(session).every((value,index) => Object.is(value,identity[index]));
const projectKeys = ['mode', 'workspace', 'projectId', 'workspaceUri', 'instanceId', 'platform'];
const sameProject = (context, identity) => !!context && projectKeys.every((key,index) => Object.is(context[key],identity[index]));
function belongsToProject(session, workspace) {
  const root = new URI().withScheme('file').withPath(workspace).normalizePath();
  const explicit = session.options?.workspaceFolderUri;
  if (explicit !== undefined && explicit !== null) {
    // A file URI may encode the same path with different legal spellings.
    // Compare full normalized URIs so authority, query and fragment remain
    // part of the project binding.
    if (typeof explicit !== 'string') return false;
    try { return root.isEqual(new URI(explicit).normalizePath()); } catch { return false; }
  }
  // The official Debug Python File command starts with an undefined folder.
  // Admit its resolved file only within this project; the backend supervisor
  // independently verifies real paths and sandbox permissions before launch.
  const inside = path => typeof path === 'string' && path.startsWith('/') &&
    root.isEqualOrParent(new URI().withScheme('file').withPath(path).normalizePath());
  return inside(session.configuration.program) &&
    (session.configuration.cwd === undefined || inside(session.configuration.cwd));
}
class PythonTerminalLifecycle {
  constructor(context, terminals, watcher, sessions) {
    this.context = context; this.terminals = terminals; this.watcher = watcher; this.sessions = sessions;
    this.entries = new Map(); this.threadLifecycles = new Map(); this.stopped = false; this.disposables = []; this.contextTimeoutMs = 1000;
  }
  registerCommands(registry) {
    for (const [operation, id] of Object.entries(COMMANDS)) this.disposables.push(registry.registerCommand({ id }, { execute: (...args) => operation === 'finish' ? this.finishWithContext(...args) : this[operation](...args) }));
  }
  initialize() {
    if (this.stopped) return;
    this.creationListener ||= this.terminals.onDidCreateTerminal(widget => {
      const capability = widget instanceof PythonTerminalWidget && widget.ownedPythonCreation;
      const entry = capability && this.entries.get(capability);
      if (!entry || entry.widget || !['prepared', 'creation-dispatched', 'creation-unknown'].includes(entry.phase) ||
          this.stopped && !['creation-dispatched', 'creation-unknown'].includes(entry.phase)) return;
      const abandoned = entry.phase === 'creation-unknown' || this.stopped && entry.phase === 'creation-dispatched';
      if (abandoned && entry.phase === 'creation-dispatched') {
        entry.phase = 'creation-unknown'; entry.abandonError ||= Error('Python terminal creation is unconfirmed; the original request was retained.');
      }
      if (entry.phase === 'creation-dispatched') entry.phase = 'prepared';
      entry.widget = widget;
      entry.close = widget.onDidDispose(() => this.release(capability));
      const captureTerminal = () => {
        const id = widget.terminalId;
        if (!Number.isSafeInteger(id) || id < 0) return;
        if (entry.terminalId === undefined) entry.terminalId = id;
        else if (entry.terminalId !== id) entry.terminalIdentityChanged = true;
      };
      entry.open = widget.onDidOpen(() => {
        captureTerminal();
        // A creation event precedes TerminalMain.start(). Wait for the actual
        // open event so cleanup cannot race a start not yet dispatched.
        if (entry.phase === 'creation-unknown' && Number.isSafeInteger(entry.terminalId) && !entry.terminalIdentityChanged) {
          entry.phase = 'prepared';
          try { this.abandon(capability); } catch (error) { if (entry.phase !== 'abandon-waiting') try { console.error('Python terminal creation cleanup is unconfirmed.', error); } catch {} }
        }
      });
      captureTerminal();
    });
  }
  beginCreation(capability) {
    const entry = this.entries.get(capability);
    if (this.stopped || !entry || entry.phase !== 'prepared' || entry.widget || this.sessions.getSession(entry.sessionId) !== entry.session || !sameLaunch(entry.session, entry.identity))
      throw Error('Python terminal creation identity is unavailable.');
    entry.creationDispatched = true; entry.phase = 'creation-dispatched'; return true;
  }
  cancelCreation(capability) {
    const entry = this.entries.get(capability);
    // The owning adapter invokes this only after admission is acknowledged and
    // before it has invoked createTerminal. Never use it to settle an unknown
    // creation or a terminal already observed by the frontend.
    if (this.stopped || !entry || entry.phase !== 'creation-dispatched' || entry.widget)
      throw Error('Python terminal creation cancellation is unconfirmed.');
    this.release(capability); return true;
  }
  async prepare(sessionId) {
    if (this.stopped) throw Error('Python terminal lifecycle has stopped.');
    this.initialize();
    const session = this.sessions.getSession(sessionId), identity = launchIdentity(session);
    const context = await readProjectContext(this.context, this.contextTimeoutMs);
    if (this.sessions.getSession(sessionId) !== session || !sameLaunch(session,identity)) throw Error('Python terminal original session is no longer current.');
    if (this.stopped || context?.mode !== 'local' || typeof context.workspace !== 'string' || !context.workspace.startsWith('/') ||
        !session || !['python','debugpy'].includes(session.configuration?.type) || session.configuration.request !== 'launch' ||
        !belongsToProject(session, context.workspace)) throw Error('Python terminal needs the current local project launch.');
    // A delayed context reply can describe the previous project even when the
    // original debug session has not yet been retired. Confirm the same
    // project before granting a terminal-creation capability.
    const projectIdentity = projectKeys.map(key => context[key]);
    const confirmedContext = await readProjectContext(this.context, this.contextTimeoutMs);
    if (this.stopped || this.sessions.getSession(sessionId) !== session || !sameLaunch(session, identity))
      throw Error('Python terminal original session is no longer current.');
    if (!sameProject(confirmedContext, projectIdentity) || !sameProject(context, projectIdentity))
      throw Error('Python terminal original project changed or is no longer current.');
    if (this.entries.size >= 128) throw Error('Close a completed Python terminal before opening another.');
    const workspace = context.workspace, projectId = context.projectId, hadLifecycle = this.threadLifecycles.has(session);
    this.installThreadLifecycle(session);
    try {
      if (this.stopped || this.sessions.getSession(sessionId) !== session || !sameLaunch(session, identity) || !sameProject(context, projectIdentity))
        throw Error('Python terminal original session or project is no longer current.');
    } catch (error) {
      // Do not retire a lifecycle already owned by another active terminal.
      if (!hadLifecycle) {
        try { this.releaseThreadLifecycle(session); }
        catch (cleanup) { throw new AggregateError([error, cleanup], 'Python terminal preparation and cleanup failed.', { cause: error }); }
      }
      throw error;
    }
    const capability = globalThis.crypto.randomUUID();
    const entry = { sessionId, session, identity, workspace, projectId, projectIdentity, phase: 'prepared' };
    entry.timeout = setTimeout(() => { try { this.abandon(capability); } catch (error) { try { console.error('Python terminal preparation cleanup is unconfirmed.', error); } catch {} } }, 30000); entry.timeout.unref?.();
    this.entries.set(capability, entry); return capability;
  }
  installThreadLifecycle(session) {
    const existing = this.threadLifecycles.get(session);
    if (existing) { if (existing.admissionFailed) throw existing.admissionError; if (existing.retirementFailed) throw existing.retirementError; if (existing.retiring) throw Error('Python thread lifecycle retirement is in progress.'); if (existing.ended) throw Error('Python debug session ended during terminal preparation.'); return; }
    if (typeof session.handleThread !== 'function' || typeof session.scheduleUpdateThreads !== 'function') return;
    const descriptor = Object.getOwnPropertyDescriptor(session, 'handleThread'), original = session.handleThread;
    const scheduleDescriptor = Object.getOwnPropertyDescriptor(session, 'scheduleUpdateThreads');
    if (descriptor && !descriptor.configurable || scheduleDescriptor && !scheduleDescriptor.configurable) return;
    const record = { descriptor, scheduleDescriptor, active: new Set(), ended: false, installing: true, disposables: [], waiting: [] };
    record.cancel = () => { clearTimeout(record.timer); for (const resolve of record.waiting.splice(0)) resolve(); };
    // Retained p-debounce has no cancellation API. Keep its 100 ms coalescing
    // behavior, while making this admitted session's queued refresh retireable.
    record.schedule = () => {
      if (record.ended) return Promise.resolve();
      clearTimeout(record.timer);
      const pending = new Promise(resolve => record.waiting.push(resolve));
      // Theia's thread event handler does not await the scheduled refresh.
      // Mark this promise handled without changing the rejection returned to
      // callers that do await it.
      void pending.catch(() => {});
      record.timer = setTimeout(() => {
        const waiting = record.waiting.splice(0);
        // Converting the invocation to a promise also propagates synchronous
        // failures to every coalesced caller instead of throwing from the timer.
        let result;
        try { result = session.updateThreads(undefined); }
        catch (error) { result = Promise.reject(error); }
        result = Promise.resolve(result);
        void result.catch(error => { try { console.error('Python terminal thread refresh failed.', error); } catch {} });
        for (const resolve of waiting) resolve(result);
      }, 100);
      return pending;
    };
    const cancel = () => { record.ended = true; record.cancel(); };
    record.wrapper = function(event) {
      const { reason, threadId } = event.body;
      if (reason === 'started') record.active.add(threadId);
      else if (reason === 'exited') record.active.delete(threadId);
      const result = original.call(this, event);
      // Theia schedules a threads request 100 ms after a started event, but
      // leaves that timer alive when a short Python process exits meanwhile.
      // A session may already have threads when this hook is installed. Only
      // retire the query when both the observed starts and Theia's current
      // thread list are empty; an unavailable count is not proof of exit.
      if (record.ended || reason === 'exited' && record.active.size === 0 && session.threadCount === 0) record.cancel();
      return result;
    };
    // Claim this session before installing hooks so partial admission can be
    // rolled back without permitting a second registration of an unknown hook.
    this.threadLifecycles.set(session, record);
    try {
      Object.defineProperty(session, 'handleThread', { configurable: true, writable: true, value: record.wrapper });
      Object.defineProperty(session, 'scheduleUpdateThreads', { configurable: true, writable: true, value: record.schedule });
      const ensureCurrent = () => { if (record.ended || this.stopped || this.threadLifecycles.get(session) !== record) throw Error('Python debug session ended during terminal preparation.'); };
      for (const event of ['exited', 'terminated']) if (session.connection?.on) { record.disposables.push(session.connection.on(event, cancel)); ensureCurrent(); }
      if (session.onDispose) { record.disposables.push(session.onDispose(() => this.releaseThreadLifecycle(session))); ensureCurrent(); }
      ensureCurrent(); record.installing = false;
    } catch (error) {
      // Keep the claim visible during rollback: a throwing registration may
      // have installed a listener without returning its disposable.
      record.admissionFailed = true; record.admissionError = error;
      try { this.releaseThreadLifecycle(session, true); }
      catch (cleanup) { record.admissionError = new AggregateError([error, cleanup], 'Python thread lifecycle admission and cleanup failed.', { cause: error }); }
      // Do not repeat any cleanup whose result may itself be unknown.
      record.wrapper = undefined; record.schedule = undefined; record.installing = false;
      throw record.admissionError;
    }
  }
  releaseThreadLifecycle(session, retain = false) {
    const record = this.threadLifecycles.get(session); if (!record) return;
    // A synchronous end/disposal callback can run inside listener admission.
    // Keep the claim until admission has received and retired that listener.
    if (record.installing && !retain) { record.ended = true; record.cancel(); return; }
    if (record.retirementFailed) throw record.retirementError;
    if (record.retiring) throw Error('Python thread lifecycle retirement is in progress.');
    record.retiring = true; record.ended = true; record.cancel();
    const failures = [];
    for (const disposable of record.disposables.splice(0)) try { disposable.dispose(); } catch (error) { failures.push(error); }
    try { if (record.wrapper && session.handleThread === record.wrapper) {
      if (record.descriptor) Object.defineProperty(session, 'handleThread', record.descriptor);
      else delete session.handleThread;
    } } catch (error) { failures.push(error); }
    try { if (record.schedule && session.scheduleUpdateThreads === record.schedule) {
      if (record.scheduleDescriptor) Object.defineProperty(session, 'scheduleUpdateThreads', record.scheduleDescriptor);
      else delete session.scheduleUpdateThreads;
    } } catch (error) { failures.push(error); }
    record.retiring = false;
    if (failures.length) {
      const failure = failures.length === 1 ? failures[0] : new AggregateError(failures, 'Python thread lifecycle cleanup failed.', { cause: failures[0] });
      if (!retain) { record.retirementFailed = true; record.retirementError = failure; record.wrapper = undefined; record.schedule = undefined; }
      throw failure;
    }
    if (!retain) this.threadLifecycles.delete(session);
  }
  async bind(capability, id) {
    const entry = this.entries.get(capability), widget = entry?.widget;
    const validate = () => {
      if (entry && (this.sessions.getSession(entry.sessionId) !== entry.session || !sameLaunch(entry.session,entry.identity))) throw Error('Python terminal original session is no longer current.');
      if (this.stopped || this.entries.get(capability) !== entry || entry?.phase !== 'prepared' || !widget || widget.isDisposed || widget.id !== id || this.terminals.getById(id) !== widget ||
          widget.ownedPythonCreation !== capability) throw Error('Python terminal does not match its exact creation.');
    };
    validate();
    const context = await readProjectContext(this.context, this.contextTimeoutMs);
    validate();
    if (!sameProject(context, entry.projectIdentity) || !belongsToProject(entry.session, context.workspace))
      throw Error('Python terminal original project changed.');
    clearTimeout(entry.timeout); entry.phase = 'bound'; return true;
  }
  async activate(capability) {
    const entry = this.entries.get(capability), widget = entry?.widget;
    const validate = () => {
      if (entry && (this.sessions.getSession(entry.sessionId) !== entry.session || !sameLaunch(entry.session,entry.identity))) throw Error('Python terminal original session is no longer current.');
      if (this.stopped || this.entries.get(capability) !== entry || entry?.phase !== 'bound' || !widget || widget.isDisposed ||
          this.terminals.getById(widget.id) !== widget || widget.ownedPythonCreation !== capability) throw Error('Python terminal activation is stale.');
    };
    validate(); const context = await readProjectContext(this.context, this.contextTimeoutMs); validate();
    if (!sameProject(context, entry.projectIdentity) || !belongsToProject(entry.session, context.workspace))
      throw Error('Python terminal original project changed.');
    entry.phase = 'running'; return true;
  }
  async finishWithContext(capability, code) {
    const entry = this.entries.get(capability);
    if (entry?.phase !== 'running' || this.stopped) return this.finish(capability, code);
    // Reserve this exact completion while the read-only host check is pending.
    // No completion event has been dispatched if the check fails or times out.
    entry.phase = 'finish-checking';
    try {
      const context = await readProjectContext(this.context, this.contextTimeoutMs);
      if (this.stopped || this.entries.get(capability) !== entry || entry.phase !== 'finish-checking') throw Error('Python terminal result is stale or invalid.');
      if (!sameProject(context, entry.projectIdentity)) throw Error('Python terminal original project changed.');
      entry.phase = 'running';
      return this.finish(capability, code);
    } finally {
      if (this.entries.get(capability) === entry && entry.phase === 'finish-checking') entry.phase = 'running';
    }
  }
  finish(capability, code) {
    const entry = this.entries.get(capability), widget = entry?.widget;
    if (entry?.phase === 'finish-unknown') throw entry.finishError;
    const current = () => {
      if (this.stopped || this.entries.get(capability) !== entry || !widget || widget.isDisposed || this.terminals.getById(widget.id) !== widget ||
          widget.ownedPythonCreation !== capability || entry.terminalIdentityChanged || !Number.isSafeInteger(entry.terminalId) || entry.terminalId < 0 || widget.terminalId !== entry.terminalId) return false;
      // TerminalWatcher broadcasts by numeric ID. A reused ID would also
      // deliver this completion to an unrelated live terminal.
      const terminals = this.terminals.all;
      return Array.isArray(terminals) && terminals.includes(widget) && terminals.every(other => other === widget || other.isDisposed || other.terminalId !== entry.terminalId);
    };
    if (entry?.phase !== 'running' || !current() ||
        (code !== undefined && (!Number.isInteger(code) || code < -2147483648 || code > 2147483647))) throw Error('Python terminal result is stale or invalid.');
    // The session may have just ended normally. Its established creation binding
    // survives that ordering, but cannot be reused after widget close or finish.
    entry.phase = 'finishing';
    let dispatched = false;
    try {
      const client = this.watcher.getTerminalClient();
      if (!current()) throw Error('Python terminal identity is stale.');
      dispatched = true;
      client.onTerminalExitChanged({ terminalId: entry.terminalId, code, reason: 2, attached: false });
      if (!current()) throw Error('Python terminal identity changed while delivering its exit.');
      if (widget.exitStatus?.code !== code || widget.exitStatus?.reason !== 2) throw Error('The native Python terminal did not accept its exit status.');
      widget.sealOwnedPythonResult(capability); entry.completedCode = code; entry.phase = 'completed'; return true;
    } catch (error) {
      if (dispatched) { entry.phase = 'finish-unknown'; entry.finishError = error; }
      else if (entry.phase === 'finishing') entry.phase = 'running';
      throw error;
    }
  }
  status(capability, code) {
    const entry = this.entries.get(capability), widget = entry?.widget;
    return !this.stopped && entry?.phase === 'completed' && entry.completedCode === code && !!widget && !widget.isDisposed &&
      widget.ownedPythonCreation === capability && !entry.terminalIdentityChanged && widget.terminalId === entry.terminalId && this.terminals.getById(widget.id) === widget && widget.exitStatus?.reason === 2 && widget.exitStatus?.code === code;
  }
  release(capability) {
    const entry = this.entries.get(capability); if (!entry) return;
    this.entries.delete(capability); clearTimeout(entry.timeout);
    const failures = [];
    for (const listener of [entry.close, entry.open]) try { listener?.dispose(); } catch (error) { failures.push(error); }
    try { this.retireCreationListener(); } catch (error) { failures.push(error); }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'Python terminal listener cleanup failed.', { cause: failures[0] });
  }
  retireCreationListener() {
    if (!this.stopped) return;
    if (this.creationListenerFailed) throw this.creationListenerFailure;
    if (!this.creationListener || [...this.entries.values()].some(entry => !entry.widget && ['creation-dispatched', 'creation-unknown'].includes(entry.phase))) return;
    const listener = this.creationListener; this.creationListener = undefined;
    try { listener.dispose(); } catch (error) { this.creationListenerFailed = true; this.creationListenerFailure = error; throw error; }
  }
  abandon(capability) {
    const entry = this.entries.get(capability); if (!entry) return;
    // A failed exit acknowledgement may have already reached the widget.
    // Disposing it can issue a second backend close, especially for code 0.
    // Keep the original widget and error until its own disposal resolves it.
    if (entry.phase === 'finish-unknown') throw entry.finishError;
    if (entry.phase === 'finishing' || entry.phase === 'finish-checking') throw Error('Python terminal exit delivery is in progress.');
    if (entry.phase === 'abandon-unknown') throw entry.abandonError;
    if (entry.phase === 'creation-unknown') throw entry.abandonError;
    if (entry.phase === 'abandon-waiting') throw entry.abandonError;
    if (entry.phase === 'abandoning') throw Error('Python terminal disposal is in progress.');
    clearTimeout(entry.timeout); entry.timeout = undefined;
    const widget = entry.widget;
    if (entry.phase === 'creation-dispatched' && !widget) {
      entry.phase = 'creation-unknown'; entry.abandonError = Error('Python terminal creation is unconfirmed; the original request was retained.'); throw entry.abandonError;
    }
    if (entry.phase === 'completed' || !widget || widget.isDisposed) { this.release(capability); return; }
    try {
      const observed = entry.terminalId;
      if (this.terminals.getById(widget.id) !== widget || widget.ownedPythonCreation !== capability || entry.terminalIdentityChanged ||
          (observed === undefined ? widget.terminalId !== -1 : widget.terminalId !== observed)) throw Error('Python terminal identity is unconfirmed; the original terminal was retained.');
    } catch (error) { entry.phase = 'abandon-unknown'; entry.abandonError = error; throw error; }
    if (widget.ownedPythonStartFailure) { const error = widget.ownedPythonStartFailure.error; entry.phase = 'abandon-unknown'; entry.abandonError = error; throw error; }
    // TerminalMain emits creation before calling start. A cancellation in
    // that gap must retain the original widget until its open event; disposing
    // it now does not cancel the already dispatched creation/start sequence.
    if (entry.creationDispatched && entry.terminalId === undefined && !widget.ownedPythonStartPending) {
      entry.phase = 'creation-unknown'; entry.abandonError = Error('Python terminal creation is unconfirmed; the original request was retained.'); throw entry.abandonError;
    }
    if (widget.ownedPythonStartPending) {
      const prior = entry.phase, error = Error('Python terminal start is pending; the original terminal was retained.');
      entry.phase = 'abandon-waiting'; entry.abandonError = error;
      void widget.whenOwnedPythonStartsSettled().then(() => {
        if (this.entries.get(capability) !== entry || entry.phase !== 'abandon-waiting') return;
        entry.phase = prior;
        try { this.abandon(capability); } catch (failure) { try { console.error('Python terminal preparation cleanup is unconfirmed.', failure); } catch {} }
      }, failure => {
        if (this.entries.get(capability) !== entry || entry.phase !== 'abandon-waiting') return;
        entry.phase = 'abandon-unknown'; entry.abandonError = failure;
        try { console.error('Python terminal start outcome is unconfirmed.', failure); } catch {}
      });
      throw error;
    }
    entry.phase = 'abandoning';
    try {
      widget.dispose();
      if (this.entries.get(capability) === entry) {
        if (!widget.isDisposed) throw Error('Python terminal disposal is unconfirmed.');
        this.release(capability);
      }
    } catch (error) {
      if (this.entries.get(capability) === entry) { entry.phase = 'abandon-unknown'; entry.abandonError = error; }
      throw error;
    }
  }
  onStop() {
    this.stopped = true; const failures = [];
    for (const session of [...this.threadLifecycles.keys()]) try { this.releaseThreadLifecycle(session); } catch (error) { failures.push(error); }
    for (const [capability, entry] of this.entries) if (!['finish-unknown','finishing','finish-checking','abandon-unknown','abandon-waiting','abandoning'].includes(entry.phase)) try { this.abandon(capability); } catch (error) { failures.push(error); }
    try { this.retireCreationListener(); } catch (error) { failures.push(error); }
    for (const disposable of this.disposables.splice(0)) try { disposable.dispose(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, 'Python terminal shutdown was not fully confirmed.');
  }
}
module.exports = { PythonTerminalLifecycle, COMMANDS };
