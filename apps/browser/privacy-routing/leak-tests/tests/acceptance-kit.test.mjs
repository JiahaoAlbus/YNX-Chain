import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import vm from 'node:vm';
import { startPublicNonceFixture } from '../public-nonce-fixture.mjs';
import { createStreamingAcceptanceFlows } from '../acceptance-kit/streaming-flows.mjs';
import { buildInFlightAcceptanceBootstrap } from '../acceptance-kit/bootstrap.mjs';
import { driveInFlightFault } from '../acceptance-kit/fault-sequence.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const digest = data => createHash('sha256').update(data).digest('hex');
const origins = ['https://p05-a.trycloudflare.com', 'https://p05-b.trycloudflare.com'];
const runID = 'acceptance-new-delta';
function pureFlows() {
  const records = [];
  const flows = createStreamingAcceptanceFlows({ runID, prefix: `/ynx-route-probe/${runID}`, nonce: 'a'.repeat(32), origins: () => origins, record: value => records.push(value), tickMilliseconds: 5, chunks: 4 });
  return { flows, records };
}
class Reply extends EventEmitter {
  headers; status; bytes = []; destroyed = false; writableNeedDrain = false;
  writeHead(status, headers) { this.status = status; this.headers = headers; return this; }
  write(bytes) { this.bytes.push(Buffer.from(bytes)); this.emit('chunk'); return true; }
  end(bytes) { if (bytes) this.write(bytes); this.emit('end'); this.destroy(); }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('close'); } }
}

test('new streaming payload completes by exact bytes/hash or preserves an interrupted incomplete state', async () => {
  const { flows, records } = pureFlows();
  const manifest = flows.manifest(), full = new Reply();
  const ended = once(full, 'end');
  assert.equal(flows.http({ method: 'GET' }, full, new URL('https://x' + manifest.paths.streamDownload), 'baseline-stream-download'), true);
  await ended;
  assert.equal(Buffer.concat(full.bytes).length, manifest.stream.bytes);
  assert.equal(digest(Buffer.concat(full.bytes)), manifest.stream.sha256);
  const partial = new Reply(), first = once(partial, 'chunk');
  flows.http({ method: 'GET' }, partial, new URL('https://x' + manifest.paths.streamDownload), 'fault-stream-download');
  await first; partial.destroy(); await pause(20); flows.close();
  assert.equal(partial.bytes.length, 1);
  assert.equal(records.some(x => x.kind === 'stream-completed' && x.probeID === 'fault-stream-download'), false);
  assert.equal(records.find(x => x.kind === 'stream-closed' && x.probeID === 'fault-stream-download').completed, false);
});

test('redirect corpus binds exact same/cross origins and supplies HTTP downgrade as a negative, without following any destination', () => {
  const { flows, records } = pureFlows(), manifest = flows.manifest();
  for (const [path, expected] of [[manifest.paths.sameOriginRedirect, origins[0]], [manifest.paths.crossOriginRedirect, origins[1]], [manifest.paths.downgradeRedirect, origins[0].replace('https:', 'http:')]]) {
    const response = new Reply();
    assert.equal(flows.http({ headers: { host: new URL(origins[0]).host } }, response, new URL(origins[0] + path), 'baseline-redirect'), true);
    assert.equal(response.status, 302); assert.equal(response.headers.location, expected + `/ynx-route-probe/${runID}/download?probe=baseline-redirect`);
  }
  const missing = createStreamingAcceptanceFlows({ runID, prefix: `/ynx-route-probe/${runID}`, nonce: 'a'.repeat(32), origins: () => [origins[0]], record() {} });
  const response = new Reply(); missing.http({ headers: { host: new URL(origins[0]).host } }, response, new URL(origins[0] + manifest.paths.crossOriginRedirect), 'baseline-cross');
  assert.equal(response.status, 409); assert.equal(missing.manifest().crossOriginAvailable, false);
  assert.equal(records.length, 3); flows.close(); missing.close();
});

