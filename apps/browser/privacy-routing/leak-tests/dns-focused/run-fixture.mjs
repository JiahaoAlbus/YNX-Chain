import assert from 'node:assert/strict';
import https from 'node:https';
import net from 'node:net';
import { X509Certificate, createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile), hash = data => createHash('sha256').update(data).digest('hex');
const delay = ms => new Promise(resolve_ => setTimeout(resolve_, ms));
async function listen(server, host) { return await new Promise((resolve_, reject) => { server.once('error', reject); server.listen(0, host, () => { server.off('error', reject); resolve_(server.address().port); }); }); }
async function temporaryTLS(directory, hostname) {
  const keys = await mkdtemp(join(directory, 'ephemeral-tls-'));
  const ca = join(keys, 'ca.pem'), caKey = join(keys, 'ca.key'), key = join(keys, 'server.key'), cert = join(keys, 'server.pem'), csr = join(keys, 'server.csr'), extensions = join(keys, 'server.ext');
  await writeFile(extensions, `subjectAltName=DNS:${hostname}\nextendedKeyUsage=serverAuth\n`, { mode: 0o600 });
  try {
    await execute('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=P05 own numeric fixture CA', '-keyout', caKey, '-out', ca]);
    await execute('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=' + hostname, '-keyout', key, '-out', csr]);
    await execute('openssl', ['x509', '-req', '-in', csr, '-CA', ca, '-CAkey', caKey, '-CAcreateserial', '-days', '1', '-extfile', extensions, '-out', cert]);
    const caDER = join(directory, 'synthetic-ca-public.der');
    await writeFile(caDER, new X509Certificate(await readFile(ca)).raw, { mode: 0o600 });
    return { key: await readFile(key), cert: await readFile(cert), caDER, cleanup: () => rm(keys, { recursive: true, force: true }) };
  } catch (error) { await rm(keys, { recursive: true, force: true }); throw error; }
}

