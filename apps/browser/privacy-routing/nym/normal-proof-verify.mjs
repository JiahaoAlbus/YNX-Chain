/** One explicitly requested direct proof-origin health GET, never a Nym-route proof. */
import https from 'node:https';
import tls from 'node:tls';
import { randomUUID, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { open, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNymProofSite, PROOF_RESPONSE_SHA256 } from './normal-proof-site.mjs';

export function verificationPlan(input, { selfCheckScopeID = randomUUID() } = {}) {
  const { configuration } = createNymProofSite(input);
  if (typeof selfCheckScopeID !== 'string'
      || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(selfCheckScopeID)) throw new Error('Independent canonical self-check scope required');
  return Object.freeze({ url: configuration.origin + '/ynx-route-probe/' + selfCheckScopeID + '/proof',
    responseSHA256: configuration.responseSHA256, maximumBytes: 4096, timeoutMilliseconds: 20000 });
}

export function assessProofBody(bytes, declaredLength) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1) return 'bodyEmpty';
  if (bytes.length > 4096) return 'bodyTooLarge';
  if (declaredLength !== undefined && (!/^(0|[1-9][0-9]*)$/.test(declaredLength)
      || Number(declaredLength) !== bytes.length)) return 'bodyLengthMismatch';
  if (createHash('sha256').update(bytes).digest('hex') !== PROOF_RESPONSE_SHA256) return 'bodyHashMismatch';
  return 'bodyMatches';
}

function transportReason(error) {
  const code = String(error?.code ?? '');
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return 'dnsFailure';
  if (code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_')
      || ['DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID'].includes(code)) return 'tlsFailure';
  return 'transportFailure';
}

function requireDefaultTLSRuntime() {
  if (process.env.NODE_EXTRA_CA_CERTS || process.env.NODE_TLS_REJECT_UNAUTHORIZED
      || process.env.NODE_OPTIONS) throw new Error('Unreviewed TLS runtime override refused');
}

