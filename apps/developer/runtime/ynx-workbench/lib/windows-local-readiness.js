// A local window must not expose an editor until the original project's draft
// recovery is reachable. A hosted page never receives this native readiness hook.
const { readProjectContext } = require('./bounded-project-context');
class WindowsLocalReadiness {
  constructor(context, drafts, state, target = window, recovery, options = {}) { Object.assign(this, { context, drafts, state, target, recovery }); this.contextTimeoutMs = options.contextTimeoutMs ?? 1000; }
  async onStart() {
    if (!this.target.chrome?.webview) return;
    let binding;
    const readContext = async () => {
      const value = await readProjectContext(this.context, this.contextTimeoutMs);
      if (value?.mode === 'hosted' || value?.mode === 'core' || value?.mode === 'local' && typeof value.platform === 'string' && value.platform && typeof value.workspace === 'string' && value.workspace) return value;
      throw Error('The original Windows project context is invalid.');
    };
    try { binding = await readContext(); }
    catch (first) {
      if (this.stopped) return;
      try { binding = await readContext(); }
      catch (second) { if (this.stopped) return; throw new AggregateError([first, second], 'The original Windows project context is unavailable.', { cause: first }); }
    }
    if (this.stopped || binding?.mode !== 'local' || binding.platform !== 'win32' || typeof binding.workspace !== 'string' || !binding.workspace) return;
    const workspace = binding.workspace;
    this.check = async () => {
      await this.state.reachedState('ready');
      await this.recovery?.whenRestored();
      if (this.stopped) return false;
      const current = await readProjectContext(this.context, this.contextTimeoutMs);
      if (current?.mode !== 'local' || current.platform !== 'win32' || current.workspace !== workspace) return false;
      const drafts = await this.drafts.list();
      if (this.stopped) return false;
      const confirmed = await readProjectContext(this.context, this.contextTimeoutMs);
      if (this.stopped || confirmed?.mode !== 'local' || confirmed.platform !== 'win32' || confirmed.workspace !== workspace) return false;
      if (drafts?.status !== 'ready' || !Array.isArray(drafts.entries)) throw Error('Original draft recovery is unavailable.');
      return !this.stopped;
    };
    this.retry = async () => {
      if (this.stopped || typeof this.recovery?.retryRestoration !== 'function') return false;
      const current = await readProjectContext(this.context, this.contextTimeoutMs);
      if (this.stopped || current?.mode !== 'local' || current.platform !== 'win32' || current.workspace !== workspace) return false;
      if (await this.recovery.retryRestoration() !== 'ready') return false;
      return this.check();
    };
    this.target.__ynxWindowsWorkbenchReady = this.check;
    this.target.__ynxWindowsWorkbenchRetryDraft = this.retry;
  }
  onStop() { this.stopped = true; if (this.target.__ynxWindowsWorkbenchReady === this.check) delete this.target.__ynxWindowsWorkbenchReady; if (this.target.__ynxWindowsWorkbenchRetryDraft === this.retry) delete this.target.__ynxWindowsWorkbenchRetryDraft; }
}
module.exports = { WindowsLocalReadiness };
