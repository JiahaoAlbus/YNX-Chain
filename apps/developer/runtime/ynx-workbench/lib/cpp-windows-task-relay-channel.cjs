'use strict';
const LIMIT = 2 * 1024 * 1024;

// One outstanding frame at a time: the native relay returns replies in order.
// A lost reply retires the stream, and no original request is resent.
function createTaskRelayClient(stream) {
  let closed = false, buffer = '', active, queue = []; const cancellations = new Map(), unavailable = new Set();
  const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
  function validReply(frame, result) {
    if (!frame || typeof frame !== 'object' || !result || typeof result !== 'object' || Array.isArray(result)) return false;
    if (frame.op === 'control-observed' || (['input', 'resize'].includes(frame.op) && frame.controlId !== undefined)) return uuid(frame.controlId) && result.op === (frame.op === 'control-observed' ? 'control-observed' : 'control-accepted') && result.request === frame.request && result.controlId === frame.controlId && (frame.op === 'control-observed' ? uuid(frame.receiptToken) && Object.keys(result).sort().join(',') === 'controlId,op,request' : uuid(result.receiptToken) && Object.keys(result).sort().join(',') === 'controlId,op,receiptToken,request');
    if (['input', 'resize', 'cancel', 'ack'].includes(frame.op)) return result.op === (frame.op === 'ack' ? 'acknowledged' : 'control-accepted') && result.request === frame.request && Object.keys(result).sort().join(',') === 'op,request';
    if (frame.op === 'list') return result.op === 'list' && (result.active === null || uuid(result.active)) && result.unreviewed && typeof result.unreviewed === 'object' && !Array.isArray(result.unreviewed) && Object.entries(result.unreviewed).every(([id, code]) => uuid(id) && Number.isInteger(code) && code >= 0 && code <= 0xffffffff);
    if (frame.op !== 'inspect' || result.op !== 'snapshot' || result.request !== frame.request || !Number.isSafeInteger(frame.cursor) || frame.cursor < 0 || !Number.isSafeInteger(result.first) || !Number.isSafeInteger(result.next) || result.first < 0 || result.next < result.first || typeof result.gap !== 'boolean' || result.gap !== (frame.cursor < result.first) || typeof result.ended !== 'boolean' || typeof result.unknown !== 'boolean' || typeof result.outputUnavailable !== 'boolean' || typeof result.draining !== 'boolean' || result.draining && result.ended || result.ended && (!Number.isInteger(result.code) || result.code < 0 || result.code > 0xffffffff) || !Array.isArray(result.output)) return false;
    if (result.firstFailure != null && (typeof result.firstFailure !== 'string' || result.firstFailure.length > 2048)) return false;
    let cursor = Math.max(frame.cursor, result.first);
    for (const chunk of result.output) {
      if (!chunk || chunk.offset !== cursor || typeof chunk.data !== 'string') return false;
      const bytes = Buffer.from(chunk.data, 'base64'); if (bytes.toString('base64') !== chunk.data) return false;
      cursor += bytes.length; if (!Number.isSafeInteger(cursor) || cursor > result.next) return false;
    }
    return cursor === result.next;
  }
  function failure(message, sent) { return Object.assign(Error(message), { sent }); }
  function close() {
    if (closed) return; closed = true; stream.destroy();
    if (active) { clearTimeout(active.timer); active.reject(failure('The original task result is unknown.', active.sent)); active = undefined; }
    for (const row of queue) row.reject(failure('The original task channel is unavailable.', false)); queue = [];
  }
  function pump() {
    if (closed || active) return;
    while (queue.length && ['input', 'resize'].includes(queue[0].requestFrame?.op) && unavailable.has(queue[0].requestFrame.request)) queue.shift().reject(failure('The original task is not ready for terminal input.', false));
    if (!queue.length) return;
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
    // A complete, explicit rejection of a read-only inspection does not make
    // the stream ambiguous. Keep controls closed until a fresh snapshot proves
    // readiness, while allowing the same original task to be inspected again.
    if (active.requestFrame.op === 'inspect' && uuid(active.requestFrame.request) && result?.op === 'error' && result.message === 'Original task control was not accepted; the original record was retained.' && Object.keys(result).sort().join(',') === 'message,op') {
      const request = active.requestFrame.request;
      if (!unavailable.has(request) && unavailable.size >= 8192) return close();
      unavailable.add(request);
      const row = active; active = undefined; clearTimeout(row.timer);
      row.reject(failure('The original task inspection was rejected; its record was retained.', true));
      pump(); return;
    }
    if (!validReply(active.requestFrame, result)) return close();
    if (active.requestFrame.op === 'inspect') {
      if (result.ended || result.unknown || result.outputUnavailable || result.draining) {
        if (!unavailable.has(result.request) && unavailable.size >= 8192) return close();
        unavailable.add(result.request);
      } else unavailable.delete(result.request);
    }
    const row = active; active = undefined; clearTimeout(row.timer);
    row.resolve(result);
    pump();
  });
  stream.on('error', close); stream.on('end', close); stream.on('close', close);
  return { call(frame) {
    let value, requestFrame;
    try {
      const encoded=JSON.stringify(frame);
      if (typeof encoded !== 'string') throw Error('invalid request');
      value=encoded+'\n';if (Buffer.byteLength(value) > 1024 * 1024) return Promise.reject(failure('The original task request exceeds its limit.', false));
      requestFrame=JSON.parse(encoded);
    } catch { return Promise.reject(failure('The original task request is invalid.', false)); }
    const request = requestFrame?.request, cancellation = requestFrame?.op === 'cancel' && typeof request === 'string' && Object.keys(requestFrame).sort().join(',') === 'op,request';
    if (cancellation && cancellations.has(request)) return cancellations.get(request);
    if (['input', 'resize'].includes(requestFrame?.op) && unavailable.has(request)) return Promise.reject(failure('The original task is not ready for terminal input.', false));
    if (closed || queue.length >= 8) return Promise.reject(failure('The original task channel is unavailable.', false));
    const operation = new Promise((resolve, reject) => { queue.push({ frame: value, requestFrame, resolve, reject, sent: false }); });
    if (cancellation) {
      cancellations.set(request, operation);
      void operation.catch(error => { if (error?.sent === false && cancellations.get(request) === operation) cancellations.delete(request); });
    } else if (requestFrame?.op === 'ack' && typeof request === 'string') {
      const original = cancellations.get(request);
      void operation.then(reply => { if (reply?.op === 'acknowledged' && reply.request === request && cancellations.get(request) === original) cancellations.delete(request); }, () => {});
    }
    pump();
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
