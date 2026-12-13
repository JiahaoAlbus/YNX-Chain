/** Loopback HTTP adapter for an original owner's existing approved TLS site. */
import http from 'node:http';
import { open, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNymProofSite } from './normal-proof-site.mjs';

export async function startNymProofServer({ origin, responseSHA256, port, scopedSite }) {
  const normal = createNymProofSite({ origin, responseSHA256 });
  const site = scopedSite ?? normal;
  if (site.configuration.origin !== normal.configuration.origin
      || site.configuration.responseSHA256 !== normal.configuration.responseSHA256) {
    throw new Error('Scoped handler must retain the same fixed proof contract');
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Explicit valid loopback port required');
  let requests = 0;
  let responsesFinished = 0;
  let responsesClosedEarly = 0;
  let stopped = false;
  let stopping;
  const server = http.createServer({ maxHeaderSize: 8192 }, (request, response) => {
    requests = Math.min(Number.MAX_SAFE_INTEGER, requests + 1);
    response.once('finish', () => { responsesFinished = Math.min(Number.MAX_SAFE_INTEGER, responsesFinished + 1); });
    response.once('close', () => {
      if (!response.writableFinished) responsesClosedEarly = Math.min(Number.MAX_SAFE_INTEGER, responsesClosedEarly + 1);
    });
    const fail = status => {
      response.writeHead(status, { 'cache-control': 'no-store', 'content-length': '0', connection: 'close',
        ...(status === 405 ? { allow: 'GET, HEAD' } : {}) });
      response.end();
    };
    const target = request.url;
    const host = request.headers.host;
    if (typeof target !== 'string' || target.length > 128 || !target.startsWith('/')
        || target.startsWith('//') || typeof host !== 'string') { fail(404); return; }
    const url = new URL(target, site.configuration.origin);
    if (url.href !== site.configuration.origin + target) { fail(404); return; }
    if (!['GET', 'HEAD'].includes(request.method)) { fail(405); return; }
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (Array.isArray(value)) { fail(400); return; }
      if (value !== undefined) headers.set(name, value);
    }
    let result;
    try { result = site.fetch(new Request(url, { method: request.method, headers })); }
    catch { fail(400); return; }
    // The fixed handler's body is always 26 or zero bytes. No incoming body is read.
    result.arrayBuffer().then(bytes => {
      if (response.destroyed) return;
      const resultHeaders = Object.fromEntries(result.headers);
      response.writeHead(result.status, { ...resultHeaders, connection: 'close' });
      response.end(Buffer.from(bytes));
    }).catch(() => fail(500));
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 5000;
  server.keepAliveTimeout = 1000;
  server.maxConnections = 8;
  server.setTimeout(5000, socket => socket.destroy());
  server.on('checkContinue', (_request, response) => {
    response.writeHead(400, { 'cache-control': 'no-store', 'content-length': '0', connection: 'close' });
    response.end();
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); accept(); });
  });
  const address = server.address();
  const snapshot = () => ({ schema: 'YNX_NYM_PROOF_LOOPBACK_SERVER_V1', pid: process.pid,
    origin: site.configuration.origin, responseSHA256, loopbackPort: address.port,
    requests, responsesFinished, responsesClosedEarly, responseDeliveryProved: false,
    listenerStopped: stopped, publicDeploymentStarted: false, normalTLSValidated: false,
    productionEligibility: false });
  async function stop() {
    if (stopping) return stopping;
    stopping = new Promise((accept, reject) => {
      server.close(error => { if (error) reject(error); else { stopped = true; accept(); } });
      server.closeAllConnections();
    });
    return stopping;
  }
  return Object.freeze({ address: Object.freeze({ host: '127.0.0.1', port: address.port }), snapshot, stop });
}

async function command(args) {
  const options = {};
  if (args[0] !== '--serve-loopback') throw new Error('Explicit --serve-loopback required');
  for (let i = 1; i < args.length; i += 2) {
    const name = args[i];
    if (!['--origin', '--response-sha256', '--port', '--receipt'].includes(name)
        || options[name] !== undefined || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('Exact explicit server options required');
    }
    options[name] = args[i + 1];
  }
  if (Object.keys(options).length !== 4 || !/^(0|[1-9][0-9]{0,4})$/.test(options['--port'])) {
    throw new Error('Origin, fixed hash, port and fresh receipt required');
  }
  const path = options['--receipt'];
  const parent = dirname(path);
  const metadata = await stat(parent);
  if (resolve(path) !== path || await realpath(parent) !== parent || metadata.uid !== process.getuid()
      || (metadata.mode & 0o777) !== 0o700) throw new Error('Private canonical receipt parent required');
  const receipt = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let runtime;
  let closing;
  const close = () => {
    if (closing) return closing;
    closing = (async () => {
      process.off('SIGINT', close);
      process.off('SIGTERM', close);
      if (runtime) await runtime.stop();
      await receipt.writeFile(JSON.stringify(runtime ? runtime.snapshot() : {
        schema: 'YNX_NYM_PROOF_LOOPBACK_SERVER_V1', listenerStopped: true, started: false,
        publicDeploymentStarted: false, normalTLSValidated: false,
      }) + '\n');
      await receipt.sync();
      await receipt.close();
    })();
    closing.catch(() => { process.exitCode = 1; });
    return closing;
  };
  try {
    runtime = await startNymProofServer({ origin: options['--origin'],
      responseSHA256: options['--response-sha256'], port: Number(options['--port']) });
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    process.stdout.write(JSON.stringify({ ...runtime.snapshot(), ready: true }) + '\n');
  } catch (error) { await close(); throw error; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  command(process.argv.slice(2)).catch(() => {
    process.stderr.write('Nym proof loopback server rejected input or failed locally\n');
    process.exitCode = 1;
  });
}
