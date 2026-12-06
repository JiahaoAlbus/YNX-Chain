'use strict';
const URI = require('@theia/core/lib/common/uri').default;
const { nls } = require('@theia/core/lib/common/nls');
const { readProjectContext } = require('./bounded-project-context');
const { beginInputTracking, cancelTrackedInput, confirmTrackedInput, endInputTracking, closeOwnedTerminal, hasOwnedTerminalClose, hasUncertainTerminalStart } = require('./task-terminal-attachment');
// Theia finalizes output when both the process and its output channel close,
// then unconditionally disposes the widget. Retain that finalization sequence
// for this owned terminal, but use its existing wait-on-exit close interaction.
function retainTerminalOutput(terminal) {
  if (typeof terminal.finalizeAndDispose !== 'function') return;
  let finalized = false;
  terminal.finalizeAndDispose = function () {
    if (finalized) return;
    finalized = true;
    this.term.write('', () => {
      if (this.isDisposed) return;
      if (this._commandHistoryState?.currentCommand) this.finishCurrentCommand();
      this.waitOnExit(true);
    });
  };
}
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
// Theia 1.76 runInTerminal returns the persistent terminal's processId.
// DAP distinguishes that shell PID from the debuggee PID. This owned adapter
// changes only the response for a current supervised local Node launch.
// Correlation metadata is not an extension security boundary or a grant.
class LocalJsDebugTerminalContribution {
  constructor(context, sessions, terminals, messages) { this.context = context; this.sessions = sessions; this.terminals = terminals; this.messages = messages; this.unconfirmedTerminals = new WeakSet(); this.records = new Map(); this.closedTerminals = new WeakMap(); this.terminalBindings = new WeakMap(); this.stopped = false; this.contextTimeoutMs = 1000; this.inputTimeoutMs = 10000; this.cleanupTimeoutMs = 10000; this.pidTimeoutMs = 10000; this.creationTimeoutMs = 10000; this.startTimeoutMs = 10000; this.openTimeoutMs = 10000; }
  markUnconfirmed(record, terminal) {
    if (!terminal || (typeof terminal !== 'object' && typeof terminal !== 'function')) return;
    (record.unconfirmedTerminals ||= new Set()).add(terminal); this.unconfirmedTerminals.add(terminal);
  }
  registerCommands(commands) {
    const chinese = String(nls.locale || '').toLowerCase().startsWith('zh');
    commands.registerCommand({ id: 'ynx.debug.inspectUnconfirmedJsTerminals', label: chinese ? 'YNX：检查未确认的 JavaScript 终端' : 'YNX: Inspect unconfirmed JavaScript terminals' }, { execute: () => this.inspectUnconfirmedTerminals() });
  }
  async inspectUnconfirmedTerminals() {
    const all = this.terminals?.all;
    if (!Array.isArray(all)) throw Error('The original terminal list is unavailable.');
    const matches = all.filter(terminal => terminal && !terminal.isDisposed && this.unconfirmedTerminals.has(terminal));
    const names = matches.slice(0, 10).map(terminal => {
      const value = typeof terminal.id === 'string' ? terminal.id.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) : '';
      const title = typeof terminal.title?.label === 'string' ? terminal.title.label.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) : '';
      return title ? `${title} (${value || 'identity unavailable'})` : value || '(terminal identity unavailable)';
    });
    const chinese = String(nls.locale || '').toLowerCase().startsWith('zh');
    const extra = matches.length > names.length ? ` (+${matches.length - names.length})` : '';
    const detail = matches.length ? (chinese ? `未确认的 JavaScript 终端：${names.join('、')}${extra}。请在重试前检查原终端。` : `Unconfirmed JavaScript terminals: ${names.join(', ')}${extra}. Inspect the original terminal before retrying.`) : (chinese ? '当前工作台中没有可查询的未确认 JavaScript 终端部件。这不代表之前的操作已经完成。' : 'No unconfirmed JavaScript terminal widgets are currently available in this workbench. This does not confirm any earlier operation completed.');
    if (!this.messages?.info) throw Error('The terminal status display is unavailable.');
    await this.messages.info(detail);
  }
  initialize() {
    if (this.creation || this.stopped) return;
    const creation = this.sessions.onDidCreateDebugSession(session => this.install(session));
    let destruction;
    try { destruction = this.sessions.onDidDestroyDebugSession(session => this.restore(session)); }
    catch (error) { creation.dispose(); throw error; }
    this.creation = creation; this.destruction = destruction;
  }
  install(session) {
    const configuration = session.configuration, env = configuration?.env;
    if (this.stopped || this.records.has(session) || !['node','pwa-node'].includes(configuration?.type) || configuration.request !== 'launch' ||
        configuration.console !== 'integratedTerminal' || !UUID.test(configuration.__ynxJsLaunch || '') || env?.YNX_JS_DEBUG_LAUNCH !== configuration.__ynxJsLaunch ||
        env.YNX_WORKSPACE_MODE !== 'local' || !UUID.test(env.YNX_LOCAL_PROJECT_ID || '') || !/^[a-f0-9]{64}$/.test(env.YNX_JS_DEBUG_CREDENTIAL || '') ||
        !configuration.runtimeExecutable?.endsWith('/local-js-debug-launcher.sh') || typeof session.runInTerminal !== 'function') return;
    const descriptor = Object.getOwnPropertyDescriptor(session, 'runInTerminal'), original = session.runInTerminal;
    if (descriptor && !descriptor.configurable) throw Error('Local Node terminal response cannot be adapted');
    const owner = this, record = { descriptor, wrapper: undefined, ended: false, terminals: new Set() };
    record.endPromise = new Promise(resolve => { record.signalEnd = resolve; });
    const wrapper = async function(request) {
      const requestedProjectId = env.YNX_LOCAL_PROJECT_ID;
      const context = await readProjectContext(owner.context, owner.contextTimeoutMs);
      if (record.ended || owner.stopped) throw Error('Local JavaScript terminal launch has ended');
      if (context?.mode !== 'local' || typeof context.workspace !== 'string' ||
          session.options?.workspaceFolderUri !== new URI(context.workspace).withScheme('file').toString() ||
          request?.arguments?.kind !== 'integrated') {
        if (record.bound) throw Error('The original JavaScript debug project or terminal request changed.');
        return original.call(this, request);
      }
      record.bound = true;
      const workspace = context.workspace, projectId = context.projectId;
      if (projectId !== requestedProjectId || env.YNX_LOCAL_PROJECT_ID !== requestedProjectId) throw Error('The original JavaScript debug project changed or its identity is unavailable.');
      const ensureProject = async () => {
        const current = await readProjectContext(owner.context, owner.contextTimeoutMs);
        if (record.ended || owner.stopped) throw Error('Local JavaScript terminal launch has ended');
        if (current?.mode !== 'local' || current.workspace !== workspace || current.projectId !== projectId || env.YNX_LOCAL_PROJECT_ID !== projectId ||
            session.options?.workspaceFolderUri !== new URI(workspace).withScheme('file').toString())
          throw Error('The original JavaScript debug project changed.');
      };
      // Serialize owned requests until their input outcome is known. Otherwise
      // a second request can pass the failure check while the first is pending.
      const previous = record.launchTurn;
      let release;
      const turn = new Promise(resolve => { release = resolve; });
      record.launchTurn = turn;
      if (previous) await Promise.race([previous, record.endPromise]);
      try {
        if (record.ended || owner.stopped) throw Error('Local JavaScript terminal launch has ended');
        if (record.inputFailed) throw Error('The original JavaScript terminal launch has an unresolved input outcome, shell creation outcome or cleanup outcome.');
        await ensureProject();
        // A new shell receives DAP's current env at PTY creation only. Passing env
        // again to executeCommand serializes credentials into visible shell text.
        if (record.ended) throw Error('Local JavaScript terminal launch has ended');
        const { title, cwd, args, env } = request.arguments;
        let creationTimer, abandoned = false;
        const creation = Promise.resolve().then(() => this.terminalServer.newTerminal({ title, cwd, env, kind: 'debug', useServerTitle: false }));
        void creation.then(terminal => { if (abandoned) owner.markUnconfirmed(record, terminal); }, () => {});
        let terminal;
        try { terminal = await Promise.race([creation, new Promise((_, reject) => {
          creationTimer = setTimeout(() => reject(Error('Original JavaScript terminal creation timed out; its outcome is unconfirmed.')), owner.creationTimeoutMs);
        })]); } catch (error) { abandoned = true; record.inputFailed = true; throw error; }
        finally { clearTimeout(creationTimer); }
        if (record.ended || owner.stopped) { terminal.dispose(); throw Error('Local JavaScript terminal launch has ended'); }
        try { await ensureProject(); } catch (error) { terminal.dispose?.(); throw error; }
        retainTerminalOutput(terminal);
        let result, inputDispatched = false, startUnknown = false;
        try {
          let startTimer;
          try { await Promise.race([Promise.resolve().then(() => terminal.start()), new Promise((_, reject) => {
            startTimer = setTimeout(() => { startUnknown = true; reject(Error('Original JavaScript terminal start timed out; its outcome is unconfirmed.')); }, owner.startTimeoutMs);
          })]); } finally { clearTimeout(startTimer); }
          owner.terminalBindings.set(terminal, { id: terminal.terminalId, server: terminal.shellTerminalServer });
          const ensureTerminal = () => {
            const binding = owner.terminalBindings.get(terminal);
            if (!binding || terminal.terminalId !== binding.id || terminal.shellTerminalServer !== binding.server)
              throw Error('Original JavaScript terminal identity changed.');
          };
          record.terminals.add(terminal);
          await ensureProject(); ensureTerminal();
          let openTimer;
          try { await Promise.race([Promise.resolve().then(() => this.terminalServer.open(terminal)), new Promise((_, reject) => {
            openTimer = setTimeout(() => { record.inputFailed = true; reject(Error('Original JavaScript terminal open timed out; its outcome is unconfirmed.')); }, owner.openTimeoutMs);
          })]); } finally { clearTimeout(openTimer); }
          await ensureProject(); ensureTerminal();
          const input = beginInputTracking(terminal, async () => { await ensureProject(); ensureTerminal(); return true; }, () => { ensureTerminal(); return true; });
          if (typeof terminal.sendText === 'function' && !input) throw Error('Original JavaScript terminal input tracking is unavailable.');
          let confirmed = false;
          try {
            inputDispatched = true;
            if (input) {
              let timer;
              try { await Promise.race([Promise.resolve().then(() => terminal.executeCommand({ cwd, args })), new Promise((_, reject) => {
                timer = setTimeout(() => { cancelTrackedInput(terminal, input); reject(Error('Original JavaScript terminal command timed out; its outcome is unconfirmed.')); }, owner.inputTimeoutMs);
              })]); } finally { clearTimeout(timer); }
            } else await terminal.executeCommand({ cwd, args });
            await confirmTrackedInput(terminal, input);
            confirmed = true;
          } finally { endInputTracking(terminal, input, confirmed); }
          if (record.ended || owner.stopped) throw Error('Local JavaScript terminal launch has ended');
          let pidTimer;
          try { result = { processId: await Promise.race([terminal.processId, new Promise((_, reject) => {
            pidTimer = setTimeout(() => reject(Error('Original JavaScript terminal PID timed out; its outcome is unconfirmed.')), owner.pidTimeoutMs);
          })]) }; } finally { clearTimeout(pidTimer); }
          await ensureProject(); ensureTerminal();
          if (record.ended || owner.stopped) throw Error('Local JavaScript terminal launch has ended');
          if (!Number.isSafeInteger(result.processId) || result.processId <= 0) throw Error('Local terminal did not return a real shell PID');
        } catch (error) {
          // A timed-out start may still create a shell. Its original widget
          // and result must remain available; neither close nor retry it.
          if (startUnknown) { record.inputFailed = true; owner.markUnconfirmed(record, terminal); throw error; }
          const uncertainStart = hasUncertainTerminalStart(terminal);
          if (inputDispatched || uncertainStart) record.inputFailed = true;
          // An ID observed after an uncertain start is not proof that this
          // widget still owns that process. Keep the original for recovery.
          if (uncertainStart) {
            owner.markUnconfirmed(record, terminal);
            // An attachment may already have dispatched its own close. Reuse
            // only that recorded outcome; never initiate a new close by ID.
            if (Number.isSafeInteger(terminal.terminalId) && terminal.terminalId >= 0 && hasOwnedTerminalClose(terminal, terminal.terminalId)) {
              try { await owner.closeTerminal(terminal); } catch (cleanup) {
                throw new AggregateError([error, cleanup], 'JavaScript terminal launch and cleanup failed.', { cause: error });
              }
            }
            throw error;
          }
          try { await owner.closeTerminal(terminal); } catch (cleanup) {
            record.inputFailed = true;
            throw new AggregateError([error, cleanup], 'JavaScript terminal launch and cleanup failed.', { cause: error });
          }
          record.terminals.delete(terminal); throw error;
        }
        if (!Number.isSafeInteger(result?.processId) || result.processId <= 0) throw Error('Local terminal did not return a real shell PID');
        const { processId, ...remaining } = result;
        // No-debug targets have no Inspector telemetry. Their authenticated host
        // observer ends the session; never give the adapter the long-lived shell
        // PID to poll or kill as though it were the target.
        return configuration.noDebug === true ? remaining : { ...remaining, shellProcessId: processId };
      } finally {
        if (record.launchTurn === turn) record.launchTurn = undefined;
        release();
      }
    };
    Object.defineProperty(session, 'runInTerminal', { configurable: true, writable: true, value: wrapper });
    record.wrapper = wrapper; this.records.set(session, record);
  }
  async closeTerminal(terminal) {
    // Closing the backend shell preserves the widget and its output evidence.
    if (this.closedTerminals.has(terminal)) return this.closedTerminals.get(terminal);
    const binding = this.terminalBindings.get(terminal);
    if (binding && (terminal.terminalId !== binding.id || terminal.shellTerminalServer !== binding.server)) {
      const unknown = Promise.reject(Error('Original JavaScript terminal identity changed; shell close is unconfirmed.'));
      this.closedTerminals.set(terminal, unknown); return unknown;
    }
    if (!Number.isSafeInteger(terminal.terminalId) || terminal.terminalId < 0) {
      // No backend identity means no close was dispatched or confirmed. Keep
      // this outcome even if an identity appears later; it must not authorize
      // automatic cleanup or another launch against an uncertain shell.
      const unknown = Promise.reject(Error('Original JavaScript terminal identity is unavailable; shell close is unconfirmed.'));
      this.closedTerminals.set(terminal, unknown); return unknown;
    }
    if (Number.isSafeInteger(terminal.terminalId) && terminal.terminalId >= 0) {
      let timer;
      const closed = Promise.race([closeOwnedTerminal(terminal, terminal.shellTerminalServer, terminal.terminalId), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Original JavaScript terminal close timed out; its outcome is unconfirmed.')), this.cleanupTimeoutMs);
      })]).finally(() => clearTimeout(timer));
      this.closedTerminals.set(terminal, closed);
      await closed;
    }
  }
  restore(session) {
    const record = this.records.get(session); if (!record) return;
    record.ended = true;
    record.signalEnd();
    for (const terminal of record.terminals) void this.closeTerminal(terminal).catch(error => { try { Promise.resolve(session.logger?.error?.('Local JavaScript shell cleanup failed', error)).catch(() => {}); } catch {} });
    if (session.runInTerminal === record.wrapper) {
      if (record.descriptor) Object.defineProperty(session, 'runInTerminal', record.descriptor);
      else delete session.runInTerminal;
    }
    this.records.delete(session);
  }
  onStop() { this.stopped = true; this.creation?.dispose(); this.destruction?.dispose(); for (const session of [...this.records.keys()]) this.restore(session); }
}
exports.LocalJsDebugTerminalContribution = LocalJsDebugTerminalContribution;

exports.retainTerminalOutput = retainTerminalOutput;
