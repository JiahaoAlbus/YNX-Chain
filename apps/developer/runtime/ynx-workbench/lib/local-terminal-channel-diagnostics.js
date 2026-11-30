'use strict';
const installed = new WeakSet();
function log(owner, message) {
  // Diagnostics must not block terminal startup or IO, including when the
  // logger returns a rejected promise after the original call has returned.
  try { void Promise.resolve(owner.logger.info(message)).catch(() => {}); } catch (_) {}
}
function installOn(prototype, TerminalProcess) {
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const configure = prototype.configure;
  prototype.configure = function (service) {
    const owner = this;
    const wrapped = new Proxy(service, { get(target, key) {
      if (key !== 'registerChannelHandler') { const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value; }
      return (path, handler) => {
        if (path !== '/services/terminals/:id') return target.registerChannelHandler(path, handler);
        log(owner, 'YNX_TERMINAL_CHANNEL id=-1 phase=registered');
        return target.registerChannelHandler(path, (params, channel) => {
          const id = Number(params.id);
          const safeId = Number.isSafeInteger(id) ? id : -1;
          try {
            const process = owner.processManager.get(id);
            log(owner, `YNX_TERMINAL_CHANNEL id=${safeId} phase=open present=${!!process} matches=${process instanceof TerminalProcess}`);
          } catch (_) { log(owner, `YNX_TERMINAL_CHANNEL id=${safeId} phase=open lookup=unknown`); }
          let input = false, output = false;
          const observed = new Proxy(channel, { get(object, property) {
            if (property === 'onMessage') return listener => object.onMessage(event => {
              if (!input) { input = true; log(owner, `YNX_TERMINAL_CHANNEL id=${safeId} phase=input`); }
              listener(event);
            });
            if (property === 'getWriteBuffer') return (...args) => {
              if (!output) { output = true; log(owner, `YNX_TERMINAL_CHANNEL id=${safeId} phase=buffer-request`); }
              return object.getWriteBuffer(...args);
            };
            const value = Reflect.get(object, property, object); return typeof value === 'function' ? value.bind(object) : value;
          }});
          return handler(params, observed);
        });
      };
    }});
    return configure.call(this, wrapped);
  };
}
function install() { installOn(require('@theia/terminal/lib/node/terminal-backend-contribution').TerminalBackendContribution.prototype, require('@theia/process/lib/node').TerminalProcess); }
module.exports = { install, installOn };
