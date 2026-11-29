'use strict';
const { randomUUID, createHash } = require('node:crypto');
const MAX_FRAME = 24 * 1024 * 1024;
const MAX_FILE = 16 * 1024 * 1024;
const BARRIERS = new Set(['save', 'save-identified', 'release-identified', 'restore', 'reconcile', 'ui-set', 'ui-flush', 'draft-commit', 'watch-start', 'watch-poll', 'watch-stop']);

// The native host supplies an already-authorized duplex stream for one bound
// project. This client never selects a path to an IPC endpoint or retries a
// request after its acknowledgement is lost.
function createProjectFileClient(stream) {
  let closed = false, fragments = [], bufferedBytes = 0, queuedBytes = 0, validating = 0; const pending = new Map(), queue = [];
  const fail = message => Object.assign(Error(message), { code: 'PROJECT_CHANNEL_UNAVAILABLE' });
  const leaseId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
  function decodeContent(value, message) {
    if (typeof value !== 'string' || value.length % 4 !== 0 || value.length > Math.ceil(MAX_FILE / 3) * 4) throw fail(message);
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length > MAX_FILE || bytes.toString('base64') !== value) throw fail(message);
    return bytes;
  }
  function close() {
    if (closed) return; closed = true; fragments = []; bufferedBytes = 0; stream.destroy();
    for (const row of pending.values()) { clearTimeout(row.timer); row.reject(Object.assign(fail('Project response was lost; inspect the original file and save record.'), { sent: row.sent })); }
    pending.clear();
    for (const row of queue.splice(0)) row.reject(Object.assign(fail('Project channel closed before this request was sent.'), { sent: false }));
    queuedBytes = 0;
  }
  function validateReceipt(validate) {
    try { return validate(); } catch (error) { close(); throw error; }
  }
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    if (closed) return;
    let start = 0, at;
    while ((at = chunk.indexOf('\n', start)) >= 0) {
      const part = chunk.slice(start, at); bufferedBytes += Buffer.byteLength(part);
      if (bufferedBytes > MAX_FRAME) return close();
      fragments.push(part); const line = fragments.join(''); fragments = []; bufferedBytes = 0; start = at + 1;
      let response; try { response = JSON.parse(line); } catch { return close(); }
      const row = pending.get(response?.id);
      if (!row || typeof response.ok !== 'boolean' || (response.ok ? Object.keys(response).sort().join() !== 'id,ok,result' : Object.keys(response).sort().join() !== 'code,id,ok' || typeof response.code !== 'string')) return close();
      pending.delete(response.id); clearTimeout(row.timer); validating++;
      if (response.ok) row.resolve(response.result);
      else {
        row.reject(Object.assign(Error('Project request did not complete; inspect the original save record.'), { code: response.code, sent: row.sent }));
        if (response.code === 'PROJECT_WRITE_UNKNOWN') { close(); return; }
      }
      // Let the request's receipt validation retire the channel before a
      // queued operation is admitted after an unresolved response.
      queueMicrotask(() => { validating--; drain(); });
    }
    const part = chunk.slice(start); bufferedBytes += Buffer.byteLength(part);
    if (bufferedBytes > MAX_FRAME) return close();
    if (part) fragments.push(part);
  });
  stream.on('error', close); stream.on('end', close); stream.on('close', close);
  function drain() {
    if (validating || [...pending.values()].some(row => row.barrier)) return;
    while (!closed && !validating && pending.size < 8 && queue.length) {
      if (queue[0].barrier && pending.size) return;
      const row = queue.shift(); queuedBytes -= row.size; pending.set(row.id, row);
      row.timer = setTimeout(close, 30000); row.timer.unref?.();
      try { row.sent = true; stream.write(row.frame); } catch { close(); }
      if (row.barrier) return;
    }
  }
  function request(op, fields = {}) {
    if (closed) return Promise.reject(Object.assign(fail('Project channel is unavailable.'), { sent: false }));
    const id = randomUUID(), frame = JSON.stringify({ id, op, ...fields }) + '\n';
    const size = Buffer.byteLength(frame);
    if (size > MAX_FRAME || queue.length >= 256 || queuedBytes + size > 32 * 1024 * 1024 || stream.writableLength > MAX_FRAME) return Promise.reject(Object.assign(fail('Project request exceeds its limit.'), { sent: false }));
    return new Promise((resolve, reject) => {
      queue.push({ id, frame, size, resolve, reject, sent: false, barrier: BARRIERS.has(op) }); queuedBytes += size; drain();
    });
  }
  return {
    async stat(path) { const row = await request('stat', { path }); return validateReceipt(() => checkedStat(row)); },
    async list(path) {
      const rows = await request('list', { path });
      return validateReceipt(() => {
        if (!Array.isArray(rows) || rows.length > 10000) throw fail('Invalid project directory response.');
        return rows.map(row => { if (!row || typeof row.Name !== 'string' || !row.Name || row.Name.includes('/') || row.Name.includes('\\')) throw fail('Invalid project directory entry.'); return { name: row.Name, stat: checkedStat(row.Stat) }; });
      });
    },
    async watchStart() {
      try { const row = await request('watch-start'); if (!row || Object.keys(row).join() !== 'watching' || row.watching !== true) throw fail('Original project monitor did not start.'); }
      catch (error) { if (error?.sent !== false && error?.code !== 'PROJECT_REQUEST_FAILED') close(); throw error; }
    },
    async watchPoll() {
      try {
        const row = await request('watch-poll');
        if (!row || Object.keys(row).sort().join() !== 'changes,overflow' || typeof row.overflow !== 'boolean' || !Array.isArray(row.changes) || row.changes.length > 2048 || row.overflow && row.changes.length) throw fail('Invalid original project monitor response.');
        for (const change of row.changes) if (!change || Object.keys(change).sort().join() !== 'path,type' || typeof change.path !== 'string' || !change.path || change.path.length > 32760 || change.path.includes('\\') || change.path.split('/').some(part => !part || part === '.' || part === '..') || ![0, 1, 2].includes(change.type)) throw fail('Invalid original project change.');
        return row;
      } catch (error) { if (error?.sent !== false && error?.code !== 'PROJECT_REQUEST_FAILED') close(); throw error; }
    },
    async watchStop() {
      try { const row = await request('watch-stop'); if (!row || Object.keys(row).join() !== 'stopped' || row.stopped !== true) throw fail('Original project monitor did not stop.'); }
      catch (error) { if (error?.sent !== false) close(); throw error; }
    },
    async read(path) {
      const value = await request('read', { path });
      try {
        if (!value || Object.keys(value).sort().join() !== 'content,sha256' || !/^[a-f0-9]{64}$/.test(value.sha256 || '')) throw fail('Invalid project read response.');
        const content = decodeContent(value.content, 'Invalid project read response.');
        if (createHash('sha256').update(content).digest('hex') !== value.sha256) throw fail('Original project read digest does not match its content.');
        return { content, sha256: value.sha256 };
      } catch (error) { close(); throw error; }
    },
    async readIdentified(path) {
      const row = await request('read-identified', { path });
      return validateReceipt(() => {
        if (!row || Object.keys(row).sort().join() !== 'content,lease,sha256' || !leaseId(row.lease) || !/^[a-f0-9]{64}$/.test(row.sha256 || '')) throw fail('Invalid original file identity receipt.');
        const content = decodeContent(row.content, 'Invalid original file identity receipt.');
        if (createHash('sha256').update(content).digest('hex') !== row.sha256) throw fail('Original identified file digest does not match.');
        return { content, sha256: row.sha256, lease: row.lease };
      });
    },
    async saveIdentified(path, expected, lease, content) {
      if (!Buffer.isBuffer(content) || content.length > MAX_FILE || !/^[a-f0-9]{64}$/.test(expected || '') || !leaseId(lease)) throw fail('Invalid identified project save.');
      const digest = createHash('sha256').update(content).digest('hex');
      try {
        const row = await request('save-identified', { path, expected, lease, content: content.toString('base64') });
        if (!row || Object.keys(row).sort().join() !== 'lease,sha256' || !leaseId(row.lease) || row.lease === lease || row.sha256 !== digest) throw fail('Original identified save is unresolved.');
        return row;
      } catch (error) { if (error?.sent !== false && !['PROJECT_CONFLICT', 'PROJECT_NO_PERMISSIONS'].includes(error?.code)) close(); throw error; }
    },
    async releaseIdentified(lease) {
      if (!leaseId(lease)) throw fail('Invalid original file identity.');
      try { const row = await request('release-identified', { lease }); if (!row || Object.keys(row).join() !== 'released' || row.released !== true) throw fail('Original file identity release is unresolved.'); }
      catch (error) { if (error?.sent !== false) close(); throw error; }
    },
    async save(path, expected, content) {
      if (!Buffer.isBuffer(content) || content.length > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(expected || '')) throw fail('Invalid project save.');
      const digest = createHash('sha256').update(content).digest('hex');
      try {
        const row = await request('save', { path, expected, content: content.toString('base64') });
        if (!row || Object.keys(row).join() !== 'sha256' || row.sha256 !== digest) throw fail('Original project save is unresolved.');
        return row;
      } catch (error) { if (error?.sent !== false) close(); throw error; }
    },
    async pending() {
      const rows = await request('pending');
      return validateReceipt(() => {
        const ids = new Set(), digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
        if (!Array.isArray(rows) || rows.length > 10000) throw fail('Invalid original save recovery inventory.');
        for (const row of rows) {
          if (!row || Object.keys(row).sort().join() !== 'CurrentSha256,Id,OriginalSha256,Path,ReplacementSha256,State' ||
              typeof row.Id !== 'string' || !/^[a-f0-9]{32}$/.test(row.Id) || ids.has(row.Id) ||
              typeof row.Path !== 'string' || !row.Path || row.Path.length > 32760 || row.Path.includes('\\') || row.Path.split('/').some(part => !part || part === '.' || part === '..') ||
              !digest(row.OriginalSha256) || !digest(row.ReplacementSha256)) throw fail('Invalid original save recovery record.');
          ids.add(row.Id);
          const expected = row.CurrentSha256 === null && ['missing', 'unavailable'].includes(row.State) ? row.State : !digest(row.CurrentSha256) ? null :
            row.CurrentSha256 === row.OriginalSha256 ? 'original' : row.CurrentSha256 === row.ReplacementSha256 ? 'replacement' : 'unknown';
          if (!expected || row.State !== expected) throw fail('Invalid original save recovery state.');
        }
        return rows;
      });
    },
    async saveBackup(record, expected) {
      if (!/^[a-f0-9]{32}$/.test(record || '') || !/^[a-f0-9]{64}$/.test(expected || '')) throw fail('Invalid original save backup request.');
      const row = await request('save-backup', { record });
      return validateReceipt(() => {
        if (!row || Object.keys(row).sort().join() !== 'content,sha256' || row.sha256 !== expected) throw fail('Original save backup identity changed.');
        const content = decodeContent(row.content, 'Invalid original save backup.');
        if (createHash('sha256').update(content).digest('hex') !== expected) throw fail('Original save backup digest does not match.');
        return content;
      });
    },
    async reconcile(record, expected) {
      try { const row = await request('reconcile', { record, expected }); if (!row || Object.keys(row).join() !== 'reconciled' || row.reconciled !== true) throw fail('Original reconciliation is unresolved.'); return row; }
      catch (error) { if (error?.sent !== false) close(); throw error; }
    },
    async restore(record, expected) {
      try { const row = await request('restore', { record, expected }); if (typeof row !== 'string' || !/^[a-f0-9]{64}$/.test(row)) throw fail('Original restore is unresolved.'); return row; }
      catch (error) { if (error?.sent !== false) close(); throw error; }
    },
    async uiGet(key) {
      const row = await request('ui-get', { key });
      return validateReceipt(() => {
        if (!row || typeof row.Found !== 'boolean' || !Object.hasOwn(row, 'Value')) throw fail('Invalid original UI response.');
        return row.Found ? { found: true, value: row.Value } : { found: false };
      });
    },
    async uiSet(key, value, remove) {
      try { const row = await request('ui-set', { key, value, remove }); if (!row || Object.keys(row).join() !== 'saved' || row.saved !== true) throw fail('Original UI save is unresolved.'); }
      catch (error) { if (error?.sent !== false) close(); throw error; }
    },
    async uiFlush() {
      const row = await request('ui-flush');
      validateReceipt(() => { if (!row || row.flushed !== true) throw fail('Original UI flush is unresolved.'); });
    },
    async draftList() {
      const row = await request('draft-list');
      return validateReceipt(() => {
        if (!row || Object.keys(row).join() !== 'names' || !Array.isArray(row.names) || row.names.length > 1024 || new Set(row.names).size !== row.names.length ||
            row.names.some(name => typeof name !== 'string' || !(name === 'a.json' || name === 'b.json' || /^\.pending-[a-f0-9-]+$/.test(name)))) throw fail('Invalid original draft inventory.');
        return row.names;
      });
    },
    async draftManifest() {
      const row = await request('draft-manifest');
      return validateReceipt(() => {
        if (!row || Object.keys(row).join() !== 'records' || !Array.isArray(row.records) || row.records.length > 10) throw fail('Invalid original draft manifest.');
        const names = new Set();
        for (const record of row.records) {
          if (!record || Object.keys(record).sort().join() !== 'name,sha256' || typeof record.name !== 'string' || !(record.name === 'a.json' || record.name === 'b.json' || /^\.pending-[a-f0-9-]+$/.test(record.name)) || record.name.length > 255 || names.has(record.name) || !/^[a-f0-9]{64}$/.test(record.sha256 || '')) throw fail('Invalid original draft manifest.');
          names.add(record.name);
        }
        return row.records;
      });
    },
    async draftRead(name) {
      const row = await request('draft-read', { name });
      return validateReceipt(() => {
        if (!row || Object.keys(row).join() !== 'content') throw fail('Invalid original draft record.');
        return decodeContent(row.content, 'Invalid original draft record.');
      });
    },
    async draftCheck(uri, target) { const row = await request('draft-check', { uri, target }); validateReceipt(() => { if (!row || Object.keys(row).join() !== 'valid' || row.valid !== true) throw fail('Original draft location is unavailable.'); }); },
    async draftBaseline(uri, text) {
      const row = await request('draft-baseline', { uri, text });
      return validateReceipt(() => {
        if (!row || Object.keys(row).sort().join() !== 'exists,hash' || typeof row.exists !== 'boolean' || !(row.hash === null || row.exists && /^[a-f0-9]{64}$/.test(row.hash || ''))) throw fail('Invalid original draft baseline.'); return row;
      });
    },
    async draftCommit(target, record, content, expected) {
      if (!Buffer.isBuffer(content) || content.length > 16 * 1024 * 1024 || !Array.isArray(expected)) throw fail('Invalid original draft write.');
      try { const row = await request('draft-commit', { target, record, content: content.toString('base64'), expected }); if (!row || Object.keys(row).sort().join() !== 'generation,saved,sha256' || row.saved !== true || !Number.isSafeInteger(row.generation) || row.sha256 !== createHash('sha256').update(content).digest('hex')) throw fail('Original draft write is unresolved.'); return row; }
      catch (error) { if (error?.sent !== false) close(); throw error; }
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
