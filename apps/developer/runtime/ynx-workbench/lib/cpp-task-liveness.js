'use strict';
const net = require('node:net');
const { randomBytes, timingSafeEqual } = require('node:crypto');

// This socket is held by the actual task backend. EOF establishes only that
// its bridge is gone; it never implies the original task has ended.
async function createBackendLiveness(journal, ipc) {
  const socketName = 'cpp-' + randomBytes(8).toString('hex') + '.sock', socket = journal.terminalLocation(ipc, socketName), token = randomBytes(32).toString('hex');
  let accepted = false, closed = false; const connections = new Set();
  const server = net.createServer(connection => {
    if (accepted || connections.size >= 4) { connection.destroy(); return; }
    connections.add(connection); let bytes = '', heartbeat, authenticated = false;
    const timer = setTimeout(() => connection.destroy(), 10000); timer.unref();
    connection.setEncoding('utf8'); connection.on('error', () => {}); connection.on('close', () => { clearTimeout(timer); clearInterval(heartbeat); connections.delete(connection); if (authenticated) close(); });
    connection.on('data', value => {
      bytes += value; if (Buffer.byteLength(bytes) > 256) { connection.destroy(); return; }
      const at = bytes.indexOf('\n'); if (at < 0) return;
      const supplied = bytes.slice(0, at); if (!/^[a-f0-9]{64}$/.test(supplied) || !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(token, 'hex')) || accepted || bytes.slice(at + 1)) { connection.destroy(); return; }
      accepted = true; authenticated = true; clearTimeout(timer); connection.removeAllListeners('data'); connection.write('OK\n');
      heartbeat = setInterval(() => { if (!connection.destroyed) connection.write('.\n'); }, 2000); heartbeat.unref();
    });
  });
  await new Promise((resolve, reject) => {
    let listening = false;
    server.on('error', error => {
      if (!listening) { reject(error); return; }
      // A failed witness is not proof that the task ended. Disconnect the
      // supervisor so it can retain the original PTY for recovery; do not let
      // an unhandled server error take down the entire workbench backend.
      try { console.error('Original C/C++ backend liveness failed:', error); } catch {}
      close();
    });
    server.listen(socket, () => { listening = true; resolve(); });
  });
  function close() { if (closed) return; closed = true; for (const connection of connections) connection.destroy(); if (server.listening) server.close(); }
  return { socket, token, close };
}
module.exports = { createBackendLiveness };
