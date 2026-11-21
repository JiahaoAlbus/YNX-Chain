'use strict';
const { randomUUID } = require('node:crypto');
const MAX_FRAME = 24 * 1024 * 1024;

// The native host supplies an already-authorized duplex stream for one bound
// project. This client never selects a path to an IPC endpoint or retries a
// request after its acknowledgement is lost.
function createProjectFileClient(stream) {
  let closed = false, buffer = ''; const pending = new Map();
  const fail = message => Object.assign(Error(message), { code: 'PROJECT_CHANNEL_UNAVAILABLE' });
  function close() {
    if (closed) return; closed = true; stream.destroy();
    for (const row of pending.values()) { clearTimeout(row.timer); row.reject(Object.assign(fail('Project response was lost; inspect the original file and save record.'), { sent: row.sent })); }
    pending.clear();
  }
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    if (closed) return; buffer += chunk;
    if (Buffer.byteLength(buffer) > MAX_FRAME) return close();
    for (let at; (at = buffer.indexOf('\n')) >= 0;) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      let response; try { response = JSON.parse(line); } catch { return close(); }
      const row = pending.get(response?.id);
      if (!row || typeof response.ok !== 'boolean' || (response.ok ? Object.keys(response).sort().join() !== 'id,ok,result' : Object.keys(response).sort().join() !== 'code,id,ok' || typeof response.code !== 'string')) return close();
      pending.delete(response.id); clearTimeout(row.timer);
      if (response.ok) row.resolve(response.result);
      else row.reject(Object.assign(Error('Project request did not complete; inspect the original save record.'), { code: response.code, sent: row.sent }));
    }
  });
  stream.on('error', close); stream.on('end', close); stream.on('close', close);
  function request(op, fields = {}) {
    if (closed || pending.size >= 8) return Promise.reject(fail('Project channel is unavailable.'));
    const id = randomUUID(), frame = JSON.stringify({ id, op, ...fields }) + '\n';
    if (Buffer.byteLength(frame) > MAX_FRAME || stream.writableLength > MAX_FRAME) return Promise.reject(fail('Project request exceeds its limit.'));
    return new Promise((resolve, reject) => {
      const row = { resolve, reject, sent: false, timer: setTimeout(close, 30000) }; row.timer.unref?.(); pending.set(id, row);
      try { row.sent = true; stream.write(frame); } catch { close(); }
    });
  }
  return {
    async stat(path) { return checkedStat(await request('stat', { path })); },
    async list(path) {
      const rows = await request('list', { path });
      if (!Array.isArray(rows) || rows.length > 10000) throw fail('Invalid project directory response.');
      return rows.map(row => { if (!row || typeof row.Name !== 'string' || !row.Name || row.Name.includes('/') || row.Name.includes('\\')) throw fail('Invalid project directory entry.'); return { name: row.Name, stat: checkedStat(row.Stat) }; });
    },
    async read(path) {
      const value = await request('read', { path });
      if (!value || typeof value.content !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256 || '') || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.content)) throw fail('Invalid project read response.');
      return { content: Buffer.from(value.content, 'base64'), sha256: value.sha256 };
    },
    save(path, expected, content) { if (!Buffer.isBuffer(content) || content.length > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(expected || '')) return Promise.reject(fail('Invalid project save.')); return request('save', { path, expected, content: content.toString('base64') }); },
    pending() { return request('pending'); },
    reconcile(record, expected) { return request('reconcile', { record, expected }); },
    restore(record, expected) { return request('restore', { record, expected }); },
    async uiGet(key) {
      const row = await request('ui-get', { key });
      if (!row || typeof row.Found !== 'boolean' || !Object.hasOwn(row, 'Value')) throw fail('Invalid original UI response.');
      return row.Found ? { found: true, value: row.Value } : { found: false };
    },
    async uiSet(key, value, remove) {
      const row = await request('ui-set', { key, value, remove });
      if (!row || row.saved !== true) throw fail('Original UI save is unresolved.');
    },
    async uiFlush() {
      const row = await request('ui-flush');
      if (!row || row.flushed !== true) throw fail('Original UI flush is unresolved.');
    },
    close,
  };
}
function checkedStat(value) {
  if (!value || typeof value.Directory !== 'boolean' || !Number.isSafeInteger(value.Size) || value.Size < 0 || !Number.isSafeInteger(value.Ctime) || !Number.isSafeInteger(value.Mtime)) throw Error('Invalid project metadata.');
  return { directory: value.Directory, size: value.Size, ctime: value.Ctime, mtime: value.Mtime };
}
function inheritedProjectFileClient(env = process.env) {
  if (env.YNX_WINDOWS_PROJECT_PIPE !== '9') throw Error('The original project file channel is unavailable.');
  const stat = require('node:fs').fstatSync(9);
  if (!stat.isSocket() && !stat.isFIFO()) throw Error('The original project file channel is unavailable.');
  return createProjectFileClient(new (require('node:net').Socket)({ fd: 9, readable: true, writable: true }));
}
module.exports = { createProjectFileClient, inheritedProjectFileClient };
