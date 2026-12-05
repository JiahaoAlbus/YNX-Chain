'use strict';
// Keep Theia's channel lifecycle intact while echoing an optional request ID.
// Legacy clients still send one argument and receive the original boolean.
const installed = new WeakSet();
function installOn(prototype) {
  if (installed.has(prototype)) return;
  const original = prototype.handleConnection;
  if (typeof original !== 'function') throw Error('Review the Theia reconnect server contract.');
  prototype.handleConnection = function (socket, handler) {
    const wrappers = new Map();
    let replyingTo;
    const proxy = new Proxy(socket, { get(target, property) {
      if (property === 'on') return (event, listener) => {
        if (event !== 'reconnect') return target.on(event, listener);
        const wrapped = (frontendId, requestId) => {
          const valid = typeof requestId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(requestId);
          replyingTo = valid ? requestId : undefined;
          try { return listener(frontendId); } finally { replyingTo = undefined; }
        };
        wrappers.set(listener, wrapped);
        return target.on(event, wrapped);
      };
      if (property === 'off') return (event, listener) => {
        const wrapped = event === 'reconnect' ? wrappers.get(listener) : undefined;
        if (wrapped) wrappers.delete(listener);
        return target.off(event, wrapped || listener);
      };
      if (property === 'emit') return (event, ...args) => event === 'reconnect' && replyingTo !== undefined
        ? target.emit(event, ...args, replyingTo) : target.emit(event, ...args);
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    return original.call(this, proxy, handler);
  };
  installed.add(prototype);
}
function install() { installOn(require('@theia/core/lib/node/messaging/websocket-frontend-connection-service').WebsocketFrontendConnectionService.prototype); }
module.exports = { install, installOn };
