'use strict';
const { StringDecoder } = require('node:string_decoder');

// A recovered view controls only the existing authenticated request. It does
// not launch a task or replay input after a disconnected control call.
function createWindowsRecoveredTerminal(vscode, channel, request, options = {}) {
  const output = new vscode.EventEmitter(), closedEvent = new vscode.EventEmitter(), decoder = new StringDecoder('utf8');
  let cursor = 0, closed = false, ended = false, acknowledged = false, unknown = false, unavailable = false, ready = false, dimensions, timer, queue = Promise.resolve(), pending = 0;
  const write = value => { if (!closed) output.fire(value); };
  function rpc(frame, requireOpen = false) { const result = queue.then(() => { if (requireOpen && closed) throw Error('Original terminal was closed.'); return channel.call(frame); }); queue = result.catch(() => {}); return result; }
  function warning(value) { if (!unavailable) { unavailable = true; write('\r\n[' + value + ']\r\n'); } }
  async function poll() {
    if (closed || acknowledged) return;
    try {
      const state = await rpc({ op: 'inspect', request, cursor }); if (closed) return;
      if (state.op !== 'snapshot' || state.request !== request || !Number.isSafeInteger(state.first) || !Number.isSafeInteger(state.next) || state.first < 0 || state.next < state.first || !Array.isArray(state.output) || typeof state.ended !== 'boolean' || typeof state.unknown !== 'boolean' || typeof state.outputUnavailable !== 'boolean') throw Error('Invalid original task state.');
      unknown = state.unknown; ready = !state.unknown && !state.outputUnavailable && !state.ended;
      if (ready) unavailable = false;
      if (state.outputUnavailable) warning(state.unknown ? 'Original task outcome is unknown and earlier output is unavailable.' : 'Earlier original task output is unavailable.');
      if (cursor < state.first) { write(decoder.end()); write('\r\n[Earlier original task output is unavailable.]\r\n'); cursor = state.first; }
      for (const chunk of state.output) {
        if (!chunk || chunk.offset !== cursor || typeof chunk.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(chunk.data)) throw Error('Invalid original task output.');
        const bytes = Buffer.from(chunk.data, 'base64'); cursor += bytes.length; write(decoder.write(bytes));
      }
      if (cursor !== state.next) throw Error('Incomplete original task output.');
      if (state.unknown) warning('Original task outcome remains unknown.');
      if (state.ended && !ended) { if (!Number.isInteger(state.code) || state.code < 0 || state.code > 0xffffffff) throw Error('Invalid original task exit.'); ended = true; write(decoder.end()); write('\r\n[Original C/C++ task ended with code ' + state.code + '. Acknowledge it after review.]\r\n'); }
      if (ready && dimensions) { const value = dimensions; dimensions = undefined; control({ op: 'resize', request, cols: value.columns, rows: value.rows }); }
    } catch { ready = false; warning('Original task recovery is unavailable; its record was retained.'); }
    if (!closed && !ended) { timer = setTimeout(poll, options.intervalMs || 500); timer.unref?.(); }
  }
  function control(frame) {
    if (closed || ended || !ready || unknown || pending >= 32) return warning('Original task input was not sent.');
    pending++; void rpc(frame, true).then(reply => { if (reply.op !== 'control-accepted' || reply.request !== request) throw Error(); }).catch(() => warning('Original task input or control outcome is unknown.')).finally(() => { pending--; });
  }
  const pty = {
    onDidWrite: output.event, onDidClose: closedEvent.event,
    open(dimensions) { if (dimensions) this.setDimensions(dimensions); void poll(); },
    handleInput(value) { if (typeof value !== 'string') return; for (let at = 0; at < value.length;) { let end = Math.min(at + 4096, value.length); if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--; control({ op: 'input', request, data: value.slice(at, end) }); at = end; } },
    setDimensions(value) { if (Number.isInteger(value?.columns) && value.columns >= 1 && value.columns <= 1000 && Number.isInteger(value?.rows) && value.rows >= 1 && value.rows <= 1000) { if (ready) control({ op: 'resize', request, cols: value.columns, rows: value.rows }); else dimensions = value; } },
    close() { closed = true; clearTimeout(timer); options.onClose?.(); output.dispose(); closedEvent.dispose(); },
  };
  const terminal = vscode.window.createTerminal({ name: /^zh\b/i.test(vscode.env?.language || '') ? 'C/C++ 恢复的任务' : 'C/C++ recovered task', pty }); terminal.show(true);
  return { terminal, pty, get ended() { return ended && !unknown; }, async acknowledge() { if (!ended || unknown || acknowledged || closed) return false; try { const result = await rpc({ op: 'ack', request }); if (result.op !== 'acknowledged' || result.request !== request) throw Error(); acknowledged = true; write('\r\n[Original task terminal acknowledged.]\r\n'); return true; } catch { warning('Original task acknowledgement is unknown; its record was retained.'); return false; } } };
}
module.exports = { createWindowsRecoveredTerminal };
