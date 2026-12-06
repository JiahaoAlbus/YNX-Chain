'use strict';

// Theia resolves ${cwd} as the workspace root, not the process working
// directory. Bind this product matcher's prefix after variable resolution,
// using the original Go task's validated project and package directory.
const installed = new WeakSet();
function install(prototype, URI, FileLocationKind) {
  if (!prototype) {
    prototype = require('@theia/task/lib/browser/task-service').TaskService.prototype;
    URI = require('@theia/core/lib/common/uri').default;
    FileLocationKind = require('@theia/task/lib/common/problem-matcher-protocol').FileLocationKind;
  }
  if (installed.has(prototype)) return;
  if (typeof prototype.resolveProblemMatchers !== 'function' || !URI || !FileLocationKind) throw Error('Review the Go diagnostic matcher contract.');
  const original = prototype.resolveProblemMatchers;
  prototype.resolveProblemMatchers = async function(task, customization) {
    const requested = Array.isArray(customization?.problemMatcher) ? customization.problemMatcher : [customization?.problemMatcher];
    if (task?.type !== 'ynx-go' || !['build', 'test'].includes(task.stage) || !requested.includes('$ynx-go-compile'))
      return original.call(this, task, customization);
    const scope = task._scope, target = task.target, cwd = task.options?.cwd;
    const fail = () => { throw Error('The original Go diagnostic directory could not be confirmed.'); };
    if (typeof scope !== 'string' || typeof cwd !== 'string' || typeof target !== 'string' || !target ||
        (target !== '.' && (target.startsWith('/') || /[\\:\u0000-\u001f\u007f]/.test(target) || target.split('/').some(part => !part || part === '.' || part === '..')))) fail();
    let expected;
    try {
      const root = new URI(scope);
      if (root.scheme !== 'file' || root.query || root.fragment) return fail();
      expected = (target === '.' ? root.path : root.path.join(...target.split('/'))).fsPath();
    } catch { return fail(); }
    const current = () => {
      const roots = this.workspaceService?.tryGetRoots();
      return Array.isArray(roots) && roots.length === 1 && roots[0].resource?.toString() === scope && task._scope === scope && task.target === target && task.options?.cwd === cwd && cwd === expected;
    };
    let changed = false;
    const listener = this.workspaceService?.onWorkspaceChanged?.(() => { changed = true; });
    try {
      if (!current()) return fail();
      const matchers = await original.call(this, task, customization);
      if (changed || !current() || !Array.isArray(matchers) || !matchers.some(matcher => matcher?.name === 'ynx-go-compile' && matcher.owner === 'ynx-go' && matcher.fileLocation === FileLocationKind.Relative)) return fail();
      // Never mutate the registry's shared matcher: another task may still be
      // using it, and its path can belong to a different project.
      // Theia clears all markers owned by a matcher before a task starts.
      // Give each project/package its own stable owner so rebuilding one
      // package does not erase compiler diagnostics from another.
      const owner = 'ynx-go:' + JSON.stringify([scope, target]);
      return matchers.map(matcher => matcher?.name === 'ynx-go-compile' && matcher.owner === 'ynx-go' ? { ...matcher, owner, filePrefix: cwd } : matcher);
    } finally { listener?.dispose(); }
  };
  installed.add(prototype);
}
module.exports = { install };
