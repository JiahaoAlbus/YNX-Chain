// A local window must not expose an editor until the original project's draft
// recovery is reachable. A hosted page never receives this native readiness hook.
const { readProjectContext } = require('./bounded-project-context');
class WindowsLocalReadiness {
  constructor(context, drafts, state, target = window, recovery, options = {}) { Object.assign(this, { context, drafts, state, target, recovery }); this.contextTimeoutMs = options.contextTimeoutMs ?? 1000; this.readinessTimeoutMs = options.readinessTimeoutMs ?? 15000; this.retryDelayMs = options.retryDelayMs ?? 1000; this.retryCount = 0; }
  bounded(wait) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Object.assign(Error('Original draft readiness timed out; the existing recovery remains unconfirmed.'), { code: 'READINESS_TIMEOUT' })), this.readinessTimeoutMs);
      let result; try { result = wait(); } catch (error) { clearTimeout(timer); reject(error); return; }
      Promise.resolve(result).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
    });
  }
  onStart() {
    if (this.stopped || this.check) return Promise.resolve();
    if (this.starting) return this.starting;
    if (this.retryTimer !== undefined) { clearTimeout(this.retryTimer); this.retryTimer = undefined; }
    const attempt = this.initialize(); this.starting = attempt;
    void attempt.then(() => { if (this.starting === attempt) this.starting = undefined; this.retryCount = 0; }, () => {
      if (this.starting === attempt) this.starting = undefined;
      if (this.stopped || this.check || this.retryTimer !== undefined) return;
      const delay = Math.min(this.retryDelayMs * 2 ** Math.min(this.retryCount++, 10), 30000);
      this.retryTimer = setTimeout(() => { this.retryTimer = undefined; if (!this.stopped) this.onStart().catch(() => {}); }, delay);
    });
    return attempt;
  }
  async initialize() {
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
    // Copy the original identity: a service can reuse and mutate its object.
    const original = { mode: binding.mode, platform: binding.platform, workspace: binding.workspace, workspaceUri: binding.workspaceUri, projectId: binding.projectId };
    const matchesOriginal = current => !!current && Object.keys(original).every(key => current[key] === original[key]);
    this.check = async () => {
      try {
        await this.bounded(() => this.state.reachedState('ready'));
        await this.bounded(() => this.recovery?.whenRestored());
        if (this.stopped) return false;
        const current = await readProjectContext(this.context, this.contextTimeoutMs);
        if (!matchesOriginal(current)) return false;
        const drafts = await this.bounded(() => this.drafts.list());
        if (this.stopped) return false;
        const confirmed = await readProjectContext(this.context, this.contextTimeoutMs);
        if (this.stopped || !matchesOriginal(confirmed)) return false;
        if (drafts?.status !== 'ready' || !Array.isArray(drafts.entries)) throw Error('Original draft recovery is unavailable.');
        this.needsReadinessRecheck = false;
        return !this.stopped;
      } catch (error) { this.needsReadinessRecheck = error?.code === 'READINESS_TIMEOUT'; throw error; }
    };
    this.retry = async () => {
      if (this.stopped || typeof this.recovery?.retryRestoration !== 'function') return false;
      const current = await readProjectContext(this.context, this.contextTimeoutMs);
      if (this.stopped || !matchesOriginal(current)) return false;
      // A timed-out readiness check may still own an original restoration.
      // Check that operation again without dispatching another restoration.
      if (this.needsReadinessRecheck) return this.check();
      // A retry may itself have performed writes before its reply is lost.
      // Keep the same promise through timeouts instead of dispatching again.
      const original = this.pendingRecoveryRetry || Promise.resolve().then(() => this.recovery.retryRestoration());
      this.pendingRecoveryRetry = original;
      const status = await this.bounded(() => original);
      if (this.pendingRecoveryRetry === original) this.pendingRecoveryRetry = undefined;
      if (status !== 'ready') return false;
      return this.check();
    };
    this.target.__ynxWindowsWorkbenchReady = this.check;
    this.target.__ynxWindowsWorkbenchRetryDraft = this.retry;
  }
  onStop() { this.stopped = true; if (this.retryTimer !== undefined) { clearTimeout(this.retryTimer); this.retryTimer = undefined; } if (this.target.__ynxWindowsWorkbenchReady === this.check) delete this.target.__ynxWindowsWorkbenchReady; if (this.target.__ynxWindowsWorkbenchRetryDraft === this.retry) delete this.target.__ynxWindowsWorkbenchRetryDraft; }
}
module.exports = { WindowsLocalReadiness };
