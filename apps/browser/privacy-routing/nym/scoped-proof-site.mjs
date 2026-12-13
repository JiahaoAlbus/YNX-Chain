/** One explicitly provisioned measurement response. This is not a route authority. */
import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync,
  realpathSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createNymProofSite } from './normal-proof-site.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digest = value => createHash('sha256').update(value).digest('hex');

/** Retain a hash-only tombstone, including after service restart. Never erase on stop.
 * The original service owner must provision this dedicated 0700 directory. */
export function createProofConsumptionStore(directory) {
  if (typeof directory !== 'string' || resolve(directory) !== directory
      || realpathSync(directory) !== directory) throw new Error('Canonical private proof state required');
  const initial = lstatSync(directory);
  if (!initial.isDirectory() || initial.uid !== process.getuid()
      || (initial.mode & 0o777) !== 0o700) throw new Error('Owner-only proof state required');
  function requireDirectory() {
    const current = lstatSync(directory);
    if (!current.isDirectory() || current.dev !== initial.dev || current.ino !== initial.ino
        || current.uid !== initial.uid || current.mode !== initial.mode
        || realpathSync(directory) !== directory) throw new Error('Proof state changed');
  }
  return Object.freeze({ claim(scopeSHA256) {
    if (!/^[a-f0-9]{64}$/.test(scopeSHA256)) throw new Error('Invalid proof scope digest');
    requireDirectory();
    let fd;
    try {
      fd = openSync(join(directory, scopeSHA256 + '.used'),
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    } catch (error) {
      if (error.code === 'EEXIST') return false;
      throw error;
    }
    try {
      const metadata = fstatSync(fd);
      if (!metadata.isFile() || metadata.uid !== initial.uid || metadata.nlink !== 1
          || (metadata.mode & 0o777) !== 0o600) throw new Error('Invalid proof tombstone');
      const bytes = Buffer.from('YNX proof response consumed v1\n');
      if (writeSync(fd, bytes) !== bytes.length) throw new Error('Incomplete proof tombstone');
      fsyncSync(fd);
      requireDirectory();
      const parent = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        const opened = fstatSync(parent);
        if (opened.dev !== initial.dev || opened.ino !== initial.ino) throw new Error('Proof state changed');
        fsyncSync(parent);
      } finally { closeSync(parent); }
      return true;
    } finally { closeSync(fd); }
  } });
}

function denied(status) {
  return new Response(null, { status, headers: { 'content-length': '0',
    'cache-control': 'no-store, max-age=0', 'cdn-cache-control': 'no-store',
    'surrogate-control': 'no-store', ...(status === 405 ? { allow: 'GET' } : {}) } });
}

/** Explicit configuration comes from the proof service owner's approved request intake.
 * It neither verifies nor issues Browser/NE permission. No unauthenticated arm endpoint. */
export function createScopedProofSite(input, admission, store,
  { wall = Date.now, monotonic = () => performance.now() } = {}) {
  const site = createNymProofSite(input);
  if (!admission || Object.keys(admission).sort().join(',') !== 'expiresAtUTC,scopeID'
      || typeof admission.scopeID !== 'string' || !uuid.test(admission.scopeID)
      || typeof admission.expiresAtUTC !== 'string') throw new Error('Exact scope admission required');
  const expires = Date.parse(admission.expiresAtUTC);
  const remaining = expires - wall();
  if (!Number.isFinite(expires) || new Date(expires).toISOString() !== admission.expiresAtUTC
      || remaining <= 0 || remaining > 120_000 || typeof store?.claim !== 'function') {
    throw new Error('Explicit future proof deadline of at most 120 seconds required');
  }
  const end = monotonic() + remaining;
  const scopeSHA256 = digest(admission.scopeID);
  let revoked = false;
  let attempted = false;
  let accepted = 0;
  let rejected = 0;
  let firstCause = null;
  let revocationDurable = false;
  const reject = (status, cause) => {
    rejected = Math.min(Number.MAX_SAFE_INTEGER, rejected + 1);
    firstCause ??= cause;
    return denied(status);
  };
  function fetch(request) {
    const result = site.fetch(request);
    if (result.status !== 200) return reject(result.status, 'requestRejected');
    const scope = new URL(request.url).pathname.split('/')[2];
    if (!uuid.test(scope) || digest(scope) !== scopeSHA256) return reject(404, 'scopeMismatch');
    if (request.method !== 'GET') return reject(405, 'methodRejected');
    if (revoked) return reject(410, 'revoked');
    if (wall() >= expires || monotonic() >= end) return reject(410, 'deadlineExpired');
    if (attempted) return reject(409, 'alreadyConsumed');
    // Mark before touching persistence. An uncertain write can never be retried in-process.
    attempted = true;
    try {
      if (!store.claim(scopeSHA256)) return reject(409, 'alreadyConsumed');
    } catch { return reject(503, 'stateUnavailable'); }
    // Disk sync may consume the remaining deadline; retain the tombstone on failure.
    if (revoked || wall() >= expires || monotonic() >= end) return reject(410, revoked ? 'revoked' : 'deadlineExpired');
    accepted += 1;
    return result;
  }
  return Object.freeze({ configuration: site.configuration, fetch,
    revoke() {
      revoked = true;
      try { store.claim(scopeSHA256); revocationDurable = true; }
      catch { firstCause ??= 'stateUnavailable'; }
      return revocationDurable;
    },
    remainingMilliseconds() { return Math.max(0, Math.min(expires - wall(), end - monotonic())); },
    snapshot() { return { schema: 'YNX_SCOPED_PROOF_SITE_OBSERVATION_1', responsesPrepared: accepted, rejected,
      firstCause, revoked, revocationDurable, consumed: attempted, expired: wall() >= expires || monotonic() >= end,
      responseDeliveryProved: false, routeAuthorityIssued: false, routeTraversalProved: false }; } });
}