export async function verifyNymProofOrigin(input, { signal, selfCheckScopeID } = {}) {
  const plan = verificationPlan(input, { selfCheckScopeID });
  requireDefaultTLSRuntime();
  const started = performance.now();
  const deadline = started + plan.timeoutMilliseconds;
  const base = { schema: 'YNX_NYM_PROOF_ORIGIN_HEALTH_V1', directOriginHealthOnly: true,
    nymTraversalProved: false, productionEligibility: false, normalTLSVerified: false,
    bytes: 0, statusCode: null, firstHeadersMilliseconds: null, tlsProtocol: null };
  if (signal?.aborted) return { ...base, reason: 'cancelled', passed: false, cleanupConfirmed: true, elapsedMilliseconds: 0 };
  const url = new URL(plan.url);
  const agent = new https.Agent({ keepAlive: false, maxSockets: 1 });
  return new Promise(accept => {
    let request;
    let socket;
    let socketClosed = false;
    let outcome;
    let requestClosed = false;
    let cleanupTimer;
    let terminal = false;
    let timer;
    const result = { ...base };
    function publish(cleanupConfirmed) {
      if (terminal) return;
      terminal = true;
      clearTimeout(timer);
      clearTimeout(cleanupTimer);
      signal?.removeEventListener('abort', abort);
      accept({ ...result, reason: outcome, passed: outcome === 'bodyMatches'
        && result.normalTLSVerified && cleanupConfirmed, cleanupConfirmed,
        elapsedMilliseconds: performance.now() - started });
    }
    function checkClosed() {
      if (outcome && requestClosed && (!socket || socketClosed)) publish(true);
    }
    function finish(reason) {
      if (outcome) return;
      outcome = reason;
      clearTimeout(timer);
      request?.destroy();
      agent.destroy();
      cleanupTimer = setTimeout(() => publish(false), 2000);
      checkClosed();
    }
    function abort() { finish('cancelled'); }
    request = https.request(url, { method: 'GET', agent, rejectUnauthorized: true, minVersion: 'TLSv1.2',
      checkServerIdentity: tls.checkServerIdentity, servername: url.hostname,
      headers: { accept: 'application/octet-stream', 'accept-encoding': 'identity', connection: 'close' } }, response => {
      if (outcome) { response.destroy(); return; }
      result.statusCode = response.statusCode;
      result.firstHeadersMilliseconds = performance.now() - started;
      if (!result.normalTLSVerified) { finish('tlsNotVerified'); return; }
      if (performance.now() >= deadline) { finish('timedOut'); return; }
      if (response.statusCode !== 200) { finish('httpStatusRejected'); return; }
      const declared = response.headers['content-length'];
      if (declared !== undefined && (!/^(0|[1-9][0-9]*)$/.test(declared) || Number(declared) > plan.maximumBytes)) {
        finish('bodyTooLarge'); return;
      }
      const chunks = [];
      response.on('data', bytes => {
        if (outcome) return;
        if (performance.now() >= deadline) { finish('timedOut'); return; }
        result.bytes += bytes.length;
        if (result.bytes > plan.maximumBytes) { finish('bodyTooLarge'); return; }
        chunks.push(bytes);
      });
      response.once('aborted', () => finish('responseAborted'));
      response.once('error', () => finish('responseReadFailure'));
      response.once('end', () => {
        if (performance.now() >= deadline) finish('timedOut');
        else finish(assessProofBody(Buffer.concat(chunks), declared));
      });
    });
    request.once('socket', current => {
      socket = current;
      socket.once('close', () => { socketClosed = true; checkClosed(); });
      socket.once('secureConnect', () => {
        if (outcome) return;
        if (!socket.authorized) { finish('tlsFailure'); return; }
        const protocol = socket.getProtocol();
        if (!['TLSv1.2', 'TLSv1.3'].includes(protocol)) { finish('tlsVersionRejected'); return; }
        result.normalTLSVerified = true;
        result.tlsProtocol = protocol;
      });
    });
    request.once('close', () => { requestClosed = true; checkClosed(); });
    request.once('error', error => finish(transportReason(error)));
    timer = setTimeout(() => finish('timedOut'), plan.timeoutMilliseconds);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    else request.end();
  });
}

async function command(args) {
  if (args[0] !== '--execute') throw new Error('Explicit original-owner --execute required');
  const options = {};
  for (let i = 1; i < args.length; i += 2) {
    const name = args[i];
    if (!['--origin', '--response-sha256', '--receipt', '--self-check-scope-id'].includes(name)
        || options[name] !== undefined || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Exact explicit verifier options required');
    options[name] = args[i + 1];
  }
  if (!options['--origin'] || !options['--response-sha256'] || !options['--receipt']) throw new Error('Origin, fixed hash and fresh receipt required');
  const input = { origin: options['--origin'], responseSHA256: options['--response-sha256'] };
  const selfCheckScopeID = options['--self-check-scope-id'];
  verificationPlan(input, { selfCheckScopeID }); // All input/trust checks precede file or socket creation.
  requireDefaultTLSRuntime();
  const path = options['--receipt'];
  const parent = dirname(path);
  const metadata = await stat(parent);
  if (resolve(path) !== path || await realpath(parent) !== parent || metadata.uid !== process.getuid()
      || (metadata.mode & 0o777) !== 0o700) throw new Error('Private canonical receipt parent required');
  const receipt = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const result = await verifyNymProofOrigin(input, { signal: controller.signal, selfCheckScopeID });
    await receipt.writeFile(JSON.stringify(result) + '\n');
    await receipt.sync();
    process.stdout.write(JSON.stringify(result) + '\n');
    if (!result.passed) process.exitCode = 1;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    await receipt.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  command(process.argv.slice(2)).catch(() => {
    process.stderr.write('Nym proof origin verifier rejected input or failed locally\n');
    process.exitCode = 2;
  });
}
