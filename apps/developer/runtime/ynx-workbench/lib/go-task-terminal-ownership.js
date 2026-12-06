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
      records.set(id, { key, taskId:event.taskId, config:event.config, finished:false });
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
function install() { installOn(require('@theia/task/lib/browser/task-terminal-widget-manager').TaskTerminalWidgetManager.prototype); }
module.exports = { install, installOn };
