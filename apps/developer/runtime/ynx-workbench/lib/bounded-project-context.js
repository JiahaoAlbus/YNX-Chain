'use strict';
const abandonedQueries = new WeakMap(), availabilityHooks = new WeakMap(), MAX_ABANDONED = 16;

// Context is a read-only query. Retire a stalled query without consuming a late
// result; a later lifecycle phase may independently query the current project.
function readProjectContext(api, timeoutMs = 1000, owner = api) {
  if (!api || (typeof api !== 'object' && typeof api !== 'function') || !owner || (typeof owner !== 'object' && typeof owner !== 'function')) return Promise.reject(Error('Project context is unavailable.'));
  let state = abandonedQueries.get(owner);
  if (!state) { state = { abandoned: new Set() }; abandonedQueries.set(owner, state); }
  if (state.abandoned.size >= MAX_ABANDONED) {
    if (!state.available) state.available = new Promise(resolve => { state.signalAvailable = resolve; });
    return Promise.reject(Object.assign(Error('Project context is unavailable while earlier queries remain pending. Reload the window before retrying.'), { code: 'PROJECT_CONTEXT_PENDING_LIMIT', whenAvailable: state.available }));
  }
  return new Promise((resolve, reject) => {
    const token = {}; let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; state.abandoned.add(token); reject(Error('Project context timed out.')); }, timeoutMs);
    const finish = () => {
      clearTimeout(timer); if (!timedOut) return;
      state.abandoned.delete(token);
      if (state.available && state.abandoned.size < MAX_ABANDONED) { const signal = state.signalAvailable; state.available = undefined; state.signalAvailable = undefined; signal(); }
    };
    let result;
    try { result = api.getContext(); } catch (error) { clearTimeout(timer); reject(error); return; }
    Promise.resolve(result).then(value => { finish(); resolve(value); }, error => { finish(); reject(error); });
  });
}
function retryWhenProjectContextAvailable(owner, error, retry) {
  const signal = error?.code === 'PROJECT_CONTEXT_PENDING_LIMIT' && error.whenAvailable;
  if (!signal || typeof signal.then !== 'function') return;
  let hooks = availabilityHooks.get(owner); if (!hooks) { hooks = new WeakMap(); availabilityHooks.set(owner, hooks); }
  const previous = hooks.get(signal); if (previous) { previous.retry = retry; return; }
  const hook = { retry }; hooks.set(signal, hook);
  void signal.then(() => { hooks.delete(signal); return hook.retry(); }, () => { hooks.delete(signal); }).catch(() => {});
}
module.exports = { readProjectContext, retryWhenProjectContextAvailable };