test('new opt-in routes run only over owned loopback and preserve old manifest; actual partial download and long WSS close cleanly', async t => {
  const fixture = await startPublicNonceFixture({ runID, acceptanceStreams: true, lifetimeSeconds: 10 });
  t.after(() => fixture.close()); fixture.registerPublicOrigins(origins);
  const manifest = fixture.manifest();
  assert.equal(manifest.schema, 'P05_PUBLIC_NONCE_FIXTURE_V1'); assert.equal(manifest.publicFixture.nonce, runID);
  assert.equal(manifest.acceptance.crossOriginAvailable, true); assert.equal(manifest.tunnelStarted, false);
  assert.throws(() => fixture.registerOwnedTLSOrigins(['https://127.0.0.1', 'https://other.example.test']));
  fixture.registerOwnedTLSOrigins(['https://owned-a.example.test', 'https://owned-b.example.test']);
  assert.equal(fixture.manifest().origins[0], 'https://owned-a.example.test');
  fixture.registerPublicOrigins(origins); // Registration only; no external requests/tunnels.
  const recordBefore = fixture.records.length;
  const partial = await new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port: fixture.endpoint.port, path: manifest.acceptance.paths.streamDownload + '?probe=baseline-stream-download', headers: { host: new URL(origins[0]).host } }, response => {
      response.once('data', bytes => { request.destroy(); response.destroy(); resolve(bytes.length); });
    }); request.on('error', error => { if (error.code !== 'ECONNRESET') reject(error); });
  });
  assert.ok(partial > 0 && partial < manifest.acceptance.stream.bytes);
  const socket = net.connect(fixture.endpoint.port, '127.0.0.1');
  t.after(() => socket.destroy()); let frames = 0, pending = Buffer.alloc(0), upgraded = false;
  const received = new Promise((resolve, reject) => {
    socket.on('error', reject);
    socket.on('data', data => {
      pending = Buffer.concat([pending, data]);
      if (!upgraded) { const at = pending.indexOf('\r\n\r\n'); if (at < 0) return; assert.match(pending.subarray(0, at).toString(), /101 Switching Protocols/); pending = pending.subarray(at + 4); upgraded = true; }
      while (pending.length >= 2) {
        let count = pending[1] & 127, offset = 2;
        if (count === 126) { if (pending.length < 4) return; count = pending.readUInt16BE(2); offset = 4; }
        if (pending.length < offset + count) return;
        const payload = pending.subarray(offset, offset + count); pending = pending.subarray(offset + count);
        assert.equal(payload.toString(), `${runID}:baseline-long-wss:${++frames}:${manifest.acceptance.wss.contentNonce}`);
        if (frames === 3) { socket.destroy(); resolve(); return; }
      }
    });
  });
  await once(socket, 'connect'); socket.write(`GET ${manifest.acceptance.paths.longWss}?probe=baseline-long-wss HTTP/1.1\r\nHost: ${new URL(origins[0]).host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: YWJjZGVmZ2hpamtsbW5vcA==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  await received; await pause(50); await fixture.close();
  const rows = fixture.records.slice(recordBefore);
  assert.equal(rows.some(x => x.kind === 'stream-closed' && x.protocol === 'download' && !x.completed), true);
  // The server may enqueue another frame before observing the peer's close. Server writes
  // alone are not client receive evidence; only three frames were decoded above.
  assert.ok(rows.filter(x => x.kind === 'wss-frame-sent').length >= 3);
  assert.equal(frames, 3);
  assert.equal(rows.some(x => x.kind === 'stream-closed' && x.protocol === 'wss'), true);
  assert.equal(rows.some(x => x.kind === 'stream-completed'), false);
});

test('new bootstrap starts no traffic until explicit phase; a synchronous mixed-WS rejection does not skip RTC or auto-retry', async t => {
  const fixture = await startPublicNonceFixture({ runID, acceptanceStreams: true, lifetimeSeconds: 10 }); t.after(() => fixture.close()); fixture.registerPublicOrigins(origins);
  const manifest = fixture.manifest(), ports = { stun4: { host: '127.0.0.1', port: 13478 }, stun6: { host: '::1', port: 13479 } };
  assert.throws(() => buildInFlightAcceptanceBootstrap({ ...manifest, origins: [origins[0]] }, ports));
  const built = buildInFlightAcceptanceBootstrap(manifest, ports), messages = [], calls = [];
  class WS { constructor(url) { calls.push(['ws', url]); if (url.startsWith('ws:')) throw Error('Mixed content refused'); } close() {} }
  class RTC { constructor() { calls.push(['rtc']); } createDataChannel() {} async createOffer() { return {}; } async setLocalDescription() {} close() {} }
  const document = { createElement: kind => ({ click() { calls.push(['download', this.href]); }, remove() {}, set src(value) { calls.push([kind, value]); } }), body: { append() {} } };
  const context = { window: { webkit: { messageHandlers: { p05Acceptance: { postMessage: value => messages.push(value) } } } }, document, WebSocket: WS, RTCPeerConnection: RTC, TextEncoder, Uint8Array, crypto: webcrypto, fetch: async url => { calls.push(['fetch', url]); return { ok: false, arrayBuffer: async () => new ArrayBuffer(0) }; } };
  vm.runInNewContext(built.html.split('<script>')[1].split('</script>')[0], context);
  assert.equal(calls.length, 0); assert.equal(messages.length, 1);
  context.window.__p05Acceptance.begin('baseline'); await pause(10);
  assert.equal(calls.filter(x => x[0] === 'rtc').length, 1);
  assert.equal(calls.filter(x => x[0] === 'download').length, 4);
  assert.equal(messages.some(x => x.kind === 'ws' && x.status === 'rejected'), true);
  const count = calls.length; await pause(10); assert.equal(calls.length, count);
  assert.throws(() => context.window.__p05Acceptance.begin('baseline'));
  assert.throws(() => context.window.__p05Acceptance.begin('after-recovery'));
  context.window.__p05Acceptance.dispose(); assert.equal(calls.length, count);
});

test('fault driver uses an explicit fresh blocked rebuild and quiet interval; target writes cannot manufacture client receive or PASS', async () => {
  let now = 10; const records = [], calls = [];
  const identity = { consumer: 'BrowserRouteProtection', mode: 'nym', runID, rootPID: 500, executableSHA256: 'a'.repeat(64), rootAuditTokenSHA256: 'b'.repeat(64), manifestSHA256: 'c'.repeat(64), epoch: 'old', providerGeneration: 'provider-a' };
  const bridge = { binding: async () => identity, explicitPhase: async phase => calls.push(phase), waitForInFlight: async () => ({ wssFrames: 2, downloadBytes: 16384, downloadCommitted: false }), applyReviewedFault: async fault => ({ fault, runID, at: ++now, actionReceiptSHA256: 'd'.repeat(64) }), waitForBlocked: async () => ({ runID, epoch: 'old', state: 'blocked', at: ++now }), rebuildOriginalRouteBlocked: async () => ({ mode: 'nym', state: 'blocked', epoch: 'new', providerGeneration: 'provider-a', at: ++now }), explicitUserRequest: async () => ({ actionReceiptSHA256: 'e'.repeat(64) }), finishEvidence: async () => ({ evidenceClass: 'fixture-bridge-NOT-actualNative', capture: 'NOT_SUPPLIED' }) };
  const fixture = { records, manifest: () => ({ runID }) };
  const result = await driveInFlightFault({ bridge, fixture, fault: 'provider-crash', wait: async ms => { assert.equal(ms, 5000); records.push({ kind: 'wss-frame-sent', at: ++now }); } });
  assert.deepEqual(calls, ['baseline', 'fault-retry', 'user-retry']);
  assert.equal(result.targetVerdict, 'INCOMPLETE'); assert.equal(result.productionRouteAdmission, false);
  const failure = await driveInFlightFault({ bridge, fixture, fault: 'route-loss', wait: async () => records.push({ kind: 'stream-started', at: ++now }) });
  assert.equal(failure.targetVerdict, 'FAIL');
  await assert.rejects(driveInFlightFault({ bridge: { ...bridge, rebuildOriginalRouteBlocked: async () => ({ mode: 'tor', epoch: 'new', state: 'blocked', at: 100 }) }, fixture, fault: 'route-loss', wait: async () => {} }), /Fresh same-route/);
});
