'use strict';
const { StringDecoder } = require('node:string_decoder');
const { randomUUID } = require('node:crypto');
const receiptUuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

// A recovered view controls only the existing authenticated request. It does
// not launch a task or replay input after a disconnected control call.
function createWindowsRecoveredTerminal(vscode, channel, request, options = {}) {
  const output = new vscode.EventEmitter(), closedEvent = new vscode.EventEmitter(), decoder = new StringDecoder('utf8'), warnings = new Set(), inspections = new Set();
  const controlState = options.controlState || { uncertain: false, pending: 0 };
  let cursor = 0, opened = false, closed = false, ended = false, acknowledged = false, ackRequested = false, inputUncertain = false, inputOverflow = false, unknown = false, ready = false, inspecting = false, dimensions, timer, queue = Promise.resolve(), pending = 0, inputBytes = 0, pendingHigh = '', firstFailureSeen;
  let scopeInvalid = false, ownControls = 0, trackedControls = false;
  const foreignControlPending = () => controlState.pending > ownControls;
  const write = value => { if (!closed) output.fire(value); };
  function ensureCurrent() {
    if (scopeInvalid) return false;
    let current; try { current = !options.isCurrent || options.isCurrent() === true; } catch { current = false; }
    if (current) return true;
    scopeInvalid = true; ready = false; pendingHigh = ''; clearTimeout(timer);
    warning('The original project changed; reopen recovery in the original project.');
    return false;
  }
  const notSent = reply => reply?.op === 'not-sent' && reply.request === request && Object.keys(reply).sort().join(',') === 'op,request';
  async function sendControl(frame) {
    if (!trackedControls) return channel.call(frame);
    const controlId = randomUUID(), reply = await channel.call({ ...frame, controlId });
    if (notSent(reply)) return reply;
    if (reply?.op !== 'control-accepted' || reply.request !== request || reply.controlId !== controlId || !receiptUuid(reply.receiptToken)) throw Error('Original control receipt is invalid.');
    if (!ensureCurrent()) throw Error('Original terminal project changed while control was pending.');
    const observed = await channel.call({ op: 'control-observed', request, controlId, receiptToken: reply.receiptToken });
    if (observed?.op !== 'control-observed' || observed.request !== request || observed.controlId !== controlId) throw Error('Original control confirmation is unconfirmed.');
    return reply;
  }
  async function inspect(frame) {
    // Inspection is read-only; a late result cannot update this view after a
    // timeout. Bound outstanding original calls so an unavailable host cannot
    // accumulate an unlimited number of pending RPCs while polling.
    if (inspections.size >= 2) throw Error('Original task inspections are still pending.');
    const original = Promise.resolve().then(() => channel.call(frame)); inspections.add(original);
    void original.then(() => inspections.delete(original), () => inspections.delete(original));
    let timer;
    try { return await Promise.race([original, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Original task inspection timed out.')), options.inspectTimeoutMs ?? 5000); timer.unref?.(); })]); }
    finally { clearTimeout(timer); }
  }
  function rpc(frame, requireOpen = false, onReply, ticket) {
    const result = queue.then(async () => {
      if (!ensureCurrent()) throw Error('Original terminal project changed.');
      if (requireOpen && (closed || ticket?.cancelled || frame.op === 'ack' && (inputUncertain || controlState.uncertain || controlState.pending > 0 || pending > 0) || frame.op !== 'ack' && (inputUncertain || controlState.uncertain || foreignControlPending() || unknown || !ready || ended))) throw Error('Original terminal control was not sent.');
      const controlCall = frame.op === 'input' || frame.op === 'resize';
      if (controlCall) { controlState.pending++; ownControls++; }
      try {
        const reply = await (frame.op === 'inspect' ? inspect(frame) : controlCall ? sendControl(frame) : channel.call(frame));
        if (!ensureCurrent()) throw Error('Original terminal project changed while the request was pending.');
        if (frame.op === 'resize' && notSent(reply)) { ready = false; losePartialInput(); dimensions ||= { columns: frame.cols, rows: frame.rows }; warning('Original terminal resize was not sent.'); return reply; }
        if ((frame.op === 'input' || frame.op === 'resize') && (reply?.op !== 'control-accepted' || reply.request !== request)) throw Error('Invalid original control acknowledgement.');
        if (frame.op === 'resize' && dimensions?.columns === frame.cols && dimensions?.rows === frame.rows) dimensions = undefined;
        onReply?.(reply);
        return reply;
      } catch (error) {
        if (controlCall) { controlState.uncertain = true; inputUncertain = true; ready = false; pendingHigh = ''; warning('Original task input or control outcome is unknown.'); }
        if (frame.op === 'inspect') { ready = false; losePartialInput(); warning('Original task recovery is unavailable; its record was retained.'); }
        throw error;
      } finally { if (controlCall) { controlState.pending--; ownControls--; } }
    });
    queue = result.catch(() => {}); return result;
  }
  function warning(value) { if (!warnings.has(value)) { warnings.add(value); write('\r\n[' + value + ']\r\n'); } }
  function losePartialInput() { if (pendingHigh) { pendingHigh = ''; inputOverflow = true; warning('Original task input was not sent; reopen this recovery view before entering more.'); } }
  async function poll() {
    if (closed || acknowledged || !ensureCurrent()) return;
    inspecting = true;
    try {
      await rpc({ op: 'inspect', request, cursor }, false, state => {
      if (closed) return;
      if (state.op !== 'snapshot' || state.request !== request || !Number.isSafeInteger(state.first) || !Number.isSafeInteger(state.next) || state.first < 0 || state.next < state.first || !Array.isArray(state.output) || typeof state.ended !== 'boolean' || typeof state.unknown !== 'boolean' || typeof state.outputUnavailable !== 'boolean' || state.draining !== undefined && typeof state.draining !== 'boolean' || state.draining && state.ended) throw Error('Invalid original task state.');
      if (state.controlReceiptVersion !== undefined && state.controlReceiptVersion !== 1 || trackedControls && state.controlReceiptVersion !== 1) throw Error('Unsupported original control receipt version.');
      if (state.firstFailure != null && (typeof state.firstFailure !== 'string' || state.firstFailure.length > 2048)) throw Error('Invalid original task first failure.');
      if (firstFailureSeen !== undefined && state.firstFailure !== firstFailureSeen) throw Error('Original task first failure changed.');
      if (state.ended && (!Number.isInteger(state.code) || state.code < 0 || state.code > 0xffffffff)) throw Error('Invalid original task exit.');
      // Validate the whole response before committing cursor or visible text.
      // Otherwise a truncated response can consume output that a later read
      // needs to replay from the original owner.
      let nextCursor = Math.max(cursor, state.first); const pieces = [];
      for (const chunk of state.output) {
        if (!chunk || chunk.offset !== nextCursor || typeof chunk.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(chunk.data)) throw Error('Invalid original task output.');
        const bytes = Buffer.from(chunk.data, 'base64'); if (bytes.toString('base64') !== chunk.data) throw Error('Invalid original task output.'); nextCursor += bytes.length;
        if (!Number.isSafeInteger(nextCursor) || nextCursor > state.next) throw Error('Invalid original task output.');
        pieces.push(bytes);
      }
      if (nextCursor !== state.next) throw Error('Incomplete original task output.');
      trackedControls = state.controlReceiptVersion === 1;
      unknown = state.unknown; ready = !inputUncertain && !controlState.uncertain && !controlState.pending && !state.unknown && !state.outputUnavailable && !state.ended && !state.draining;
      if (!ready) losePartialInput();
      if (ready) warnings.clear();
      if (state.firstFailure != null && firstFailureSeen === undefined) { firstFailureSeen = state.firstFailure; warning('Original task first failure: ' + state.firstFailure.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')); }
      if (state.outputUnavailable) warning(state.unknown ? 'Original task outcome is unknown and some output is unavailable.' : 'Some original task output is unavailable.');
      if (cursor < state.first) { write(decoder.end()); write('\r\n[Earlier original task output is unavailable.]\r\n'); cursor = state.first; }
      for (const bytes of pieces) { cursor += bytes.length; write(decoder.write(bytes)); }
      if (state.unknown) warning('Original task outcome remains unknown.');
      // An owner can retain an exit code while its completion or cleanup is
      // still unknown. Do not advertise review or stop polling until both
      // the original end and its certainty are confirmed.
      if (state.ended && !state.unknown && !ended) { ended = true; write(decoder.end()); write('\r\n[Original C/C++ task ended with code ' + state.code + (inputUncertain || controlState.uncertain || controlState.pending ? '. Its input outcome is unresolved; the record is retained for review.]\r\n' : '. Acknowledge it after review.]\r\n')); }
      if (ready && dimensions) { const value = dimensions; dimensions = undefined; if (!control({ op: 'resize', request, cols: value.columns, rows: value.rows })) dimensions = value; }
      });
    } catch { ready = false; losePartialInput(); warning('Original task recovery is unavailable; its record was retained.'); }
    finally { inspecting = false; }
    if (!closed && !ended && !scopeInvalid) { timer = setTimeout(poll, options.intervalMs || 500); timer.unref?.(); }
  }
  function control(frame) {
    if (closed || !ensureCurrent() || ended || !ready || unknown || pending >= 32) { warning('Original task input was not sent.'); return false; }
    pending++; void rpc(frame, true).catch(() => {}).finally(() => { pending--; });
    return true;
  }
  function inputBatch(chunks, bytes) {
    pending++; inputBytes += bytes;
    const result = queue.then(async () => {
      for (const data of chunks) {
        if (closed || !ensureCurrent() || ended || !ready || unknown || inputUncertain || controlState.uncertain || foreignControlPending() || inputOverflow) { if (!closed && !inputUncertain) { inputOverflow = true; warning('Original task input was not sent; reopen this recovery view before entering more.'); } throw Error('Original terminal control was not sent.'); }
        controlState.pending++; ownControls++;
        try {
          const reply = await sendControl({ op: 'input', request, data });
          if (!ensureCurrent()) throw Error('Original terminal project changed while input was pending.');
          if (notSent(reply)) { inputOverflow = true; ready = false; pendingHigh = ''; warning('Original task input was not sent; reopen this recovery view before entering more.'); return; }
          if (reply?.op !== 'control-accepted' || reply.request !== request) throw Error('Invalid original control acknowledgement.');
        } catch (error) {
          controlState.uncertain = true; inputUncertain = true; ready = false; pendingHigh = ''; warning('Original task input or control outcome is unknown.'); throw error;
        } finally { controlState.pending--; ownControls--; }
      }
    });
    queue = result.catch(() => {});
    void result.catch(() => {}).finally(() => { pending--; inputBytes -= bytes; });
  }
  const pty = {
    onDidWrite: output.event, onDidClose: closedEvent.event,
    open(dimensions) { if (closed) return; if (dimensions) this.setDimensions(dimensions); if (!opened) { opened = true; void poll(); } },
    handleInput(value) {
      if (typeof value !== 'string' || !value.length) return;
      if (!ensureCurrent()) return;
      if (inputOverflow) return;
      if (closed || ended || unknown || inputUncertain || controlState.uncertain || foreignControlPending() || !ready && !inspecting) { pendingHigh = ''; if (!closed && !ended && !inputUncertain) inputOverflow = true; warning('Original task input was not sent.'); return; }
      if (pending >= 32) { inputOverflow = true; pendingHigh = ''; warning('Original task input was not sent; reopen this recovery view before entering more.'); return; }
      value = pendingHigh + value; pendingHigh = '';
      let high = '';
      if (value.length && /[\uD800-\uDBFF]/.test(value[value.length - 1])) { high = value.slice(-1); value = value.slice(0, -1); }
      // Reserve bounded capacity for the whole input event before dispatching
      // any portion, and serialize its chunks before later terminal input.
      if (value.length > 1024 * 1024) { inputOverflow = true; pendingHigh = ''; warning('Original task input was not sent; reopen this recovery view before entering more.'); return; }
      const bytes = Buffer.byteLength(value);
      if (inputBytes + bytes > 1024 * 1024) { inputOverflow = true; pendingHigh = ''; warning('Original task input was not sent; reopen this recovery view before entering more.'); return; }
      const chunks = [];
      for (let at = 0; at < value.length;) { let end = Math.min(at + 4096, value.length); if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--; chunks.push(value.slice(at, end)); at = end; }
      pendingHigh = high;
      if (chunks.length) inputBatch(chunks, bytes);
    },
    setDimensions(value) { if (!closed && ensureCurrent() && Number.isInteger(value?.columns) && value.columns >= 1 && Number.isInteger(value?.rows) && value.rows >= 1) { const size={columns:Math.min(value.columns,1000),rows:Math.min(value.rows,1000)};dimensions = size;if (ready) control({ op: 'resize', request, cols: size.columns, rows: size.rows }); } },
    close() { if (closed) return; closed = true; pendingHigh = ''; clearTimeout(timer); options.onClose?.(); output.dispose(); closedEvent.dispose(); },
  };
  const terminal = vscode.window.createTerminal({ name: /^zh\b/i.test(vscode.env?.language || '') ? 'C/C++ 恢复的任务' : 'C/C++ recovered task', pty }); terminal.show(true);
  return { terminal, pty, get ended() { return ended && !unknown && ensureCurrent(); }, get canAcknowledge() {
    return Boolean(ensureCurrent() && !closed && ended && !unknown && !inputUncertain && !controlState.uncertain && !controlState.pending && pending === 0 && !acknowledged && !ackRequested);
  }, async acknowledge() {
    if (!ensureCurrent() || !ended || unknown || inputUncertain || controlState.uncertain || controlState.pending || pending > 0 || acknowledged || ackRequested || closed) return false;
    ackRequested = true; const ticket = { cancelled: false }; let timer;
    const original = rpc({ op: 'ack', request }, true, undefined, ticket).then(result => {
      if (result?.op !== 'acknowledged' || result.request !== request) throw Error('Invalid original acknowledgement.');
      acknowledged = true; write('\r\n[Original task terminal acknowledged.]\r\n'); return true;
    });
    try {
      const confirmed = await Promise.race([original, new Promise(resolve => { timer = setTimeout(() => { ticket.cancelled = true; resolve(false); }, options.ackTimeoutMs ?? 10000); timer.unref?.(); })]);
      if (confirmed) return true;
    } catch {}
    finally { clearTimeout(timer); }
    warning('Original task acknowledgement is unknown; review its original status before retrying.'); return false;
  } };
}
module.exports = { createWindowsRecoveredTerminal };
