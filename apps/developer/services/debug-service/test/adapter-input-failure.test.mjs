import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import WebSocket from 'ws';

test('closed adapter input reports unconfirmed delivery without crashing the backend', { timeout: 10000 }, async () => {
  const fixture = fileURLToPath(new URL('./fixtures/closed-adapter-backend.mjs', import.meta.url));
  const backend = fork(fixture, [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const [message] = await once(backend, 'message'), address = `127.0.0.1:${message.port}`, frames = [];
  const socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.py&runtimeId=0123456789abcdef01234567`, 'ynx-code-dap-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const until = async check => { for (let i = 0; i < 400; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('closed adapter fixture timed out'); };
  try {
    await until(() => frames.some(frame => frame.type === 'dap' && frame.message?.event === 'initialized') || backend.exitCode !== null);
    assert.equal(backend.exitCode, null, 'backend exited before the request');
    socket.send(JSON.stringify({ type: 'dap', message: { type: 'request', seq: 5, command: 'launch', arguments: {} } }));
    await until(() => frames.some(frame => frame.code === 'debug_input_unconfirmed') || backend.exitCode !== null);
    assert.equal(backend.exitCode, null, 'backend crashed after the input failure');
    assert.ok(frames.some(frame => frame.code === 'debug_input_unconfirmed'));
    assert.equal(frames.some(frame => frame.type === 'dap' && frame.message?.command === 'launch' && frame.message?.success === true), false);
    await until(() => frames.some(frame => frame.code === 'debug_recovery_required') || backend.exitCode !== null);
    assert.equal(backend.exitCode, null);
    assert.equal(frames.some(frame => frame.type === 'exit'), false);
    const recovery = await fetch(`http://${address}/runtime/debug/recovery?projectId=project`);
    assert.equal((await recovery.json()).state, 'unconfirmed');
  } finally {
    socket.terminate();
    if (backend.exitCode === null && backend.signalCode === null) { const stopped = once(backend, 'exit'); backend.kill('SIGTERM'); await stopped; }
  }
});
