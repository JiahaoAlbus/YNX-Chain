'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');

const LIMIT = 8 * 1024 * 1024;
function openOriginalOutput(intent, env) {
  if (process.platform !== 'darwin' || !path.isAbsolute(env.THEIA_APP_PROJECT_PATH || '') || !path.isAbsolute(intent?.output || '')) throw Error('Original TypeScript log is unavailable.');
  const fd = fs.openSync(intent.output, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isDirectory() || stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o777n) !== 0o700n || stat.dev !== BigInt(intent.outputDevice) || stat.ino !== BigInt(intent.outputInode)) throw Error('Original TypeScript output changed.');
    return fd;
  } catch (error) { fs.closeSync(fd); throw error; }
}
function helperPath(env) { return path.join(env.THEIA_APP_PROJECT_PATH, 'lib/backend/ynx-process-tree'); }
function createOwnedCompilerLog(intent, env = process.env) {
  let fd, writer;
  try {
    fd = openOriginalOutput(intent, env);
    writer = spawn(helperPath(env), ['--ts-log-write-fd'], { detached: true, stdio: ['pipe', 'ignore', 'ignore', fd] });
  } catch {
    if (fd !== undefined) fs.closeSync(fd);
    return { write() {}, fail() {}, async finish() { return { status: 'unavailable' }; } };
  }
  fs.closeSync(fd);
  let failed = false, finished = false, truncated = false, written = 0, closing; const digest = createHash('sha256');
  const settled = new Promise(resolve => {
    writer.once('error', () => { failed = true; resolve(false); });
    writer.once('close', (code, signal) => resolve(!failed && code === 0 && signal === null));
  });
  writer.stdin.on('error', () => { failed = true; });
  return {
    fail() { failed = true; },
    write(chunk) {
      if (finished || failed || !writer.stdin.writable) { failed = true; return; }
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), remaining = LIMIT - written;
      if (bytes.length > remaining) truncated = true;
      if (remaining > 0) {
        const part = bytes.subarray(0, remaining); written += part.length; digest.update(part);
        try { writer.stdin.write(part); } catch { failed = true; }
      }
    },
    finish() {
      if (closing) return closing;
      finished = true;
      try { writer.stdin.end(); } catch { failed = true; }
      closing = (async () => {
        let timer;
        try {
          const confirmed = await Promise.race([settled, new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })]);
          if (!confirmed || failed) { writer.stdin.destroy(); writer.unref(); return { status: 'unavailable' }; }
          return { status: truncated ? 'truncated' : 'complete', bytes: written, sha256: digest.digest('hex') };
        } finally { clearTimeout(timer); }
      })();
      return closing;
    },
  };
}
async function readOriginalCompilerLog(intent, env = process.env, receipt) {
  if (!receipt || !['complete', 'truncated'].includes(receipt.status) || !Number.isSafeInteger(receipt.bytes) || receipt.bytes < 0 || receipt.bytes > LIMIT || !/^[a-f0-9]{64}$/.test(receipt.sha256 || '') || receipt.status === 'truncated' && receipt.bytes !== LIMIT) return { status: 'unavailable' };
  let fd, reader;
  try {
    fd = openOriginalOutput(intent, env);
    reader = spawn(helperPath(env), ['--ts-log-read-fd'], { stdio: ['ignore', 'pipe', 'ignore', fd] });
  } catch {
    if (fd !== undefined) fs.closeSync(fd);
    return { status: 'unavailable' };
  }
  fs.closeSync(fd);
  return new Promise(resolve => {
    let settled = false, size = 0; const chunks = [];
    const finish = result => { if (settled) return; settled = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => { try { reader.kill('SIGTERM'); } catch {} finish({ status: 'unavailable' }); }, 5000);
    reader.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > LIMIT) { try { reader.kill('SIGTERM'); } catch {} finish({ status: 'unavailable' }); return; }
      chunks.push(chunk);
    });
    reader.stdout.on('error', () => { try { reader.kill('SIGTERM'); } catch {} finish({ status: 'unavailable' }); });
    reader.once('error', () => finish({ status: 'unavailable' }));
    reader.once('close', (code, signal) => {
      const bytes = Buffer.concat(chunks);
      finish(code === 0 && signal === null && bytes.length === receipt.bytes && createHash('sha256').update(bytes).digest('hex') === receipt.sha256 ? { status: 'available', text: bytes.toString('utf8') } : { status: 'unavailable' });
    });
  });
}
module.exports = { createOwnedCompilerLog, readOriginalCompilerLog, openOriginalOutput, LIMIT };
