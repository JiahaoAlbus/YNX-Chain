'use strict';
const { identity } = require('./go-foreign-task-result');
const installed = new WeakSet(), owners = new WeakMap(), selecting = new WeakSet();
function installOn(prototype) {
  if (installed.has(prototype)) return;
  const init = prototype.init, update = prototype.updateTerminalOnTaskExit, list = prototype.getTaskTerminalWidgets, select = prototype.getWidgetToRunTask;
  if ([init, update, list, select].some(fn => typeof fn !== 'function')) throw Error('Review the task terminal ownership contract.');
  installed.add(prototype);
  prototype.init = function (...args) {
    const records = new Map(); owners.set(this, records);
    // Observe the original identity before the framework's exit listener can
    // mark the terminal reusable. A missing or mismatched exit proves nothing.
    this.taskWatcher.onTaskCreated(event => {
      const key = identity(event), id = event?.terminalId;
      if (!key || !Number.isSafeInteger(id) || id < 0 || records.has(id)) return;
      records.set(id, { key, ctx:event.ctx, taskId:event.taskId, config:event.config, finished:false });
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
    return init.apply(this, args);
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
    return selecting.has(this) && records ? widgets.filter(widget => !records.has(widget.terminalId)) : widgets;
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
    if (!items.length) { notify('info', text.empty || 'No retained task output from another project is available.'); return false; }
    const selected = await picker.show(items, {placeholder:text.placeholder || 'Choose original project task output'});
    if (!selected) return false;
    if (changed || current() !== initial || !items.includes(selected) || !valid(selected.terminalId, selected.record, selected.widget)) {
      notify('warn', text.changed || 'The project or original terminal changed; no task output was opened.'); return false;
    }
    const buffer = selected.widget.buffer, length = buffer?.length;
    if (!Number.isSafeInteger(length) || length < 0 || typeof buffer.getLines !== 'function') throw Error('Original terminal output is unavailable.');
    const start = Math.max(0, length - 10000), lines = buffer.getLines(start, length - start, true);
    if (!Array.isArray(lines) || lines.length > length - start || lines.some(line => typeof line !== 'string')) throw Error('Original terminal output is unavailable.');
    if (changed || current() !== initial || !valid(selected.terminalId, selected.record, selected.widget)) {
      notify('warn', text.changed || 'The project or original terminal changed; no task output was opened.'); return false;
    }
    const base = `${text.snapshotLabel || 'Go output snapshot'} · ${selected.record.ctx} · ${selected.record.config.stage}`, names = new Set(outputs.getChannels().map(channel => channel.name));
    let name = base, suffix = 2; while (names.has(name)) name = `${base} (${suffix++})`;
    const channel = outputs.getChannel(name);
    channel.append(`${text.snapshot || 'Output snapshot; open again to refresh.'}\n${start ? (text.truncated || 'Earlier terminal lines are not shown.') + '\n' : ''}${lines.join('\n')}`);
    channel.show(); return true;
  } finally { observer.dispose(); }
}
function registerCommands(registry, resolve, locale) {
  const zh = String(locale || '').toLowerCase().startsWith('zh');
  registry.registerCommand({id:'ynx.workbench.openPreviousGoTask',category:'YNX',label:zh ? '查看其他项目的 Go 任务输出' : 'Open Previous Go Task Output'}, {
    execute: () => {
      const text = zh ? {build:'构建',test:'测试',run:'运行',finished:'已结束',running:'运行中或未确认',placeholder:'选择原项目任务输出',empty:'没有可查看的其他项目任务输出。',changed:'项目或原终端已变化，未打开任务输出。',snapshotLabel:'Go 输出快照',snapshot:'输出快照；再次打开可更新。',truncated:'较早的终端行未显示。'} : {};
      const {manager, picker, messages, outputs} = resolve();
      return openPrevious(manager, picker, messages, outputs, text);
    },
  });
}
function install() { installOn(require('@theia/task/lib/browser/task-terminal-widget-manager').TaskTerminalWidgetManager.prototype); }
module.exports = { install, installOn, openPrevious, registerCommands };
