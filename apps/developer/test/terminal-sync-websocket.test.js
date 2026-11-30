import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';
import { createTerminalSyncTracker, forgetSynchronizedTerminal, recordTerminalSyncEvent } from '../frontend/src/terminal/admission.ts';

async function sendEvents(events, sync) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  let identity = 'session-a'; const completed = { current: null }, storage = { getItem: () => identity, removeItem: () => { identity = null; } };
  server.on('connection', socket => { for (const event of events) socket.send(JSON.stringify(event)); });
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`), tracker = createTerminalSyncTracker(sync);
  try {
    const result = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('terminal fixture timed out')), 3000);
      client.on('error', error => { clearTimeout(timeout); reject(error); });
      client.on('message', raw => {
        const event = JSON.parse(String(raw));
        recordTerminalSyncEvent(tracker, event);
        if (event.type === 'exit') void tracker.finish().then(() => {
          forgetSynchronizedTerminal(storage, 'terminal', 'session-a', completed);
          clearTimeout(timeout); resolve('stopped');
        }, error => { clearTimeout(timeout); resolve(error.message); });
      });
    });
    return { result, identity };
  } finally {
    client.close();
    await new Promise(resolve => server.close(resolve));
  }
}

test('a real socket conflict followed by exit retains the original terminal identity', async () => {
  const value = await sendEvents([{ type: 'workspace-sync-conflict', code: 'revision_conflict' }, { type: 'exit' }], async () => {});
  assert.match(value.result, /unconfirmed/);
  assert.equal(value.identity, 'session-a');
});

test('a real socket exit waits for successful workspace adoption', async () => {
  let release, markObserved; const commit = new Promise(resolve => { release = resolve; }), observed = new Promise(resolve => { markObserved = resolve; });
  const run = sendEvents([{ type: 'workspace-synced', revision: 2 }, { type: 'exit' }], async revision => { assert.equal(revision, 2); markObserved(); await commit; });
  await Promise.race([observed, run.then(() => { throw Error('synchronization did not start'); })]);
  let completed = false; void run.then(() => { completed = true; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(completed, false);
  release(); const value = await run;
  assert.equal(value.result, 'stopped'); assert.equal(value.identity, null);
});
