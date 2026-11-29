'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Private stdio child of the independently owned Windows supervisor. The
// supervisor must durably claim the request before sending `start`; this
// worker never accepts a second start, even after an ambiguous failure.
function createConptyWorker({ pty, input, output, platform = process.platform }) {
  let child, claimed = false, ended = false, identity = false, outputLost = false, controlUnknown = false;
  const validText = value => typeof value === 'string' && !value.includes('\0');
  const absolute = value => validText(value) && (platform === 'win32' ? path.win32.isAbsolute(value) : path.isAbsolute(value));
  function loseOutput() { if (outputLost) return; outputLost = true; try { child?.pause(); } catch {} }
  function send(frame) {
    if (outputLost || output.destroyed || !output.writable) return loseOutput();
    try {
      if (output.writableLength > 2 * 1024 * 1024) { output.destroy(); return loseOutput(); }
      if (!output.write(JSON.stringify(frame) + '\n')) child?.pause();
    } catch { loseOutput(); }
  }
  output.on('error', loseOutput); output.on('close', loseOutput);
  output.on('drain', () => { if (!outputLost && child && !ended) try { child.resume(); } catch { loseOutput(); } });
  function loseControl() {
    if (controlUnknown || ended) return;
    controlUnknown = true;
    send({ op: 'unknown', reason: 'The original task control result is unknown.' });
  }
  function identify() {
    if (identity || !child || !Number.isSafeInteger(child.pid) || child.pid <= 1) return;
    identity = true; send({ op: 'started', pid: child.pid });
  }
  function validStart(frame) {
    const validArgs = Array.isArray(frame.args) ? frame.args.length <= 4096 && frame.args.every(validText) : platform === 'win32' && validText(frame.args);
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(frame.request || '') || !absolute(frame.command) || !absolute(frame.cwd) || !validArgs || !frame.env || typeof frame.env !== 'object' || Array.isArray(frame.env) || Object.keys(frame.env).length > 4096) return false;
    if (!Object.entries(frame.env).every(([key, value]) => validText(key) && key.length > 0 && !key.includes('=') && validText(value))) return false;
    return Number.isInteger(frame.cols) && frame.cols >= 1 && frame.cols <= 1000 && Number.isInteger(frame.rows) && frame.rows >= 1 && frame.rows <= 1000;
  }
  function start(frame) {
    if (claimed) return send({ op: 'error', message: 'The original task was already admitted.' });
    // A malformed request does not admit user code. Once validation succeeds,
    // even a spawn error retains this one original claim and cannot be replayed.
    if (!validStart(frame)) return send({ op: 'error', message: 'Invalid original task.' });
    claimed = true;
    try {
      child = pty.spawn(frame.command, frame.args, { cwd: frame.cwd, env: frame.env, name: 'xterm-256color', cols: frame.cols, rows: frame.rows });
      identify();
      if (platform === 'win32' && typeof child.on === 'function') { child.on('ready_datapipe', identify); child.on('ynxWriteError', loseControl); }
      child.onData(data => { identify(); const bytes = Buffer.from(data, 'utf8'); for (let cursor = 0; cursor < bytes.length; cursor += 16384) send({ op: 'output', data: bytes.subarray(cursor, cursor + 16384).toString('base64') }); });
      child.onExit(event => {
        identify(); ended = true;
        const valid = Number.isSafeInteger(event.exitCode) && event.exitCode >= 0 && event.exitCode <= (platform === 'win32' ? 0xffffffff : 255);
        if (!identity || !valid || event.signal) return send({ op: 'unknown', reason: 'Original task identity or exit status was not observed.' });
        send({ op: 'exit', code: event.exitCode });
      });
    } catch (error) { send({ op: 'unknown', reason: String(error?.message || 'Original task launch could not be confirmed.').slice(0, 2048) }); }
  }
  function onLine(line) {
    let frame; try { frame = JSON.parse(line); } catch { return send({ op: 'error', message: 'Invalid control frame.' }); }
    if (frame?.op === 'start') return start(frame);
    if (!child || ended) return send({ op: 'error', message: 'The original task is unavailable.' });
    if (controlUnknown) return;
    try {
      if (frame.op === 'input' && typeof frame.data === 'string' && Buffer.byteLength(frame.data) <= 65536) child.write(frame.data);
      else if (frame.op === 'resize' && Number.isInteger(frame.cols) && frame.cols >= 1 && frame.cols <= 1000 && Number.isInteger(frame.rows) && frame.rows >= 1 && frame.rows <= 1000) child.resize(frame.cols, frame.rows);
      else if (frame.op === 'cancel') platform === 'win32' ? child.kill() : child.kill('SIGTERM');
      else send({ op: 'error', message: 'Invalid control frame.' });
    } catch { loseControl(); }
  }
  let pending = '';
  input.setEncoding('utf8'); input.on('data', value => {
    pending += value;
    for (let at; (at = pending.indexOf('\n')) >= 0;) {
      const line = pending.slice(0, at); pending = pending.slice(at + 1);
      if (Buffer.byteLength(line) > 1024 * 1024) { input.destroy(); return loseOutput(); }
      onLine(line);
    }
    if (Buffer.byteLength(pending) > 1024 * 1024) { input.destroy(); return loseOutput(); }
  });
  const disconnected = () => { if (child && !ended) loseOutput(); };
  input.on('error', disconnected); input.on('end', disconnected); input.on('close', disconnected);
  return { get claimed() { return claimed; }, get ended() { return ended; }, get outputLost() { return outputLost; } };
}

if (require.main === module) {
  try {
    const entry = process.env.YNX_CPP_PTY_ENTRY; delete process.env.YNX_CPP_PTY_ENTRY;
    if (!path.isAbsolute(entry || '')) throw Error('Owned PTY input unavailable.');
    const stat = fs.lstatSync(entry), real = fs.realpathSync(entry);
    if (!stat.isFile() || stat.isSymbolicLink() || (process.platform === 'win32' ? real.toLowerCase() !== entry.toLowerCase() : real !== entry)) throw Error('Owned PTY input changed.');
    createConptyWorker({ pty: require(entry), input: process.stdin, output: process.stdout });
  } catch { process.exitCode = 1; }
}
module.exports = { createConptyWorker };
