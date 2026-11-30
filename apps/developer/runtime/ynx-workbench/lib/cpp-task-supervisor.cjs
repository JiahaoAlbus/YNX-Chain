'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const { join, isAbsolute } = require('node:path');
const { randomBytes } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { createCppTaskIntent } = require('./cpp-task-intent.cjs');
const { createPtyOwner } = require('./cpp-pty-owner.cjs');
const confirmedExit = value => !Object.hasOwn(value, 'recoveryError') && !Object.hasOwn(value, 'unknownSignal') &&
  (Number.isSafeInteger(value.code) && value.code >= 0 && value.code <= 0xffffffff && value.signal === null ||
   value.code === null && typeof value.signal === 'string' && /^SIG[A-Z0-9]+$/.test(value.signal));
function terminalResizeFrame(output) {
  const {columns,rows}=output;
  if(Number.isInteger(columns)&&columns>0&&Number.isInteger(rows)&&rows>0)return {op:'resize',cols:Math.min(columns,1000),rows:Math.min(rows,1000)};
}

async function superviseReconnectable({ binding, request, command, args, targetEnv, journal, ptyEntry, liveness, runtime, inputTimeoutMs = 10000 }) {
  // Opening a dead controlling TTY can block in Node's lazy stream setup.
  // Initialize the outer streams before the original command is started.
  const outerInput = runtime.stdin, outerOutput = runtime.stdout, outerError = runtime.stderr;
  outerInput.on('error', () => {}); outerOutput.on('error', () => {}); outerError.on('error', () => {});
  if (!isAbsolute(ptyEntry)) throw Error('The owned C/C++ PTY runtime is unavailable.');
  const stat = fs.lstatSync(ptyEntry);
  if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(ptyEntry) !== ptyEntry) throw Error('The owned C/C++ PTY runtime is invalid.');
  const pty = require(ptyEntry), ipc = binding.TMPDIR, socketName = 'cpp-' + randomBytes(8).toString('hex') + '.sock';
  const socket = journal.terminalLocation(ipc, socketName), token = randomBytes(32).toString('hex'), leasePath = join(ipc, socketName + '.lease');
  if (!liveness || typeof liveness.socket !== 'string' || !/^[a-f0-9]{64}$/.test(liveness.token || '') || journal.terminalLocation(ipc, liveness.socket.slice(ipc.length + 1)) !== liveness.socket) throw Error('The original C/C++ backend connection is invalid.');
  const lease = fs.openSync(leasePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); let leaseStat;
  try { leaseStat = fs.fstatSync(lease); } catch (error) { try { fs.closeSync(lease); } catch {} throw error; }
  let owner, bridge, backendConnection, outerAlive = true, controlUncertain = false, retirementUncertain = false, outputGap = false, result, onInput, onResize, cancelRequested = false;
  let attached = false, inputReceipts = false, inputSequence = 0, inputPending, inputTimer, inputBytes = 0, inputEnded = false, inputOverflow = false, outputFlushed = false, terminalExited = false, outputBlocked = false, outputDrain, nextOutput, replayEnd, replayGapPending = false;
  const inputQueue = [];
  const send = value => { if (!bridge || bridge.destroyed || !outerAlive) return false; try { bridge.write(JSON.stringify(value) + '\n'); return true; } catch { detach(); return false; } };
  const detach = () => { if (!outerAlive) return; outerAlive = false; clearTimeout(inputTimer); if (outputDrain) runtime.stdout.removeListener('drain', outputDrain); bridge?.destroy(); };
  const writeNotice = text => { if (!outerAlive) return false; try { runtime.stdout.write(text); return true; } catch { detach(); return false; } };
  const finishInput = () => {
    if (!inputEnded || !outerAlive || inputPending || inputQueue.length || outputBlocked) return;
    // A completed task still needs its output/retirement handshake.
    if (terminalExited && !outputGap && !retirementUncertain && !controlUncertain) return;
    if (attached) { if (!send({ op:'detach' })) return; outerAlive = false; clearTimeout(inputTimer); bridge?.end(); }
    else detach();
  };
  const maybeAcknowledge = () => { if (outputFlushed && !inputPending && outerAlive && !outputGap && !retirementUncertain && !controlUncertain) { outputFlushed = false; send({ op: 'ack' }); } };
  const inputFailed = () => { if (controlUncertain) return; controlUncertain = true; clearTimeout(inputTimer); inputQueue.length = 0; inputBytes = 0; writeNotice('\r\n[Original terminal input outcome is unknown; later input was not sent.]\r\n'); };
  const armInputTimeout = () => { clearTimeout(inputTimer); inputTimer = undefined; if (outputBlocked) return; inputTimer = setTimeout(() => { inputFailed(); detach(); }, inputTimeoutMs); inputTimer.unref?.(); };
  const armReplayTimeout = () => { clearTimeout(inputTimer); inputTimer = undefined; if (outputBlocked) return; inputTimer = setTimeout(() => { inputQueue.length = 0; inputBytes = 0; writeNotice('\r\n[Original terminal input was not sent; attachment or output replay was unavailable.]\r\n'); detach(); }, inputTimeoutMs); inputTimer.unref?.(); };
  const sendNextInput = () => {
    if (!outerAlive || terminalExited || controlUncertain || inputOverflow || inputPending || !inputQueue.length) return;
    if (outputBlocked) return;
    if (!attached || replayGapPending || nextOutput < replayEnd) { armReplayTimeout(); return; }
    if (!inputReceipts) { clearTimeout(inputTimer); inputTimer = undefined; while (inputQueue.length && outerAlive) { const item = inputQueue.shift(); inputBytes -= item.bytes; send({ op:'input', data:item.data }); } finishInput(); return; }
    const item = inputQueue.shift(); inputPending = { ...item, sequence: ++inputSequence, phase: 'accepted' };
    if (send({ op:'input', sequence:inputPending.sequence, data:item.data })) armInputTimeout(); else inputFailed();
  };
  const hangup = () => detach(), terminate = () => { cancelRequested = true; owner?.cancel(); };
  runtime.on('SIGHUP', hangup); runtime.on('SIGTERM', terminate);
  try {
    backendConnection = net.createConnection(liveness.socket); backendConnection.setEncoding('utf8');
    await new Promise((resolve, reject) => {
      let settled = false, bytes = ''; const timer = setTimeout(() => finish(Error('Original C/C++ backend did not acknowledge its connection.')), 30000); timer.unref();
      function finish(error) { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(); }
      backendConnection.once('connect', () => backendConnection.write(liveness.token + '\n'));
      backendConnection.on('data', value => { bytes += value; for (let at; (at = bytes.indexOf('\n')) >= 0;) { const line = bytes.slice(0, at); bytes = bytes.slice(at + 1); if (!settled && line === 'OK') finish(); else if (!settled || line !== '.') { backendConnection.destroy(); finish(Error('Original C/C++ backend connection was refused.')); return; } } if (bytes.length > 3) { backendConnection.destroy(); finish(Error('Original C/C++ backend connection was refused.')); } });
      backendConnection.setTimeout(8000, () => backendConnection.destroy());
      backendConnection.on('end', detach); backendConnection.on('error', error => finish(error)); backendConnection.on('close', () => { detach(); finish(Error('Original C/C++ backend connection closed.')); });
    });
    const initialSize=terminalResizeFrame(runtime.stdout);
    owner = createPtyOwner({ pty, command, args, cwd: runtime.cwd(), env: targetEnv, request, token, socket,
      cols: initialSize?.cols ?? 80, rows: initialSize?.rows ?? 24,
      onListening: () => journal.publishTerminal(request, { ipc, socketName, token }),
      onStarted: pid => journal.recordSupervisedTarget(request, pid),
      onInput: id => journal.terminalInputRecord(request, id, false),
      onInputObserved: id => journal.terminalInputRecord(request, id, true),
      onExit: value => { result = value; if (!journal.finish(request, value)) throw Error('Original C/C++ task completion could not be recorded.'); },
      onAcknowledge: () => {
        journal.assertTerminalInputSettled(request, true, token);
        const current = fs.lstatSync(leasePath);
        if (!current.isFile() || current.isSymbolicLink() || current.dev !== leaseStat.dev || current.ino !== leaseStat.ino || current.nlink !== 1) throw Error('Original C/C++ terminal lease changed.');
        // Do not publish completion until the original lease has retired.
        // If either operation fails, the original terminal record remains
        // visible and its owner reports an unknown retirement outcome.
        fs.unlinkSync(leasePath); fs.closeSync(lease); journal.terminalAcknowledged(request, token);
        setImmediate(() => { void owner.shutdown().then(() => {
          runtime.removeListener('SIGHUP', hangup); runtime.removeListener('SIGTERM', terminate);
          backendConnection?.end();
          if (onInput) runtime.stdin.removeListener('data', onInput); if (onResize) runtime.stdout.removeListener('resize', onResize);
          runtime.stdin.pause(); try { if (runtime.stdin.isTTY && runtime.stdin.isRaw) runtime.stdin.setRawMode(false); } catch {}
          if (result?.signal) { try { runtime.kill(runtime.pid, result.signal); } catch { runtime.exitCode = 1; } } else runtime.exitCode = Number.isInteger(result?.code) ? result.code : 1;
        }); });
      } });
    await owner.start();
    if (cancelRequested) owner.cancel();
    if (!outerAlive) return;
    bridge = net.createConnection(socket); bridge.setEncoding('utf8'); let pending = '';
    bridge.on('error', () => detach());
    bridge.on('end', detach); bridge.on('close', detach);
    bridge.on('connect', () => send({ op: 'attach', request, token, cursor: 0 }));
    function processFrames() {
      for (let at; outerAlive && !outputBlocked && (at = pending.indexOf('\n')) >= 0;) {
        if (Buffer.byteLength(pending.slice(0, at)) > 256 * 1024) { detach(); return; }
        let frame; try { frame = JSON.parse(pending.slice(0, at)); } catch { detach(); return; } pending = pending.slice(at + 1);
        if (!frame || typeof frame !== 'object' || Array.isArray(frame) || (frame.op === 'output' && (typeof frame.data !== 'string' || Buffer.from(frame.data, 'base64').toString('base64') !== frame.data))) { detach(); return; }
        if (frame.op === 'attached') {
          if (nextOutput !== undefined || !Number.isSafeInteger(frame.first) || !Number.isSafeInteger(frame.next) || frame.first < 0 || frame.next < frame.first) { detach(); return; }
          nextOutput = frame.first; replayEnd = frame.next; attached = true; inputReceipts = frame.inputReceipts === true; if (frame.first > 0) { outputGap = true; replayGapPending = true; } sendNextInput();
        }
        else if (nextOutput === undefined) { detach(); return; }
        else if (frame.op === 'output' && outerAlive) {
          const bytes = Buffer.from(frame.data, 'base64');
          if (replayGapPending || frame.offset !== nextOutput || !Number.isSafeInteger(nextOutput + bytes.length)) { detach(); return; }
          nextOutput += bytes.length;
          let writable; try { writable = runtime.stdout.write(bytes); } catch { detach(); return; }
          if (!writable) {
            outputBlocked = true; clearTimeout(inputTimer); inputTimer = undefined; bridge.pause();
            outputDrain = () => { outputDrain = undefined; if (!outerAlive) return; outputBlocked = false; processFrames(); if (outerAlive && !outputBlocked) { sendNextInput(); if (inputPending) armInputTimeout(); finishInput(); if (outerAlive) bridge.resume(); } };
            runtime.stdout.once('drain', outputDrain);
          } else sendNextInput();
        }
        else if (frame.op === 'gap' && outerAlive) { if (!replayGapPending || frame.droppedBytes !== nextOutput) { detach(); return; } replayGapPending = false; outputGap = true; writeNotice('\r\n[Earlier terminal output is unavailable. Original terminal will be retained for review.]\r\n'); sendNextInput(); }
        else if (frame.op === 'input-accepted' && inputPending?.phase === 'accepted' && frame.sequence === inputPending.sequence) { inputPending.phase = 'confirmation'; if (send({ op:'input-observed', sequence:frame.sequence })) armInputTimeout(); else inputFailed(); }
        else if (frame.op === 'input-confirmed' && inputPending?.phase === 'confirmation' && frame.sequence === inputPending.sequence) { clearTimeout(inputTimer); inputBytes -= inputPending.bytes; inputPending = undefined; sendNextInput(); maybeAcknowledge(); finishInput(); }
        else if (frame.op === 'input-rejected' && inputPending?.phase === 'accepted' && frame.sequence === inputPending.sequence && frame.reason === 'capacity') { clearTimeout(inputTimer); inputTimer = undefined; inputPending = undefined; inputQueue.length = 0; inputBytes = 0; inputOverflow = true; writeNotice('\r\n[Terminal input history is full; the rejected and queued input was not sent.]\r\n'); maybeAcknowledge(); finishInput(); }
        else if (frame.op === 'input-accepted' || frame.op === 'input-confirmed') { inputFailed(); detach(); return; }
        else if (frame.op === 'error' && outerAlive) { if(frame.controlUnknown===true)inputFailed();if(frame.retirementUnknown===true)retirementUncertain=true;writeNotice('\r\n[Original terminal recovery: ' + String(frame.message || 'unavailable') + ']\r\n'); }
        else if (frame.op === 'exit' && outerAlive && confirmedExit(frame)) {
          if (replayGapPending || nextOutput < replayEnd) { detach(); return; }
          terminalExited = true; if (inputQueue.length) { inputQueue.length = 0; inputBytes = inputPending?.bytes || 0; writeNotice('\r\n[The remaining terminal input was not sent.]\r\n'); }
          if (outerAlive) try { runtime.stdout.write('', error => { if (!error && outerAlive && !outputGap && !retirementUncertain) { outputFlushed = true; maybeAcknowledge(); } else detach(); }); } catch { detach(); }
        }
        else if (frame.op === 'exit' && outerAlive && !confirmedExit(frame)) {
          terminalExited = true; retirementUncertain = true;
          if (inputQueue.length) { inputQueue.length = 0; inputBytes = inputPending?.bytes || 0; writeNotice('\r\n[The remaining terminal input was not sent.]\r\n'); }
          writeNotice('\r\n[Original task recovery is unconfirmed: ' + (frame.recoveryError || 'completion unavailable') + ']\r\n');
        }
      }
      if (!outputBlocked && Buffer.byteLength(pending) > 256 * 1024 || outputBlocked && Buffer.byteLength(pending) > 1024 * 1024) detach();
    }
    bridge.on('data', chunk => { pending += chunk; processFrames(); });
    runtime.stdout.on('error', detach); runtime.stdin.on('error', detach); runtime.stdin.on('end', () => { inputEnded = true; finishInput(); });
    if (runtime.stdin.isTTY) runtime.stdin.setRawMode(true);
    const decoder = new StringDecoder('utf8');
    onInput = data => {
      if (!outerAlive || controlUncertain || inputOverflow || terminalExited) return;
      const text = decoder.write(Buffer.isBuffer(data) ? data : Buffer.from(data));
      const bytes = Buffer.byteLength(text); if (inputBytes + bytes > 1024 * 1024) {
        inputOverflow = true; inputQueue.length = 0; inputBytes = inputPending?.bytes || 0;
        if (!inputPending) { clearTimeout(inputTimer); inputTimer = undefined; }
        writeNotice('\r\n[The input queue is full. Queued and later terminal input was not sent; reconnect before entering more.]\r\n'); return;
      }
      for (let index = 0; index < text.length;) { let end = Math.min(index + 4096, text.length); if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--; const part = text.slice(index, end); inputQueue.push({data:part,bytes:Buffer.byteLength(part)}); index = end; }
      inputBytes += bytes; sendNextInput();
    }; runtime.stdin.on('data', onInput);
    onResize = () => { const frame=terminalResizeFrame(runtime.stdout);if (outerAlive && !terminalExited && !controlUncertain && frame) send(frame); }; runtime.stdout.on('resize', onResize);
  } catch (error) {
    // Once the child exists, a failed outer PTY must not strand the control
    // socket or tear down its witness. Its output remains recoverable.
    if (owner?.hasSpawned || owner?.pid) {
      try { journal.recordBackendFailure(request, error); } catch {}
      detach(); backendConnection?.destroy(); return;
    }
    try { fs.closeSync(lease); } catch {}
    backendConnection?.destroy();
    runtime.removeListener('SIGHUP', hangup); runtime.removeListener('SIGTERM', terminate);
    throw error;
  }
}

