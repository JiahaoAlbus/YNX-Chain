import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { transformSync } from 'esbuild';
import * as Y from 'yjs';
import * as documentApi from '../frontend/src/collaboration/document.ts';
import * as ledgerApi from '../frontend/src/collaboration/update-ledger.ts';
import * as intentApi from '../frontend/src/collaboration/update-intent.ts';

// Executes the compiled component handlers against isolated hooks and sockets;
// this is not a native GUI or a real multi-user session.
test('component retains original receipt while reconnect fails, then resumes only after ready', async () => {
  const slots = [], queued = [], sockets = [], sentUpdates = []; let cursor = 0;
  let allowPrepare, preparedSignal, acknowledgedSignal, allowCheckpoint, checkpointPreparedSignal;
  const prepared = new Promise(resolve => { preparedSignal = resolve; }), acknowledged = new Promise(resolve => { acknowledgedSignal = resolve; }), checkpointPrepared = new Promise(resolve => { checkpointPreparedSignal = resolve; });
  const intentApi = { prepareCollaborationUpdate: async () => { preparedSignal(); await new Promise(resolve => { allowPrepare = resolve; }); }, acknowledgeCollaborationUpdate: async () => { acknowledgedSignal(); }, parseCollaborationUpdateIntents: value => value.operations.map(item => ({ id: item.operationId, digest: item.updateSha256 })) };
  const checkpointApi = { parseCheckpointPreparations: value => value.operations.map(item => item.operationId), prepareCollaborationCheckpoint: async () => { checkpointPreparedSignal(); await new Promise(resolve => { allowCheckpoint = resolve; }); } };
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial }; },
    useEffect(effect, deps) { const i = cursor++, old = slots[i]; if (!old || !deps || deps.some((value, index) => !Object.is(value, old.deps?.[index]))) queued.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; }); },
  };
  class Socket {
    static OPEN = 1;
    constructor() { this.readyState = 1; this.listeners = {}; this.sent = []; sockets.push(this); }
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
    send(raw) { const value = JSON.parse(raw); this.sent.push(value); if (value.type === 'update') sentUpdates.push(value); }
    emit(name, event) { for (const fn of this.listeners[name] || []) fn(event); }
    message(value) { this.emit('message', { data: JSON.stringify(value) }); }
    close() { this.readyState = 3; this.emit('close', { code: 1000 }); }
  }
  const runtime = {
    runtimeHealth: async () => ({}), collaborationAccess: async () => ({ role: 'owner', members: [] }),
    listCollaborationUpdateIntents: async () => ({ operations: [], more: false, completeForLegacyOperations: false }),
    listCollaborationCheckpointPreparations: async () => ({ operations: [], more: false, completeForLegacyOperations: false }),
    lookupCollaborationUpdate: async (_room, id) => { const value = sentUpdates.find(item => item.operationId === id); return { status: 'confirmed', operationId: id, updateSha256: createHash('sha256').update(Buffer.from(value.update, 'base64')).digest('hex') }; },
    lookupCollaborationCheckpoint: async () => ({ status: 'unknown' }),
  };
  const jsx = (type, props) => ({ type, props: props || {} });
  const modules = { react: hooks, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' }, yjs: Y, './document': documentApi, './update-ledger': ledgerApi, './update-intent': intentApi, './checkpoint-recovery': checkpointApi, '../components/ui/button': { Button: 'button' }, '../runtime/client': runtime };
  const path = fileURLToPath(new URL('../frontend/src/collaboration/CollaborationPanel.tsx', import.meta.url));
  const code = transformSync(readFileSync(path, 'utf8'), { loader: 'tsx', format: 'cjs', target: 'node22', jsx: 'automatic' }).code, module = { exports: {} };
  const storage = new Map([['ynx-code-room:project', 'room']]);
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  runInNewContext(`(function(require,module,exports){${code}\n})`, { WebSocket: Socket, localStorage, location: { protocol: 'http:', host: 'localhost' }, crypto: webcrypto, btoa, atob, setTimeout, clearTimeout, console })(name => { assert.ok(modules[name], name); return modules[name]; }, module, module.exports);
  let files = { 'a.txt': 'base' }, tree;
  const render = () => { cursor = 0; tree = module.exports.CollaborationPanel({ projectId: 'project', files, cursor: {}, onRemoteFiles: remote => JSON.stringify(remote) === JSON.stringify(files), onCheckpoint() {}, onAccessChange() {}, onSessionChange() {}, onLeave: async () => {} }); while (queued.length) queued.shift()(); };
  const findButton = label => { let found; const walk = node => { if (!node || typeof node !== 'object') return; if (node.type === 'button' && node.props?.children === label) found = node; for (const child of [node.props?.children].flat(Infinity)) walk(child); }; walk(tree); return found; };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const encoded = content => { const doc = new Y.Doc(); doc.getMap('paths').set('a.txt', true); doc.getText('file:a.txt').insert(0, content); const result = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'); doc.destroy(); return result; };
  render(); await tick(); assert.equal(sockets.length, 1);
  sockets[0].message({ type: 'ready', role: 'owner', clientId: 'first', update: encoded('base') }); render();
  files = { 'a.txt': 'edit' }; render(); await prepared; assert.equal(sentUpdates.length, 0); allowPrepare(); await tick(); assert.equal(sentUpdates.length, 1);
  sockets[0].message({ type: 'error', code: 'collaboration_storage_unconfirmed', message: 'storage unconfirmed' }); render();
  assert.ok(findButton('Check confirmations')); findButton('Check confirmations').props.onClick(); await tick(); await tick(); render();
  assert.ok(findButton('Reconnect after confirmation')); findButton('Reconnect after confirmation').props.onClick(); await acknowledged; await tick(); render(); await tick();
  assert.equal(sockets.length, 2); sockets[1].message({ type: 'error', code: 'collaboration_storage_unconfirmed', message: 'still paused' }); sockets[1].close(); render();
  assert.ok(findButton('Reconnect after confirmation')); assert.equal(sentUpdates.length, 1);
  findButton('Reconnect after confirmation').props.onClick(); await tick(); render(); await tick(); assert.equal(sockets.length, 3);
  sockets[2].message({ type: 'ready', role: 'owner', clientId: 'third', update: encoded('server') }); render();
  assert.equal(files['a.txt'], 'edit'); assert.ok(findButton('Resume when files match')); assert.equal(sentUpdates.length, 1);
  files = { 'a.txt': 'server' }; render(); findButton('Resume when files match').props.onClick(); render();
  assert.equal(findButton('Reconnect after confirmation'), undefined); assert.equal(sentUpdates.length, 1);
  findButton('Checkpoint shared changes').props.onClick(); await checkpointPrepared;
  assert.equal(sockets[2].sent.some(value => value.type === 'checkpoint'), false); allowCheckpoint(); await tick();
  const checkpoint = sockets[2].sent.find(value => value.type === 'checkpoint'); assert.ok(checkpoint);
  sockets[2].message({ type: 'checkpoint', clientId: 'third', operationId: checkpoint.operationId, revision: 2 });
  assert.equal(sockets[2].sent.some(value => value.type === 'checkpoint-receipt' && value.operationId === checkpoint.operationId), true);
  for (const slot of slots) slot?.cleanup?.();
});

