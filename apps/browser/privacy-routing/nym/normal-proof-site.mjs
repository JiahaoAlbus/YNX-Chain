/** Standard Fetch handler for the normal Nym proof contract. No listener or deployment.
 * Configuration binds bytes and one origin; it does not approve that origin or a route.
 */
export const PROOF_RESPONSE_TEXT = 'YNX normal route proof v1\n';
export const PROOF_RESPONSE_SHA256 = 'c979ef3cdfb5aae8a69400ba1fd93abd81e5cbe8805b1bef0829ada7f2edee4a';
export const PROOF_RESPONSE_LENGTH = 26;

const pathPattern = /^\/ynx-route-probe\/[a-z0-9-]{1,40}\/proof$/;
const dnsPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const reservedSuffixes = ['.localhost', '.local', '.test', '.invalid', '.example', '.onion', '.internal', '.home', '.arpa'];

function reviewedConfiguration(input) {
  if (!input || typeof input !== 'object'
      || Object.keys(input).sort().join(',') !== 'origin,responseSHA256') {
    throw new TypeError('Explicit origin and fixed response SHA-256 required');
  }
  const { origin, responseSHA256 } = input;
  if (typeof origin !== 'string' || origin.length > 2048 || !/^https:\/\/[a-z0-9.-]+$/.test(origin)) {
    throw new TypeError('Canonical public HTTPS DNS origin required');
  }
  const url = new URL(origin);
  if (url.origin !== origin || url.hostname.length > 253 || !dnsPattern.test(url.hostname)
      || reservedSuffixes.some(suffix => url.hostname.endsWith(suffix))) {
    throw new TypeError('Canonical public HTTPS DNS origin required');
  }
  if (responseSHA256 !== PROOF_RESPONSE_SHA256) {
    throw new TypeError('Fixed normal proof response SHA-256 differs');
  }
  return Object.freeze({ origin, hostname: url.hostname, responseSHA256 });
}

function response(status, head = false) {
  const headers = {
    'content-type': 'application/octet-stream',
    'content-length': String(status === 200 ? PROOF_RESPONSE_LENGTH : 0),
    'cache-control': 'no-store, max-age=0',
    'cdn-cache-control': 'no-store',
    'surrogate-control': 'no-store',
    pragma: 'no-cache',
    expires: '0',
    'x-content-type-options': 'nosniff',
  };
  if (status === 405) headers.allow = 'GET, HEAD';
  return new Response(status === 200 && !head ? PROOF_RESPONSE_TEXT : null, { status, headers });
}

/** Mount as a terminal handler. Never fall through a rejected proof request to a file server.
 * The host supplies the genuine external HTTPS Request URL after any authorized TLS termination.
 * No request identities, body, tokens, logs or per-run state are retained.
 */
export function createNymProofSite(input) {
  const configuration = reviewedConfiguration(input);
  function handle(request) {
    if (!(request instanceof Request)) throw new TypeError('A standard Fetch Request is required');
    const url = new URL(request.url);
    const head = request.method === 'HEAD';
    const host = request.headers.get('host');
    if (url.origin !== configuration.origin || url.username || url.password
        || url.hash || request.url.includes('?') || request.url.includes('#')
        || !pathPattern.test(url.pathname)
        || (host !== null && ![configuration.hostname, configuration.hostname + ':443'].includes(host.toLowerCase()))) {
      return response(404, head);
    }
    if (request.method !== 'GET' && !head) return response(405);
    if (request.body !== null || request.headers.has('authorization') || request.headers.has('cookie')
        || request.headers.has('transfer-encoding') || request.headers.has('range')
        || request.headers.has('if-range')
        || ![null, '0'].includes(request.headers.get('content-length'))) {
      return response(400, head);
    }
    // Conditional cache requests still receive the full fixed 200 representation,
    // never a 304/partial response. This service reads no path or file from disk.
    return response(200, head);
  }
  return Object.freeze({ fetch: handle, configuration });
}
