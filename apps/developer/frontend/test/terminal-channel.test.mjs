import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { assertTerminalInputHandoff, createTerminalChannel, createTerminalConnectionState, suspendTerminalInput } from '../src/terminal/channel.ts';
import { assertStoredTerminalInputHandoff, assertStoredTerminalInputSeal, createInputReceiptStore, recordTerminalInputSeal } from '../src/terminal/input-receipts.ts';
import { pendingRuntimeTerminalStops, retainUnconfirmedTerminalRecovery, stopRuntimeTerminal } from '../src/terminal/admission.ts';
import { createTerminalService } from '../../services/terminal-service/src/service.mjs';

test('closing a connection does not hide an earlier recovery error', () => {
  const failed = createTerminalConnectionState();
  assert.equal(failed.requireRecovery(), 'recovery');
  assert.equal(failed.closed(), 'recovery');
  assert.equal(createTerminalConnectionState().closed(), 'detached');
});

test('stopping or recovery suspends input and prevents late admission', () => {
  const frames = [], channel = createTerminalChannel({ readyState: 1, send: frame => frames.push(JSON.parse(frame)) });
  const terminal = { options: { disableStdin: false } }, state = createTerminalConnectionState();
  channel.admit(true); assert.equal(channel.input('once'), true);
  assert.equal(state.beginStop(), 'stopping');
  assert.equal(suspendTerminalInput(channel, terminal), 1);
  assert.equal(terminal.options.disableStdin, true);
  assert.equal(channel.input('must not send'), false);
  assert.equal(state.canAdmitInput(), false);
  assert.equal(state.stopFailed(), 'recovery'); assert.equal(state.canAdmitInput(), false);
  assert.throws(() => assertTerminalInputHandoff(channel), /handoff is unconfirmed/);
  assert.throws(() => assertTerminalInputHandoff(null), /handoff is unconfirmed/);
  assert.equal(channel.accepted(1), true); assert.doesNotThrow(() => assertTerminalInputHandoff(channel));
  assert.deepEqual(frames.map(value => value.data), ['once']);
});

test('input seal blocks new frames and requires the original session identity', async () => {
  const frames = [], socket = { readyState: 1, send: frame => frames.push(JSON.parse(frame)) };
  const channel = createTerminalChannel(socket), session = '00000000-0000-4000-8000-000000000001', token = '10000000-0000-4000-8000-000000000001';
  channel.admit(true, undefined, true); channel.input('before');
  const sealing = channel.seal(session);
  assert.equal(channel.input('after'), false); assert.deepEqual(frames.map(value => value.type), ['input', 'seal-input']);
  assert.equal(channel.accepted(1), true); assert.equal(channel.sealed(session, token), true);
  assert.equal(await sealing, token); assert.doesNotThrow(() => assertTerminalInputHandoff(channel));
  const other = createTerminalChannel(socket); other.admit(true, undefined, true);
  const invalid = other.seal(session); assert.equal(other.sealed('different', token), false);
  await assert.rejects(invalid, /identity is invalid/);
});

test('an uncertain input seal can accept its late receipt and retry without input replay', async () => {
  let attempts = 0;
  const socket = { readyState: 1, send() { if (++attempts === 1) throw Error('send outcome unknown'); } }, channel = createTerminalChannel(socket);
  const session = '00000000-0000-4000-8000-000000000001', token = '10000000-0000-4000-8000-000000000001';
  channel.admit(true, undefined, true);
  await assert.rejects(channel.seal(session), /unconfirmed/);
  assert.equal(channel.input('not resent'), false); assert.equal(channel.sealed(session, token), true);
  assert.equal(await channel.seal(session), token); assert.equal(attempts, 1);
  await assert.rejects(channel.seal('different'), /unavailable/);
});

test('reattachment requires acknowledged input and freezes further writes', async () => {
  const frames = [], socket = { readyState: 1, send: frame => frames.push(JSON.parse(frame)) }, channel = createTerminalChannel(socket);
  const session = '00000000-0000-4000-8000-000000000001', token = '10000000-0000-4000-8000-000000000001';
  channel.admit(true, undefined, true, true); channel.input('before');
  await assert.rejects(channel.prepareReattach(session), /must be confirmed/);
  channel.accepted(1); const preparing = channel.prepareReattach(session);
  assert.equal(channel.input('after'), false); assert.equal(frames.at(-1).type, 'prepare-reattach');
  assert.equal(channel.reattachPrepared(session, token), true); assert.equal(await preparing, token);
  const stale = createTerminalChannel(socket); stale.admit(true, undefined, true, true);
  const bad = stale.prepareReattach(session); assert.equal(stale.reattachPrepared('different', token), false);
  await assert.rejects(bad, /identity is invalid/);
});

