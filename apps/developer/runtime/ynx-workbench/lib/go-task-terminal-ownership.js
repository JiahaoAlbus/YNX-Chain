'use strict';
const { identity } = require('./go-foreign-task-result');
const installed = new WeakSet(), owners = new WeakMap(), selecting = new WeakSet(), hydration = new WeakMap();
function installOn(prototype) {
  if (installed.has(prototype)) return;
  const init = prototype.init, update = prototype.updateTerminalOnTaskExit, list = prototype.getTaskTerminalWidgets, select = prototype.getWidgetToRunTask;
  if ([init, update, list, select].some(fn => typeof fn !== 'function')) throw Error('Review the task terminal ownership contract.');
  installed.add(prototype);
  prototype.init = function (...args) {
    const records = new Map(), manager = this, gate = {ready:false, epoch:0, pending:false, failedContexts:new Set()}; owners.set(this, records); hydration.set(this, gate);
    const retain = event => {
      const key = identity(event), id = event?.terminalId;
      if (!key || !Number.isSafeInteger(id) || id < 0 || records.has(id)) return;
      const record = { key, ctx:event.ctx, taskId:event.taskId, config:event.config, finished:false }; records.set(id, record); return record;
    };
    // Observe the original identity before the framework's exit listener can
    // mark the terminal reusable. A missing or mismatched exit proves nothing.
    this.taskWatcher.onTaskCreated(event => {
      retain(event);
    });
    this.taskWatcher.onTaskExit(event => {
      const record = records.get(event?.terminalId);
      const exitKnown = Number.isInteger(event?.code) || Number.isInteger(event?.signal) || typeof event?.signal === 'string' && !!event.signal;
      if (record && exitKnown && identity(event) === record.key) record.finished = true;
    });
    this.terminalService.onDidCreateTerminal(widget => {
      if (widget?.kind !== 'task' || typeof widget.onDidDispose !== 'function') return;
      widget.onDidDispose(() => {
        for (const [id, record] of records) {
          if (record.widget === widget || !record.widget && widget.terminalId === id && (widget.taskId === undefined || widget.taskId === record.taskId)) records.delete(id);
        }
      });
    });
    const result = init.apply(this, args);
    const current = () => manager.workspaceService?.workspace?.resource?.toString();
    const hydrate = requestedContext => {
      gate.ready = false;
      if (gate.pending) return;
      gate.pending = true;
      let attempted, attemptedEpoch = gate.epoch;
      void (async () => {
        await manager.workspaceService?.ready;
        for (;;) {
          const epoch = gate.epoch, ctx = requestedContext || current(); requestedContext = undefined; attempted = ctx; attemptedEpoch = epoch;
          if (typeof ctx !== 'string' || !ctx || typeof manager.taskServer?.getTasks !== 'function') throw Error('Original task snapshot is unavailable.');
          const snapshot = await manager.taskServer.getTasks(ctx);
          if (!Array.isArray(snapshot)) throw Error('Original task snapshot is unavailable.');
          gate.failedContexts.delete(ctx);
          for (const info of snapshot) {
            if (info?.ctx !== ctx) continue;
            const record = retain(info); if (!record) continue;
            const widget = manager.terminalService.getByTerminalId?.(info.terminalId);
            if (widget?.kind === 'task' && !widget.isDisposed && (widget.taskId === undefined || widget.taskId === info.taskId) &&
                (!widget.taskConfig || identity({taskId:info.taskId,ctx,config:widget.taskConfig}) === record.key))
              manager.updateTerminalOnTaskExit(widget, false, false);
          }
          if (gate.epoch === epoch && current() === ctx) { gate.ready = true; return; }
        }
      })().catch(error => { if (typeof attempted === 'string' && attempted) gate.failedContexts.add(attempted); try { void Promise.resolve(manager.logger?.error?.('Original task snapshot is unavailable; retained terminals cannot be reused.', error)).catch(() => {}); } catch {} }).finally(() => {
        gate.pending = false;
        // A workspace change while the old query was pending was coalesced.
        // Even if that old query failed, the new project still needs its own
        // snapshot. Never retry a failure without a new workspace generation.
        if (gate.epoch !== attemptedEpoch) hydrate();
      });
    };
    gate.retry = hydrate;
    manager.workspaceService?.onWorkspaceChanged?.(() => { gate.epoch++; hydrate(); });
    hydrate();
    return result;
  };
  prototype.updateTerminalOnTaskExit = function (terminal, ...args) {
    const records = owners.get(this), record = records?.get(terminal?.terminalId);
    if (record) {
      if (!record.widget) {
        record.widget = terminal;
        const terminalId = terminal.terminalId;
        terminal.onDidDispose?.(() => { if (records.get(terminalId) === record) records.delete(terminalId); });
      }
      if (!record.finished) {
        terminal.busy = true; terminal.taskId = record.taskId; terminal.taskConfig = record.config;
        return;
      }
      // Retained output is deliberately not eligible for automatic reuse.
      return update.call(this, terminal, false, ...args.slice(1));
    }
    return update.call(this, terminal, ...args);
  };
  prototype.getTaskTerminalWidgets = function (...args) {
    const widgets = list.apply(this, args), records = owners.get(this);
    if (!selecting.has(this) || !records) return widgets;
    if (!hydration.get(this)?.ready) return [];
    // A missing configuration does not identify a restored terminal as free.
    return widgets.filter(widget => !records.has(widget.terminalId) && widget.taskConfig && !(widget.taskConfig.type === 'ynx-go' && widget.taskConfig._source === 'YNX Go'));
  };
  prototype.getWidgetToRunTask = function (...args) {
    // The pinned manager chooses an existing widget synchronously, before its
    // only await. Keep owned task output available until its widget is closed.
    const alreadySelecting = selecting.has(this); selecting.add(this);
    try { return select.apply(this, args); }
    finally { if (!alreadySelecting) selecting.delete(this); }
  };
}
async function openPrevious(manager, picker, messages, outputs, text = {}) {
  const records = owners.get(manager), workspace = manager?.workspaceService, terminals = manager?.terminalService;
  if (!records || typeof workspace?.onWorkspaceChanged !== 'function' || typeof terminals?.getByTerminalId !== 'function' || typeof picker?.show !== 'function' || typeof outputs?.getChannel !== 'function' || typeof outputs?.getChannels !== 'function')
    throw Error('Original task output is unavailable.');
  const current = () => workspace.workspace?.resource?.toString();
  const initial = current(); if (typeof initial !== 'string' || !initial) throw Error('Current project identity is unavailable.');
  let changed = false; const observer = workspace.onWorkspaceChanged(() => { changed = true; });
  if (!observer || typeof observer.dispose !== 'function') throw Error('Project change observation is unavailable.');
  const notify = (method, message) => { try { Promise.resolve(messages?.[method]?.(message)).catch(() => {}); } catch {} };
  const valid = (id, record, widget) => records.get(id) === record && !!widget && !widget.isDisposed && widget.terminalId === id &&
    terminals.getByTerminalId(id) === widget && (!record.widget || record.widget === widget) && widget.taskId === record.taskId &&
    identity({taskId:widget.taskId,ctx:record.ctx,config:widget.taskConfig}) === record.key;
  try {
    if (changed || current() !== initial) { notify('warn', text.changed || 'The project changed; no task output was opened.'); return false; }
    const items = [];
    for (const [id, record] of records) {
      if (record.ctx === initial) continue;
      const widget = record.widget || terminals.getByTerminalId(id);
      if (!valid(id, record, widget)) continue;
      items.push({label:`${text[record.config.stage] || record.config.stage} — ${record.ctx}`,description:record.finished ? (text.finished || 'Finished') : (text.running || 'Running or unconfirmed'),terminalId:id,record,widget});
    }
    const gate = hydration.get(manager);
    const unidentified = Array.isArray(terminals.all) && terminals.all.some(widget => widget?.kind === 'task' && !widget.isDisposed && !records.has(widget.terminalId) &&
      (!widget.taskConfig || widget.taskConfig.type === 'ynx-go' && widget.taskConfig._source === 'YNX Go'));
    if (!items.length) {
      if (!gate?.ready || unidentified || gate.failedContexts.size) {
        // A click is an explicit retry of a read-only query. Never issue a
        // second request while the original one is still pending.
        if (gate && !gate.pending && (!gate.ready || gate.failedContexts.size)) gate.retry?.(gate.failedContexts.values().next().value);
        notify('warn', gate?.pending ? (text.unconfirmed || 'Original task state is unconfirmed. Check again after the query completes.') :
          (text.identityUnknown || 'Original task identity is unconfirmed. Existing terminal output was retained.'));
      } else notify('info', text.empty || 'No retained task output from another project is available.');
      return false;
    }
    if (!gate?.ready || gate.pending || gate.failedContexts.size || unidentified) {
      if (gate && !gate.pending && (!gate.ready || gate.failedContexts.size)) gate.retry?.(gate.failedContexts.values().next().value);
      notify('warn', text.partial || 'Some original task results remain unconfirmed; the list may be incomplete.');
    }
    const selected = await picker.show(items, {placeholder:text.placeholder || 'Choose original project task output'});
    if (!selected) return false;
    if (changed || current() !== initial || !items.includes(selected) || !valid(selected.terminalId, selected.record, selected.widget)) {
      notify('warn', text.changed || 'The project or original terminal changed; no task output was opened.'); return false;
    }
    const buffer = selected.widget.buffer, length = buffer?.length;
    if (!Number.isSafeInteger(length) || length < 0 || typeof buffer.getLines !== 'function') throw Error('Original terminal output is unavailable.');
    const start = Math.max(0, length - 10000), active = buffer.term?.buffer?.active; let lines, truncated = start > 0;
    if (active && typeof active.getLine === 'function') {
      if (active.length !== length) throw Error('Original terminal output changed during inspection.');
      lines = [];
      for (let index = start; index < length; index++) {
        const line = active.getLine(index);
        if (!line || typeof line.translateToString !== 'function' || typeof line.isWrapped !== 'boolean') throw Error('Original terminal output is unavailable.');
        const value = line.translateToString(true);
        if (typeof value !== 'string') throw Error('Original terminal output is unavailable.');
        if (line.isWrapped && index === start) truncated = true;
        if (line.isWrapped && lines.length) lines[lines.length - 1] += value; else lines.push(value);
      }
      if (buffer.term?.buffer?.active !== active || active.length !== length) throw Error('Original terminal output changed during inspection.');
    } else lines = buffer.getLines(start, length - start, true);
    if (!Array.isArray(lines) || lines.length > length - start || lines.some(line => typeof line !== 'string')) throw Error('Original terminal output is unavailable.');
    if (changed || current() !== initial || !valid(selected.terminalId, selected.record, selected.widget)) {
      notify('warn', text.changed || 'The project or original terminal changed; no task output was opened.'); return false;
    }
    const base = `${text.snapshotLabel || 'Go output snapshot'} · ${selected.record.ctx} · ${selected.record.config.stage}`, names = new Set(outputs.getChannels().map(channel => channel.name));
    let name = base, suffix = 2; while (names.has(name)) name = `${base} (${suffix++})`;
    const channel = outputs.getChannel(name);
    channel.append(`${text.snapshot || 'Output snapshot; open again to refresh.'}\n${truncated ? (text.truncated || 'Earlier terminal lines are not shown.') + '\n' : ''}${lines.join('\n')}`);
    channel.show(); return true;
  } finally { observer.dispose(); }
}
function registerCommands(registry, resolve, locale) {
  const zh = String(locale || '').toLowerCase().startsWith('zh');
  registry.registerCommand({id:'ynx.workbench.openPreviousGoTask',category:'YNX',label:zh ? '查看其他项目的 Go 任务输出' : 'Open Previous Go Task Output'}, {
    execute: () => {
      const text = zh ? {build:'构建',test:'测试',run:'运行',finished:'已结束',running:'运行中或未确认',placeholder:'选择原项目任务输出',empty:'没有可查看的其他项目任务输出。',unconfirmed:'原任务状态尚未确认，请待查询结束后再次查看。',identityUnknown:'无法确认原终端对应的任务，已有输出已保留。',partial:'部分原任务状态尚未确认，列表可能不完整。',changed:'项目或原终端已变化，未打开任务输出。',snapshotLabel:'Go 输出快照',snapshot:'输出快照；再次打开可更新。',truncated:'较早的终端行未显示。'} : {};
      const {manager, picker, messages, outputs} = resolve();
      return openPrevious(manager, picker, messages, outputs, text);
    },
  });
}
function install() { installOn(require('@theia/task/lib/browser/task-terminal-widget-manager').TaskTerminalWidgetManager.prototype); }
module.exports = { install, installOn, openPrevious, registerCommands };
