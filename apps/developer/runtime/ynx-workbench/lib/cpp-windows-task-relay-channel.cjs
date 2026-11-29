'use strict';
const LIMIT = 2 * 1024 * 1024;

// One outstanding frame at a time: the native relay returns replies in order.
// A lost reply retires the stream, and no original request is resent.
function createTaskRelayClient(stream) {
  let closed = false, buffer = '', active, queue = []; const cancellations = new Map();
  function failure(message, sent) { return Object.assign(Error(message), { sent }); }
  function close() {
    if (closed) return; closed = true; stream.destroy();
    if (active) { clearTimeout(active.timer); active.reject(failure('The original task result is unknown.', active.sent)); active = undefined; }
    for (const row of queue) row.reject(failure('The original task channel is unavailable.', false)); queue = [];
  }
  function pump() {
    if (closed || active || !queue.length) return;
    active = queue.shift(); active.timer = setTimeout(close, 15000); active.timer.unref?.();
    try { active.sent = true; stream.write(active.frame); } catch { close(); }
  }
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    if (closed) return; buffer += chunk; if (Buffer.byteLength(buffer) > LIMIT) return close();
    const at = buffer.indexOf('\n'); if (at < 0) return;
    const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
    if (!active || buffer) return close();
    let result; try { result = JSON.parse(line); } catch { return close(); }
    if (!result || typeof result !== 'object' || typeof result.op !== 'string') return close();
    const row = active; active = undefined; clearTimeout(row.timer);
    if (result.op === 'error') row.reject(failure('The original task remains unresolved.', row.sent)); else row.resolve(result);
    pump();
  });
  stream.on('error', close); stream.on('end', close); stream.on('close', close);
  return { call(frame) {
    const request = frame?.request, cancellation = frame?.op === 'cancel' && typeof request === 'string' && Object.keys(frame).sort().join(',') === 'op,request';
    if (cancellation && cancellations.has(request)) return cancellations.get(request);
    if (closed || queue.length >= 8) return Promise.reject(failure('The original task channel is unavailable.', false));
    const value = JSON.stringify(frame) + '\n'; if (Buffer.byteLength(value) > 1024 * 1024) return Promise.reject(failure('The original task request exceeds its limit.', false));
    const operation = new Promise((resolve, reject) => { queue.push({ frame: value, resolve, reject, sent: false }); pump(); });
    if (cancellation) {
      cancellations.set(request, operation);
      void operation.catch(error => { if (error?.sent === false && cancellations.get(request) === operation) cancellations.delete(request); });
    } else if (frame?.op === 'ack' && typeof request === 'string') {
      const original = cancellations.get(request);
      void operation.then(reply => { if (reply?.op === 'acknowledged' && reply.request === request && cancellations.get(request) === original) cancellations.delete(request); }, () => {});
    }
    return operation;
  }, close };
}
let inherited;
function inheritedTaskRelay(env = process.env) {
  if (inherited) return inherited;
  if (env.YNX_WINDOWS_TASK_PIPE !== '10') throw Error('The original task relay is unavailable.');
  const stat = require('node:fs').fstatSync(10); if (!stat.isSocket() && !stat.isFIFO()) throw Error('The original task relay is unavailable.');
  inherited = createTaskRelayClient(new (require('node:net').Socket)({ fd: 10, readable: true, writable: true })); return inherited;
}
module.exports = { createTaskRelayClient, inheritedTaskRelay };