test('an unconfirmed reattachment can reuse a late original response on the same socket', async () => {
  let attempts = 0;
  const socket = { readyState: 1, send() { if (++attempts === 1) throw Error('write outcome unknown'); } }, channel = createTerminalChannel(socket);
  const session = '00000000-0000-4000-8000-000000000001', token = '10000000-0000-4000-8000-000000000001';
  channel.admit(true, undefined, true, true);
  await assert.rejects(channel.prepareReattach(session), /unconfirmed/);
  assert.equal(channel.canRetryReattach(), true); assert.equal(channel.input('not resent'), false);
  assert.equal(channel.reattachPrepared(session, token), true);
  assert.equal(await channel.prepareReattach(session), token); assert.equal(attempts, 1);
  channel.detach(); assert.equal(channel.canRetryReattach(), false);
});

test('independent stop requires an existing clean receipt record for the original session', () => {
  const values = new Map(), storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const key = 'ynx-code-terminal:project:local', session = '00000000-0000-4000-8000-000000000001';
  const record = `${key}:input:${session}`, receipts = createInputReceiptStore(storage, record, session);
  assert.throws(() => assertStoredTerminalInputHandoff(storage, key, session), /unknown/);
  const initial = receipts.read(); receipts.write(initial, initial);
  assert.doesNotThrow(() => assertStoredTerminalInputHandoff(storage, key, session));
  const pending = { ...initial, nextInputId: 2, pending: [1] }; receipts.write(pending, initial);
  assert.throws(() => assertStoredTerminalInputHandoff(storage, key, session), /unconfirmed/);
  assert.throws(() => assertStoredTerminalInputHandoff(storage, key, '00000000-0000-4000-8000-000000000002'), /unknown/);
  receipts.write({ ...pending, pending: [] }, pending);
  assert.doesNotThrow(() => assertStoredTerminalInputHandoff(storage, key, session));
  storage.setItem(record, '{'); assert.throws(() => assertStoredTerminalInputHandoff(storage, key, session), /invalid/);
  assert.equal(storage.getItem(record), '{');
});

test('independent stop requires the original persisted seal and matching receipt', () => {
  const values = new Map(), storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const key = 'ynx-code-terminal:project:local', session = '00000000-0000-4000-8000-000000000001', seal = '10000000-0000-4000-8000-000000000001';
  assert.throws(() => assertStoredTerminalInputSeal(storage, key, session, { inputSeal: seal }), /unconfirmed/);
  recordTerminalInputSeal(storage, key, session, seal);
  assert.doesNotThrow(() => assertStoredTerminalInputSeal(storage, key, session, { inputSeal: seal }));
  assert.throws(() => assertStoredTerminalInputSeal(storage, key, session, { inputSeal: '20000000-0000-4000-8000-000000000001' }), /does not match/);
  assert.throws(() => recordTerminalInputSeal(storage, key, session, '20000000-0000-4000-8000-000000000001'), /changed/);
  assert.doesNotThrow(() => assertStoredTerminalInputSeal(storage, key, session, { inputSeal: seal }));
});

test('disconnect cannot turn a pending or completed stop back into a detached session', () => {
  const state = createTerminalConnectionState();
  assert.equal(state.canCompleteFromExit(), true);
  assert.equal(state.beginStop(), 'stopping'); assert.equal(state.beginStop(), null); assert.equal(state.closed(), 'stopping'); assert.equal(state.canCompleteFromExit(), false);
  assert.equal(state.completed(), 'stopped'); assert.equal(state.canCompleteFromExit(), false); assert.equal(state.closed(), 'stopped');
  const failed = createTerminalConnectionState(); failed.beginStop();
  assert.equal(failed.requireRecovery(), 'stopping'); assert.equal(failed.beginStop(), null);
  assert.equal(failed.stopFailed(), 'recovery'); assert.equal(failed.closed(), 'recovery'); assert.equal(failed.canCompleteFromExit(), false);
  assert.equal(failed.beginStop(), 'stopping');
});

