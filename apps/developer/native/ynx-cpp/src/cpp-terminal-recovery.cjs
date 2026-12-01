'use strict';
const net = require('node:net');
const fs = require('node:fs');
const { StringDecoder } = require('node:string_decoder');
const hasRecoveryFailure = value => !!value && (Object.hasOwn(value, 'recoveryError') || Object.hasOwn(value, 'unknownSignal') ||
  !(Number.isSafeInteger(value.code) && value.code >= 0 && value.code <= 0xffffffff && value.signal === null ||
    value.code === null && typeof value.signal === 'string' && /^SIG[A-Z0-9]+$/.test(value.signal)));
const safeStatus = value => String(value).slice(0, 2048).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');

// Attach only to the authenticated original owner. Input is never queued or
// replayed while the channel is unavailable.
function createRecoveredTerminal(vscode, journal, control, options = {}) {
  const output = new vscode.EventEmitter(), closedEvent = new vscode.EventEmitter(), decoder = new StringDecoder('utf8');
  let socket, cursor = 0, attached = false, replayFirst = 0, replayEnd = 0, exitSeen = false, ended, opened = false, closed = false, acknowledged = false, ackRequested = false, inputUncertain = false, inputOverflow = false, retirementUncertain = false, buffer = '', retry, attempts = 0, warned = false, dimensions, pendingHigh = '', inputReceipts = false, legacyInputSent = false, inputSequence = 0, inputPending, inputTimer, replayTimer, inputBytes = 0;
  let scopeInvalid = false;
  let ackResolve, ackTimer;
  const settleAck = confirmed => {
    clearTimeout(ackTimer); ackTimer = undefined;
    if (!confirmed && !retirementUncertain) { retirementUncertain = true; if (!closed) write('\r\n[Original task acknowledgement is unknown; review its original status before retrying.]\r\n'); }
    if (ackResolve) { const resolve = ackResolve; ackResolve = undefined; resolve(confirmed); }
  };
  const inputQueue = [];
  const write = text => output.fire(text);
  function ensureCurrent() {
    if (scopeInvalid) return false;
    let current; try { current = !options.isCurrent || options.isCurrent() === true; } catch { current = false; }
    if (current) return true;
    scopeInvalid = true;
    if (inputPending || legacyInputSent) markInputUnknown();
    if (ackRequested && !acknowledged) settleAck(false);
    clearTimeout(retry); clearTimeout(replayTimer); inputQueue.length = 0; inputBytes = 0; pendingHigh = '';
    if (!closed) write('\r\n[The original project changed; reopen recovery in the original project.]\r\n');
    socket?.destroy(); return false;
  }
  function send(value) {
    if (!ensureCurrent()) return false;
    try { if (!socket || socket.destroyed) throw Error('Original terminal connection is unavailable.'); socket.write(JSON.stringify(value) + '\n'); return true; }
    catch {
      if (value.op === 'input' || value.op === 'input-observed' || value.op === 'resize') markInputUnknown();
      if (value.op === 'ack') settleAck(false);
      socket?.destroy(); return false;
    }
  }
  function markInputUnknown() {
    clearTimeout(inputTimer); clearTimeout(replayTimer); inputTimer = undefined; replayTimer = undefined; inputPending = undefined; inputQueue.length = 0; inputBytes = 0; pendingHigh = '';
    if (!inputUncertain) { inputUncertain = true; if (!closed) write('\r\n[Original task input outcome is unknown; no later input was sent.]\r\n'); }
  }
  function armInputTimeout() { clearTimeout(inputTimer); inputTimer = setTimeout(() => { markInputUnknown(); socket?.destroy(); }, options.inputTimeoutMs ?? 10000); inputTimer.unref?.(); }
  function sendNextInput(progress = false) {
    if (inputPending || inputUncertain || inputOverflow || ended || closed || !inputQueue.length) return;
    if (!attached || cursor < replayFirst || cursor < replayEnd) {
      if (!replayTimer || progress) { clearTimeout(replayTimer); replayTimer = setTimeout(() => { replayTimer = undefined; inputQueue.length = 0; inputBytes = 0; pendingHigh = ''; inputOverflow = true; if (!closed) write('\r\n[Queued terminal input was not sent because attachment or output recovery stalled; reopen this recovery view before entering more.]\r\n'); }, options.replayTimeoutMs ?? 10000); replayTimer.unref?.(); } return;
    }
    clearTimeout(replayTimer); replayTimer = undefined;
    if (!inputReceipts) {
      while (inputQueue.length && !inputUncertain && !closed) { const item = inputQueue.shift(); inputBytes -= item.bytes; legacyInputSent = true; if (!send({ op: 'input', data: item.data })) break; }
      return;
    }
    const item = inputQueue.shift(); inputPending = { ...item, sequence: ++inputSequence, phase: 'accepted' };
    if (send({ op: 'input', sequence: inputPending.sequence, data: item.data })) armInputTimeout();
    else markInputUnknown();
  }
  const unavailable = () => {
    if (!closed && !warned) {
      warned = true; write('\r\n[Original C/C++ terminal is unavailable; its task record is retained.]\r\n');
      try { if (typeof journal.terminalInputNeedsReview === 'function' && journal.terminalInputNeedsReview(control.request)) write('[Original terminal input needs review; its outcome may be unknown.]\r\n'); } catch { write('[Original terminal input status could not be read; its record was retained.]\r\n'); }
      if (typeof control.firstFailure === 'string') write('[Original task first failure: ' + control.firstFailure.slice(0, 2048).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ') + ']\r\n');
      else if (control.firstFailureUnavailable === true) write('[Original task failure record could not be read; it was retained.]\r\n');
    }
  };
  const reconnect = () => {
    if (closed || acknowledged || scopeInvalid) return;
    if (!ackRequested && !retirementUncertain && attempts++ < 120) { retry = setTimeout(connect, 250); retry.unref?.(); }
    else unavailable();
  };
  function connect() {
    if (closed || !ensureCurrent()) return;
    let path;
    try {
      path = journal.terminalLocation(control.ipc, control.socketName);
      const stat = fs.lstatSync(path); if (!stat.isSocket() || stat.isSymbolicLink() || stat.uid !== process.getuid()) throw Error('Original terminal socket changed.');
    } catch { unavailable(); reconnect(); return; }
    socket = (options.connect || net.createConnection)(path); socket.setEncoding('utf8'); buffer = ''; attached = false; exitSeen = false;
    socket.on('error', () => {});
    socket.on('connect', () => { if (!closed) send({ op: 'attach', request: control.request, token: control.token, cursor }); });
    socket.on('data', chunk => {
      if (closed || !ensureCurrent()) return;
      buffer += chunk;
      for (let at; (at = buffer.indexOf('\n')) >= 0;) {
        if (Buffer.byteLength(buffer.slice(0, at)) > 256 * 1024) { socket.destroy(); return; }
        let frame; try { frame = JSON.parse(buffer.slice(0, at)); } catch { socket.destroy(); return; } buffer = buffer.slice(at + 1);
        if (frame?.op === 'attached' && !attached && Number.isSafeInteger(frame.first) && Number.isSafeInteger(frame.next) && frame.first >= 0 && frame.next >= frame.first && cursor <= frame.next) { attached = true; replayFirst = frame.first; replayEnd = frame.next; inputReceipts = frame.inputReceipts === true; inputSequence = 0; legacyInputSent = false; attempts = 0; warned = false; if (dimensions && !ended && !inputUncertain) send({ op: 'resize', cols: dimensions.columns, rows: dimensions.rows }); sendNextInput(true); }
        else if (frame?.op === 'gap' && attached && cursor < replayFirst && Number.isSafeInteger(frame.droppedBytes) && frame.droppedBytes > 0 && Number.isSafeInteger(cursor + frame.droppedBytes) && cursor + frame.droppedBytes === replayFirst) { cursor += frame.droppedBytes; decoder.end(); write('\r\n[Earlier terminal output is unavailable.]\r\n'); sendNextInput(true); }
        else if (frame?.op === 'output' && attached && cursor >= replayFirst && frame.offset === cursor && typeof frame.data === 'string') {
          const bytes = Buffer.from(frame.data, 'base64');
          if (bytes.toString('base64') !== frame.data || !Number.isSafeInteger(cursor + bytes.length)) { socket.destroy(); return; }
          cursor += bytes.length; write(decoder.write(bytes)); sendNextInput(bytes.length > 0);
        }
        else if (frame?.op === 'exit' && attached && cursor >= replayFirst && cursor >= replayEnd && !ended) { ended = frame; exitSeen = true; const incomplete = !!pendingHigh; pendingHigh = ''; clearTimeout(replayTimer); replayTimer = undefined; if (inputQueue.length || incomplete) { inputQueue.length = 0; inputBytes = inputPending?.bytes || 0; write('\r\n[The remaining terminal input was not sent.]\r\n'); } write(decoder.end()); write(hasRecoveryFailure(frame) ? '\r\n[Original task recovery is unconfirmed: ' + safeStatus(frame.recoveryError || 'completion unavailable') + ']\r\n' : '\r\n[Original C/C++ task ended. Close this terminal after review.]\r\n'); }
        else if (frame?.op === 'exit' && attached && cursor >= replayFirst && cursor >= replayEnd && ended) {
          if (frame.code !== ended.code || frame.signal !== ended.signal || hasRecoveryFailure(frame) !== hasRecoveryFailure(ended) || frame.recoveryError !== ended.recoveryError || frame.unknownSignal !== ended.unknownSignal) {
            retirementUncertain = true; write('\r\n[Original task exit changed; its record is retained for review.]\r\n'); socket.destroy(); return;
          }
          exitSeen = true;
        }
        else if (frame?.op === 'input-accepted' && attached && inputPending?.phase === 'accepted' && frame.sequence === inputPending.sequence) { inputPending.phase = 'confirmation'; if (send({ op: 'input-observed', sequence: frame.sequence })) armInputTimeout(); else markInputUnknown(); }
        else if (frame?.op === 'input-confirmed' && attached && inputPending?.phase === 'confirmation' && frame.sequence === inputPending.sequence) { clearTimeout(inputTimer); inputTimer = undefined; inputBytes -= inputPending.bytes; inputPending = undefined; sendNextInput(); }
        else if (frame?.op === 'input-rejected' && attached && inputPending?.phase === 'accepted' && frame.sequence === inputPending.sequence && frame.reason === 'capacity') { clearTimeout(inputTimer); inputTimer = undefined; inputPending = undefined; inputQueue.length = 0; inputBytes = 0; pendingHigh = ''; inputOverflow = true; write('\r\n[Terminal input history is full; the rejected and queued input was not sent.]\r\n'); }
        else if (frame?.op === 'acknowledged' && ended && ackRequested) { acknowledged = true; settleAck(true); write('\r\n[Original task terminal acknowledged.]\r\n'); socket.end(); }
        else if (frame?.op === 'error' && attached) { if(frame.controlUnknown===true)markInputUnknown();if(frame.retirementUnknown===true)retirementUncertain=true;write('\r\n[Original terminal recovery: ' + safeStatus(frame.message || 'unavailable') + ']\r\n'); }
        else { socket.destroy(); return; }
      }
      if (Buffer.byteLength(buffer) > 256 * 1024) socket.destroy();
    });
    socket.on('close', () => {
      if (ackRequested && !acknowledged) settleAck(false);
      clearTimeout(replayTimer); replayTimer = undefined;
      if (inputPending || legacyInputSent) markInputUnknown();
      else if (inputQueue.length || pendingHigh) { inputQueue.length = 0; inputBytes = 0; inputOverflow = true; if (!closed) write('\r\n[Queued terminal input was not sent; reopen this recovery view before entering more.]\r\n'); }
      attached = false; pendingHigh = '';
      reconnect();
    });
  }
  const pty = {
    onDidWrite: output.event, onDidClose: closedEvent.event,
    open(dimensions) { if (closed) return; if (!opened) { opened = true; connect(); } if (dimensions) this.setDimensions(dimensions); },
    handleInput(data) {
      if (closed || !ensureCurrent()) return;
      if (typeof data !== 'string' || !data.length) return;
      if (inputOverflow) return;
      if ((attached || socket && !socket.destroyed) && !ended && !inputUncertain) {
        data = pendingHigh + data; pendingHigh = '';
        // A terminal input event can end halfway through a Unicode character.
        // Keep only that code unit while this exact connection remains live.
        if (data.length && /[\uD800-\uDBFF]/.test(data[data.length - 1])) { pendingHigh = data.slice(-1); data = data.slice(0, -1); }
        const bytes = Buffer.byteLength(data);
        if (bytes + inputBytes > 1024 * 1024 || bytes + (socket?.writableLength || 0) > 1024 * 1024) {
          inputOverflow = true; pendingHigh = ''; inputQueue.length = 0; inputBytes = inputPending?.bytes || 0; clearTimeout(replayTimer); replayTimer = undefined;
          write('\r\n[The input queue is full. Queued and later terminal input was not sent; reopen this recovery view before entering more.]\r\n'); return;
        }
        for (let index = 0; index < data.length;) { let end = Math.min(index + 4096, data.length); if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--; const part = data.slice(index, end); inputQueue.push({ data: part, bytes: Buffer.byteLength(part) }); index = end; }
        inputBytes += bytes; sendNextInput();
      } else if (!ended && inputUncertain) write('\r\n[Original task control is unknown; input was not sent.]\r\n');
      else if (!ended) { inputOverflow = true; pendingHigh = ''; write('\r\n[Original terminal input was not sent; reopen this recovery view before entering more.]\r\n'); unavailable(); }
    },
    setDimensions(value) { if (!closed && ensureCurrent() && !inputUncertain && Number.isInteger(value?.columns) && value.columns >= 1 && Number.isInteger(value?.rows) && value.rows >= 1) { dimensions = {columns:Math.min(value.columns,1000),rows:Math.min(value.rows,1000)}; if (attached) send({ op: 'resize', cols: dimensions.columns, rows: dimensions.rows }); } },
    close() {
      if (closed) return;
      if (ackRequested && !acknowledged) settleAck(false);
      closed = true; pendingHigh = ''; clearTimeout(retry); clearTimeout(inputTimer); clearTimeout(replayTimer);
      if (attached && !ackRequested) send({ op: 'detach' }); socket?.end();
      options.onClose?.();
      output.dispose(); closedEvent.dispose();
    },
  };
  const terminal = vscode.window.createTerminal({ name: /^zh\b/i.test(vscode.env?.language || '') ? 'C/C++ 恢复的任务' : 'C/C++ recovered task', pty }); terminal.show(true);
  return { terminal, pty, get ended() { return !!ended && !hasRecoveryFailure(ended); }, get canAcknowledge() {
    let current; try { current = !options.isCurrent || options.isCurrent() === true; } catch { current = false; }
    return Boolean(current && !closed && !scopeInvalid && attached && exitSeen && ended && !hasRecoveryFailure(ended) && !retirementUncertain && !inputUncertain && !inputPending && !ackRequested);
  }, acknowledge() {
    if (closed || !ensureCurrent() || !attached || !exitSeen || !ended || hasRecoveryFailure(ended) || retirementUncertain || inputUncertain || inputPending || ackRequested) return false;
    ackRequested = true;
    const result = new Promise(resolve => { ackResolve = resolve; });
    ackTimer = setTimeout(() => settleAck(false), options.ackTimeoutMs ?? 5000); ackTimer.unref?.();
    send({ op: 'ack' }); return result;
  } };
}
module.exports = { createRecoveredTerminal };
