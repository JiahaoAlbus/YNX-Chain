'use strict';
const { closeOwnedTerminal, hasOwnedTerminalClose, beginOwnedTerminalStart, hasUncertainTerminalStart, getUncertainTerminalStart } = require('./task-terminal-attachment');
const { readProjectContext } = require('./bounded-project-context');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
class CppDebugTerminalContribution {
  constructor(context, terminals, sessions, URI, retainOutput, messages) { Object.assign(this, { context, terminals, sessions, URI, retainOutput, messages }); this.records = new Map(); this.contextTimeoutMs = 1000; this.startTimeoutMs = 10000; this.creationTimeoutMs = 10000; this.openTimeoutMs = 10000; this.cleanupTimeoutMs = 10000; }
  initialize() {
    if (this.initialized || this.stopped) return;
    const creation = this.sessions.onDidCreateDebugSession(session => {
      const record = this.records.get(session.configuration?.__ynxCppRunId);
      if (!record || session.configuration?.type !== 'lldb-dap' || session.options?.workspaceFolderUri !== new this.URI(record.workspace).withScheme('file').toString()) return;
      // A repeated run identifier cannot transfer ownership away from the
      // session that first bound this terminal.
      if (record.session && record.session !== session) return;
      record.session = session;
      if (!Object.hasOwn(record, 'sessionId')) {
        record.sessionId = session.id;
        record.sessionBinding = { runId: session.configuration.__ynxCppRunId, type: session.configuration.type, workspace: session.options?.workspaceFolderUri };
      }
      if (record.ended) void this.stopSession(record).catch(error => this.reportCleanup(record, error));
    });
    let destruction;
    try { destruction = this.sessions.onDidDestroyDebugSession(session => {
      const direct = this.records.get(session.configuration?.__ynxCppRunId);
      const record = direct?.session === session ? direct : [...this.records.values()].find(candidate => candidate.session === session);
      if (record?.session === session) {
        if (record.sessionIdentityError || !this.matchesSession(record, session)) {
          record.sessionIdentityError ||= Error('C/C++ debug session identity changed.');
          this.reportCleanup(record, record.sessionIdentityError); return;
        }
        record.destroyed = true; void this.release(record.sessionBinding.runId, true).catch(error => this.reportCleanup(record, error));
      }
    }); } catch (error) { creation.dispose(); throw error; }
    this.creation = creation; this.destruction = destruction; this.initialized = true;
  }
  registerCommands(commands) {
    commands.registerCommand({ id: 'ynx.cpp.prepareDebugTerminal' }, { execute: (id, workspace) => this.prepare(id, workspace) });
    commands.registerCommand({ id: 'ynx.cpp.verifyDebugTerminal' }, { execute: id => this.verify(id) });
    commands.registerCommand({ id: 'ynx.cpp.releaseDebugTerminal' }, { execute: (id, discard) => this.release(id, discard === true) });
  }
  async verify(id) {
    const record = this.records.get(id);
    const check = () => {
      const binding = record?.terminalIdentity, terminal = record?.terminal;
      if (this.stopped || !record || this.records.get(id) !== record || record.ended || record.preparing || !binding || terminal?.terminalId !== binding.id || terminal?.shellTerminalServer !== binding.server)
        throw Error('C/C++ terminal identity changed or ended');
    };
    const project = async () => {
      const value = await readProjectContext(this.context, this.contextTimeoutMs); check();
      if (value?.mode !== 'local' || value.workspace !== record.workspace || value.projectId !== record.projectId) throw Error('C/C++ terminal project changed');
    };
    check(); await project();
    const result = await this.boundedCleanup(Promise.resolve().then(() => this.context.verifyCppTerminal(record.terminalIdentity.id, id, record.workspace)), 'C/C++ terminal verification timed out.');
    check(); if (!result || result.alive !== true || result.request !== id) throw Error('C/C++ terminal liveness is unconfirmed.');
    await project(); return true;
  }
  async prepare(id, workspace) {
    if (this.stopped || !UUID.test(id || '') || this.records.has(id)) throw Error('C/C++ terminal request is invalid');
    this.initialize();
    const record = { requestId: id, workspace, ended: false, preparing: true }; this.records.set(id, record);
    const current = () => !this.stopped && !record.ended && this.records.get(id) === record;
    const ensureProject = async () => {
      if (!current()) throw Error('C/C++ terminal request ended');
      const context = await readProjectContext(this.context, this.contextTimeoutMs);
      if (!current()) throw Error('C/C++ terminal request ended');
      if (context?.mode !== 'local' || context.workspace !== workspace || context.projectId !== record.projectId) throw Error('C/C++ terminal project changed');
    };
    const ensureTerminal = () => {
      const bound = record.terminalIdentity;
      if (!bound || record.terminal?.terminalId !== bound.id || record.terminal?.shellTerminalServer !== bound.server)
        throw record.terminalIdentityError ||= Error('C/C++ terminal identity changed; original close is unconfirmed.');
    };
    let preparationFailed = false, preparationError;
    try {
      const context = await readProjectContext(this.context, this.contextTimeoutMs);
      if (!current() || context?.mode !== 'local' || context.workspace !== workspace) throw Error('C/C++ terminal project changed');
      if (!UUID.test(context.projectId || '')) throw Error('C/C++ terminal project identity is unavailable');
      record.projectId = context.projectId;
      let creationTimer;
      const creation = Promise.resolve().then(() => this.terminals.newTerminal({ title: 'C/C++ Debug', cwd: new this.URI(workspace).withScheme('file'), shellPath: '/usr/bin/tail', shellArgs: ['-f', '/dev/null'], env: { YNX_CPP_DEBUG_TERMINAL: id }, kind: 'debug', useServerTitle: false }));
      void creation.then(terminal => { if (record.creationUnknown) record.unconfirmedTerminal = terminal; }, () => {});
      try { record.terminal = await Promise.race([creation, new Promise((_, reject) => {
        creationTimer = setTimeout(() => { record.creationUnknown = Error('C/C++ terminal creation timed out; its outcome is unconfirmed.'); reject(record.creationUnknown); }, this.creationTimeoutMs);
      })]); } finally { clearTimeout(creationTimer); }
      this.retainOutput(record.terminal);
      record.closeListener = record.terminal.onTerminalDidClose(() => { record.externalClose = true; void this.release(id).catch(error => this.reportCleanup(record, error)); });
      record.disposeListener = record.terminal.onDidDispose(() => { void this.release(id).catch(error => this.reportCleanup(record, error)); });
      await ensureProject();
      beginOwnedTerminalStart(record.terminal);
      let startTimer;
      try { await Promise.race([Promise.resolve().then(() => record.terminal.start()), new Promise((_, reject) => {
        startTimer = setTimeout(() => { record.startUnknown = Error('C/C++ terminal start timed out; its outcome is unconfirmed.'); reject(record.startUnknown); }, this.startTimeoutMs);
      })]); } finally { clearTimeout(startTimer); }
      record.terminalIdentity = { id: record.terminal.terminalId, server: record.terminal.shellTerminalServer };
      await ensureProject(); ensureTerminal();
      let deviceTimer, info;
      try { info = await Promise.race([Promise.resolve().then(() => this.context.getCppTerminalDevice(record.terminalIdentity.id, id, workspace)), new Promise((_, reject) => {
        deviceTimer = setTimeout(() => reject(Error('C/C++ terminal device lookup timed out.')), this.contextTimeoutMs);
      })]); } finally { clearTimeout(deviceTimer); }
      if (!current() || !/^\/dev\/ttys[0-9]+$/.test(info?.device || '')) throw Error('C/C++ terminal request ended');
      await ensureProject(); ensureTerminal();
      const armed = await this.boundedCleanup(Promise.resolve().then(() => this.context.armCppTerminalExit(record.terminalIdentity.id, id, workspace)), 'C/C++ terminal exit observation timed out; its outcome is unconfirmed.');
      if (!armed || armed.armed !== true || armed.request !== id) throw Error('C/C++ terminal exit observation is unconfirmed.');
      await ensureProject(); ensureTerminal();
      let openTimer;
      try { await Promise.race([Promise.resolve().then(() => this.terminals.open(record.terminal, { mode: 'activate', widgetOptions: { area: 'bottom' } })), new Promise((_, reject) => {
        openTimer = setTimeout(() => { record.openUnknown = Error('C/C++ terminal open timed out; its outcome is unconfirmed.'); reject(record.openUnknown); }, this.openTimeoutMs);
      })]); } finally { clearTimeout(openTimer); }
      await ensureProject(); ensureTerminal();
      const live = await this.boundedCleanup(Promise.resolve().then(() => this.context.verifyCppTerminal(record.terminalIdentity.id, id, workspace)), 'C/C++ terminal verification timed out.');
      if (!live || live.alive !== true || live.request !== id) throw Error('C/C++ terminal liveness is unconfirmed.');
      await ensureProject(); ensureTerminal();
      return info;
    } catch (error) { record.ended = true; preparationFailed = true; preparationError = error; throw error; }
    finally {
      record.preparing = false;
      if (record.ended) try { await this.release(id, true); }
      catch (cleanupError) {
        if (preparationFailed) throw new AggregateError([preparationError, cleanupError], 'C/C++ terminal preparation and cleanup failed.', { cause: preparationError });
        throw cleanupError;
      }
    }
  }
  reportCleanup(record, error) {
    if (!record.cleanupFailed) { record.cleanupFailed = true; record.cleanupError = error; }
    const original = record.cleanupError;
    try { Promise.resolve(record.session?.logger?.error?.(original)).catch(() => {}); } catch {}
    try { Promise.resolve(this.messages?.error('C/C++ debug cleanup failed: ' + String(original?.message ?? original).slice(0, 1000))).catch(() => {}); } catch {}
  }
  boundedCleanup(operation, message, onTimeout = () => {}) {
    let timer;
    return Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => { onTimeout(); reject(Error(message)); }, this.cleanupTimeoutMs);
    })]).finally(() => clearTimeout(timer));
  }
  matchesSession(record, session) {
    const binding = record.sessionBinding;
    return record.session === session && typeof record.sessionId === 'string' && !!record.sessionId && session.id === record.sessionId && !!binding &&
      session.configuration?.__ynxCppRunId === binding.runId && session.configuration?.type === binding.type && session.options?.workspaceFolderUri === binding.workspace;
  }
  async stopSession(record) {
    if (record.destroyed || !record.session) return;
    if (record.stopPromise) return record.stopPromise;
    if (record.sessionIdentityError) throw record.sessionIdentityError;
    const session = record.session;
    if (typeof record.sessionId !== 'string' || !record.sessionId) throw Error('C/C++ debug session identity is missing');
    const sessionId = record.sessionId;
    const identityChanged = () => record.sessionIdentityError ||= Error('C/C++ debug session identity changed.');
    if (!this.matchesSession(record, session)) throw identityChanged();
    const terminateOriginal = () => {
      if (!this.matchesSession(record, session)) throw identityChanged();
      return this.sessions.debug.terminateDebugSession(sessionId);
    };
    let expired = false;
    const operation = Promise.resolve().then(async () => {
      let termination;
      if (!this.matchesSession(record, session)) throw identityChanged();
      // Match the retained Theia manager's stop callback, awaiting its exact
      // backend cleanup rather than accidentally terminating a current session.
      await session.stop(false, () => {
        if (expired) return;
        termination = Promise.resolve().then(terminateOriginal);
        termination.catch(() => {});
      });
      if (!termination && !record.destroyed && !expired) termination = Promise.resolve().then(terminateOriginal);
      await termination;
      if (!expired && !this.matchesSession(record, session)) throw identityChanged();
    });
    record.stopPromise = this.boundedCleanup(operation, 'C/C++ debug stop timed out; its outcome is unconfirmed.', () => { expired = true; });
    // A failed response can follow a dispatched disconnect or termination.
    // Keep that original outcome until the session is observed destroyed.
    await record.stopPromise;
  }
  async release(id, discard = false) {
    const record = this.records.get(id); if (!record) return;
    record.ended = true;
    if (record.preparing) return; // Pending creation/start must close its eventual real PTY.
    if (discard) record.discard = true;
    if (record.closing) {
      await record.closing;
      if ((record.discard || record.session) && this.records.get(id) === record) this.records.delete(id);
      return;
    }
    record.closing = Promise.resolve().then(async () => {
      record.closeListener?.dispose(); record.disposeListener?.dispose();
      let stopError, closeError, stopFailed = false, closeFailed = false;
      try { await this.stopSession(record); } catch (error) { stopFailed = true; stopError = error; }
      try {
        if (record.creationUnknown) throw record.creationUnknown;
        if (record.startUnknown) throw record.startUnknown;
        if (record.terminal && hasUncertainTerminalStart(record.terminal)) throw getUncertainTerminalStart(record.terminal);
        if (record.terminalIdentityError || record.terminalIdentity && (record.terminal?.terminalId !== record.terminalIdentity.id || record.terminal?.shellTerminalServer !== record.terminalIdentity.server))
          throw record.terminalIdentityError ||= Error('C/C++ terminal identity changed; original close is unconfirmed.');
        if (!record.terminalClosed && record.terminal && Number.isSafeInteger(record.terminal.terminalId) && record.terminal.terminalId >= 0) {
          if (!record.terminalClosePromise) {
            const terminalId = record.terminal.terminalId;
            const previousClose = hasOwnedTerminalClose(record.terminal, terminalId);
            if (record.externalClose || previousClose) {
              // The earlier close acknowledges dispatch only. Await the
              // backend observer bound before the terminal was opened.
              const acknowledgement = previousClose ? closeOwnedTerminal(record.terminal, record.terminal.shellTerminalServer, terminalId) : Promise.resolve();
              record.terminalClosePromise = this.boundedCleanup(acknowledgement.then(async () => {
                const receipt = await this.context.observeCppTerminalExit(terminalId, record.requestId, record.workspace);
                if (!receipt || receipt.exited !== true || receipt.request !== record.requestId) throw Error('C/C++ terminal exit receipt is unconfirmed.');
              }), 'C/C++ terminal close timed out; its outcome is unconfirmed.');
            } else {
              const server = { close: async value => {
                const receipt = await this.context.terminateCppTerminal(value, record.requestId, record.workspace);
                if (!receipt || receipt.exited !== true || receipt.request !== record.requestId) throw Error('C/C++ terminal exit receipt is unconfirmed.');
              } };
              record.terminalClosePromise = this.boundedCleanup(closeOwnedTerminal(record.terminal, server, terminalId), 'C/C++ terminal close timed out; its outcome is unconfirmed.');
            }
          }
          await record.terminalClosePromise; record.terminalClosed = true;
        }
        else if (!record.terminalClosed) { record.terminalClosePromise ||= Promise.resolve().then(() => record.terminal?.dispose()); await record.terminalClosePromise; record.terminalClosed = true; }
      } catch (error) { closeFailed = true; closeError = error; }
      if (stopFailed && closeFailed) throw new AggregateError([stopError, closeError], 'C/C++ debug cleanup was not confirmed.', { cause: stopError });
      if (stopFailed) throw stopError;
      if (closeFailed) throw closeError;
      if (record.openUnknown) throw record.openUnknown;
      record.closeListener?.dispose(); record.disposeListener?.dispose();
      if ((record.discard || record.session) && this.records.get(id) === record) this.records.delete(id);
      // A user may close the PTY between preparation and session creation.
      // Keep this ended request as a tombstone so its late session is stopped.
    });
    try { await record.closing; } catch (error) { record.closing = undefined; throw error; }
  }
  async onStop() { this.stopped = true; this.creation?.dispose(); this.destruction?.dispose(); await Promise.all([...this.records.keys()].map(id => this.release(id))); }
}
module.exports = { CppDebugTerminalContribution };