test('a real recovering terminal stays in recovery after its reconnect socket closes', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-recovery-state-'));
  const terminal = createTerminalService({ root, ownerForRequest: () => 'owner-a',
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }), put: () => { throw Error('unexpected write'); } },
    containerTerminalBroker: { async openTerminal() { return {
      launch: { command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: root, env: process.env, sandbox: { kind: 'fixture' } },
      assertStopped: async () => {}, collect: async () => { throw Error('fixture collection unavailable'); }, release: async () => {},
    }; } } });
  const server = createServer((request, response) => { void terminal.handler(request, response); }); server.on('upgrade', terminal.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, base = `ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, frames = [];
  const socket = new WebSocket(base, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  let reconnect;
  const until = async check => { for (let n = 0; n < 300; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('terminal recovery timed out'); };
  try {
    await until(() => frames.some(frame => frame.type === 'ready'));
    const id = frames.find(frame => frame.type === 'ready').sessionId;
    const response = await fetch(`http://${address}/runtime/terminals/${id}`, { method: 'DELETE' }); assert.equal(response.status, 503);
    const state = createTerminalConnectionState(); let status;
    reconnect = new WebSocket(`${base}&sessionId=${id}`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
    reconnect.on('error', () => {});
    reconnect.on('message', raw => { const value = JSON.parse(String(raw)); if (value.type === 'error') status = state.requireRecovery(); });
    reconnect.on('close', () => { status = state.closed(); });
    await until(() => reconnect.readyState === WebSocket.CLOSED);
    assert.equal(status, 'recovery'); assert.equal(terminal.status().recoveryRequired, 1);
  } finally {
    socket.terminate(); reconnect?.terminate(); await terminal.close().catch(() => {}); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});

