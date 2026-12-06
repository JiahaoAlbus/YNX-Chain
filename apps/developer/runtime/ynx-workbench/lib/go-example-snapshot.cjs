'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const MAX_FILES = 128, MAX_FILE = 256 * 1024, MAX_TOTAL = 3 * 1024 * 1024;
const unavailable = () => Error('The original Go example source snapshot is unavailable.');
const meta = stat => [stat.dev, stat.ino, stat.mode, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].map(String).join(':');
const inside = (root, file) => { const rel = path.relative(root, file); return rel === '' || rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); };
function current(check) { if (check() !== true) throw Error('The original Go test task changed.'); }

async function collect(root, directory, check) {
  current(check);
  if (!path.isAbsolute(root) || !path.isAbsolute(directory) || !inside(root, directory) || typeof constants.O_NOFOLLOW !== 'number') throw unavailable();
  const rootStat = await fs.lstat(root, { bigint: true }), dirStat = await fs.lstat(directory, { bigint: true });
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || !dirStat.isDirectory() || dirStat.isSymbolicLink() || await fs.realpath(root) !== root || await fs.realpath(directory) !== directory) throw unavailable();
  const names = (await fs.readdir(directory, { withFileTypes: true })).filter(item => item.name.endsWith('_test.go')).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (names.length > MAX_FILES || names.some(item => !item.isFile() || item.isSymbolicLink())) throw unavailable();
  const files = []; let total = 0;
  for (const item of names) {
    const file = path.join(directory, item.name), handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes, before;
    try {
      before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(MAX_FILE)) throw unavailable();
      const buffer = Buffer.alloc(MAX_FILE + 1); let offset = 0;
      while (offset < buffer.length) { const part = await handle.read(buffer, offset, buffer.length - offset, offset); if (!part.bytesRead) break; offset += part.bytesRead; }
      if (offset > MAX_FILE || meta(await handle.stat({ bigint: true })) !== meta(before)) throw unavailable();
      bytes = buffer.subarray(0, offset);
    } finally { await handle.close(); }
    total += bytes.length; if (total > MAX_TOTAL) throw unavailable();
    const after = await fs.lstat(file, { bigint: true });
    if (!after.isFile() || after.isSymbolicLink() || meta(after) !== meta(before) || await fs.realpath(file) !== file) throw unavailable();
    let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw unavailable(); }
    files.push({ path: file, text, identity: meta(before), hash: createHash('sha256').update(bytes).digest('hex') });
  }
  if (meta(await fs.lstat(root, { bigint: true })) !== meta(rootStat) || meta(await fs.lstat(directory, { bigint: true })) !== meta(dirStat) || await fs.realpath(root) !== root || await fs.realpath(directory) !== directory) throw unavailable();
  current(check); return { root: meta(rootStat), directory: meta(dirStat), files };
}

// This is an inferred-location aid, not an atomic filesystem lease. The caller
// must invoke a trusted parser on exactly request.files and preserve the same
// task guard through publication. Never use it to authorize execution or writes.
async function captureExampleSnapshot({ root, directory, name, sameTask }) {
  if (typeof root !== 'string' || typeof directory !== 'string' || typeof name !== 'string' || !/^Example[\p{L}\p{N}_]*$/u.test(name) || typeof sameTask !== 'function') throw unavailable();
  const initial = await collect(root, directory, sameTask);
  const request = { name, files: initial.files.map(file => ({ path: file.path, text: file.text })) };
  return {
    request,
    async verifyCandidate(result) {
      if (!result || result.status !== 'candidate' || typeof result.path !== 'string' || !Number.isSafeInteger(result.line) || result.line < 1) throw unavailable();
      const original = initial.files.find(file => file.path === result.path);
      if (!original || result.line > original.text.split('\n').length) throw unavailable();
      const next = await collect(root, directory, sameTask);
      if (next.root !== initial.root || next.directory !== initial.directory || next.files.length !== initial.files.length || next.files.some((file, index) => file.path !== initial.files[index].path || file.identity !== initial.files[index].identity || file.hash !== initial.files[index].hash)) throw Error('The original Go example source snapshot changed.');
      current(sameTask);
      return { file: result.path, line: result.line, inferred: true };
    }
  };
}
module.exports = { captureExampleSnapshot };
