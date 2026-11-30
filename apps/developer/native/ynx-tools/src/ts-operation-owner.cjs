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
  const child = spawn(process.execPath, [path.join(__dirname, 'ts-compile.cjs'), intent.workspace, intent.source, intent.output, String(intent.outputDevice), String(intent.outputInode), String(intent.sourceDevice), String(intent.sourceInode), ...(version ? [version.size, version.mtimeNs, version.ctimeNs] : [])], {
    cwd: intent.workspace, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const [input, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    let blocked = false, omitted = false, closed = false;
    output.on('error', () => { closed = true; });
    output.on('drain', () => {
      if (closed) return;
      blocked = false; omitted = false;
    });
    input.on('error', () => log.fail());
    input.on('data', chunk => {
      log.write(chunk);
      if (closed || output.destroyed) return;
      if (blocked) {
        if (!omitted) {
          omitted = true;
          output.write('\n[Live compiler output omitted while the client was not reading; inspect the original task log if available.]\n');
        }
        return;
      }
      blocked = !output.write(chunk);
    });
  }
  return new Promise((resolve, reject) => {
    let spawnError;
    child.once('error', error => { spawnError = error; });
    child.once('close', async (code, signal) => {
      let logReceipt = { status: 'unavailable' }; try { logReceipt = await log.finish(); } catch {}
      if (spawnError) { reject(spawnError); return; }
      try { journal.recordObservedExit(request, capability, code, signal, logReceipt); resolve({ code, signal }); }
      catch (error) { reject(error); }
    });
  });
}
if (require.main === module) main(process.argv[2]).then(result => { process.exitCode = result.code ?? 1; }, error => { console.error(error.message); process.exitCode = 1; });
module.exports = { main };