// This process, rather than the workbench backend, is the direct parent of the
// original command. Its inherited PTY is unchanged. It retains the task claim
// if it cannot prove that the exact child ended.
function supervise(argv, runtime = process, onClaim) {
  const [encodedBinding, request, nodeEnvironmentKey, ptyEntry, command, ...args] = argv;
  if (!encodedBinding || !request || !/^YNX_CPP_SUPERVISOR_[A-F0-9]{32}$/.test(nodeEnvironmentKey || '') || !command || command.includes('\0') || args.some(value => typeof value !== 'string' || value.includes('\0'))) throw Error('Invalid C/C++ supervised task.');
  const binding = JSON.parse(Buffer.from(encodedBinding, 'base64url').toString('utf8'));
  const transport = JSON.parse(runtime.env[nodeEnvironmentKey] || 'null'), nodeEnvironment = transport?.node;
  if (!nodeEnvironment || typeof nodeEnvironment !== 'object' || Array.isArray(nodeEnvironment) || Object.entries(nodeEnvironment).some(([key, value]) => !/^NODE_/.test(key) || typeof value !== 'string')) throw Error('Invalid C/C++ task environment.');
  const targetEnv = { ...runtime.env, ...nodeEnvironment }; delete targetEnv[nodeEnvironmentKey];
  const journal = createCppTaskIntent(binding); journal.claimSupervisor(request); onClaim?.();
  if (binding.YNX_WORKSPACE_MODE === 'local' && binding.TMPDIR && runtime.platform === 'darwin') return superviseReconnectable({ binding, request, command, args, targetEnv, journal, ptyEntry, liveness: transport.liveness, runtime });
  const child = spawn(command, args, { cwd: runtime.cwd(), env: targetEnv, stdio: 'inherit', shell: false });
  // A lost terminal must not kill the witness before it has observed the
  // child. The original child retains the OS's own SIGHUP behaviour.
  const hangup = () => {}, relay = signal => () => { if (child.exitCode === null && child.signalCode === null) child.kill(signal); };
  // A terminal-generated Ctrl-C/Ctrl-\\ is already delivered to the whole
  // foreground process group. Relaying it again duplicates the user's signal.
  const terminate = relay('SIGTERM'), interrupt = runtime.stdin?.isTTY ? () => {} : relay('SIGINT'), quit = runtime.stdin?.isTTY ? () => {} : relay('SIGQUIT');
  runtime.on('SIGHUP', hangup); runtime.on('SIGTERM', terminate); runtime.on('SIGINT', interrupt); runtime.on('SIGQUIT', quit);
  let startError, identityError;
  child.once('spawn', () => {
    try { journal.recordSupervisedTarget(request, child.pid); }
    catch (error) { identityError = error; try { journal.recordBackendFailure(request, error); } catch {} }
  });
  child.once('error', error => { startError = error; });
  child.once('close', (code, signal) => {
    try {
      if (identityError) throw identityError;
      if (startError) journal.recordBackendFailure(request, startError);
      if (!journal.finish(request, { code: Number.isInteger(code) && code >= 0 && code <= 255 ? code : null, signal: typeof signal === 'string' ? signal : null, ...(startError ? { startFailed: true } : {}) })) throw Error('Original C/C++ task completion could not be recorded.');
    } catch (error) {
      try { runtime.stderr.write('C/C++ task recovery record retained: ' + error.message + '\n'); } catch {}
      runtime.exitCode = 1; return;
    } finally { runtime.removeListener('SIGHUP', hangup); runtime.removeListener('SIGTERM', terminate); runtime.removeListener('SIGINT', interrupt); runtime.removeListener('SIGQUIT', quit); }
    if (startError) { runtime.exitCode = 1; return; }
    if (signal) {
      try { runtime.kill(runtime.pid, signal); } catch { runtime.exitCode = 1; }
    } else runtime.exitCode = Number.isInteger(code) ? code : 1;
  });
  return child;
}
if (require.main === module) {
  let ownsClaim = false;
  const fail = error => {
    if (ownsClaim) try { const binding = JSON.parse(Buffer.from(process.argv[2] || '', 'base64url').toString('utf8')); createCppTaskIntent(binding).recordBackendFailure(process.argv[3], error); } catch {}
    try { process.stderr.write('C/C++ task supervision unavailable: ' + error.message + '\n'); } catch {} process.exitCode = 1;
  };
  try { const result = supervise(process.argv.slice(2), process, () => { ownsClaim = true; }); if (result && typeof result.then === 'function') result.catch(fail); }
  catch (error) { fail(error); }
}
module.exports = { supervise, terminalResizeFrame };
