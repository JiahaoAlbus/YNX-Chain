const { readProjectContext } = require('./bounded-project-context');
function decodeRecoveryText(bytes) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw Error('This backup is not a supported text file.');
  return { text, encoding };
}

// Recovery inventory is read-only. A missing target or matching bytes are not
// proof that an interrupted save may be replayed or its backup retired.
class WindowsSaveRecovery {
  constructor(context, service, messages, quickPick, drafts, classify = {}) { Object.assign(this, { context, service, messages, quickPick, drafts, classify }); this.binding = undefined; this.projectId = undefined; this.stopped = false; this.copyAttempts = new Set(); }
  matches(context, workspace, projectId) {
    return !this.stopped && this.binding === workspace && this.projectId === projectId && context?.mode === 'local' && context.platform === 'win32' && context.workspace === workspace && context.projectId === projectId;
  }
  registerCommands(commands) {
    commands.registerCommand({ id: 'ynx.windows.reviewInterruptedSaves', label: 'Review Interrupted Project Saves' }, {
      isEnabled: () => !!this.binding && !this.stopped,
      execute: () => this.review(),
    });
    commands.registerCommand({ id: 'ynx.windows.openInterruptedSaveCopy', label: 'Open Interrupted Save Backup as Recovery Copy' }, {
      isEnabled: () => !!this.binding && !this.stopped,
      execute: () => this.openCopy(),
    });
  }
  onStart() { void this.initialize(); }
  async initialize() {
    try {
      const binding = await readProjectContext(this.context, 1000);
      if (this.stopped || binding?.mode !== 'local' || binding.platform !== 'win32' || !binding.workspace) return;
      this.binding = binding.workspace;
      this.projectId = binding.projectId;
      const records = await this.records();
      if (!this.stopped && records.length) void Promise.resolve(this.messages.warn(`${records.length} interrupted project save(s) need review. Original backups are retained. Run “Review Interrupted Project Saves” for details.`)).catch(() => {});
    } catch { if (!this.stopped && this.binding) try { void Promise.resolve(this.messages.warn('Interrupted project saves could not be checked. Original backups are retained.')).catch(() => {}); } catch {} }
  }
  async records() {
    const workspace = this.binding;
    const projectId = this.projectId;
    if (!workspace || this.stopped) throw Error('The original local project is unavailable.');
    const before = await readProjectContext(this.context, 1000);
    if (!this.matches(before, workspace, projectId)) throw Error('The original local project changed.');
    const records = await this.service.list();
    const after = await readProjectContext(this.context, 1000);
    if (!this.matches(after, workspace, projectId) || !Array.isArray(records)) throw Error('The original local project changed.');
    return records;
  }
  async review() {
    try {
      const records = await this.records();
      if (!records.length) return await this.messages.info('No interrupted project saves were found.');
      const descriptions = { missing: 'target missing', unavailable: 'target unavailable', original: 'original contents observed', replacement: 'replacement contents observed', unknown: 'current contents differ' };
      const lines = records.slice(0, 10).map(row => `${String(row.Path).slice(0, 200)}: ${descriptions[row.State] || 'unresolved'}`);
      if (records.length > lines.length) lines.push(`…and ${records.length - lines.length} more.`);
      const action = 'Open recovery copy';
      const choice = await this.messages.warn(`Interrupted project saves:\n${lines.join('\n')}\nOriginal backups remain retained. These observations do not confirm file identity or complete recovery.`, action);
      if (choice === action) return await this.openCopy();
    } catch { if (!this.stopped) return await this.messages.warn('Interrupted project saves could not be checked. Original backups are retained.'); }
  }
  async openCopy() {
    let selected, attempted = false, reserved = false;
    const workspace = this.binding, projectId = this.projectId;
    try {
      const records = await this.records();
      if (!records.length) return await this.messages.info('No interrupted project saves were found.');
      const choice = await this.quickPick.show(records.map(row => ({ label: row.Path, description: row.State, id: row.Id })), { placeholder: 'Choose the original backup to open as a recovery copy' });
      if (!choice) return;
      selected = records.find(row => row.Id === choice.id);
      if (!selected || this.copyAttempts.has(selected.Id)) throw Error('This recovery copy is already being handled or its outcome is unconfirmed.');
      this.copyAttempts.add(selected.Id); reserved = true;
      const latest = await this.records();
      if (this.binding !== workspace || this.projectId !== projectId) throw Error('The original local project changed.');
      if (!latest.some(row => row.Id === selected.Id && row.Path === selected.Path && row.OriginalSha256 === selected.OriginalSha256)) throw Error('The original save record changed.');
      const encoded = await this.service.backup(selected.Id, selected.OriginalSha256);
      if (typeof encoded !== 'string' || encoded.length > Math.ceil(16 * 1024 * 1024 / 3) * 4) throw Error('The original backup is unavailable.');
      const raw = atob(encoded); if (btoa(raw) !== encoded) throw Error('The original backup is invalid.');
      const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
      const { text, encoding } = decodeRecoveryText(bytes);
      const stillBound = await readProjectContext(this.context, 1000);
      if (!this.matches(stillBound, workspace, projectId)) throw Error('The original local project changed.');
      attempted = true;
      const verifyProject = async () => {
        const current = await readProjectContext(this.context, 1000);
        if (!this.matches(current, workspace, projectId)) throw Error('The original local project changed. The recovery copy, if saved, remains in the original draft store.');
      };
      await this.drafts.createRecoveryCopy(text, selected.Path.split('/').pop(), projectId, verifyProject);
      this.copyAttempts.delete(selected.Id); attempted = false;
      return await this.messages.info(`A recovery copy was backed up and opened (${encoding.toUpperCase()} source). Check the encoding when saving the copy. The interrupted save and its original backup remain unchanged.`);
    } catch (error) {
      if (attempted && (this.classify.isRetryableError?.(error) || this.classify.isConflictError?.(error))) attempted = false;
      if (reserved && !attempted) this.copyAttempts.delete(selected.Id);
      if (!this.stopped) return await this.messages.warn(`${error?.message || 'The recovery copy could not be opened.'} ${attempted ? 'The copy outcome may be unconfirmed; reopen the project to review retained drafts.' : 'The original backup is retained.'}`);
    }
  }
  onStop() { this.stopped = true; this.binding = undefined; this.projectId = undefined; }
}
module.exports = { WindowsSaveRecovery, decodeRecoveryText };