test('explicit unverified stop ends the real terminal but retains its original recovery', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-retained-stop-')); let released = false;
  const terminal = createTerminalService({ root, ownerForRequest: () => 'owner-a', workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }), put: () => ({ revision: 2 }) },
    containerTerminalBroker: { async openTerminal() { return { launch: { command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: root, env: process.env, sandbox: { kind: 'fixture' } }, assertStopped: async () => {}, collect: async () => ({ files: {}, folders: [] }), release: async () => { released = true; } }; } } });
  const server = createServer((request, response) => { void terminal.handler(request, response); }); server.on('upgrade', terminal.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const values = new Map(), storage = { get length() { return values.size; }, key: i => [...values.keys()][i] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const until = async check => { for (let n = 0; n < 300; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('terminal stop timed out'); };
  try {
    await until(() => frames.some(value => value.type === 'ready'));
    const session = { sessionId: frames.find(value => value.type === 'ready').sessionId, runtimeId: '0123456789abcdef01234567' };
    storage.setItem(`ynx-code-terminal:project:${session.runtimeId}`, session.sessionId);
    await assert.rejects(stopRuntimeTerminal(storage, 'project', session, () => {}, async id => { const response = await fetch(`http://${address}/runtime/terminals/${id}`, { method: 'DELETE' }); assert.equal(response.status, 200); return response.json(); }, async () => ({ revision: 2 }), async () => {}, retainUnconfirmedTerminalRecovery), /handoff is unconfirmed/);
    assert.equal(released, true); assert.equal(terminal.status().active, 0);
    assert.equal(storage.getItem(`ynx-code-terminal:project:${session.runtimeId}`), session.sessionId);
    assert.equal(pendingRuntimeTerminalStops(storage, 'project')[0].sessionId, session.sessionId);
  } finally {
    socket.terminate(); await terminal.close().catch(() => {}); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});

test('a real pending stop stays recoverable across disconnect and a failed merge', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-stop-state-')); let proceed, collecting = false, collections = 0, writes = 0;
  const gate = new Promise(resolve => { proceed = resolve; });
  const terminal = createTerminalService({ root, ownerForRequest: () => 'owner-a',
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }), put: () => { writes++; return { revision: 2 }; } },
    containerTerminalBroker: { async openTerminal() { return {
      launch: { command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: root, env: process.env, sandbox: { kind: 'fixture' } },
      assertStopped: async () => {}, collect: async () => { collecting = true; collections++; await gate; return { files: {}, folders: [] }; }, release: async () => {},
    }; } } });
  const server = createServer((request, response) => { void terminal.handler(request, response); }); server.on('upgrade', terminal.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], state = createTerminalConnectionState();
  const socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const until = async check => { for (let n = 0; n < 300; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('terminal stop timed out'); };
  try {
    await until(() => frames.some(frame => frame.type === 'ready'));
    const id = frames.find(frame => frame.type === 'ready').sessionId;
    assert.equal(state.beginStop(), 'stopping');
    const values = new Map(), storage = { get length() { return values.size; }, key: index => [...values.keys()][index] ?? null, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
    const events = []; let failMerge = true;
    const run = () => stopRuntimeTerminal(storage, 'project', { sessionId: id, runtimeId: '0123456789abcdef01234567' }, (_id, value) => events.push(['pending', value]), async original => {
      const response = await fetch(`http://${address}/runtime/terminals/${original}`, { method: 'DELETE' });
      if (!response.ok) throw Error('stop failed'); return response.json();
    }, async () => ({ revision: 2 }), async revision => { events.push(['sync', revision]); if (failMerge) throw Error('fixture merge conflict'); }, () => events.push(['complete']));
    const stopping = run();
    await until(() => collecting); socket.terminate(); await until(() => socket.readyState === WebSocket.CLOSED);
    assert.equal(state.closed(), 'stopping'); assert.equal(state.beginStop(), null); assert.equal(pendingRuntimeTerminalStops(storage, 'project')[0].sessionId, id);
    proceed(); await assert.rejects(stopping, /merge conflict/); assert.equal(pendingRuntimeTerminalStops(storage, 'project')[0].sessionId, id);
    assert.equal(state.stopFailed(), 'recovery'); assert.equal(state.beginStop(), 'stopping');
    failMerge = false; await run(); assert.deepEqual(pendingRuntimeTerminalStops(storage, 'project'), []);
    assert.equal(collections, 1); assert.equal(writes, 1);
    assert.deepEqual(events, [['pending', true], ['sync', 2], ['pending', true], ['sync', 2], ['complete'], ['pending', false]]);
    assert.equal(state.completed(), 'stopped'); assert.equal(state.closed(), 'stopped');
  } finally {
    proceed(); socket.terminate(); await terminal.close().catch(() => {}); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});

test('terminal input and dimensions wait for the original session to be admitted', () => {
  const frames = [], socket = { readyState: 1, send: frame => frames.push(JSON.parse(frame)) };
  const channel = createTerminalChannel(socket);
  assert.equal(channel.input('before-ready'), false);
  assert.equal(channel.resize(120, 35), false);
  assert.deepEqual(frames, []);
  channel.admit();
  assert.equal(channel.resize(120, 35), true);
  assert.equal(channel.input('after-ready'), true);
  assert.deepEqual(frames, [{ type: 'resize', cols: 120, rows: 35 }, { type: 'input', data: 'after-ready' }]);
  socket.readyState = 2;
  assert.equal(channel.input('closing'), false);
  socket.readyState = 1;
  channel.detach();
  assert.equal(channel.input('detached'), false);
  assert.equal(frames.length, 2);
});

test('terminal dimensions stay within the service limits', () => {
  const frames = [], socket = { readyState: 1, send: frame => frames.push(JSON.parse(frame)) };
  const channel = createTerminalChannel(socket); channel.admit();
  assert.equal(channel.resize(5, 3), true);
  assert.equal(channel.resize(900, 500), true);
  assert.equal(channel.resize(NaN, 10), false);
  assert.deepEqual(frames, [{ type: 'resize', cols: 20, rows: 5 }, { type: 'resize', cols: 400, rows: 200 }]);
});

test('large pasted input is split without exceeding the websocket frame limit', () => {
  const frames = [], socket = { readyState: 1, send: frame => frames.push(frame) };
  const channel = createTerminalChannel(socket); channel.admit();
  const original = 'x'.repeat(8191) + '😀' + '\u0000'.repeat(10000) + '世界'.repeat(20000);
  assert.equal(channel.input(original), true);
  assert.ok(frames.length > 1);
  assert.ok(frames.every(frame => Buffer.byteLength(frame) <= 64 * 1024));
  const chunks = frames.map(frame => JSON.parse(frame).data);
  assert.equal(chunks.join(''), original);
  assert.ok(chunks.every(chunk => !/[\uD800-\uDBFF]$/.test(chunk) && !/^[\uDC00-\uDFFF]/.test(chunk)));
});

test('disconnect during a large paste does not resend the delivered prefix', () => {
  const frames = [], socket = { readyState: 1, send(frame) { frames.push(JSON.parse(frame)); this.readyState = 2; } };
  const channel = createTerminalChannel(socket); channel.admit();
  assert.equal(channel.input('a'.repeat(20000)), false);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].data.length, 8192);
});

