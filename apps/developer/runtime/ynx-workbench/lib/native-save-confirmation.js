'use strict';

// The pinned framework save command starts the save service without awaiting
// it. Native callers need the original completion before acknowledging Save.
const installed = new WeakSet();
const installedAll = new WeakSet();
function installSaveAll(prototype, isDirty) {
  if (installedAll.has(prototype)) return;
  if (typeof prototype.saveAll !== 'function' || typeof isDirty !== 'function') throw Error('Review the framework save-all confirmation contract.');
  const original = prototype.saveAll; installedAll.add(prototype);
  prototype.saveAll = async function(options) {
    const before = this.widgets;
    await original.call(this, options);
    if ([...before, ...this.widgets].some(widget => isDirty(widget))) throw Error('Some original editor changes remain unconfirmed.');
    return true;
  };
}
function install(prototype, isDirty) {
  if (!prototype) {
    prototype = require('@theia/core/lib/browser/common-frontend-contribution').CommonFrontendContribution.prototype;
    isDirty = require('@theia/core/lib/browser/saveable').Saveable.isDirty;
    installSaveAll(require('@theia/core/lib/browser/shell/application-shell').ApplicationShell.prototype, isDirty);
  }
  if (installed.has(prototype)) return;
  if (typeof prototype.save !== 'function' || typeof isDirty !== 'function') throw Error('Review the framework save confirmation contract.');
  installed.add(prototype);
  prototype.save = async function(options) {
    const widget = this.shell.currentWidget;
    const saved = await this.saveResourceService.save(widget, options);
    if (this.shell.currentWidget !== widget || isDirty(widget)) throw Error('The original editor still has unconfirmed changes.');
    return saved;
  };
}
module.exports = { install, installSaveAll };
