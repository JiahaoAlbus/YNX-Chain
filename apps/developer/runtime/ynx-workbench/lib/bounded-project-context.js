'use strict';

// Context is a read-only query. Retire a stalled query without consuming a late
// result; a later lifecycle phase may independently query the current project.
function readProjectContext(api, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Project context timed out.')), timeoutMs);
    let result;
    try { result = api.getContext(); } catch (error) { clearTimeout(timer); reject(error); return; }
    Promise.resolve(result).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}
module.exports = { readProjectContext };
