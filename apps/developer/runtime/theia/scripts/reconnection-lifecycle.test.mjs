import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
const require = createRequire(new URL('../package.json', import.meta.url));
require('reflect-metadata');
let requestSequence = 0;
globalThis.window = { crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++requestSequence).padStart(12,'0')}` }, localStorage: { getItem: () => null }, location: { reload() { assert.fail('must preserve live unsaved editors'); } } };
const { FrontendApplicationConfigProvider } = require('@theia/core/lib/browser/frontend-application-config-provider');
FrontendApplicationConfigProvider.set({ reloadOnReconnect: false });
const { Emitter } = require('@theia/core/lib/common/event');
const { BasicChannel } = require('@theia/core/lib/common/message-rpc/channel');
const { Uint8ArrayReadBuffer, Uint8ArrayWriteBuffer } = require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer');
const { SocketWriteBuffer } = require('@theia/core/lib/common/messaging/socket-write-buffer');
const { RPCProtocolImpl } = require('@theia/plugin-ext/lib/common/rpc-protocol');
const module = { exports: {} };
vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/reconnection-lifecycle.js', import.meta.url), 'utf8'), { module, require, window });
const { negotiateReconnect, createServerRpc } = module.exports;
const tick = () => new Promise(resolve => setImmediate(resolve));

test('negative control: upstream disposed RPC still answers fresh LoggerMain request with missing-handler error', async () => {
  const source = readFileSync(require.resolve('@theia/plugin-ext/lib/hosted/browser/hosted-plugin'), 'utf8');
  const method = source.slice(source.indexOf('    createServerRpc(pluginHostId) {'), source.indexOf('    async updateStoragePath()', source.indexOf('    createServerRpc(pluginHostId) {')));
  const legacy = vm.runInNewContext('({' + method + '}).createServerRpc', {
    channel_1: { BasicChannel }, uint8_array_message_buffer_1: { Uint8ArrayReadBuffer, Uint8ArrayWriteBuffer }, rpc_protocol_1: { RPCProtocolImpl },
  });
  const events = new Emitter();
  const remote = new BasicChannel(() => { const writer = new Uint8ArrayWriteBuffer(); writer.onCommit(message => events.fire({ pluginHostId: 'node', message })); return writer; });
  const host = new RPCProtocolImpl(remote);
  const old = legacy.call({ watcher: { onPostMessageEvent: events.event }, server: { onMessage: (id, bytes) => remote.onMessageEmitter.fire(() => new Uint8ArrayReadBuffer(bytes)) } }, 'node');
  old.set({ id: 'LoggerMain' }, { $log: () => undefined }); old.dispose();
  await assert.rejects(host.getProxy({ id: 'LoggerMain' }).$log('after reconnect'), /no local service handler with id LoggerMain/);
  host.dispose(); remote.onCloseEmitter.fire({ reason: 'test end' }); remote.close(); events.dispose();
});

test('expired transport negotiates one fresh connection, preserves editor references and cancels old requests', async () => {
  const socket = new EventEmitter(), sent = [], listeners = new EventEmitter();
  socket.on = listeners.on.bind(listeners); socket.off = listeners.off.bind(listeners);
  socket.emit = (...args) => sent.push(args);
  socket.disconnect = () => {}; socket.connect = () => queueMicrotask(() => context.currentChannel ? negotiateReconnect.call(context) : socket.emit('initialConnection', 'same-frontend'));
  const channel = new BasicChannel(() => new Uint8ArrayWriteBuffer());
  let closed = 0; channel.onClose(() => closed++);
  const editor = { dirty: true, text: 'unsaved new content', selection: [4, 7] };
  const buffer = new SocketWriteBuffer(); buffer.buffer(new Uint8Array([1, 2]));
  const context = { socket, currentChannel: channel, writeBuffer: buffer, frontendIdProvider: { getId: () => 'same-frontend' }, editor };
  negotiateReconnect.call(context); listeners.emit('reconnect', false, sent[0][2]); await tick();
  assert.deepEqual(sent.map(x => x[0]), ['reconnect', 'initialConnection']);
  assert.equal(closed, 1); assert.equal(context.currentChannel, undefined);
  assert.equal(buffer.disconnectedBuffer, undefined);
  assert.equal(context.editor, editor); assert.equal(editor.text, 'unsaved new content'); assert.equal(editor.dirty, true);
  assert.equal(listeners.listenerCount('reconnect'), 0);
});

test('retained backend connection flushes buffered work without replacing its channel', () => {
  const socket = new EventEmitter(), listeners = new EventEmitter(), sent = [];
  socket.on = listeners.on.bind(listeners); socket.off = listeners.off.bind(listeners); let requestId; socket.emit = (_event, _id, token) => { requestId = token; }; socket.send = bytes => sent.push(bytes);
  const writeBuffer = new SocketWriteBuffer(); writeBuffer.buffer(new Uint8Array([3, 4]));
  const channel = {}; const context = { socket, currentChannel: channel, writeBuffer, frontendIdProvider: { getId: () => 'same' } };
  negotiateReconnect.call(context); listeners.emit('reconnect', true, requestId);
  assert.equal(context.currentChannel, channel); assert.deepEqual([...sent[0]], [3, 4]);
});

test('actual plugin RPC retires old watcher and queued batches; replacement LoggerMain receives each request once', async () => {
  const events = new Emitter(), delivered = [], serverChannel = new BasicChannel(() => {
    const writer = new Uint8ArrayWriteBuffer(); writer.onCommit(message => events.fire({ pluginHostId: 'node', message })); return writer;
  });
  const host = new RPCProtocolImpl(serverChannel);
  const context = { watcher: { onPostMessageEvent: events.event }, server: { onMessage(id, bytes) {
    delivered.push(bytes); serverChannel.onMessageEmitter.fire(() => new Uint8ArrayReadBuffer(bytes));
  } } };
  const old = createServerRpc.call(context, 'node');
  old.set({ id: 'LoggerMain' }, { $log: () => assert.fail('retired handler received a request') });
  const pending = old.getProxy({ id: 'NeverReplies' }).$wait();
  const rejected = assert.rejects(pending, /connection retired/);
  old.dispose(); await rejected; await tick();
  assert.equal(delivered.length, 0, 'old queued batch must not reach new host');
  const fresh = createServerRpc.call(context, 'node'); let count = 0;
  fresh.set({ id: 'LoggerMain' }, { $log: value => { count++; return value; } });
  assert.equal(await host.getProxy({ id: 'LoggerMain' }).$log('saved'), 'saved');
  assert.equal(count, 1);
  fresh.dispose(); host.dispose(); serverChannel.onCloseEmitter.fire({ reason: 'test end' }); serverChannel.close(); events.dispose();
});

test('repeated reconnects retain only the current negotiation listener', () => {
  const socket = new EventEmitter(), listeners = new EventEmitter();
  socket.on = listeners.on.bind(listeners); socket.off = listeners.off.bind(listeners); let requestId; socket.emit = (_event, _id, token) => { requestId = token; };
  const channel = {}, writeBuffer = { flushes: 0, flush() { this.flushes++; } };
  const context = { socket, currentChannel: channel, writeBuffer, frontendIdProvider: { getId: () => 'same' } };
  negotiateReconnect.call(context); negotiateReconnect.call(context);
  assert.equal(listeners.listenerCount('reconnect'), 1);
  listeners.emit('reconnect', true, requestId);
  assert.equal(writeBuffer.flushes, 1); assert.equal(listeners.listenerCount('reconnect'), 0);
});

test('replacing a socket detaches the previous negotiation and ignores its late callback', () => {
  function makeSocket() {
    const events = new EventEmitter();
    return { events, on: events.on.bind(events), off: events.off.bind(events), emit(_event, _id, token) { this.requestId = token; } };
  }
  const oldSocket = makeSocket(), newSocket = makeSocket();
  const channel = {}, writeBuffer = { flushes: 0, flush() { this.flushes++; } };
  const context = { socket: oldSocket, currentChannel: channel, writeBuffer, frontendIdProvider: { getId: () => 'same' } };
  negotiateReconnect.call(context); const late = oldSocket.events.listeners('reconnect')[0];
  context.socket = newSocket; negotiateReconnect.call(context);
  assert.equal(oldSocket.events.listenerCount('reconnect'), 0);
  late(true, oldSocket.requestId); assert.equal(writeBuffer.flushes, 0);
  newSocket.events.emit('reconnect', true, newSocket.requestId); assert.equal(writeBuffer.flushes, 1);
});

test('untagged and earlier replies cannot decide the current reconnect', () => {
  const listeners = new EventEmitter(), requests = [];
  const socket = { on: listeners.on.bind(listeners), off: listeners.off.bind(listeners), emit: (...args) => requests.push(args), disconnect() {}, connect() {} };
  let closes = 0, flushes = 0;
  const channel = { onCloseEmitter: { fire() { closes++; } }, close() {} };
  const context = { socket, currentChannel: channel, writeBuffer: { flush() { flushes++; }, drain() {} }, frontendIdProvider: { getId: () => 'same' } };
  negotiateReconnect.call(context); negotiateReconnect.call(context);
  listeners.emit('reconnect', false); listeners.emit('reconnect', false, requests[0][2]);
  assert.equal(closes, 0); assert.equal(flushes, 0); assert.equal(context.currentChannel, channel);
  listeners.emit('reconnect', true, requests[1][2]); assert.equal(flushes, 1);
});

test('disconnect cancels the outstanding original negotiation', () => {
  const listeners = new EventEmitter(), requests = [];
  const socket = { on: listeners.on.bind(listeners), off: listeners.off.bind(listeners), emit: (...args) => requests.push(args) };
  let flushes = 0; const context = { socket, currentChannel: {}, writeBuffer: { flush() { flushes++; } }, frontendIdProvider: { getId: () => 'same' } };
  negotiateReconnect.call(context); listeners.emit('disconnect'); listeners.emit('reconnect', true, requests[0][2]);
  assert.equal(flushes, 0); assert.equal(listeners.listenerCount('reconnect'), 0); assert.equal(listeners.listenerCount('disconnect'), 0);
});

test('actual Socket.IO server echoes IDs while preserving the legacy boolean reply', async () => {
  const { createServer } = require('node:http');
  const { Server } = require('socket.io');
  const { io } = require('socket.io-client');
  const { WebsocketFrontendConnectionService } = require('@theia/core/lib/node/messaging/websocket-frontend-connection-service');
  require('../ynx-workbench/lib/backend-module'); // The production entry installs the adapter.

  const service = new WebsocketFrontendConnectionService(); service.logger = { info() {} };
  const http = createServer(), server = new Server(http); const clients = [];
  server.on('connection', socket => service.handleConnection(socket, () => {}));
  await new Promise((resolve, reject) => { http.once('error', reject); http.listen(0, '127.0.0.1', resolve); });
  async function query(id, frontendId = 'missing') {
    const client = io(`http://127.0.0.1:${http.address().port}`, { transports: ['websocket'], reconnection: false }); clients.push(client);
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Reconnect test timed out')), 3000);
      client.on('connect_error', error => { clearTimeout(timer); reject(error); });
      client.on('connect', () => id ? client.emit('reconnect', frontendId, id) : client.emit('reconnect', frontendId));
      client.on('reconnect', (...args) => { clearTimeout(timer); resolve(args); });
    });
  }
  try {
    const id = '01234567-89ab-4cde-8fab-0123456789ab';
    assert.deepEqual(await query(id), [false, id]);
    assert.deepEqual(await query(), [false]);
    let connected = 0; const retained = { connect() { connected++; }, disconnect() {} };
    service.connectionsByFrontend.set('existing', retained); service.frontendConnectionTimeout = () => -1;
    assert.deepEqual(await query(id, 'existing'), [true, id]); assert.equal(connected, 1);
    const client = io(`http://127.0.0.1:${http.address().port}`, { transports: ['websocket'], reconnection: false }); clients.push(client);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Production reconnect timed out')), 3000);
      client.on('connect_error', error => { clearTimeout(timer); reject(error); });
      client.on('connect', () => {
        const context = { socket: client, currentChannel: {}, writeBuffer: { flush() { clearTimeout(timer); resolve(); } }, frontendIdProvider: { getId: () => 'existing' } };
        negotiateReconnect.call(context);
      });
    });
    assert.equal(connected, 2);
  } finally { for (const client of clients) client.disconnect(); await new Promise(resolve => server.close(resolve)); }
});

test('owned backend package entry installs the reconnect adapter on the actual Theia service', async () => {
  const { spawnSync } = require('node:child_process');
  const { dirname, resolve } = require('node:path');
  const manifest = require('../ynx-workbench/package.json');
  assert.ok(manifest.theiaExtensions.some(extension => extension.backend === 'lib/backend-module'));
  const backend = require.resolve('../ynx-workbench/lib/backend-module');
  const modules = resolve(dirname(require.resolve('@theia/core/package.json')), '../..');
  const script = `require('reflect-metadata'); const p=require('@theia/core/lib/node/messaging/websocket-frontend-connection-service').WebsocketFrontendConnectionService.prototype; const before=p.handleConnection; const entry=require(process.argv[1]); if (!entry.default || p.handleConnection === before) throw Error('Production backend entry did not install reconnect adapter');`;
  const child = spawnSync(process.execPath, ['-e', script, backend], { env: { ...process.env, NODE_PATH: [modules, process.env.NODE_PATH].filter(Boolean).join(require('node:path').delimiter) }, encoding: 'utf8', timeout: 20000 });
  assert.equal(child.status, 0, child.stderr || child.error?.message);
});