test('reopened component stops before connecting when the server retains an original unknown update', async () => {
 const slots = [], queued = []; let cursor = 0, sockets = 0;
 const hooks = {
  useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
  useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial }; },
  useEffect(effect, deps) { const i = cursor++, old = slots[i]; if (!old || !deps || deps.some((value, index) => !Object.is(value, old.deps?.[index]))) queued.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; }); },
 };
 const id = '12345678-1234-4234-8234-123456789abc', digest = 'a'.repeat(64);
 const checkpointId = 'abcdefab-1234-4234-8234-123456789abc';
 const runtime = { runtimeHealth: async () => ({}), collaborationAccess: async () => ({ role: 'owner', members: [] }), listCollaborationUpdateIntents: async () => ({ operations: [{ operationId: id, updateSha256: digest, status: 'unknown' }], more: false, completeForLegacyOperations: false }), listCollaborationCheckpointPreparations: async () => ({ operations: [{ operationId: checkpointId, status: 'unknown' }], more: false, completeForLegacyOperations: false }) };
 const jsx = (type, props) => ({ type, props: props || {} }), modules = { react: hooks, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' }, yjs: Y, './document': documentApi, './update-ledger': ledgerApi, './update-intent': intentApi, './checkpoint-recovery': { parseCheckpointPreparations: value => value.operations.map(item => item.operationId) }, '../components/ui/button': { Button: 'button' }, '../runtime/client': runtime };
 const path = fileURLToPath(new URL('../frontend/src/collaboration/CollaborationPanel.tsx', import.meta.url)), code = transformSync(readFileSync(path, 'utf8'), { loader: 'tsx', format: 'cjs', target: 'node22', jsx: 'automatic' }).code, module = { exports: {} };
 class Socket { static OPEN = 1; constructor() { sockets++; } }
 const localStorage = { getItem: () => 'room', setItem() {}, removeItem() {} };
 runInNewContext(`(function(require,module,exports){${code}\n})`, { WebSocket: Socket, localStorage, location: { protocol: 'http:', host: 'localhost' }, crypto: webcrypto, btoa, atob, setTimeout, clearTimeout, console })(name => { assert.ok(modules[name], name); return modules[name]; }, module, module.exports);
 let tree; const render = () => { cursor = 0; tree = module.exports.CollaborationPanel({ projectId: 'project', files: { 'a.txt': 'local' }, cursor: {}, onRemoteFiles: () => true, onCheckpoint() {}, onAccessChange() {}, onSessionChange() {}, onLeave: async () => {} }); while (queued.length) queued.shift()(); };
 render(); await new Promise(resolve => setImmediate(resolve)); render();
 const nodes = [], walk = node => { if (!node || typeof node !== 'object') return; nodes.push(node); for (const child of [node.props?.children].flat(Infinity)) walk(child); }; walk(tree);
 assert.equal(sockets, 0); assert.ok(nodes.some(node => node.type === 'button' && node.props?.children === 'Check confirmations'));
 assert.ok(nodes.some(node => node.props?.children === 'The checkpoint remains unconfirmed.'));
 assert.ok(nodes.some(node => node.props?.role === 'alert')); for (const slot of slots) slot?.cleanup?.();
});
