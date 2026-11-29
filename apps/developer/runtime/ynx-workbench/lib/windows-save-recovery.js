const { readProjectContext } = require('./bounded-project-context');

// Recovery inventory is read-only. A missing target or matching bytes are not
// proof that an interrupted save may be replayed or its backup retired.
class WindowsSaveRecovery {
  constructor(context, service, messages) { Object.assign(this, { context, service, messages }); this.binding = undefined; this.stopped = false; }
  registerCommands(commands) {
    commands.registerCommand({ id: 'ynx.windows.reviewInterruptedSaves', label: 'Review Interrupted Project Saves' }, {
      isEnabled: () => !!this.binding && !this.stopped,
      execute: () => this.review(),
    });
  }
  onStart() { void this.initialize(); }
  async initialize() {
    try {
      const binding = await readProjectContext(this.context, 1000);
      if (this.stopped || binding?.mode !== 'local' || binding.platform !== 'win32' || !binding.workspace) return;
      this.binding = binding.workspace;
      const records = await this.records();
      if (!this.stopped && records.length) void Promise.resolve(this.messages.warn(`${records.length} interrupted project save(s) need review. Original backups are retained. Run “Review Interrupted Project Saves” for details.`)).catch(() => {});
    } catch { if (!this.stopped && this.binding) try { void Promise.resolve(this.messages.warn('Interrupted project saves could not be checked. Original backups are retained.')).catch(() => {}); } catch {} }
  }
  async records() {
    const workspace = this.binding;
    if (!workspace || this.stopped) throw Error('The original local project is unavailable.');
    const before = await readProjectContext(this.context, 1000);
    if (before?.mode !== 'local' || before.platform !== 'win32' || before.workspace !== workspace) throw Error('The original local project changed.');
    const records = await this.service.list();
    const after = await readProjectContext(this.context, 1000);
    if (this.stopped || after?.mode !== 'local' || after.platform !== 'win32' || after.workspace !== workspace || !Array.isArray(records)) throw Error('The original local project changed.');
    return records;
  }
  async review() {
    try {
      const records = await this.records();
      if (!records.length) return await this.messages.info('No interrupted project saves were found.');
      const descriptions = { missing: 'target missing', original: 'original contents observed', replacement: 'replacement contents observed', unknown: 'current contents differ' };
      const lines = records.slice(0, 10).map(row => `${String(row.Path).slice(0, 200)}: ${descriptions[row.State] || 'unresolved'}`);
      if (records.length > lines.length) lines.push(`…and ${records.length - lines.length} more.`);
      return await this.messages.warn(`Interrupted project saves:\n${lines.join('\n')}\nOriginal backups remain retained. These observations do not confirm file identity or complete recovery.`);
    } catch { if (!this.stopped) return await this.messages.warn('Interrupted project saves could not be checked. Original backups are retained.'); }
  }
  onStop() { this.stopped = true; this.binding = undefined; }
}
module.exports = { WindowsSaveRecovery };
