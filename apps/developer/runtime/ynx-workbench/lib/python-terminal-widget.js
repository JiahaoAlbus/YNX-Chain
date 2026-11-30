'use strict';
const { TerminalWidgetImpl } = require('@theia/terminal/lib/browser/terminal-widget-impl');
const completed = new WeakMap();
const starts = new WeakMap();
const ATTRIBUTE = 'ynx-debug-terminal-creation';
class PythonTerminalWidget extends TerminalWidgetImpl {
  get ownedPythonCreation() { return this.options?.isPseudoTerminal === true ? this.options.attributes?.[ATTRIBUTE] : undefined; }
  get ownedPythonStartPending() { return (starts.get(this)?.pending.size || 0) > 0; }
  get ownedPythonStartFailure() { const state = starts.get(this); return state?.failed ? { error: state.failure } : undefined; }
  start(id) {
    let state = starts.get(this); if (!state) { state = { pending: new Set(), failed: false }; starts.set(this, state); }
    let release; const pending = new Promise(resolve => { release = resolve; }); state.pending.add(pending);
    let original;
    try { original = super.start(id); }
    catch (error) { state.failed = true; state.failure = error; state.pending.delete(pending); release(); throw error; }
    void Promise.resolve(original).then(() => { state.pending.delete(pending); release(); }, error => { state.failed = true; state.failure = error; state.pending.delete(pending); release(); });
    return original;
  }
  async whenOwnedPythonStartsSettled() {
    const state = starts.get(this); if (!state) return;
    while (state.pending.size) await Promise.all([...state.pending]);
    if (state.failed) throw state.failure;
  }
  sealOwnedPythonResult(capability) {
    if (this.ownedPythonCreation !== capability || this.isDisposed || this.exitStatus?.reason !== 2) throw Error('Python terminal result is not the completed owned process.');
    completed.set(this, { capability, status: this.exitStatus });
  }
  dispose() {
    // Retained dispose tests !exitStatus.code, which treats exit0 as still live.
    // The actual Process status has already arrived through TerminalWatcher.
    // Only that explicitly sealed owned terminal bypasses backend close again.
    const result = completed.get(this);
    if (result) { this.closeOnDispose = false; this.exitStatus = result.status; }
    return super.dispose();
  }
}
module.exports = { PythonTerminalWidget };
