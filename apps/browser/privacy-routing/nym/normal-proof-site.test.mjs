import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  createNymProofSite, PROOF_RESPONSE_TEXT, PROOF_RESPONSE_SHA256, PROOF_RESPONSE_LENGTH,
} from './normal-proof-site.mjs';

// Synthetic origin only: Request/Response objects are never sent to the network.
const origin = 'https://proof.example.org';
const path = '/ynx-route-probe/01234567-89ab-cdef-0123-456789abcdef/proof';
const site = () => createNymProofSite({ origin, responseSHA256: PROOF_RESPONSE_SHA256 });
const request = (suffix = path, options) => new Request(origin + suffix, options);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function rejected(handler, incoming, status) {
  const result = handler.fetch(incoming);
  assert.equal(result.status, status);
  assert.equal((await result.arrayBuffer()).byteLength, 0);
  assert.equal(result.headers.get('location'), null);
  assert.match(result.headers.get('cache-control'), /no-store/);
}

test('GET returns the exact nonempty normal-client representation and hash', async () => {
  const result = site().fetch(request());
  const bytes = Buffer.from(await result.arrayBuffer());
  assert.equal(result.status, 200);
  assert.equal(bytes.toString(), PROOF_RESPONSE_TEXT);
  assert.equal(bytes.length, PROOF_RESPONSE_LENGTH);
  assert.ok(bytes.length >= 1 && bytes.length <= 4096);
  assert.equal(digest(bytes), PROOF_RESPONSE_SHA256);
  assert.equal(result.headers.get('content-length'), String(bytes.length));
  assert.equal(result.headers.get('content-type'), 'application/octet-stream');
});

test('matches the actual native dynamic-path and immutable-response contract', () => {
  const provider = readFileSync(new URL('../../native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift', import.meta.url), 'utf8');
  const adapter = readFileSync(new URL('../../native/Sources/YNXBrowserCore/NymRouteAdapter.swift', import.meta.url), 'utf8');
  assert.ok(provider.includes('let runID = userAction.uuidString.lowercased()'));
  assert.ok(provider.includes('origin.appendingPathComponent("ynx-route-probe/" + runID + "/proof")'));
  assert.ok(adapter.includes('guard !bytes.isEmpty, bytes.count <= 4096, digest == responseSHA256'));
  assert.ok(provider.includes('response.statusCode == 200, response.url == proofURL'));
});

test('HEAD supplies only representation headers, never proof body success', async () => {
  const result = site().fetch(request(path, { method: 'HEAD' }));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('content-length'), String(PROOF_RESPONSE_LENGTH));
  assert.equal((await result.arrayBuffer()).byteLength, 0);
});

test('distinct current UUIDs work without a temporary listener request budget', async () => {
  const handler = site();
  for (let i = 0; i < 130; i += 1) {
    const result = handler.fetch(request(`/ynx-route-probe/public-run-${i}/proof`));
    assert.equal(result.status, 200);
    assert.equal(digest(Buffer.from(await result.arrayBuffer())), PROOF_RESPONSE_SHA256);
  }
});

test('configuration requires explicit approved-origin input and exact fixed hash', () => {
  for (const invalid of [undefined, {}, { origin }, { responseSHA256: PROOF_RESPONSE_SHA256 },
    { origin, responseSHA256: '0'.repeat(64) }, { origin, responseSHA256: PROOF_RESPONSE_SHA256, allowHTTP: true }]) {
    assert.throws(() => createNymProofSite(invalid));
  }
  for (const invalid of ['http://proof.example.org', 'https://proof.example.org/', 'https://proof.example.org:443',
    'https://user@proof.example.org', 'https://proof.example.org/path', 'https://proof.example.org?x',
    'https://proof.example.org#x', 'https://127.0.0.1', 'https://localhost', 'https://proof.local',
    'https://proof.internal', 'https://proof.onion', 'https://Proof.example.org', 'https://proof.example.org:444']) {
    assert.throws(() => createNymProofSite({ origin: invalid, responseSHA256: PROOF_RESPONSE_SHA256 }));
  }
  assert.ok(createNymProofSite({ origin: 'https://proof.xn--p1ai', responseSHA256: PROOF_RESPONSE_SHA256 }));
});

test('wrong origin, methods, paths, query and encoded paths are terminal rejects', async () => {
  const handler = site();
  for (const incoming of [new Request('http://proof.example.org' + path),
    new Request('https://other.example.org' + path), request(path + '?probe=baseline-https'),
    request(path + '?'), request(path + '/'), request('/ynx-route-probe/UPPERCASE/proof'),
    request('/ynx-route-probe/' + 'a'.repeat(41) + '/proof'), request('/ynx-route-probe//proof'),
    request('/ynx-route-probe/fresh/%70roof'), request('/arbitrary-file'),
    request(path, { headers: { host: 'other.example.org' } })]) {
    await rejected(handler, incoming, 404);
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const result = handler.fetch(request(path, { method }));
    assert.equal(result.status, 405);
    assert.equal(result.headers.get('allow'), 'GET, HEAD');
    assert.equal((await result.arrayBuffer()).byteLength, 0);
  }
});

test('credentials, body metadata and range cannot alter the fixed response', async () => {
  for (const headers of [{ authorization: 'synthetic' }, { cookie: 'synthetic=1' },
    { 'transfer-encoding': 'chunked' }, { 'content-length': '1' },
    { range: 'bytes=0-3' }, { 'if-range': 'synthetic' }]) {
    await rejected(site(), request(path, { headers }), 400);
  }
});

test('never redirects, emits validators, sets cookies or allows caches', async () => {
  const result = site().fetch(request(path, { headers: {
    'if-none-match': '*', 'if-modified-since': 'Mon, 01 Jan 2024 00:00:00 GMT',
  } }));
  assert.equal(result.status, 200);
  for (const header of ['location', 'etag', 'last-modified', 'set-cookie', 'access-control-allow-origin']) {
    assert.equal(result.headers.get(header), null);
  }
  for (const header of ['cache-control', 'cdn-cache-control', 'surrogate-control']) {
    assert.match(result.headers.get(header), /no-store/);
  }
  assert.equal(digest(Buffer.from(await result.arrayBuffer())), PROOF_RESPONSE_SHA256);
});
