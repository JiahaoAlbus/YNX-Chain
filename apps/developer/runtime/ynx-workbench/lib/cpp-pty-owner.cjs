'use strict';
const net = require('node:net');
const { constants } = require('node:os');
const { timingSafeEqual, randomUUID } = require('node:crypto');

// The owner holds the real PTY master independently of a workbench connection.
// Disconnecting a client never sends input, kills the child, or creates a new
// task. An authenticated reconnect receives retained output with an explicit
// gap notice when the bounded in-memory buffer has wrapped.
function createPtyOwner({ pty, command, args, cwd, env, request, token, socket, onListening, onStarted, onExit, onAcknowledge, onInput, onInputObserved, cols = 80, rows = 24, maxBytes = 1024 * 1024, platform = process.platform }) {
  if (!pty || typeof pty.spawn !== 'function' || typeof command !== 'string' || !Array.isArray(args) || !/^[a-f0-9-]{36}$/.test(request || '') || !/^[a-f0-9]{64}$/.test(token || '') || typeof socket !== 'string' || !Number.isSafeInteger(maxBytes) || maxBytes < 1024) throw Error('Invalid original C/C++ terminal owner.');
  let child, controller, inputPending, exited, identityError, completionFailure, controlFailure, retirementFailure, identityFailed = false, completionFailed = false, identityRecorded = false, acknowledged = false, closed = false, cancelAttempted = false, offset = 0, first = 0;
  const failureMessage = (error, fallback) => { try { if (typeof error?.message === 'string' && error.message) return error.message; if (typeof error === 'string' && error) return error; } catch {} return fallback; };
  const replay = Buffer.allocUnsafe(maxBytes);
  const clients = new Set();
  const server = net.createServer(connection => {
    if (clients.size >= 8) { connection.destroy(); return; }
    clients.add(connection); let input = '', authenticated = false, inputSequence = 0, legacyInputPending = false; const legacyInputs = [];
    const send = value => { if (!connection.destroyed) connection.write(JSON.stringify(value) + '\n'); };
    const timer = setTimeout(() => { if (!authenticated) connection.destroy(); }, 5000); timer.unref();
    connection.setEncoding('utf8'); connection.on('error', () => {});
    connection.on('close', () => { clearTimeout(timer); clients.delete(connection); if (inputPending?.connection === connection || legacyInputPending) { inputPending = undefined; failControl(Error('Original input receipt was not confirmed.')); } if (controller === connection) controller = undefined; });
    connection.on('data', bytes => {
      input += bytes;
      for (let end; (end = input.indexOf('\n')) >= 0;) {
        const line = input.slice(0, end); input = input.slice(end + 1); let frame;
        if (Buffer.byteLength(line) > 256 * 1024) { connection.destroy(); return; }
        try { frame = JSON.parse(line); } catch { connection.destroy(); return; }
        if (!authenticated) {
          const supplied = typeof frame?.token === 'string' && /^[a-f0-9]{64}$/.test(frame.token) ? Buffer.from(frame.token, 'hex') : undefined;
          const cursor = frame?.cursor === undefined ? 0 : frame.cursor;
          if (frame?.op !== 'attach' || frame.request !== request || !supplied || !timingSafeEqual(supplied, Buffer.from(token, 'hex')) || controller || !Number.isSafeInteger(cursor) || cursor < 0 || cursor > offset) { connection.destroy(); return; }
          authenticated = true; controller = connection;
          send({ op: 'attached', first, next: offset, exited: !!exited, inputReceipts: true });
          if (controlFailure) send({ op:'error',message:controlFailure,controlUnknown:true });
          if (retirementFailure) send({ op:'error',message:retirementFailure,retirementUnknown:true });
          if (cursor < first) send({ op: 'gap', droppedBytes: first - cursor });
          for (let position = Math.max(cursor, first); position < offset;) {
            const length = Math.min(16384, offset - position), bytes = Buffer.allocUnsafe(length), start = position % maxBytes;
            const left = Math.min(length, maxBytes - start); replay.copy(bytes, 0, start, start + left); replay.copy(bytes, left, 0, length - left);
            send({ op: 'output', offset: position, data: bytes.toString('base64') }); position += length;
          }
          if (exited) send({ op: 'exit', ...exited });
          continue;
        }
        if ((frame?.op === 'input' && !exited && typeof frame.data === 'string' && Buffer.byteLength(frame.data) <= 65536) ||
            (frame?.op === 'resize' && !exited && Number.isInteger(frame.cols) && frame.cols >= 1 && frame.cols <= 1000 && Number.isInteger(frame.rows) && frame.rows >= 1 && frame.rows <= 1000)) {
          if (controlFailure) { send({op:'error',message:controlFailure,controlUnknown:true});continue; }
          if (frame.op === 'input' && (inputPending || frame.sequence !== undefined && (!Number.isSafeInteger(frame.sequence) || frame.sequence !== inputSequence + 1))) { connection.destroy(); return; }
          try { if(frame.op==='input') { const id = onInput ? randomUUID() : undefined; if (onInput) { try { confirmRecord(onInput, id, 'Original terminal input'); } catch (error) { if (error?.code !== 'YNX_TERMINAL_INPUT_LIMIT') throw error; if (frame.sequence !== undefined) send({ op:'input-rejected', sequence:frame.sequence, reason:'capacity' }); else send({ op:'error', message:'Terminal input history is full; the input was not sent.' }); continue; } } if (frame.sequence !== undefined) { inputSequence = frame.sequence; inputPending = { connection, sequence: frame.sequence, id }; } else { legacyInputPending = true; if (id) legacyInputs.push(id); } child.write(frame.data); if (frame.sequence !== undefined) send({ op: 'input-accepted', sequence: frame.sequence }); } else child.resize(frame.cols,frame.rows); }
          catch(error) { failControl(error); }
        }
        else if (frame?.op === 'input-observed' && inputPending?.connection === connection && frame.sequence === inputPending.sequence) { try { if (inputPending.id) confirmRecord(onInputObserved, inputPending.id, 'Original terminal input confirmation'); inputPending = undefined; send({ op: 'input-confirmed', sequence: frame.sequence }); } catch (error) { failControl(error); } }
        else if (frame?.op === 'cancel' && !exited) cancel();
        else if (frame?.op === 'ack' && exited && !Object.hasOwn(exited, 'recoveryError') && !acknowledged) {
          if (retirementFailure) { send({ op:'error',message:retirementFailure,retirementUnknown:true }); continue; }
          if (controlFailure) { send({ op:'error',message:controlFailure,controlUnknown:true }); continue; }
          if (legacyInputs.length) { send({ op:'error',message:'Original legacy input receipt is not confirmed.',controlUnknown:true }); continue; }
          if (inputPending) { send({ op:'error',message:'Original input receipt is not confirmed.',controlUnknown:true }); continue; }
          try {
            if (typeof onAcknowledge !== 'function') throw Error('Durable terminal retirement is unavailable.');
            const result = onAcknowledge();
            if (result && typeof result.then === 'function') { void Promise.resolve(result).catch(() => {}); throw Error('Durable terminal retirement was not synchronously confirmed.'); }
            if (result === false) throw Error('Durable terminal retirement was not confirmed.');
            acknowledged = true; legacyInputPending = false; send({ op: 'acknowledged' }); connection.end();
          }
          catch (error) { retirementFailure = 'Original terminal retirement outcome is unknown: ' + (error?.message || 'retirement failed'); send({ op:'error',message:retirementFailure,retirementUnknown:true }); }
        }
        // An orderly detach follows all earlier frames on this connection.
        // A broken legacy connection has no equivalent receipt.
        else if (frame?.op === 'detach') { try { for (const id of legacyInputs) confirmRecord(onInputObserved, id, 'Original terminal input confirmation'); legacyInputs.length = 0; legacyInputPending = false; } catch (error) { failControl(error); } connection.end(); }
        else { connection.destroy(); return; }
      }
      if (Buffer.byteLength(input) > 256 * 1024) connection.destroy();
    });
  });
  function push(data) {
    const bytes = Buffer.from(data, 'utf8');
    // Split before buffering so a single huge PTY chunk cannot defeat the cap.
    for (let cursor = 0; cursor < bytes.length; cursor += 16384) {
      const piece = bytes.subarray(cursor, cursor + 16384), startOffset = offset, kept = Math.min(piece.length, maxBytes);
      const position = (offset + piece.length - kept) % maxBytes, left = Math.min(kept, maxBytes - position);
      piece.copy(replay, position, piece.length - kept, piece.length - kept + left); piece.copy(replay, 0, piece.length - kept + left);
      offset += piece.length; first = Math.max(0, offset - maxBytes);
      if (controller && !controller.destroyed) {
        if (controller.writableLength > 2 * maxBytes) controller.destroy();
        else controller.write(JSON.stringify({ op: 'output', offset: startOffset, data: piece.toString('base64') }) + '\n');
      }
    }
  }
  function rememberIdentity() {
    if (identityRecorded || identityFailed || !child || !Number.isSafeInteger(child.pid) || child.pid <= 1) return;
    try { confirmRecord(onStarted, child.pid, 'Original task identity'); identityRecorded = true; } catch (error) { identityFailed = true; identityError = error; }
  }
  function confirmRecord(callback, value, label) {
    if (typeof callback !== 'function') throw Error(label + ' recorder is unavailable.');
    const result = callback(value);
    if (result && typeof result.then === 'function') { void Promise.resolve(result).catch(() => {}); throw Error(label + ' was not synchronously recorded.'); }
    if (result === false) throw Error(label + ' was not recorded.');
  }
  function failControl(error) {
    if(controlFailure)return;
    inputPending = undefined;
    controlFailure='Original terminal control outcome is unknown: '+(error?.message || 'control failed');
    if(controller&&!controller.destroyed)controller.write(JSON.stringify({op:'error',message:controlFailure,controlUnknown:true})+'\n');
  }
  function signalName(number) { return Object.entries(constants.signals).find(([, value]) => value === number)?.[0] || null; }
  async function start() {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, () => { server.removeListener('error', reject); resolve(); }); });
    try { confirmRecord(onListening, undefined, 'Original terminal publication'); child = pty.spawn(command, args, { cwd, env, name: env.TERM || 'xterm-256color', cols, rows }); }
    catch (error) { server.close(); throw error; }
    // ConPTY exposes its original child PID only after the data pipe is ready.
    // Never invent a PID or treat its initial absence as a completed task.
    rememberIdentity();
    let installing = true, deferredExit, setupFailure, setupFailed = false;
    const finishExit = event => {
      if (exited) return;
      rememberIdentity();
      const signal = event.signal ? signalName(event.signal) : null;
      const validExit = Number.isSafeInteger(event.exitCode) && event.exitCode >= 0 && event.exitCode <= (platform === 'win32' ? 0xffffffff : 255);
      exited = { code: event.signal ? null : validExit ? event.exitCode : null, signal, ...(event.signal && !signal ? { unknownSignal: event.signal } : {}) };
      try { if (identityFailed) throw identityError; if (!identityRecorded) throw Error('Original task process identity was not observed.'); if (event.signal && !signal) throw Error('Original task signal is unknown.'); if (!event.signal && !validExit) throw Error('Original task exit status is unknown.'); confirmRecord(onExit, exited, 'Original task completion'); } catch (error) { completionFailed = true; completionFailure = error; exited = { ...exited, recoveryError: failureMessage(error, 'Original task completion could not be confirmed.') }; }
      if (setupFailed && !Object.hasOwn(exited, 'recoveryError')) exited = { ...exited, recoveryError: 'Original terminal output setup failed: ' + failureMessage(setupFailure, 'setup failure') };
      if (controller && !controller.destroyed) controller.write(JSON.stringify({ op: 'exit', ...exited }) + '\n');
    };
    child.onExit(event => { if (installing) { deferredExit ||= event; return; } finishExit(event); });
    try {
      if (platform === 'darwin' && typeof child.on === 'function') child.on('ynxWriteError',failControl);
      if (platform === 'win32' && typeof child.on === 'function') child.on('ready_datapipe', rememberIdentity);
      child.onData(data => { rememberIdentity(); push(data); });
    } catch (error) { setupFailed = true; setupFailure = error; throw error; }
    finally { installing = false; if (deferredExit) finishExit(deferredExit); }
    return { pid: child.pid };
  }
  function shutdown() { if (closed) return Promise.resolve(); if (child && !exited) throw Error('Cannot close an active original C/C++ terminal.'); closed = true; for (const client of clients) client.destroy(); return new Promise(resolve => server.close(resolve)); }
  function cancel() {
    if (!child || exited || cancelAttempted) return;
    // The original signal may have taken effect even if its call throws.
    // Retain the owner and never dispatch a second cancellation for it.
    cancelAttempted = true;
    try { platform === 'win32' ? child.kill() : child.kill('SIGTERM'); }
    catch (error) { failControl(error); }
  }
  return { start, shutdown, cancel, get hasSpawned() { return child !== undefined && child !== null; }, get pid() { return child?.pid; }, get exited() { return exited; }, get completionFailed() { return completionFailed; }, get completionFailure() { return completionFailure; }, get attached() { return !!controller; }, get offset() { return offset; } };
}
module.exports = { createPtyOwner };
