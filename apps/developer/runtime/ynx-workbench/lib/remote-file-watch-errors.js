'use strict';
const { Disposable } = require('@theia/core/lib/common/disposable');
const installed = new WeakSet(), attempts = new WeakMap();

// Theia's remote watch API returns a disposable immediately but the original
// RPC can reject later. Preserve that disposable and report failures only for
// the still-current subscription and connection attempt.
function install(prototype) {
  if (installed.has(prototype)) return;
  if (typeof prototype.watch !== 'function' || typeof prototype.reconnect !== 'function') throw Error('Review the remote file watch contract.');
  const issue = (provider, id, entry) => {
    let current = attempts.get(provider); if (!current) { current = new Map(); attempts.set(provider, current); }
    const token = {}, server = provider.server; current.set(id, token);
    const request = server.watch(id, entry.uri, entry.options);
    Promise.resolve(request).catch(error => {
      console.error('The original remote file watch request failed:', error);
      if (current.get(id) !== token || provider.watchOptions.get(id) !== entry || provider.server !== server) return;
      provider.onFileWatchErrorEmitter.fire();
    });
  };
  prototype.watch = function(resource, options) {
    const id = this.watcherSequence++, entry = { uri: resource.toString(), options };
    this.watchOptions.set(id, entry);
    try { issue(this, id, entry); }
    catch (error) { this.watchOptions.delete(id); attempts.get(this)?.delete(id); throw error; }
    const toUnwatch = Disposable.create(() => {
      this.watchOptions.delete(id); attempts.get(this)?.delete(id); this.server.unwatch(id);
    });
    this.toDispose.push(toUnwatch); return toUnwatch;
  };
  prototype.reconnect = function() {
    for (const [id, entry] of this.watchOptions.entries()) issue(this, id, entry);
  };
  installed.add(prototype);
}
module.exports = { install };
