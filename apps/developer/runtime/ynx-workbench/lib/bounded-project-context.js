'use strict';
const abandonedQueries = new WeakMap(), MAX_ABANDONED = 16;

// Context is a read-only query. Retire a stalled query without consuming a late
// result; a later lifecycle phase may independently query the current project.
function readProjectContext(api, timeoutMs = 1000, owner = api) {
  if (!api || (typeof api !== 'object' && typeof api !== 'function') || !owner || (typeof owner !== 'object' && typeof owner !== 'function')) return Promise.reject(Error('Project context is unavailable.'));
  let abandoned = abandonedQueries.get(owner);
  if (!abandoned) { abandoned = new Set(); abandonedQueries.set(owner, abandoned); }
  if (abandoned.size >= MAX_ABANDONED) return Promise.reject(Object.assign(Error('Project context is unavailable while earlier queries remain pending. Reload the window before retrying.'), { code: 'PROJECT_CONTEXT_PENDING_LIMIT' }));
  return new Promise((resolve, reject) => {
    const token = {}; let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; abandoned.add(token); reject(Error('Project context timed out.')); }, timeoutMs);
    let result;
    try { result = api.getContext(); } catch (error) { clearTimeout(timer); reject(error); return; }
    Promise.resolve(result).then(value => { clearTimeout(timer); if (timedOut) abandoned.delete(token); resolve(value); }, error => { clearTimeout(timer); if (timedOut) abandoned.delete(token); reject(error); });
  });
}
module.exports = { readProjectContext };
