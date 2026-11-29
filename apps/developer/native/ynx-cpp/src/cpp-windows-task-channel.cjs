'use strict';
const net = require('node:net');
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// One request per authenticated local connection. In particular, a lost
// prepare reply is never retried: its original journal entry may exist.
function createWindowsTaskChannel(env, options = {}) {
  const name = env.YNX_CPP_OWNER_PIPE, token = env.YNX_CPP_OWNER_CAPABILITY;
  if (!/^ynx-cpp-[a-f0-9]{48}$/.test(name || '') || !/^[a-f0-9]{64}$/.test(token || '')) throw Error('The original Windows task channel is unavailable.');
  const socketPath = options.socketPath || '\\\\.\\pipe\\' + name, connect = options.connect || net.createConnection;
  function call(frame) {
    return new Promise((resolve, reject) => {
      let socket; try { socket = connect(socketPath); } catch (error) { reject(Object.assign(Error('The original Windows task channel is unavailable.', { cause: error }), { sent: false })); return; }
      let buffer = '', settled = false, sent = false;
      const failure = (message, cause) => Object.assign(Error(message, cause === undefined ? undefined : { cause }), { sent });
      const timer = setTimeout(() => finish(failure('The original Windows task channel did not respond.')), options.timeoutMs || 10000); timer.unref?.();
      function finish(error, value) { if (settled) return; settled = true; clearTimeout(timer); socket.destroy(); error ? reject(error) : resolve(value); }
      socket.setEncoding('utf8'); socket.once('connect', () => {
        if (settled) return;
        try { const payload = token + '\n' + JSON.stringify(frame) + '\n'; sent = true; socket.write(payload); }
        catch (error) { finish(failure(sent ? 'The original Windows task result is unknown.' : 'The original Windows task request is invalid.', error)); }
      });
      socket.on('error', error => finish(failure('The original Windows task channel is unavailable.', error)));
      socket.on('close', () => finish(failure('The original Windows task channel closed before acknowledgement.')));
      socket.on('data', chunk => {
        buffer += chunk; if (Buffer.byteLength(buffer) > 2 * 1024 * 1024) return finish(failure('The original Windows task response exceeds its limit.'));
        const at = buffer.indexOf('\n'); if (at < 0) return;
        let value; try { value = JSON.parse(buffer.slice(0, at)); } catch { return finish(failure('The original Windows task response is invalid.')); }
        if (buffer.slice(at + 1) || !value || typeof value !== 'object') return finish(failure('The original Windows task response is invalid.'));
        if (value.op === 'error') return finish(failure('The original Windows task remains unresolved.'));
        finish(undefined, value);
      });
    });
  }
  async function list() {
    const result = await call({ op: 'list' });
    if (result.op !== 'list' || !(result.active === null || UUID.test(result.active || '')) || !result.unreviewed || typeof result.unreviewed !== 'object' || Array.isArray(result.unreviewed) || Object.entries(result.unreviewed).some(([request, code]) => !UUID.test(request) || !Number.isInteger(code) || code < 0 || code > 0xffffffff)) throw Error('The original Windows task record is invalid.');
    return result;
  }
  return {
    async assertClear() { const state = await list(); if (state.active || Object.keys(state.unreviewed).length) throw Error('A previous C/C++ task is active, unknown or awaiting review.'); },
    async prepare(request) { if (!UUID.test(request || '')) throw Error('Invalid original C/C++ task request.'); const result = await call({ op: 'prepare', request }); if (result.op !== 'prepared' || result.request !== request) throw Error('The original task admission is unknown.'); },
    async abandonPrepared(request) { if (!UUID.test(request || '')) throw Error('Invalid original C/C++ task request.'); const result = await call({ op: 'abandon-prepared', request }); if (result.op !== 'prepared-abandoned' || result.request !== request) throw Error('The original task admission remains unknown.'); },
    async recordFailure(request, error) { if (!UUID.test(request || '')) throw Error('Invalid original C/C++ task request.'); const message = String(error?.message || error).slice(0, 2048), result = await call({ op: 'failure', request, message }); if (result.op !== 'failure-recorded' || result.request !== request) throw Error('The original task failure record is unknown.'); },
    list, call,
  };
}
module.exports = { createWindowsTaskChannel };
