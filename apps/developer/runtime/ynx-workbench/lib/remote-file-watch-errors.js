'use strict';
const { Disposable } = require('@theia/core/lib/common/disposable');
const installed = new WeakSet(), attempts = new WeakMap(), connections = new WeakMap();

// Theia's remote watch API returns a disposable immediately but the original
// RPC can reject later. Preserve that disposable and report failures only for
// the still-current subscription and connection attempt.
function install(prototype) {
  if (installed.has(prototype)) return;
  if (typeof prototype.watch !== 'function' || typeof prototype.reconnect !== 'function') throw Error('Review the remote file watch contract.');
  const connection = provider => {
    const server = provider.server, previous = connections.get(provider);
    if (previous?.server === server) return previous;
    if (previous) { previous.closed = true; previous.generation = {}; previous.listener?.dispose(); }
    const state = { server, generation: {}, closed: false, available: false }; connections.set(provider, state);
    if (typeof server?.onDidCloseConnection === 'function') {
      const listener = server.onDidCloseConnection(() => { state.closed = true; state.generation = {}; });
      if (!listener || typeof listener.dispose !== 'function') throw Error('The file watch connection lifecycle is unavailable.');
      state.listener = listener; state.available = true; provider.toDispose.push(listener);
    }
    return state;
  };
  const issue = (provider, id, entry) => {
    let current = attempts.get(provider); if (!current) { current = new Map(); attempts.set(provider, current); }
    const token = {}, server = provider.server, state = connection(provider), generation = state.generation; current.set(id, token);
    const isCurrent = () => current.get(id) === token && provider.watchOptions.get(id) === entry && provider.server === server && !state.closed && state.generation === generation;
    const request = server.watch(id, entry.uri, entry.options);
    const ready = Promise.resolve(request).then(result => {
      if (!isCurrent())
        throw Error('The original file watch request was retired.');
      if (!state.available) throw Error('The original file watch connection lifecycle is unavailable.');
      if (result?.ynxNativeWatchReady !== 1) throw Error('The original native file watch acknowledgement is unavailable.');
      return true;
    }, error => {
      console.error('The original remote file watch request failed:', error);
      if (isCurrent()) provider.onFileWatchErrorEmitter.fire();
      throw error;
    });
    entry.attempt = { token, ready, server, state, generation }; void ready.catch(() => {});
  };
  prototype.watch = function(resource, options) {
    const id = this.watcherSequence++, entry = { uri: resource.toString(), options };
    this.watchOptions.set(id, entry);
    try { issue(this, id, entry); }
    catch (error) { this.watchOptions.delete(id); attempts.get(this)?.delete(id); throw error; }
    const toUnwatch = Disposable.create(() => {
      this.watchOptions.delete(id); attempts.get(this)?.delete(id); this.server.unwatch(id);
    });
    Object.defineProperty(toUnwatch, 'ynxNativeWatchReady', { value: async () => {
      const attempt = entry.attempt;
      if (!attempt || this.watchOptions.get(id) !== entry) throw Error('The original file watch request was retired.');
      await attempt.ready;
      if (entry.attempt !== attempt || this.watchOptions.get(id) !== entry || this.server !== attempt.server || attempt.state.closed || attempt.state.generation !== attempt.generation) throw Error('The original file watch connection changed.');
      return true;
    } });
    Object.defineProperty(toUnwatch, 'ynxNativeWatchAttempt', { value: () => {
      if (!entry.attempt || this.watchOptions.get(id) !== entry || this.server !== entry.attempt.server || !entry.attempt.state.available || entry.attempt.state.closed || entry.attempt.state.generation !== entry.attempt.generation) throw Error('The original file watch connection was retired.');
      return entry.attempt.token;
    } });
    this.toDispose.push(toUnwatch); return toUnwatch;
  };
  prototype.reconnect = function() {
    const state = connection(this); state.generation = {}; state.closed = false;
    for (const [id, entry] of this.watchOptions.entries()) issue(this, id, entry);
  };
  installed.add(prototype);
}
module.exports = { install };
