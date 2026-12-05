'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const { createTsOperationJournal } = require('./ts-operation-journal.cjs');
const { createOwnedCompilerLog } = require('./ts-operation-log.cjs');

// The supervisor owns the actual compiler child. A missing supervisor or
// spawn error leaves UNKNOWN; only that child's close event can record exit.
async function main(request, env = process.env) {
  // Install this before the durable claim is visible: once claimed, a lost
  // parent must not interrupt the owner before it starts the original child.
  process.on('SIGHUP', () => {});
  const journal = createTsOperationJournal(env), { capability, intent } = journal.claim(request);
  const log = createOwnedCompilerLog(intent, env);
  const version = intent.sourceVersion;
  const child = spawn(process.execPath, [path.join(__dirname, 'ts-compile.cjs'), intent.workspace, intent.source, intent.output, String(intent.outputDevice), String(intent.outputInode), String(intent.sourceDevice), String(intent.sourceInode), ...(version ? [version.size, version.mtimeNs, version.ctimeNs] : []), ...(intent.projectInputs === undefined ? [] : [intent.projectInputs])], {
    cwd: intent.workspace, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stalledOutputs = new Set(); let liveOutputOmitted = false;
  for (const [input, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    let blocked = false, omitted = false, closed = false;
    output.on('error', () => { closed = true; stalledOutputs.delete(output); });
    output.on('drain', () => {
      if (closed) return;
      blocked = false; omitted = false; stalledOutputs.delete(output);
    });
    input.on('error', () => log.fail());
    input.on('data', chunk => {
      log.write(chunk);
      if (closed || output.destroyed) return;
      if (blocked) {
        liveOutputOmitted = true;
        if (!omitted) {
          omitted = true;
          output.write('\n[Live compiler output omitted while the client was not reading; inspect the original task log if available.]\n');
        }
        return;
      }
      blocked = !output.write(chunk);
      if (blocked) stalledOutputs.add(output);
    });
  }
  return new Promise((resolve, reject) => {
    let spawnError;
    const fail = error => {
      if (stalledOutputs.size === 0) { reject(error); return; }
      const failure = Error(error?.message || 'Original TypeScript task failed.', { cause: error });
      failure.stalledClient = true;
      reject(failure);
    };
    child.once('error', error => { spawnError = error; });
    child.once('close', async (code, signal) => {
      let logReceipt = { status: 'unavailable' }; try { logReceipt = await log.finish(); } catch {}
      if (spawnError) { fail(spawnError); return; }
      try {
        journal.recordObservedExit(request, capability, code, signal, logReceipt, liveOutputOmitted || stalledOutputs.size > 0);
        // A client that remains connected without reading must not retain the
        // completed supervisor. The verified log and exit record are durable.
        resolve({ code, signal, stalledClient: stalledOutputs.size > 0 });
      }
      catch (error) { fail(error); }
    });
  });
}
if (require.main === module) main(process.argv[2]).then(result => {
  const exitCode = result.code ?? 1;
  // The original compiler has exited and its durable receipt is already
  // synced. Do not wait forever for an unresponsive client's pipe to flush.
  if (result.stalledClient) process.exit(exitCode);
  process.exitCode = exitCode;
}, error => {
  if (error.stalledClient) {
    // Give an available error stream time to report the actual failure while
    // bounding shutdown when that stream is also blocked or disconnected.
    const timer = setTimeout(() => process.exit(1), 250);
    try { process.stderr.write(`${error.message}\n`, () => { clearTimeout(timer); process.exit(1); }); } catch { clearTimeout(timer); process.exit(1); }
    return;
  }
  console.error(error.message); process.exitCode = 1;
});
module.exports = { main };
