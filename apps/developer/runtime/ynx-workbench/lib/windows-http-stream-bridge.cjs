'use strict';
const { Duplex } = require('node:stream');
const MAX_FRAME = 64 * 1024, MAX_STREAMS = 32;
const OPEN = 1, DATA = 2, END = 3, ABORT = 4;

// HTTP and WebSocket bytes enter only through the host-owned inherited stream.
// No listener, socket path, credential or network capability is selected here.
function attach(server, pipe) {
  let buffered = Buffer.alloc(0), deferred, closed = false, paused, draining = false, pumping = false, lastOpen = 0;
  const sockets = new Map();
  function fail(error) {
    if (closed) return; closed = true; deferred = undefined; buffered = Buffer.alloc(0);
    pipe.destroy();
    for (const socket of sockets.values()) socket.destroy(error);
    sockets.clear();
  }
  function send(kind, id, data, done) {
    if (closed) return done?.(Error('Local workbench transport closed.'));
    const payload = data || Buffer.alloc(0);
    if (payload.length > MAX_FRAME) return done?.(Error('Local workbench frame exceeds its limit.'));
    const header = Buffer.allocUnsafe(9); header[0] = kind; header.writeUInt32BE(id, 1); header.writeUInt32BE(payload.length, 5);
    pipe.write(Buffer.concat([header, payload]), done);
  }
  function makeSocket(id) {
    let remoteEnded = false, sentEnd = false;
    const socket = new Duplex({
      allowHalfOpen: true,
      read() { if (paused === id && !closed) { paused = undefined; queueMicrotask(pumpInput); } },
      write(data, encoding, done) {
        const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, encoding); let offset = 0;
        const writeNext = error => {
          if (error || offset === bytes.length) return done(error);
          const end = Math.min(offset + MAX_FRAME, bytes.length), part = bytes.subarray(offset, end); offset = end;
          send(DATA, id, part, writeNext);
        };
        writeNext();
      },
      final(done) { sentEnd = true; send(END, id, undefined, done); },
      destroy(error, done) { sockets.delete(id); if (!closed && !(remoteEnded && sentEnd)) send(ABORT, id); if (paused === id) { paused = undefined; queueMicrotask(pumpInput); } done(error); },
    });
    socket.remoteAddress = '127.0.0.1'; socket.remotePort = 0; socket.remoteFamily = 'IPv4';
    socket.setNoDelay = socket.setKeepAlive = () => socket;
    socket.setTimeout = (ms, callback) => { if (callback) socket.once('timeout', callback); return socket; };
    socket.address = () => ({ address: '127.0.0.1', family: 'IPv4', port: 0 });
    socket.remoteEnded = () => remoteEnded;
    socket.receiveEnd = () => { remoteEnded = true; socket.push(null); };
    return socket;
  }
  function drain() {
    if (closed || draining) return;
    draining = true;
    try {
    while (!paused && buffered.length >= 9) {
      const kind = buffered[0], id = buffered.readUInt32BE(1), length = buffered.readUInt32BE(5);
      if (!id || length > MAX_FRAME || ![OPEN, DATA, END, ABORT].includes(kind) || kind !== DATA && length !== 0) return fail(Error('Invalid local workbench frame.'));
      if (buffered.length < 9 + length) return;
      const payload = buffered.subarray(9, 9 + length); buffered = buffered.subarray(9 + length);
      if (kind === OPEN) {
        if (id <= lastOpen || sockets.has(id) || sockets.size >= MAX_STREAMS) return fail(Error('Invalid local workbench connection.'));
        lastOpen = id;
        const socket = makeSocket(id); sockets.set(id, socket); server.emit('connection', socket);
      } else {
        const socket = sockets.get(id);
        if (!socket) { if ((kind === END || kind === ABORT) && id <= lastOpen) continue; return fail(Error('Unknown local workbench connection.')); }
        if ((kind === DATA || kind === END) && socket.remoteEnded()) return fail(Error('Closed local workbench connection.'));
        if (kind === DATA) { if (!length || !socket.push(payload)) { if (!length) return fail(Error('Empty local workbench data.')); paused = id; pipe.pause(); } }
        else if (kind === END) socket.receiveEnd();
        else socket.destroy();
      }
    }
    } finally { draining = false; }
  }
  function pumpInput() {
    if (closed || paused || pumping) return;
    pumping = true;
    try {
      drain();
      while (!closed && !paused && deferred?.length) {
        // Retain the unread part of this transport chunk by reference while a
        // consumer is paused; do not copy it into an unbounded frame backlog.
        const part = deferred.subarray(0, MAX_FRAME); deferred = deferred.subarray(part.length);
        buffered = Buffer.concat([buffered, part]); drain();
        if (buffered.length > 2 * MAX_FRAME + 18) return fail(Error('Local workbench transport overflow.'));
      }
      if (!deferred?.length) deferred = undefined;
    } finally { pumping = false; }
    if (!closed && !paused && !deferred) pipe.resume();
  }
  pipe.on('data', chunk => {
    if (closed) return;
    if (deferred?.length) return fail(Error('Local workbench transport ignored backpressure.'));
    deferred = chunk; pumpInput();
  });
  pipe.on('error', fail); pipe.on('end', () => fail()); pipe.on('close', () => fail());
  return { close: fail };
}
// Theia normally binds a TCP listener. For this exact Windows local launch,
// install its HTTP and WebSocket contributions on an unbound HTTP server and
// accept bytes only from the inherited host endpoint. No fallback listener is
// created if the endpoint is absent or malformed.
function installBackend(BackendApplication, stream) {
  const prototype = BackendApplication.prototype, original = prototype.start;
  if (typeof original !== 'function' || !stream || prototype.__ynxInheritedHttp) throw Error('Local HTTP transport cannot be installed.');
  const start = async function () {
    const server = require('node:http').createServer(this.app);
    server.setMaxListeners(0); const transport = attach(server, stream);
    server.once('close', () => transport.close());
    try {
      for (const contribution of this.contributionsProvider.getContributions()) {
        if (contribution.onStart) await this.measureContribution(contribution, 'onStart', () => contribution.onStart(server));
      }
      this.settlementContext?.armAllSettled();
      return server;
    } catch (error) { transport.close(); throw error; }
  };
  prototype.__ynxInheritedHttp = true; prototype.start = start;
  return () => { if (prototype.start === start) { prototype.start = original; delete prototype.__ynxInheritedHttp; } };
}
function installInheritedBackend(env = process.env) {
  if (env.YNX_WINDOWS_HTTP_PIPE !== '11') throw Error('Local HTTP host endpoint is unavailable.');
  const stat = require('node:fs').fstatSync(11);
  if (!stat.isSocket() && !stat.isFIFO()) throw Error('Local HTTP host endpoint is invalid.');
  const stream = new (require('node:net').Socket)({ fd: 11, readable: true, writable: true });
  return installBackend(require('@theia/core/lib/node/backend-application').BackendApplication, stream);
}
module.exports = { attach, installBackend, installInheritedBackend, MAX_FRAME, MAX_STREAMS, OPEN, DATA, END, ABORT };
