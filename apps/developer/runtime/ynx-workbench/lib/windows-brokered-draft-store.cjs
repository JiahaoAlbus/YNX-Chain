'use strict';
const { createHash, randomUUID } = require('node:crypto');
const { DraftRecoveryStore, MAX_DRAFT, MAX_ARCHIVE, MAX_ENTRIES } = require('./draft-store');
const hash = value => createHash('sha256').update(value).digest('hex');
const fault = (code, message) => Object.assign(Error(message), { code });

// Preserve the original a/b JSON format and pending-record semantics. The
// trusted host owns paths, ACLs, link checks, and atomic replacement; the
// AppContainer only receives the selected project's inherited broker channel.
class WindowsBrokeredDraftStore extends DraftRecoveryStore {
  constructor(channel, env = process.env) {
    super({ workspace: env.YNX_LOCAL_WORKSPACE, profile: env.YNX_LOCAL_PROFILE, localProjectId: env.YNX_LOCAL_PROJECT_ID });
    this.channel = channel; this.env = env; this.requests = Promise.resolve(); this.queued = 0;
  }
  // The native broker compares the observed snapshot set while committing.
  supportsAtomicRelocation() { return true; }
  call(operation) {
    if (this.queued >= 256) return Promise.reject(fault('RECOVERY_LIMIT', 'Too many draft requests are pending.'));
    this.queued++;
    const result = this.requests.then(operation).finally(() => this.queued--);
    this.requests = result.catch(() => {}); return result;
  }
  async scope() {
    const { workspace, profile, localProjectId } = this.inputs;
    if (this.env.YNX_WORKSPACE_MODE !== 'local' || typeof workspace !== 'string' || typeof profile !== 'string' || workspace === profile || this.env.THEIA_CONFIG_DIR !== profile ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(localProjectId || '')) throw fault('RECOVERY_UNBOUND', 'Local project binding is unavailable.');
    return { workspace, profile, workspaceHash: hash(workspace) };
  }
  async path(uri, checkTarget = false) {
    await this.scope();
    if (typeof uri !== 'string' || uri.length > 8192 || typeof checkTarget !== 'boolean') throw fault('RECOVERY_SCOPE', 'Invalid draft location.');
    await this.call(() => this.channel.draftCheck(uri, checkTarget));
  }
  async getBaseline(uri, loadedText) {
    if (typeof loadedText !== 'string' || Buffer.byteLength(loadedText) > MAX_DRAFT) throw fault('RECOVERY_LIMIT', 'This file exceeds the automatic draft backup limit.');
    await this.scope(); return this.call(() => this.channel.draftBaseline(uri, loadedText));
  }
  async load() {
    const scope = await this.scope(), names = await this.call(() => this.channel.draftList()), valid = [], damaged = [], expected = [];
    const pending = names.filter(name => /^\.pending-[a-f0-9-]+$/.test(name));
    if (pending.length > 8) throw fault('RECOVERY_DAMAGED', 'Interrupted draft backups were kept for review.');
    for (const name of ['a.json', 'b.json', ...pending]) {
      if (!names.includes(name)) continue;
      // A failed broker read is not evidence that this snapshot is damaged.
      // In particular, showing an older snapshot would hide a newer draft.
      const bytes = await this.call(() => this.channel.draftRead(name));
      try {
        expected.push({ name, sha256: hash(bytes) });
        if (bytes.length > MAX_ARCHIVE) throw Error('Oversized archive');
        const envelope = JSON.parse(bytes.toString('utf8')), data = envelope.data;
        if (!data || data.schema !== 1 || data.workspaceHash !== scope.workspaceHash || !Number.isSafeInteger(data.generation) || data.generation < 1 ||
            !Array.isArray(data.entries) || data.entries.length > MAX_ENTRIES || envelope.sha256 !== hash(JSON.stringify(data))) throw Error('Invalid archive');
        const identities = new Set();
        for (const entry of data.entries) { await this.validate(entry); if (identities.has(entry.uri)) throw Error('Duplicate draft'); identities.add(entry.uri); }
        valid.push(data);
      } catch (error) {
        if (typeof error?.code === 'string' && error.code.startsWith('PROJECT_')) throw error;
        damaged.push(name);
      }
    }
    // A different workbench can commit between inventory and individual reads.
    // Do not present a partial observation as the newest recoverable draft.
    const currentNames = await this.call(() => this.channel.draftList());
    if (JSON.stringify([...names].sort()) !== JSON.stringify([...currentNames].sort())) throw fault('RECOVERY_CHANGED', 'Draft backups changed while opening. Try recovery again.');
    for (const row of expected) {
      const current = await this.call(() => this.channel.draftRead(row.name));
      if (hash(current) !== row.sha256) throw fault('RECOVERY_CHANGED', 'Draft backups changed while opening. Try recovery again.');
    }
    valid.sort((a, b) => b.generation - a.generation);
    if (valid.some((entry, index) => index > 0 && entry.generation === valid[index - 1].generation && JSON.stringify(entry) !== JSON.stringify(valid[index - 1]))) damaged.push('conflicting-snapshots');
    if (!valid.length && damaged.length) throw fault('RECOVERY_DAMAGED', 'Draft backups need review. Existing backups have been kept.');
    return { generation: valid[0]?.generation || 0, entries: valid[0]?.entries || [], damaged: [...new Set([...damaged, ...pending])], expected };
  }
  async persist(entries, state) {
    if (state.damaged.length) throw fault('RECOVERY_DAMAGED', 'Damaged backups were kept. Save changes manually before closing.');
    const scope = await this.scope(), generation = state.generation + 1;
    const data = { schema: 1, workspaceHash: scope.workspaceHash, generation, entries };
    const serialized = JSON.stringify({ data, sha256: hash(JSON.stringify(data)) });
    if (Buffer.byteLength(serialized) > MAX_ARCHIVE || entries.length > MAX_ENTRIES) throw fault('RECOVERY_LIMIT', 'Automatic draft backup is full. Save changes before closing.');
    const receipt = await this.call(() => this.channel.draftCommit(generation % 2 ? 'a.json' : 'b.json', randomUUID(), Buffer.from(serialized), state.expected));
    if (receipt.generation !== generation || receipt.sha256 !== hash(serialized)) { this.channel.close(); throw fault('RECOVERY_UNKNOWN', 'Original draft acknowledgement did not match the saved snapshot.'); }
    return { status: 'saved', generation };
  }
}
module.exports = { WindowsBrokeredDraftStore };
