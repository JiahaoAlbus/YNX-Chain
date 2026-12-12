'use strict';
// Replaced only by the fixed compiled Go embed. Raw template is not an offline
// fallback. The digest binds original asset bytes; it is not Source authority.
const BUNDLE = null /* YNX_EMBEDDED_BUNDLE */;
const PREFIX = 'ynx-network-shell-';
const CACHE = BUNDLE && PREFIX + BUNDLE.version;
const SHELL = new Map((BUNDLE?.assets || []).map(asset => [asset.path, asset]));
const hex = bytes => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');

self.addEventListener('install', event => event.waitUntil((async () => {
  if (!BUNDLE || !/^[0-9a-f]{64}$/.test(BUNDLE.version) || !SHELL.has('/')) throw Error('embedded shell version not supplied');
  // Verify the complete same-version shell BEFORE opening/writing its cache.
  // A changed helper mid-install therefore fails without a mixed installed UI.
  const responses = [];
  for (const [path, asset] of SHELL) {
    const request = new Request(new URL(path, self.location.origin), {cache: 'no-store', credentials: 'same-origin', redirect: 'error'});
    const response = await fetch(request);
    if (!response.ok || response.redirected || response.type === 'opaque') throw Error('shell response unavailable');
    const bytes = await response.clone().arrayBuffer();
    if (bytes.byteLength !== asset.bytes || hex(await crypto.subtle.digest('SHA-256', bytes)) !== asset.sha256) throw Error('shell version changed during install');
    responses.push([request, response]);
  }
  let cache;
  try {
    cache = await caches.open(CACHE);
    for (const [request, response] of responses) await cache.put(request, response);
  } catch (error) {
    // Cache writes are not transactional. Delete ONLY this failed candidate;
    // the old active worker/cache remains available until a complete install.
    await caches.delete(CACHE);
    throw error;
  }
})()));

// No skipWaiting/claim: current controlled pages retain their original shell
// until the browser's ordinary worker lifecycle can activate this whole bundle.
self.addEventListener('activate', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  for (const path of SHELL.keys()) if (!await cache.match(new URL(path, self.location.origin).href)) throw Error('complete embedded shell missing');
  const keys = await caches.keys();
  await Promise.all(keys.filter(key => key.startsWith(PREFIX) && key !== CACHE).map(key => caches.delete(key)));
})()));

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.search || !SHELL.has(url.pathname)) return;
  event.respondWith((async () => {
    // Never search other versions, refill from a newer helper, or cache APIs.
    // A damaged/missing current entry fails locally rather than mixing bundles.
    const cache = await caches.open(CACHE);
    const response = await cache.match(event.request);
    if (!response) throw Error('current embedded shell unavailable');
    return response;
  })());
});
