import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import test from 'node:test';
import { transformSync } from 'esbuild';

test('conflicting workspace copies can be inspected without choosing or writing either', () => {
  const native = { id: 'p', name: 'Project', folders: ['src'], files: { 'src/main.c': 'native text' } };
  const browser = { ...native, files: { 'src/main.c': 'browser text' } }, raw = JSON.stringify(browser);
  const oldWindow = globalThis.window; globalThis.window = { ynxDesktopWorkspace: { initialProject: native } };
  try {
    const path = fileURLToPath(new URL('../frontend/src/app/WorkspaceRecoveryGate.tsx', import.meta.url));
    const code = transformSync(readFileSync(path, 'utf8'), { loader: 'tsx', format: 'cjs', target: 'node22', jsx: 'automatic' }).code;
    const module = { exports: {} }, jsx = (type, props) => ({ type, props: props || {} });
    const requireMock = name => {
      if (name === 'react') return { useState: value => [typeof value === 'function' ? value() : value, () => {}] };
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' };
      if (name === '../state/workspace') return { workspaceRecoveryProblem: () => ({ kind: 'conflict', raw }), nativeRecoverySnapshot: () => native, restoreProject: value => value, backupRecoveryAndStartNew: () => { throw Error('unexpected write'); } };
      throw Error(`Unexpected import ${name}`);
    };
    runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: path })(requireMock, module, module.exports);
    const tree = module.exports.WorkspaceRecoveryGate({ children: 'WORKBENCH' }), nodes = [];
    const walk = node => { if (!node || typeof node !== 'object') return; nodes.push(node); for (const child of [node.props?.children].flat(Infinity)) walk(child); };
    walk(tree);
    assert.deepEqual(nodes.filter(node => node.type === 'pre').map(node => node.props.children), ['native text', 'browser text']);
    assert.deepEqual(nodes.filter(node => node.type === 'button').map(node => node.props.children), ['Retry recovery']);
    assert.equal(nodes.some(node => node.props?.children === 'WORKBENCH'), false);
  } finally { globalThis.window = oldWindow; }
});
