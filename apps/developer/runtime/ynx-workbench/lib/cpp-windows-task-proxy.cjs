'use strict';
const { createWindowsTaskChannel } = require('./cpp-windows-task-channel.cjs');
const { StringDecoder } = require('node:string_decoder');
const { randomUUID } = require('node:crypto');
const receiptUuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

// Theia owns only this disposable terminal bridge. The independent owner owns
// the original ConPTY; reconnects inspect that same request and never resend
// start or previously submitted input.
async function bridge({ channel, request, command, args, cwd, env, input, output, intervalMs = 200, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let cursor = 0, active = false, complete = false, outputFailed = false, queue = Promise.resolve(), inFlight = 0, warned = false, controlUncertain = false, controlReceiptUncertain = false, unknownWarned = false, outputGap = false, trackedControls = false, inputOverflow = false;
  let decoder = new StringDecoder('utf8');
  output.on('error', () => { outputFailed = true; });
  function note(text) { if (!outputFailed) output.write('\r\n[' + text + ']\r\n'); }
  function flushOutput() {
    return new Promise(resolve => {
      if (outputFailed || output.destroyed) return resolve(false);
      let settled = false;
      const finish = accepted => { if (settled) return; settled = true; output.removeListener('close', closed); output.removeListener('error', closed); resolve(accepted && !outputFailed && !output.destroyed); };
      const closed = () => finish(false);
      output.once('close', closed); output.once('error', closed);
      try { output.write('', error => finish(!error)); } catch { finish(false); }
    });
  }
  function rpc(frame, onReply) {
    const result = queue.then(async () => {
      try { const reply = await channel.call(frame); onReply?.(reply); return reply; }
      catch (error) { if (frame.op === 'inspect') active = false; throw error; }
    });
    queue = result.catch(() => {}); return result;
  }
  function validatedSnapshot(state, from) {
    if (!state || state.op !== 'snapshot' || state.request !== request || !Number.isSafeInteger(state.first) || !Number.isSafeInteger(state.next) || state.first < 0 || state.next < state.first || !Array.isArray(state.output) || typeof state.ended !== 'boolean' || typeof state.unknown !== 'boolean' || typeof state.outputUnavailable !== 'boolean') return;
    if (state.controlReceiptVersion !== undefined && state.controlReceiptVersion !== 1 || trackedControls && state.controlReceiptVersion !== 1) return;
    if (state.draining !== undefined && typeof state.draining !== 'boolean' || state.draining && state.ended) return;
    if (state.ended && (!Number.isInteger(state.code) || state.code < 0 || state.code > 0xffffffff)) return;
    let next = Math.max(from, state.first); const pieces = [];
    for (const chunk of state.output) {
      if (!chunk || chunk.offset !== next || typeof chunk.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(chunk.data)) return;
      const bytes = Buffer.from(chunk.data, 'base64'); if (bytes.toString('base64') !== chunk.data) return; next += bytes.length;
      if (!Number.isSafeInteger(next) || next > state.next) return;
      pieces.push(bytes);
    }
    return next === state.next ? pieces : undefined;
  }
  function once(frame) {
    // Bound pending input; a rejected or lost control is not replayed.
    if (inFlight >= 32) { note('Original task input was not sent.'); return; }
    inFlight++;
    const result = queue.then(async () => {
      if (controlUncertain || !active || complete) { note('Original task input was not sent.'); return; }
      try {
        const controlId = trackedControls ? randomUUID() : undefined;
        const reply = await channel.call(controlId ? { ...frame, controlId } : frame);
        if (reply.op !== 'control-accepted' || reply.request !== request || controlId && (reply.controlId !== controlId || !receiptUuid(reply.receiptToken))) throw Error();
        if (controlId) { const observed = await channel.call({ op: 'control-observed', request, controlId, receiptToken: reply.receiptToken }); if (observed.op !== 'control-observed' || observed.request !== request || observed.controlId !== controlId) throw Error(); }
      }
      catch { controlUncertain = true; controlReceiptUncertain = true; active = false; decoder = new StringDecoder('utf8'); note('Original task input or control outcome is unknown.'); }
    });
    queue = result.catch(() => {});
    void result.finally(() => { inFlight--; });
  }
  const onInput = data => {
    if (inputOverflow) { note('Original task input remains closed; reopen recovery before entering more.'); return; }
    if (!active || complete) { decoder = new StringDecoder('utf8'); if (!warned) { warned = true; note('Original task connection is unavailable; input was not sent.'); } return; }
    const value = decoder.write(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
    const chunks = [];
    for (let at = 0; at < value.length;) {
      if (inFlight + chunks.length >= 32) { inputOverflow = true; decoder = new StringDecoder('utf8'); note('Original task input was not sent. Reopen recovery before entering more.'); return; }
      let end = Math.min(at + 4096, value.length); if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
      chunks.push(value.slice(at, end)); at = end;
    }
    // Admit the entire input event before queueing any of its chunks, so a
    // full queue cannot silently dispatch only the beginning of a paste.
    for (const chunk of chunks) once({ op: 'input', request, data: chunk });
  };
  input.on('data', onInput); input.on('error', () => {});
  const resize = () => { if (active && output.columns && output.rows) once({ op: 'resize', request, cols: output.columns, rows: output.rows }); }; output.on('resize', resize);
  try {
    try {
      const reply = await rpc({ op: 'start', request, command, args, cwd, env, cols: output.columns || 80, rows: output.rows || 24 });
      if (reply.op !== 'admitted' || reply.request !== request) throw Error('Original task admission is unknown.');
    } catch { note('Original task admission is unknown; checking the same request.'); }
    let failures = 0;
    while (!complete && !outputFailed) {
      await queue;
      let state, pieces;
      try { state = await rpc({ op: 'inspect', request, cursor }, reply => {
        pieces = validatedSnapshot(reply, cursor);
        if (pieces) trackedControls = reply.controlReceiptVersion === 1;
        if (reply?.unknown === true) controlUncertain = true;
        active = !!pieces && !controlUncertain && !reply.ended && !reply.outputUnavailable && !reply.draining;
      }); failures = 0; }
      catch { active = false; decoder = new StringDecoder('utf8'); if (++failures >= 30) { note('Original task status is unavailable; its record was retained.'); return 1; } await sleep(intervalMs); continue; }
      if (state.op !== 'snapshot' || state.request !== request || !Number.isSafeInteger(state.first) || !Number.isSafeInteger(state.next) || state.first < 0 || state.next < state.first || !Array.isArray(state.output) || typeof state.ended !== 'boolean' || typeof state.unknown !== 'boolean' || typeof state.outputUnavailable !== 'boolean') { note('Original task status is invalid; its record was retained.'); return 1; }
      if (state.draining !== undefined && typeof state.draining !== 'boolean' || state.draining && state.ended) { note('Original task status is invalid; its record was retained.'); return 1; }
      if (state.ended && (!Number.isInteger(state.code) || state.code < 0 || state.code > 0xffffffff)) { note('Original task exit is unknown; its record was retained.'); return 1; }
      if (!pieces) { note('Original task output is incomplete or invalid; its record was retained.'); return 1; }
      if (state.unknown) { controlUncertain = true; active = false; decoder = new StringDecoder('utf8'); if (!unknownWarned) { unknownWarned = true; note('Original task outcome is unknown; observing the original task.'); } }
      active = !controlUncertain && !state.ended && !state.outputUnavailable && !state.draining; warned = false;
      if (cursor < state.first) { outputGap = true; note('Earlier original task output is unavailable.'); cursor = state.first; }
      for (const bytes of pieces) {
        cursor += bytes.length;
        if (!output.write(bytes)) await new Promise(resolve => { const done = () => { output.removeListener('drain', done); output.removeListener('close', done); output.removeListener('error', done); resolve(); }; output.once('drain', done); output.once('close', done); output.once('error', done); });
        if (outputFailed || output.destroyed) return 1;
      }
      if (state.outputUnavailable) { note('Original task output is unavailable; its record was retained.'); return 1; }
      if (state.ended) {
        complete = true; active = false;
        if (!await flushOutput()) return 1;
        if (state.unknown) { note('Original task outcome is unknown; its record was retained for review.'); return 1; }
        if (controlReceiptUncertain) { note('Original task input or control outcome is unknown; its record was retained for review.'); return state.code; }
        if (outputGap) { note('Original task record was retained for review in the recovery terminal.'); return state.code; }
        try { const ack = await rpc({ op: 'ack', request }); if (ack.op !== 'acknowledged' || ack.request !== request) throw Error(); }
        catch { note('Original task acknowledgement is unknown; its record was retained.'); }
        return state.code;
      }
      await sleep(intervalMs);
    }
    return 1;
  } finally { active = false; input.removeListener('data', onInput); input.pause?.(); output.removeListener('resize', resize); }
}

if (require.main === module) {
  try {
    const [key, request, command, ...args] = process.argv.slice(2);
    if (!/^YNX_CPP_WINDOWS_[A-F0-9]{32}$/.test(key || '') || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(request || '') || !command) throw Error('Original task bridge configuration is invalid.');
    const transport = JSON.parse(process.env[key] || 'null'); delete process.env[key]; const nodeEnvironment = transport?.node;
    if (!nodeEnvironment || typeof nodeEnvironment !== 'object' || Array.isArray(nodeEnvironment) || Object.entries(nodeEnvironment).some(([name, value]) => !/^NODE_/i.test(name) || typeof value !== 'string') || transport.commandLine !== undefined && (typeof transport.commandLine !== 'string' || transport.commandLine.includes('\0'))) throw Error('Original task bridge environment is invalid.');
    const channel = createWindowsTaskChannel(process.env), env = { ...process.env, ...nodeEnvironment };
    for (const name of Object.keys(env)) if (/^YNX_CPP_OWNER_(?:PIPE|CAPABILITY)$/i.test(name)) delete env[name];
    bridge({ channel, request, command, args: transport.commandLine ?? args, cwd: process.cwd(), env, input: process.stdin, output: process.stdout }).then(code => { process.exitCode = code; }, () => { process.exitCode = 1; });
  } catch { process.exitCode = 1; }
}
module.exports = { bridge };
