// A local window must not expose an editor until the original project's draft
// recovery is reachable. A hosted page never receives this native readiness hook.
class WindowsLocalReadiness {
  constructor(context, drafts, state, target = window, recovery) { Object.assign(this, { context, drafts, state, target, recovery }); }
  async onStart() {
    if (!this.target.chrome?.webview) return;
    const binding = await this.context.getContext();
    if (this.stopped || binding?.mode !== 'local' || binding.platform !== 'win32') return;
    this.check = async () => {
      await this.state.reachedState('ready');
      await this.recovery?.whenRestored();
      if (this.stopped) return false;
      const current = await this.context.getContext();
      if (current?.mode !== 'local' || current.platform !== 'win32' || current.workspace !== binding.workspace) return false;
      const drafts = await this.drafts.list();
      if (drafts?.status !== 'ready' || !Array.isArray(drafts.entries)) throw Error('Original draft recovery is unavailable.');
      return !this.stopped;
    };
    this.target.__ynxWindowsWorkbenchReady = this.check;
  }
  onStop() { this.stopped = true; if (this.target.__ynxWindowsWorkbenchReady === this.check) delete this.target.__ynxWindowsWorkbenchReady; }
}
module.exports = { WindowsLocalReadiness };
