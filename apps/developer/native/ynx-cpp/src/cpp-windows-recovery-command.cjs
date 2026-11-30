'use strict';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function createWindowsRecoveryChannel(vscode, options = {}) {
  if (typeof vscode.commands?.executeCommand !== 'function') throw Error('Original task recovery is unavailable.');
  const call = frame => vscode.commands.executeCommand('ynx.internal.cppTaskRecovery', frame);
  const pendingLists = new Set();
  async function list() {
    // Listing is read-only. A timeout is never evidence that no task exists,
    // and a late result must not authorize a later operation.
    if (pendingLists.size >= 2) throw Error('Original task list queries are still pending.');
    const original = Promise.resolve().then(() => call({op:'list'})); pendingLists.add(original);
    void original.then(() => pendingLists.delete(original), () => pendingLists.delete(original));
    let timer, result;
    try { result = await Promise.race([original, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Original task list timed out.')), options.listTimeoutMs ?? 5000); })]); }
    finally { clearTimeout(timer); }
    if (result?.op !== 'list' || !(result.active === null || UUID.test(result.active || '')) || !result.unreviewed || typeof result.unreviewed !== 'object' || Array.isArray(result.unreviewed) || Object.entries(result.unreviewed).some(([id, code]) => !UUID.test(id) || !Number.isInteger(code) || code < 0 || code > 0xffffffff)) throw Error('The original task record is invalid.');
    return result;
  }
  return { call, list, async assertClear() { const state = await list(); if (state.active || Object.keys(state.unreviewed).length) throw Error('A previous C/C++ task is active, unknown or awaiting review.'); },
    async prepare() { throw Error('New Windows task admission is unavailable until isolated execution is connected.'); },
    async abandonPrepared() { throw Error('No new task was admitted through this recovery channel.'); },
    async recordFailure() { throw Error('No new task was admitted through this recovery channel.'); } };
}
module.exports = { createWindowsRecoveryChannel };