test('input receipts clear only the matching queued handoff; older services remain usable', () => {
  const frames = [], socket = { readyState: 1, send: frame => frames.push(JSON.parse(frame)) };
  const channel = createTerminalChannel(socket); channel.admit(true);
  assert.equal(channel.input('first'), true); assert.equal(channel.input('second'), true);
  assert.deepEqual(frames.map(frame => frame.inputId), [1, 2]);
  assert.equal(channel.accepted(2), true); assert.equal(channel.accepted(2), false);
  assert.equal(channel.detach(), 1);
  const older = createTerminalChannel(socket); older.admit(false);
  assert.equal(older.input('legacy'), true); assert.deepEqual(frames.at(-1), { type: 'input', data: 'legacy' });
  assert.equal(older.detach(), 1);
});

test('unconfirmed input identifiers survive a page reload without storing or resending text', () => {
  const values = new Map(), storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const store = () => createInputReceiptStore(storage, 'per-tab-record', 'original-session');
  const sent = [], socket = { readyState: 1, send: frame => sent.push(JSON.parse(frame)) };
  const first = createTerminalChannel(socket); assert.equal(first.admit(true, store()), 0);
  assert.equal(first.input('private terminal input'), true);
  assert.equal(first.detach(), 1);
  assert.doesNotMatch(values.get('per-tab-record'), /private terminal input/);
  const reloaded = createTerminalChannel(socket); assert.equal(reloaded.admit(true, store()), 1);
  assert.equal(sent.length, 1);
  assert.equal(reloaded.input('new input'), true);
  assert.deepEqual(sent.map(frame => frame.inputId), [1, 2]);
  assert.equal(reloaded.accepted(2), true);
  assert.equal(reloaded.detach(), 1);
  assert.deepEqual(store().read().pending, [1]);
});

test('failed or invalid receipt storage cannot send input or erase unknown receipts', () => {
  let raw = null, fail = false;
  const storage = { getItem: () => raw, setItem: (_key, value) => { if (fail) throw Error('quota'); raw = value; } };
  const store = createInputReceiptStore(storage, 'per-tab-record', 'original-session');
  const sent = [], socket = { readyState: 1, send: frame => sent.push(JSON.parse(frame)) };
  const channel = createTerminalChannel(socket); channel.admit(true, store);
  fail = true; assert.throws(() => channel.input('not sent'), /quota/); assert.equal(sent.length, 0);
  fail = false; assert.equal(channel.input('original'), true); const before = raw;
  fail = true; assert.throws(() => channel.accepted(1), /quota/); assert.equal(raw, before); assert.equal(channel.detach(), 1);
  raw = '{"version":1,"sessionId":"other","nextInputId":2,"pending":[1],"legacyUnknown":false}';
  const invalid = createTerminalChannel(socket); assert.throws(() => invalid.admit(true, store), /invalid/); assert.equal(invalid.input('not sent'), false);
});

test('a stale channel cannot overwrite another channel\'s unconfirmed input', () => {
  const values = new Map(), storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const store = () => createInputReceiptStore(storage, 'per-tab-record', 'original-session');
  const firstFrames = [], secondFrames = [];
  const first = createTerminalChannel({ readyState: 1, send: frame => firstFrames.push(frame) });
  const second = createTerminalChannel({ readyState: 1, send: frame => secondFrames.push(frame) });
  first.admit(true, store()); second.admit(true, store());
  assert.equal(first.input('original'), true); const original = values.get('per-tab-record');
  assert.throws(() => second.input('replacement'), /changed/i);
  assert.equal(secondFrames.length, 0); assert.equal(values.get('per-tab-record'), original);
  assert.deepEqual(store().read().pending, [1]);
});

