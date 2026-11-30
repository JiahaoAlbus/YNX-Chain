'use strict';

// The pinned framework save command starts the save service without awaiting
// it. Native callers need the original completion before acknowledging Save.
const installed = new WeakSet();
function install(prototype, isDirty) {
  if (!prototype) {
    prototype = require('@theia/core/lib/browser/common-frontend-contribution').CommonFrontendContribution.prototype;
    isDirty = require('@theia/core/lib/browser/saveable').Saveable.isDirty;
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
module.exports = { install };
