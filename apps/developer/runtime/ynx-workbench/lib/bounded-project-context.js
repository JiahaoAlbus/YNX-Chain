'use strict';
const pendingQueries = new WeakMap(), availabilityHooks = new WeakMap(), MAX_PENDING = 16;

// Context is a read-only query. Retire a stalled query without consuming a late
// result; a later lifecycle phase may independently query the current project.
function readProjectContext(api, timeoutMs = 1000, owner = api) {
  if (!api || (typeof api !== 'object' && typeof api !== 'function') || !owner || (typeof owner !== 'object' && typeof owner !== 'function')) return Promise.reject(Error('Project context is unavailable.'));
  let state = pendingQueries.get(owner);
  if (!state) { state = { pending: new Set() }; pendingQueries.set(owner, state); }
  if (state.pending.size >= MAX_PENDING) {
    if (!state.available) state.available = new Promise(resolve => { state.signalAvailable = resolve; });
    return Promise.reject(Object.assign(Error('Project context is unavailable while earlier queries remain pending. Reload the window before retrying.'), { code: 'PROJECT_CONTEXT_PENDING_LIMIT', whenAvailable: state.available }));
  }
  return new Promise((resolve, reject) => {
    const token = {}; state.pending.add(token);
    const timer = setTimeout(() => { reject(Error('Project context timed out.')); }, timeoutMs);
    const finish = () => {
      clearTimeout(timer); state.pending.delete(token);
      if (state.available && state.pending.size < MAX_PENDING) { const signal = state.signalAvailable; state.available = undefined; state.signalAvailable = undefined; signal(); }
    };
    let result;
    try { result = api.getContext(); } catch (error) { finish(); reject(error); return; }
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
