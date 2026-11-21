'use strict';
const { realpath } = require('node:fs/promises');
const { isAbsolute } = require('node:path');
// The original Theia task handles and their request markers are the only
// authority for restored tasks. Never stop a task merely because it looks like
// a build, and never turn an empty, uninitialized snapshot into readiness.
function createCppRestorationGuard(vscode, root, ownRequests, options = {}) {
  let generation, checkedSnapshot;
  const canonical = options.realpath || realpath;
  const messages = {
    unavailable: 'C/C++ task restoration is unavailable. Check the original task terminal before retrying.',
    ambiguous: 'C/C++ task ownership is ambiguous. Check the original task terminal before retrying.',
    previous: 'A previous C/C++ task is still running or its project is unknown. Check its original task terminal before retrying.',
    changed: 'C/C++ task state changed. Check the original task terminal before retrying.',
    ...options.messages,
  };
  const unavailable = () => Error(messages.unavailable);
  async function barrier() {
    if (typeof vscode.commands?.executeCommand !== 'function') throw unavailable();
    const value = await vscode.commands.executeCommand('ynx.workbench.awaitTaskRestoration', generation);
    if (!Number.isSafeInteger(value) || value <= 0 || generation !== undefined && generation !== value) throw unavailable();
    generation = value;
  }
  async function verify() {
    checkedSnapshot = undefined;
    for (;;) {
      await barrier();
      const tasks = vscode.tasks?.taskExecutions;
      if (!Array.isArray(tasks)) throw unavailable();
      const seenOwned = new Set();
      for (const execution of tasks) {
        const task = execution?.task, definition = task?.definition;
        const marked = definition && Object.hasOwn(definition, '__ynxExecutionRequest');
        const legacyOwned = task?.source === 'YNX C/C++' || /^YNX: (?:Build|Run) active C(?:\+\+)?$/.test(task?.name || '');
        if (!marked && !legacyOwned) continue;
        const request = definition?.__ynxExecutionRequest;
        if (typeof request === 'string' && ownRequests.has(request)) {
          if (seenOwned.has(request)) throw Error(messages.ambiguous);
          seenOwned.add(request); continue;
        }
        const uri = task?.scope?.uri, path = uri?.fsPath;
        if (uri?.scheme === 'file' && typeof path === 'string' && isAbsolute(path)) {
          let actual; try { actual = await canonical(path); } catch { throw unavailable(); }
          if (actual !== root) continue;
        }
        throw Error(messages.previous);
      }
      await barrier();
      const current = vscode.tasks?.taskExecutions;
      if (!Array.isArray(current)) throw unavailable();
      if (tasks.length === current.length && tasks.every((value, index) => value === current[index])) { checkedSnapshot = [...current]; return; }
    }
  }
  function assertCurrent() {
    const current = vscode.tasks?.taskExecutions;
    if (!checkedSnapshot || !Array.isArray(current) || checkedSnapshot.length !== current.length || checkedSnapshot.some((value, index) => value !== current[index])) throw Error(messages.changed);
  }
  return { verify, assertCurrent };
}
module.exports = { createCppRestorationGuard };