export async function runNumericDNSFixture({ buildReceipt, outputDirectory }) {
  const build = JSON.parse(await readFile(buildReceipt, 'utf8')), binary = build.binary;
  assert.equal(hash(await readFile(binary)), build.binarySHA256);
  assert.equal(build.exitCode, 0);
  const runID = 'c-dns-' + randomBytes(6).toString('hex'), hostname = runID + '.leak.test', directory = join(outputDirectory, runID);
  await mkdir(directory, { mode: 0o700 });
  const receipt = { schema: 'P05_NUMERIC_BOOTSTRAP_DNS_CALLEE_V1', runID, directory, buildReceipt, buildReceiptSHA256: hash(await readFile(buildReceipt)), fixtureSHA256: build.binarySHA256, testsRealNym: false, actualNEEnforcement: 'NOT_RUN', productionRouteAdmission: false, scope: 'Own standalone exact-locked Tokio/Tungstenite/Reqwest fixture; loopback only; generated temporary CA never installed; no raw DNS capture', cases: [], controlledTargets: [] };
  const temporary = await temporaryTLS(directory, hostname), sockets = new Set(), servers = [], socksFrames = [];
  let proxyAttempts = 0;
  const marker = `P05 generated nonce ${runID}`;
  async function target(host) {
    const server = https.createServer({ key: temporary.key, cert: temporary.cert }, (request, response) => {
      receipt.controlledTargets.push({ kind: 'https', family: host === '::1' ? 'ipv6' : 'ipv4', host: request.headers.host, path: request.url });
      if (request.url === '/redirect') { response.writeHead(302, { location: `https://unmapped.${hostname}/directory` }).end(); return; }
      if (request.headers.host?.split(':')[0] !== hostname) { response.writeHead(421).end(); return; }
      response.writeHead(200, { 'content-type': 'text/plain' }).end(marker);
    });
    server.on('connection', socket => { sockets.add(socket); receipt.controlledTargets.push({ kind: 'tcp', family: host === '::1' ? 'ipv6' : 'ipv4' }); socket.once('close', () => sockets.delete(socket)); });
    server.on('secureConnection', socket => { receipt.controlledTargets.push({ kind: 'tls', servername: socket.servername }); });
    server.on('tlsClientError', error => { receipt.controlledTargets.push({ kind: 'tls-rejection', code: error.code ?? 'TLS_REJECTED' }); });
    server.on('upgrade', (request, socket) => {
      assert.equal(request.headers.host, `${hostname}:${server.address().port}`);
      assert.equal(request.url, '/gateway');
      const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      const bytes = Buffer.from(marker);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.write(Buffer.concat([Buffer.from([0x81, bytes.length]), bytes]));
      receipt.controlledTargets.push({ kind: 'wss', host: request.headers.host, path: request.url, bodySHA256: hash(bytes) });
    });
    const port = await listen(server, host); servers.push(server); return { host, port };
  }
  async function invoke(name, value, check, { zeroTCP = false } = {}) {
    const input = join(directory, name + '.json'), before = receipt.controlledTargets.filter(x => x.kind === 'tcp').length;
    await writeFile(input, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    const { stdout, stderr } = await execute(binary, [input], { timeout: 8000, maxBuffer: 131072, env: { PATH: '/usr/bin:/bin', HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`, ALL_PROXY: `http://127.0.0.1:${proxyPort}` } });
    const result = JSON.parse(stdout); assert.equal(stderr, '');
    check(result);
    await delay(20);
    const tcpDelta = receipt.controlledTargets.filter(x => x.kind === 'tcp').length - before;
    if (zeroTCP) assert.equal(tcpDelta, 0, name);
    receipt.cases.push({ name, result, tcpDelta });
  }
  const proxy = net.createServer(socket => { proxyAttempts++; socket.destroy(); });
  const proxyPort = await listen(proxy, '127.0.0.1'); servers.push(proxy);
  const socks = net.createServer(socket => {
    sockets.add(socket); socket.once('close', () => sockets.delete(socket)); let pending = Buffer.alloc(0), greeted = false;
    socket.on('data', bytes => {
      pending = Buffer.concat([pending, bytes]);
      if (!greeted) { if (pending.length < 3) return; assert.deepEqual(pending.subarray(0, 3), Buffer.from([5, 1, 0])); pending = pending.subarray(3); greeted = true; socket.write(Buffer.from([5, 0])); }
      if (pending.length < 5) return;
      assert.deepEqual(pending.subarray(0, 4), Buffer.from([5, 1, 0, 3]));
      const count = pending[4]; if (pending.length < 7 + count) return;
      const name = pending.subarray(5, 5 + count).toString(); assert.equal(name, `${runID}.user.leak.test`);
      socksFrames.push({ atyp: 3, target: name, port: pending.readUInt16BE(5 + count) });
      socket.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]));
    });
  });
  const socksPort = await listen(socks, '127.0.0.1'); servers.push(socks);
  try {
    const ipv4 = await target('127.0.0.1'), ipv6 = await target('::1');
    await invoke('typed-policy-install-and-stage-boundaries', { action: 'policy-tests' }, x => { assert.equal(x.checks.length, 14); assert.equal(x.resolverCalls, 0); }, { zeroTCP: true });
    const wss = value => ({ endpoint: `wss://${hostname}:${ipv4.port}/gateway`, peers: [`127.0.0.1:${ipv4.port}`], caDER: temporary.caDER, action: 'good', ...value });
    const https_ = value => ({ endpoint: `https://${hostname}:${ipv4.port}/directory`, peers: [`127.0.0.1:${ipv4.port}`], caDER: temporary.caDER, action: 'http-good', ...value });
    const success = x => { assert.equal(x.result.connected, true); assert.equal(x.result.message, marker); assert.equal(x.resolverCalls, 0); assert.equal(x.socketAttempts, 1); };
    await invoke('gateway-numeric-v4-normal-tls', wss({}), success);
    await invoke('gateway-numeric-v6-normal-tls', wss({ endpoint: `wss://${hostname}:${ipv6.port}/gateway`, peers: [`[::1]:${ipv6.port}`] }), success);
    await invoke('reconnect-same-reviewed-numeric-map', wss({}), success);
    for (const action of ['missing-map', 'expired', 'wrong-epoch', 'wrong-digest', 'wrong-identity', 'wrong-endpoint']) {
      await invoke('gateway-' + action, wss({ action }), x => { assert.equal(x.result.connected, false); assert.equal(x.socketAttempts, 0); assert.equal(x.resolverCalls, 0); }, { zeroTCP: true });
    }
    await invoke('gateway-untrusted-root-denied', wss({ caDER: null }), x => { assert.equal(x.result.connected, false); assert.match(x.result.error, /UnknownIssuer|unknown issuer|certificate/i); assert.equal(x.resolverCalls, 0); });
    await invoke('gateway-wrong-sni-denied', wss({ endpoint: `wss://wrong.${hostname}:${ipv4.port}/gateway` }), x => { assert.equal(x.result.connected, false); assert.match(x.result.error, /NotValidForName|certificate/i); assert.equal(x.resolverCalls, 0); });
    await invoke('numeric-refusal-has-no-hostname-fallback', wss({ peers: [`127.0.0.2:${ipv4.port}`] }), x => { assert.equal(x.result.connected, false); assert.match(x.result.error, /numeric-connect/); assert.equal(x.socketAttempts, 1); assert.equal(x.resolverCalls, 0); }, { zeroTCP: true });
    await invoke('reviewed-numeric-secondary-only', wss({ peers: [`127.0.0.2:${ipv4.port}`, `127.0.0.1:${ipv4.port}`] }), x => { assert.equal(x.result.connected, true); assert.equal(x.socketAttempts, 2); assert.equal(x.resolverCalls, 0); });
    for (const purpose of ['directory', 'chain-rpc']) {
      await invoke(purpose + '-numeric-https-normal-tls', https_({}), x => { assert.equal(x.result.status, 200); assert.equal(x.result.body, marker); assert.equal(x.resolverCalls, 0); assert.equal(x.deniedUnmappedDNS, 0); });
    }
    await invoke('control-plane-missing-map', https_({ action: 'http-missing-map' }), x => { assert.match(x.result.error, /missing-reviewed/); assert.equal(x.resolverCalls, 0); }, { zeroTCP: true });
    await invoke('control-plane-unknown-domain-denied', https_({ requestEndpoint: `https://unmapped.${hostname}:${ipv4.port}/directory` }), x => { assert.ok(x.result.error); assert.equal(x.deniedUnmappedDNS, 1); assert.equal(x.resolverCalls, 0); }, { zeroTCP: true });
    await invoke('control-plane-redirect-not-followed', https_({ endpoint: `https://${hostname}:${ipv4.port}/redirect` }), x => { assert.equal(x.result.status, 302); assert.equal(x.deniedUnmappedDNS, 0); assert.equal(x.resolverCalls, 0); });
    await invoke('control-plane-untrusted-root-denied', https_({ caDER: null }), x => { assert.ok(x.result.error); assert.equal(x.resolverCalls, 0); });
    await invoke('control-plane-wrong-sni-denied', https_({ endpoint: `https://wrong.${hostname}:${ipv4.port}/directory` }), x => { assert.ok(x.result.error); assert.equal(x.resolverCalls, 0); });
    await invoke('resolver-tripwire-tokio-hostname-negative', { action: 'resolver-negative' }, x => { assert.equal(x.resolverCalls, 1); assert.ok(x.expectedFailure); }, { zeroTCP: true });
    await invoke('user-target-domain-never-bootstrap-dns', { action: 'user-domain', target: `${runID}.user.leak.test`, proxy: `127.0.0.1:${socksPort}` }, x => { assert.equal(x.atyp, 3); assert.equal(x.socksReply, 5); assert.equal(x.bootstrapMapConsulted, false); assert.equal(x.resolverCalls, 0); }, { zeroTCP: true });
    assert.equal(proxyAttempts, 0); assert.equal(socksFrames.length, 1);
    receipt.environmentProxyConnections = proxyAttempts; receipt.userTargetFrames = socksFrames;
    receipt.controlledCalleeContract = true;
  } catch (error) { receipt.firstFailure = String(error.stack ?? error); throw error; }
  finally {
    for (const socket of sockets) socket.destroy();
    for (const server of servers) await new Promise(resolve_ => server.close(resolve_));
    await temporary.cleanup(); receipt.temporaryKeysRemoved = true; receipt.ownedListenersClosed = true;
    await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
  }
  return { receipt: join(directory, 'receipt.json'), checks: receipt.cases.length, controlledCalleeContract: true, actualNEEnforcement: 'NOT_RUN', testsRealNym: false };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [buildReceipt, outputDirectory] = process.argv.slice(2);
  if (!buildReceipt || !outputDirectory) throw new Error('Usage: node run-fixture.mjs /absolute/build-receipt.json /absolute/existing-output-parent');
  process.stdout.write(JSON.stringify(await runNumericDNSFixture({ buildReceipt, outputDirectory })) + '\n');
}