test('a late receipt cannot erase another channel\'s newer pending input', () => {
  const values = new Map(), storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const store = () => createInputReceiptStore(storage, 'per-tab-record', 'original-session');
  const socket = { readyState: 1, send() {} }, first = createTerminalChannel(socket), second = createTerminalChannel(socket);
  first.admit(true, store()); first.input('first');
  second.admit(true, store()); second.input('second');
  assert.throws(() => first.accepted(1), /changed/i);
  assert.deepEqual(store().read().pending, [1, 2]);
  assert.equal(second.accepted(2), true);
  assert.deepEqual(store().read().pending, [1]);
});

test('a delayed real WebSocket terminal receives input only after ready', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-channel-')); let proceed, started = 0;
  const gate = new Promise(resolve => { proceed = resolve; });
  const terminal = createTerminalService({ root, ownerForRequest: () => 'owner-a',
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }), put: () => ({ revision: 2 }) },
    containerTerminalBroker: { async openTerminal() { started++; await gate; return {
      launch: { command: process.execPath, args: ['-e', 'process.stdin.on("data", d => process.stdout.write("INPUT:" + d));setTimeout(()=>process.exit(0),3000)'], cwd: root, env: process.env, sandbox: { kind: 'fixture' } },
      assertStopped: async () => {}, collect: async () => ({ files: {}, folders: [] }), release: async () => {},
    }; } } });
  const server = createServer(); server.on('upgrade', terminal.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [];
  const socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const channel = createTerminalChannel(socket);
  socket.on('message', raw => { const value = JSON.parse(String(raw)); if (value.type === 'input-accepted') channel.accepted(value.inputId); if (value.type === 'input-sealed') channel.sealed(value.sessionId, value.inputSeal); });
  const until = async check => { for (let n = 0; n < 300; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('terminal response timed out'); };
  try {
    await until(() => started === 1 && socket.readyState === WebSocket.OPEN);
    assert.equal(channel.input('EARLY\n'), false); assert.equal(channel.resize(120, 35), false);
    proceed(); await until(() => frames.some(frame => frame.type === 'ready'));
    const ready = frames.find(frame => frame.type === 'ready');
    assert.equal(ready.inputSealSupported, true);
    channel.admit(true, undefined, true); assert.equal(channel.resize(5, 3), true); assert.equal(channel.resize(900, 500), true); assert.equal(channel.resize(120, 35), true); assert.equal(channel.input('AFTER\n'), true);
    await until(() => frames.some(frame => frame.type === 'output' && frame.data.includes('INPUT:AFTER')));
    assert.equal(frames.some(frame => frame.type === 'output' && frame.data.includes('EARLY')), false);
    assert.equal(frames.some(frame => frame.code === 'invalid_terminal_message'), false);
    const seal = await channel.seal(ready.sessionId);
    assert.match(seal, /^[0-9a-f-]{36}$/); assert.equal(channel.input('AFTER-SEAL\n'), false); assert.doesNotThrow(() => assertTerminalInputHandoff(channel));
    socket.send(JSON.stringify({ type: 'close' })); await until(() => frames.some(frame => frame.type === 'exit'));
    assert.ok(frames.some(frame => frame.type === 'workspace-synced'));
  } finally {
    proceed(); channel.detach(); socket.terminate(); await terminal.close().catch(() => {});
    await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});

test('real terminal channel hands off and stops the same process with an input seal', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-handoff-channel-'));
  const terminal = createTerminalService({ root, ownerForRequest: () => 'owner-a',
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }), put: () => ({ revision: 2 }) },
    containerTerminalBroker: { async openTerminal() { return { launch: { command: process.execPath, args: ['-e', 'process.stdin.on("data",d=>process.stdout.write("INPUT:"+d));setInterval(()=>{},1000)'], cwd: root, env: process.env, sandbox: { kind: 'fixture' } }, assertStopped: async () => {}, collect: async () => ({ files: {}, folders: [] }), release: async () => {} }; } } });
  const server = createServer((request, response) => { void terminal.handler(request, response); }); server.on('upgrade', terminal.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, url = `ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, headers = { origin: `http://${address}` };
  const frames = [], first = new WebSocket(url, 'ynx-code-terminal-v1', { headers }); first.on('error', () => {});
  const channel = createTerminalChannel(first);
  first.on('message', raw => { const value = JSON.parse(String(raw)); frames.push(value); if (value.type === 'input-accepted') channel.accepted(value.inputId); if (value.type === 'reattach-prepared') channel.reattachPrepared(value.sessionId, value.handoff); });
  let second;
  const until = async check => { for (let n = 0; n < 300; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('terminal handoff timed out'); };
  try {
    await until(() => frames.some(value => value.type === 'ready'));
    const ready = frames.find(value => value.type === 'ready'); channel.admit(true, undefined, true, true);
    assert.equal(channel.input('before\n'), true); await until(() => frames.some(value => value.type === 'input-accepted' && value.inputId === 1));
    const handoff = await channel.prepareReattach(ready.sessionId);
    const later = []; second = new WebSocket(`${url}&sessionId=${ready.sessionId}&handoff=${handoff}`, 'ynx-code-terminal-v1', { headers }); second.on('error', () => {});
    const next = createTerminalChannel(second);
    second.on('message', raw => { const value = JSON.parse(String(raw)); later.push(value); if (value.type === 'input-accepted') next.accepted(value.inputId); if (value.type === 'input-sealed') next.sealed(value.sessionId, value.inputSeal); });
    await until(() => later.some(value => value.type === 'ready')); assert.equal(later.find(value => value.type === 'ready').historyContinued, true);
    next.admit(true, undefined, true, true); assert.equal(next.input('after\n'), true);
    await until(() => later.some(value => value.type === 'input-accepted' && value.inputId === 1));
    const seal = await next.seal(ready.sessionId); assert.doesNotThrow(() => assertTerminalInputHandoff(next));
    const stopped = await fetch(`http://${address}/runtime/terminals/${ready.sessionId}`, { method: 'DELETE' });
    assert.equal(stopped.status, 200); assert.equal((await stopped.json()).inputSeal, seal);
  } finally {
    first.terminate(); second?.terminate(); await terminal.close().catch(() => {}); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});

test('large paste reaches a real terminal without closing its websocket', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-large-input-'));
  const program = 'let n=0;process.stdin.setRawMode(true);process.stdout.write("INPUT_READY");process.stdin.on("data",d=>{n+=d.length;if(n>=70000){process.stdout.write("COUNT:"+n);}});setTimeout(()=>process.exit(0),6000)';
  const terminal = createTerminalService({ root, ownerForRequest: () => 'owner-a',
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }), put: () => ({ revision: 2 }) },
    containerTerminalBroker: { async openTerminal() { return {
      launch: { command: process.execPath, args: ['-e', program], cwd: root, env: process.env, sandbox: { kind: 'fixture' } },
      assertStopped: async () => {}, collect: async () => ({ files: {}, folders: [] }), release: async () => {},
    }; } } });
  const server = createServer(); server.on('upgrade', terminal.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [];
  const socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const channel = createTerminalChannel(socket);
  socket.on('message', raw => { const value = JSON.parse(String(raw)); if (value.type === 'input-accepted') channel.accepted(value.inputId); });
  const until = async check => { for (let n = 0; n < 500; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('terminal response timed out'); };
  try {
    await until(() => frames.some(frame => frame.type === 'ready') && frames.some(frame => frame.type === 'output' && frame.data.includes('INPUT_READY')));
    assert.equal(frames.find(frame => frame.type === 'ready').inputReceipts, true);
    channel.admit(true); assert.equal(channel.input('a'.repeat(70000)), true);
    await until(() => frames.some(frame => frame.type === 'output' && frame.data.includes('COUNT:70000')));
    await until(() => frames.filter(frame => frame.type === 'input-accepted').length === 9);
    assert.equal(channel.detach(), 0);
    assert.equal(socket.readyState, WebSocket.OPEN);
    socket.send(JSON.stringify({ type: 'close' })); await until(() => frames.some(frame => frame.type === 'exit'));
    assert.ok(frames.some(frame => frame.type === 'workspace-synced'));
  } finally {
    channel.detach(); socket.terminate(); await terminal.close().catch(() => {});
    await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});
