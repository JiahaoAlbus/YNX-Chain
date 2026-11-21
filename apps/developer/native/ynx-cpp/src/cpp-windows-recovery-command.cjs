'use strict';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function createWindowsRecoveryChannel(vscode) {
  if (typeof vscode.commands?.executeCommand !== 'function') throw Error('Original task recovery is unavailable.');
  const call = frame => vscode.commands.executeCommand('ynx.internal.cppTaskRecovery', frame);
  async function list() {
    const result = await call({op:'list'});
    if (result?.op !== 'list' || !(result.active === null || UUID.test(result.active || '')) || !result.unreviewed || typeof result.unreviewed !== 'object' || Array.isArray(result.unreviewed) || Object.entries(result.unreviewed).some(([id, code]) => !UUID.test(id) || !Number.isInteger(code) || code < 0 || code > 0xffffffff)) throw Error('The original task record is invalid.');
    return result;
  }
  return { call, list, async assertClear() { const state = await list(); if (state.active || Object.keys(state.unreviewed).length) throw Error('A previous C/C++ task is active, unknown or awaiting review.'); },
    async prepare() { throw Error('New Windows task admission is unavailable until isolated execution is connected.'); },
    async abandonPrepared() { throw Error('No new task was admitted through this recovery channel.'); },
    async recordFailure() { throw Error('No new task was admitted through this recovery channel.'); } };
}
module.exports = { createWindowsRecoveryChannel };
