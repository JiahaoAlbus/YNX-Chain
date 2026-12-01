import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import { transformSync } from 'esbuild';

// Render the real component with a minimal hook host and a deterministic DAP socket.
// This exercises its message handlers without starting a browser or a debuggee.
test('debug panel preserves event order through pause and a rejected step', async t => {
  const hooks = [], effects = []; let index = 0;
  const react = {
    useRef(initial) { const i = index++; return hooks[i] ||= { current: initial }; },
    useState(initial) { const i = index++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }]; },
    useEffect(callback, deps) {
      const i = index++, prior = hooks[i];
      if (!prior || deps.some((value, n) => !Object.is(value, prior.deps[n]))) {
        effects.push(() => { prior?.cleanup?.(); hooks[i] = { deps, cleanup: callback() }; });
      }
    },
  };
  const jsx = (type, props) => ({ type, props: props || {} });
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../src/debug');
  const cache = new Map();
  function load(path) {
    if (cache.has(path)) return cache.get(path).exports;
    const module = { exports: {} }; cache.set(path, module);
    const source = transformSync(readFileSync(path, 'utf8'), { loader: path.endsWith('.tsx') ? 'tsx' : 'ts', format: 'cjs', target: 'node22', jsx: 'automatic' }).code;
    const requireMock = name => {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' };
      if (name === 'lucide-react') return new Proxy({}, { get: () => () => null });
      if (name === '../runtime/client') return { runtimeHealth: async () => ({}), boundedReadFetch: async () => { throw Error('unexpected recovery lookup'); } };
      if (name.startsWith('./')) return load(resolve(dirname(path), `${name}.ts`));
      throw Error(`Unexpected import ${name}`);
    };
    runInThisContext(`(function(require,module,exports){${source}\n})`, { filename: path })(requireMock, module, module.exports);
    return module.exports;
  }
  class FakeSocket {
    static OPEN = 1;
    constructor() { this.readyState = 1; this.sent = []; this.listeners = {}; FakeSocket.instance = this; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; }
    emit(message) { this.listeners.message({ data: JSON.stringify(message) }); }
    last(command) { return this.sent.map(value => value.message).findLast(value => value?.command === command); }
  }
  const oldSocket = globalThis.WebSocket, oldLocation = globalThis.location;
  globalThis.WebSocket = FakeSocket; globalThis.location = { protocol: 'http:', host: 'localhost' };
  t.after(() => { for (const hook of hooks) hook?.cleanup?.(); globalThis.WebSocket = oldSocket; globalThis.location = oldLocation; });
  const { DebugPanel } = load(resolve(root, 'DebugPanel.tsx'));
  const props = { projectId: 'p', runtimeId: 'runtime', activePath: 'main.py', breakpoints: [7], onStoppedLine() {} };
  function render() { index = 0; const tree = DebugPanel(props); while (effects.length) effects.shift()(); return tree; }
  function find(node, predicate) {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    if (typeof node.type === 'function') return find(node.type(node.props), predicate);
    for (const child of [node.props?.children].flat(Infinity)) { const found = find(child, predicate); if (found) return found; }
  }
  const button = (tree, title) => find(tree, node => node.type === 'button' && node.props.title === title);
  const status = tree => find(tree, node => node.type === 'span' && String(node.props.className).startsWith('debug-state ')).props.children;
  let tree = render(); await button(tree, 'Start debugging').props.onClick(); tree = render();
  const socket = FakeSocket.instance;
  const dap = message => socket.emit({ type: 'dap', message });
  const reply = (command, success, body) => dap({ type: 'response', command, request_seq: socket.last(command).seq, success, body });
  socket.emit({ type: 'ready', adapter: 'debugpy', language: 'python', sandbox: { kind: 'fixture' } });
  reply('initialize', true);
  socket.emit({ type: 'launch-pending', message: 'Original launch remains unconfirmed.' });
  tree = render(); assert.equal(status(tree), 'connecting');
  assert.ok(find(tree, node => node.type === 'pre' && String(node.props.children).includes('Original launch remains unconfirmed.')));
  dap({ type: 'event', event: 'initialized' });
  reply('setBreakpoints', true, { breakpoints: [{ id: 9, verified: false, message: 'not executable' }] }); reply('configurationDone', true); tree = render();
  assert.ok(find(tree, node => node.type === 'small' && node.props.children === 'Unverified: not executable'));
  dap({ type: 'event', event: 'breakpoint', body: { reason: 'changed', breakpoint: { id: 9, verified: true, line: 8 } } });
  tree = render(); assert.ok(find(tree, node => node.type === 'small' && node.props.children === 'Verified at line 8'));
  assert.equal(status(tree), 'running');
  props.breakpoints = [7, 8]; tree = render();
  reply('setBreakpoints', false); tree = render();
  assert.equal(status(tree), 'running');
  const retry = button(tree, 'Retry rejected breakpoint updates'); assert.ok(retry); retry.props.onClick();
  reply('setBreakpoints', true, { breakpoints: [{ verified: true }, { verified: true }] }); tree = render();
  assert.equal(status(tree), 'running');
  button(tree, 'Pause').props.onClick(); tree = render(); assert.equal(status(tree), 'pausing');
  reply('threads', false); tree = render(); assert.equal(status(tree), 'running');
  button(tree, 'Pause').props.onClick(); tree = render();
  reply('threads', true, { threads: [{ id: 42 }] });
  const pauseId = socket.last('pause').seq;
  dap({ type: 'event', event: 'continued' }); tree = render(); assert.equal(status(tree), 'pausing');
  dap({ type: 'event', event: 'stopped', body: { threadId: 42 } }); tree = render(); assert.equal(status(tree), 'stopped');
  dap({ type: 'response', command: 'pause', request_seq: pauseId, success: false, message: 'late' });
  tree = render(); assert.equal(status(tree), 'stopped');
  reply('threads', true, { threads: [{ id: 42 }] });
  reply('stackTrace', true, { stackFrames: [{ id: 12, name: 'main', line: 7, column: 1, source: { workspacePath: 'main.py' } }] });
  tree = render();
  find(tree, node => node.type === 'input').props.onChange({ target: { value: 'value + 1' } });
  tree = render(); find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(socket.last('evaluate').arguments.frameId, 12);
  reply('evaluate', true, { result: '8' }); tree = render();
  assert.ok(find(tree, node => node.type === 'pre' && node.props.children === '8'));
  button(tree, 'Step over').props.onClick(); tree = render(); assert.equal(status(tree), 'resuming');
  reply('next', false); tree = render(); assert.equal(status(tree), 'stopped');
  find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  const oldEvaluation = socket.last('evaluate').seq;
  dap({ type: 'event', event: 'stopped', body: { threadId: 42 } });
  dap({ type: 'response', command: 'evaluate', request_seq: oldEvaluation, success: true, body: { result: 'stale' } });
  tree = render(); assert.equal(find(tree, node => node.type === 'pre' && node.props.children === 'stale'), undefined);
});
