import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import { transformSync } from 'esbuild';

for (const trigger of ['stop', 'stop-sealed', 'stop-seal-late', 'stop-seal-mismatch', 'external-seal', 'external-seal-unconfirmed', 'external-stop', 'external-stop-mismatch', 'error', 'workspace-sync-conflict', 'exit', 'exit-synced', 'exit-confirmed', 'planned-reconnect', 'planned-reconnect-pending', 'planned-reconnect-late', 'reconnected-without-receipts', 'reconnected-with-stale-clean-receipts']) test(`terminal panel blocks input after ${trigger} and ignores late ready`, async t => {
  const hooks = [], effects = []; let index = 0;
  const react = {
    useRef(initial) { const i = index++; return hooks[i] ||= { current: initial }; },
    useState(initial) { const i = index++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }]; },
    useEffect(callback, deps) { const i = index++, prior = hooks[i]; if (!prior || deps.some((value, n) => !Object.is(value, prior.deps[n]))) effects.push(() => { prior?.cleanup?.(); hooks[i] = { deps, cleanup: callback() }; }); },
  };
  const jsx = (type, props) => { if (props?.ref) props.ref.current = {}; return { type, props: props || {} }; };
  class FakeTerminal {
    constructor(options) { this.options = options; this.cols = 80; this.rows = 24; FakeTerminal.instance = this; }
    loadAddon() {} open() {} write() {} writeln() {} dispose() {}
    onData(fn) { this.input = fn; return { dispose() {} }; }
  }
  class FakeSocket {
    constructor(url) { this.url = url; this.readyState = 1; this.sent = []; this.listeners = {}; FakeSocket.instance = this; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    send(data) { const value = JSON.parse(data); this.sent.push(value); if (((trigger === 'planned-reconnect-late' && value.type === 'prepare-reattach') || (trigger === 'stop-seal-late' && value.type === 'seal-input')) && !this.failed) { this.failed = true; throw Error('send outcome unknown'); } }
    close() { this.readyState = 3; }
    emit(value) { this.listeners.message({ data: JSON.stringify(value) }); }
  }
  class Storage {
    values = new Map();
    getItem(key) { return this.values.get(key) ?? null; }
    setItem(key, value) { this.values.set(key, String(value)); }
    removeItem(key) { this.values.delete(key); }
    key(i) { return [...this.values.keys()][i] ?? null; }
    get length() { return this.values.size; }
  }
  const old = Object.fromEntries(['WebSocket', 'ResizeObserver', 'location', 'localStorage', 'sessionStorage'].map(key => [key, globalThis[key]]));
  Object.assign(globalThis, { WebSocket: FakeSocket, ResizeObserver: class { observe() {} disconnect() {} }, location: { protocol: 'http:', host: 'localhost' }, localStorage: new Storage(), sessionStorage: new Storage() });
  t.after(() => { for (const hook of hooks) hook?.cleanup?.(); Object.assign(globalThis, old); });
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../src/terminal'), cache = new Map();
  function load(path) {
    if (cache.has(path)) return cache.get(path).exports;
    const module = { exports: {} }; cache.set(path, module);
    const source = transformSync(readFileSync(path, 'utf8'), { loader: path.endsWith('.tsx') ? 'tsx' : 'ts', format: 'cjs', target: 'node22', jsx: 'automatic' }).code;
    const requireMock = name => {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' };
      if (name === '@xterm/xterm') return { Terminal: FakeTerminal };
      if (name === '@xterm/addon-fit') return { FitAddon: class { fit() {} } };
      if (name === '../runtime/client') return { runtimeHealth: async () => ({}), stopTerminalSession: id => trigger.startsWith('stop-seal') ? Promise.resolve({ protocolVersion: 'ynx-code-terminal-v1', stopped: id, inputSeal: trigger === 'stop-seal-mismatch' ? 'other' : '10000000-0000-4000-8000-000000000001' }) : new Promise(() => {}), loadWorkspace: async () => ({ revision: 2 }) };
      if (name.startsWith('./')) return load(resolve(dirname(path), `${name}.ts`));
      throw Error(`Unexpected import ${name}`);
    };
    runInThisContext(`(function(require,module,exports){${source}\n})`, { filename: path })(requireMock, module, module.exports);
    return module.exports;
  }
  const { InteractiveTerminal } = load(resolve(root, 'TerminalPanel.tsx'));
  let verified = 0;
  const props = { projectId: 'p', onWorkspaceSync() {}, onActive() {}, onVerifiedStopped() { verified++; }, completedSession: { current: new Set() } };
  function render() { index = 0; const tree = InteractiveTerminal(props); while (effects.length) effects.shift()(); return tree; }
  function find(node, predicate) { if (!node || typeof node !== 'object') return; if (predicate(node)) return node; for (const child of [node.props?.children].flat(Infinity)) { const found = find(child, predicate); if (found) return found; } }
  const id = '12345678-1234-1234-1234-123456789abc';
  if (trigger.startsWith('reconnected-')) globalThis.localStorage.setItem('ynx-code-terminal:p:local', id);
  if (trigger === 'reconnected-with-stale-clean-receipts') globalThis.sessionStorage.setItem(`ynx-code-terminal:p:local:input:${id}`, JSON.stringify({ version: 1, sessionId: id, nextInputId: 1, pending: [], legacyUnknown: false }));
  render(); await Promise.resolve(); let tree = render();
  const socket = FakeSocket.instance, terminal = FakeTerminal.instance;
  const ready = { type: 'ready', sessionId: id, inputReceipts: true, inputSealSupported: trigger.startsWith('stop-seal') || trigger.startsWith('external-'), reattachHandoffSupported: trigger.startsWith('planned-reconnect'), sandbox: { kind: 'fixture' } };
  socket.emit(ready); tree = render(); assert.equal(terminal.options.disableStdin, false);
  if (trigger.startsWith('reconnected-')) {
    assert.match(globalThis.sessionStorage.getItem(`ynx-code-terminal:p:local:input:${id}`), /"legacyUnknown":true/);
    socket.emit({ type: 'workspace-synced', revision: 2 }); socket.emit({ type: 'exit' }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(globalThis.localStorage.getItem('ynx-code-terminal:p:local'), id); assert.equal(verified, 0); return;
  }
  terminal.input('first'); assert.equal(socket.sent.filter(value => value.type === 'input').length, 1);
  if (trigger.startsWith('planned-reconnect')) {
    if (trigger === 'planned-reconnect-pending') {
      find(tree, node => node.type === 'button' && node.props.children === 'Reconnect').props.onClick();
      assert.equal(socket.sent.at(-1).type, 'input'); assert.equal(terminal.options.disableStdin, false);
    }
    socket.emit({ type: 'input-accepted', inputId: 1 });
    find(tree, node => node.type === 'button' && node.props.children === 'Reconnect').props.onClick();
    assert.equal(socket.sent.at(-1).type, 'prepare-reattach');
    const handoff = '10000000-0000-4000-8000-000000000001';
    if (trigger === 'planned-reconnect-late') { await new Promise(resolve => setImmediate(resolve)); tree = render(); }
    socket.emit({ type: 'reattach-prepared', sessionId: id, handoff });
    if (trigger === 'planned-reconnect-late') { tree = render(); find(tree, node => node.type === 'button' && node.props.children === 'Reconnect').props.onClick(); }
    await new Promise(resolve => setImmediate(resolve));
    tree = render(); await Promise.resolve(); const next = FakeSocket.instance;
    assert.notEqual(next, socket); assert.match(next.url, new RegExp(`handoff=${handoff}`));
    next.emit({ ...ready, historyContinued: true }); tree = render();
    assert.equal(FakeTerminal.instance.options.disableStdin, false);
    assert.match(globalThis.sessionStorage.getItem(`ynx-code-terminal:p:local:input:${id}`), /"legacyUnknown":false/);
    assert.equal(globalThis.sessionStorage.getItem(`ynx-code-terminal:p:local:handoff:${id}`), null);
    next.emit({ type: 'workspace-synced', revision: 2 }); next.emit({ type: 'exit' }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(globalThis.localStorage.getItem('ynx-code-terminal:p:local'), null); assert.equal(verified, 1); return;
  }
  if (trigger.startsWith('external-')) {
    const registry = load(resolve(root, 'stop-registry.ts')), receipts = load(resolve(root, 'input-receipts.ts'));
    const preparing = registry.prepareRuntimeTerminalStop('p', { sessionId: id }, () => receipts.assertRuntimeTerminalStopPrepared(globalThis.sessionStorage, 'p', { sessionId: id }));
    assert.equal(socket.sent.at(-1).type, 'seal-input');
    if (trigger !== 'external-seal-unconfirmed') socket.emit({ type: 'input-accepted', inputId: 1 });
    socket.emit({ type: 'input-sealed', sessionId: id, inputSeal: '10000000-0000-4000-8000-000000000001' });
    if (trigger === 'external-seal-unconfirmed') await assert.rejects(preparing, /handoff is unconfirmed/); else await preparing;
    if (trigger === 'external-seal-unconfirmed') assert.throws(() => receipts.assertRuntimeTerminalStopPrepared(globalThis.sessionStorage, 'p', { sessionId: id }), /unconfirmed/); else assert.doesNotThrow(() => receipts.assertRuntimeTerminalStopPrepared(globalThis.sessionStorage, 'p', { sessionId: id }));
    if (trigger.startsWith('external-stop')) {
      const admission = load(resolve(root, 'admission.ts'));
      const stop = admission.stopRuntimeTerminal(globalThis.sessionStorage, 'p', { sessionId: id }, () => {}, async original => ({ protocolVersion: 'ynx-code-terminal-v1', stopped: original, inputSeal: trigger === 'external-stop' ? '10000000-0000-4000-8000-000000000001' : '20000000-0000-4000-8000-000000000001' }), async () => ({ revision: 2 }), async () => {}, (session, receipt) => { receipts.assertStoredTerminalInputSeal(globalThis.sessionStorage, 'ynx-code-terminal:p:local', session.sessionId, receipt); admission.completeSynchronizedRuntimeTerminal(globalThis.localStorage, 'p', session, props.completedSession); });
      if (trigger === 'external-stop') await stop; else await assert.rejects(stop, /does not match/);
    }
  } else if (trigger === 'stop' || trigger.startsWith('stop-seal')) {
    find(tree, node => node.type === 'button' && node.props.children === 'Stop').props.onClick();
    if (trigger.startsWith('stop-seal')) {
      assert.equal(socket.sent.at(-1).type, 'seal-input');
      if (trigger === 'stop-seal-late') { await new Promise(resolve => setImmediate(resolve)); tree = render(); }
      socket.emit({ type: 'input-accepted', inputId: 1 });
      socket.emit({ type: 'input-sealed', sessionId: id, inputSeal: '10000000-0000-4000-8000-000000000001' });
      if (trigger === 'stop-seal-late') { tree = render(); find(tree, node => node.type === 'button' && node.props.children === 'Retry Stop').props.onClick(); }
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  else if (trigger === 'exit-synced' || trigger === 'exit-confirmed') { if (trigger === 'exit-confirmed') socket.emit({ type: 'input-accepted', inputId: 1 }); socket.emit({ type: 'workspace-synced', revision: 2 }); socket.emit({ type: 'exit' }); await new Promise(resolve => setImmediate(resolve)); }
  else socket.emit({ type: trigger, code: 'fixture', message: 'fixture failure' });
  assert.equal(terminal.options.disableStdin, true);
  socket.emit(ready); assert.equal(terminal.options.disableStdin, true);
  if (trigger === 'external-stop') { assert.equal(globalThis.localStorage.getItem('ynx-code-terminal:p:local'), null); return; }
  if (trigger === 'exit-confirmed' || trigger === 'stop-sealed' || trigger === 'stop-seal-late') { assert.equal(globalThis.localStorage.getItem('ynx-code-terminal:p:local'), null); assert.equal(verified, 1); return; }
  terminal.input('must not send');
  assert.equal(socket.sent.filter(value => value.type === 'input').length, 1);
  assert.equal(globalThis.localStorage.getItem('ynx-code-terminal:p:local'), id);
  assert.equal(verified, 0);
  if (trigger !== 'stop-seal-mismatch' && (!trigger.startsWith('external-') || trigger === 'external-seal-unconfirmed')) assert.match(globalThis.sessionStorage.getItem(`ynx-code-terminal:p:local:input:${id}`), /"pending":\[1\]/);
});
