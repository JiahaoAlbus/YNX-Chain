import { createServer } from 'node:net';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { lstat, realpath, readFile, chmod, unlink } from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { promisify, TextDecoder } from 'node:util';
import { createRequire } from 'node:module';
import { dirname, join, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectWorkspacePathIdentity, inspectBundledRuntimePathIdentity, assertWorkspacePathIdentity } from './workspace-path-identity.mjs';
import { composedTreeDigest } from '../services/codeoss-service/src/composed-runtime.mjs';

const exec = promisify(execFile), MAX_FRAME = 8 * 1024 * 1024;
export function debugFailureMessage(error, fallback = 'Debug session failed; original outcome is unconfirmed') {
  try { if (typeof error?.message === 'string' && error.message) return error.message.slice(0, 4096); } catch {}
  return fallback;
}
// A pipe may fail asynchronously after write() returns. Keep the original
// session's failure handler attached for the entire lifetime of its stdin.
export function observeDebugAdapterInput(input, fail) { input.on('error', fail); }
// A malformed RPC must not silently become a different valid project path or
// terminal input. Streaming decoding still admits split multibyte characters.
export function observeDebugRpcInput(stream, receive, fail) {
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let failed = false;
  const decode = (bytes, options) => {
    if (failed) return;
    let text;
    try { text = utf8.decode(bytes, options); }
    catch (error) { failed = true; fail(Error('Invalid UTF-8 in debug RPC.', { cause: error })); return; }
    try { if (text) receive(text); }
    catch (error) { failed = true; fail(error); }
  };
  stream.on('data', bytes => decode(bytes, { stream: true }));
  stream.once('end', () => decode());
}
export function observeDebugAdapterOutput(stream, decode, fail) {
  let ended = false, failed = false;
  const report = error => { if (!failed) { failed = true; fail(error); } };
  stream.on('data', chunk => { if (!failed) try { decode(chunk); } catch (error) { report(error); } });
  stream.once('end', () => { ended = true; if (!failed) try { decode.finish(); } catch (error) { report(error); } });
  stream.on('error', report);
  stream.once('close', () => { if (!ended) report(Error('Debug adapter output closed before end of stream.')); });
}
export function forwardDebugAdapterStderr(stream, send, fail = () => {}) {
  stream.setEncoding('utf8');
  stream.on('data', data => send({ kind: 'stderr', data }));
  stream.on('error', fail);
}
export async function listenDebugEndpoint(server, path, secure = chmod, closeClients = () => {}, cleanupTimeoutMs = 5000) {
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(path, ok); });
  try { await secure(path, 0o600); }
  catch (error) {
    const failures = [];
    try { closeClients(); } catch (failure) { failures.push(failure); }
    try { await waitForDebugReceipt(new Promise((ok, fail) => server.close(failure => failure ? fail(failure) : ok())), cleanupTimeoutMs, 'Debug IPC listener close'); }
    catch (failure) { failures.push(failure); }
    if (failures.length) throw new AggregateError([error, ...failures], 'Debug endpoint security and cleanup failed.', { cause: error });
    throw error;
  }
}
// Verification can yield while the owning socket is closed. Never create a
// terminal after the supervisor has begun retiring the original session.
export async function launchVerifiedDebugTerminal({ verify, active, spawn }) {
  await verify();
  if (!active()) throw Error('The original debug session ended before terminal launch');
  return spawn();
}
// node-pty can report exitCode 0 together with a termination signal. The
// signal is authoritative; an ordinary process exit code was not observed.
export function pythonTerminalExitEvent(exit) {
  const signalled = exit.signal !== undefined && exit.signal !== null && exit.signal !== 0;
  return { kind: 'terminalExit', exitCode: signalled ? undefined : exit.exitCode, signal: exit.signal };
}
// A reaped PID can already identify an unrelated child of this backend. Do
// not ask the tree helper to act on an identity known to have disappeared.
export async function retirePythonDebugTree({ pid, exited, snapshot, run }) {
  if (!pid) return;
  if (exited()) throw Error('Original debug process exited before descendant cleanup; its identity is unconfirmed');
  const result = await run(String(pid), snapshot ? '--force-snapshot' : '--force');
  if (snapshot && result.stdout !== 'YNX_PROCESS_TREE_SNAPSHOT_CAPTURED\n') throw Error('Original Python adapter snapshot was not confirmed');
}
export async function finishPythonDebugAdapter(code, signal, stop, send, close, shouldSend = () => true) {
  let message;
  try { await stop(); message = { kind: 'exit', code, signal }; }
  catch { message = { kind: 'error', message: 'Python debug cleanup could not be verified' }; }
  if (!shouldSend()) return;
  try { send(message); } finally { close(); }
}
export async function finishPythonDebugFailure(error, stop, send, close) {
  let message = debugFailureMessage(error);
  try { if (stop) await stop(); }
  catch (cleanup) { message += '; debug cleanup is unconfirmed: ' + debugFailureMessage(cleanup, 'original cleanup outcome is unconfirmed'); }
  try { send({ kind: 'error', message }); } finally { close(); }
}
export async function finishExplicitPythonDebugStop(stop, shouldSend, send, close) {
  await stop();
  if (shouldSend()) { send({ kind: 'stop-result' }); close(); }
}
// A terminal exit can race already queued UI input/resize messages. Validate
// their framing, but do not touch a PTY whose original exit is confirmed.
export function forwardDebugTerminalControl(message, terminal, ended) {
  if (!terminal) return false;
  if (message.op === 'input') {
    if (typeof message.data !== 'string' || message.data.length > 65536) throw Error('Invalid terminal input');
    if (!ended) terminal.write(message.data);
    return true;
  }
  if (message.op === 'resize') {
    if (![message.columns, message.rows].every(n => Number.isInteger(n) && n > 0 && n <= 1000)) throw Error('Invalid terminal dimensions');
    if (!ended) terminal.resize(message.columns, message.rows);
    return true;
  }
  return false;
}
export function createDebugRpcQueue(receive, isClosed, fail, { maxBytes = MAX_FRAME, maxPending = 1024 } = {}) {
  let queue = Promise.resolve(), pending = 0, bytes = 0, failed = false;
  const abort = error => { if (!failed) { failed = true; fail(error); } };
  return line => {
    if (failed || isClosed()) return Promise.resolve();
    const size = Buffer.byteLength(line, 'utf8');
    if (pending >= maxPending || size > maxBytes || bytes + size > maxBytes) {
      abort(Error('Debug RPC queue exceeded its bound'));
      return Promise.resolve();
    }
    pending++; bytes += size;
    queue = queue.then(async () => {
      try { if (!failed && !isClosed()) await receive(JSON.parse(line)); }
      finally { pending--; bytes -= size; }
    }).catch(abort);
    return queue;
  };
}
export async function waitForDebugReceipt(operation, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(`${label} is unconfirmed.`)), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}
export function createDebugPreparationTracker() {
  const pending = new Set();
  return {
    size: () => pending.size,
    track(operation) {
      pending.add(operation);
      operation.then(() => pending.delete(operation), () => pending.delete(operation));
      return operation;
    },
    async wait(timeoutMs) {
      if (!pending.size) return;
      let timer;
      try {
        await Promise.race([Promise.allSettled([...pending]), new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Debug preparation cleanup is unconfirmed.')), timeoutMs);
        })]);
      } finally { clearTimeout(timer); }
    },
  };
}
export const DEBUGPY_PINS = Object.freeze({
  'adapter/__main__.py': 'ce6d475e0a1e5dce3cc79b51c254561a8031041b31f1d11904a53dad4e5a095f',
  'adapter/clients.py': '92df10a72a3c013f55b856e56236649b2f9dfbc5d056735ce2e525fbaea2db7c',
  'adapter/launchers.py': '492d736c4462b2a88f709f43ec39113075222f7c7662f7820fb3f87aa0d13a3f',
  'adapter/servers.py': 'fcda211deb9c2fada184ee4d4cfa4373970c743d2a8866bd5f8c9ca99af3885b',
  'common/sockets.py': 'e3e5f47c3805e9b628b8f536c079bb9eb9d4bba81a8f421544b7aa8540e1f23a',
  'server/cli.py': '1a97b9ca4e1438df58bdf06cc039c20ed20dfcc056795e6fcdc0c3366549b3e9',
});
const PTY_JS_PINS = {
  'lib/index.js': 'c1b82c92c4c63aaa8e8441fc5a291c4727cd3f3550666d2fec7250e0f6d4b173',
  'lib/unixTerminal.js': 'a62e3a60c3bc1b0e7261f58284856df748dcee6761a2bc7a5a5ba98b22660473',
  'lib/utils.js': 'f75ad341c13fbf1a9a6605d7ee42dff5bbc5d43b7b381e413fb97eb1b8300beb',
  'lib/terminal.js': '5ed5cd66a766afba4a04093284e999f8516d41936501839055800b10eca5d304',
  'lib/eventEmitter2.js': 'f1c14613aa90c10def4ca7238329270871997eb26f919f7074dc25533e3e75dd',
};
export async function loadSealedDebugPty() {
  if (process.platform !== 'darwin' || !['v26.7.0', 'v24.19.0'].includes(process.version)) throw Error('Debug PTY requires the reviewed sealed macOS Node');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../node_modules/node-pty');
  const require = createRequire(import.meta.url);
  if (require.resolve('node-pty') !== join(root, 'lib/index.js')) throw Error('Debug PTY resolved outside the owned package closure');
  const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  if (metadata.name !== 'node-pty' || metadata.version !== '1.1.0' || metadata.license !== 'MIT') throw Error('Unsupported debug PTY identity');
  for (const directory of ['build/Release', 'build/Debug']) {
    try { await lstat(join(root, directory)); throw Error('Unreviewed debug PTY build override'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const native = {
    arm64: ['e6457d66f45af3facd02920a5b212164e80fe0bb758afe6e6eab1eceeba3fc9a', '21c589109bca43e287df884f3c34ab888033a83927ea7d273949ac5030583f26'],
    x64: ['edab585d5c5c7bf35143a7a53b7d72652e90723b5f9635dfd55b2333f7069198', '46a4455777c6122d7e71cd706ea4b37b19bedd297684be8b6dabb833ff2a3965'],
  }[process.arch];
  if (!native) throw Error('Unsupported debug PTY architecture');
  const pins = { 'package.json': 'f8b6a14f7022c14f1cd5d109486f5dacd32bffb63a9a63e38eced37dacb47439',
    LICENSE: 'a3d60eaf32d2fb09c9d82ef39f14bd6e2c0f3ca7de30daa827486c0d6f8b6e9f',
    ...PTY_JS_PINS, [`prebuilds/darwin-${process.arch}/pty.node`]: native[0], [`prebuilds/darwin-${process.arch}/spawn-helper`]: native[1] };
  const ledgerPath = join(root, 'YNX-SIGNED-DISTRIBUTION.json'); await canonical(ledgerPath);
  const ledgerBytes = await readFile(ledgerPath), ledger = JSON.parse(ledgerBytes);
  if (ledger.schemaVersion !== 1 || ledger.name !== 'node-pty' || ledger.version !== '1.1.0' || ledger.platform !== `darwin-${process.arch}` || ledger.signingClass !== 'adhoc-no-team-id' || !Array.isArray(ledger.files) || ledger.files.length !== Object.keys(pins).length) throw Error('Debug PTY signed distribution is invalid');
  const resources = resolve(root, '../../../../..'), provenancePath = join(resources, 'build-provenance.json'); await canonical(provenancePath);
  const provenance = JSON.parse(await readFile(provenancePath, 'utf8'));
  if (provenance.debugPtyDistribution?.path !== 'Contents/Resources/code/apps/developer/node_modules/node-pty/YNX-SIGNED-DISTRIBUTION.json' || provenance.debugPtyDistribution.sha256 !== createHash('sha256').update(ledgerBytes).digest('hex')) throw Error('Debug PTY distribution provenance differs');
  if (await realpath(process.execPath) !== join(resources, 'runtime/node')) throw Error('Debug supervisor must use this App sealed Node runtime');
  const paths = new Set();
  for (const entry of ledger.files) {
    if (!Object.hasOwn(pins, entry.path) || paths.has(entry.path) || entry.sourceSha256 !== pins[entry.path] || !/^[a-f0-9]{64}$/.test(entry.bundledSha256 || '') || entry.kind !== (entry.path.startsWith('prebuilds/') ? 'macho' : 'source') || entry.kind === 'source' && entry.bundledSha256 !== entry.sourceSha256 || entry.sourceMode !== 0o644 || entry.bundledMode !== (entry.path.endsWith('/spawn-helper') ? 0o755 : 0o644)) throw Error('Debug PTY source provenance changed');
    paths.add(entry.path);
  }
  for (const [relative, digest] of Object.entries(pins)) {
    const path = join(root, relative); await canonical(path);
    const entry = ledger.files.find(entry => entry.path === relative);
    if (((await lstat(path)).mode & 0o777) !== entry.bundledMode) throw Error('Debug PTY file mode changed');
    if (createHash('sha256').update(await readFile(path)).digest('hex') !== entry.bundledSha256) throw Error('Debug PTY closure changed');
    if (entry.kind === 'macho') {
      if (relative.endsWith('/spawn-helper') && !((await lstat(path)).mode & 0o111)) throw Error('Debug PTY spawn helper is not executable');
      await exec('/usr/bin/codesign', ['--verify', '--strict', path], { timeout: 5000 });
      const display = await exec('/usr/bin/codesign', ['--display', '--verbose=2', path], { timeout: 5000 });
      if (!/Signature=adhoc/.test(display.stderr) || !/TeamIdentifier=not set/.test(display.stderr)) throw Error('Debug PTY signing class changed');
    }
  }
  return require(join(root, 'lib/index.js'));
}
export const isDebugPathInside = (root, candidate) => { if(typeof root!=='string'||typeof candidate!=='string'||!isAbsolute(root)||!isAbsolute(candidate))return false;const part=relative(root,candidate);return part !== '..' && !part.startsWith('..'+sep) && !isAbsolute(part); };
const inside = isDebugPathInside;
const exact = path => typeof path === 'string' && isAbsolute(path) && resolve(path) === path && !path.includes('\0');
async function canonical(path, directory = false) {
  if (!exact(path) || await realpath(path) !== path) throw Error('Debug path must be canonical');
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile())) throw Error('Unsupported debug path');
  return stat;
}
export async function resolveDebugWorkingDirectory(workspace, adapterCwd, requested) {
  if (typeof requested !== 'string' || !requested || requested.includes('\0')) throw Error('Invalid debug working directory');
  const candidate = resolve(adapterCwd, requested);
  await canonical(candidate, true);
  if (!inside(workspace, candidate)) throw Error('Debug working directory is outside this project');
  return candidate;
}
function environment(base, extra = {}) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra) || Object.keys(extra).length > 256) throw Error('Invalid debug environment');
  const result = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || !(value === null || typeof value === 'string' && !value.includes('\0') && value.length <= 65536)) throw Error('Invalid debug environment value');
    if (value === null) delete result[key]; else result[key] = value;
  }
  for (const key of Object.keys(result)) if (key.startsWith('YNX_DEBUG_')) delete result[key];
  result.PYTHONDONTWRITEBYTECODE = '1';
  return result;
}
export function normalizePythonLaunchEnvironment(extra = {}) {
  // Validate the same contract as the supervisor environment, but keep null
  // values: debugpy uses them to remove inherited variables from the target.
  environment({}, extra);
  const result = Object.fromEntries(Object.entries(extra).filter(([key]) => !key.startsWith('YNX_DEBUG_')));
  result.PYTHONDONTWRITEBYTECODE = '1';
  return result;
}
export function debugSessionPolicy(base, ports, bootstrap) {
  if (!Array.isArray(ports) || ports.length !== 3 || new Set(ports).size !== 3 || ports.some(p => !Number.isInteger(p) || p < 1024 || p > 65535)) throw Error('Invalid debug endpoint allocation');
  if (!exact(bootstrap)) throw Error('Invalid debug bootstrap');
  const escape = value => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  const ancestors = []; for (let p = dirname(bootstrap); p !== '/'; p = dirname(p)) ancestors.push(p);
  return base + `\n(allow file-read* (literal "${escape(bootstrap)}"))` + ancestors.map(p => `\n(allow file-read-metadata (literal "${escape(p)}"))`).join('') +
    ports.map(p => `\n(allow network-bind (local ip "localhost:${p}"))\n(allow network-inbound (local ip "localhost:${p}"))\n(allow network-outbound (remote ip "localhost:${p}"))`).join('');
}
export function dapDecoder(receive) {
  let buffer = Buffer.alloc(0); const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const decode = data => {
    buffer = Buffer.concat([buffer, data]);
    while (buffer.length) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) {
        // A split CRLF delimiter does not belong to the header. Account for
        // its partial suffix so the limit is independent of socket chunks.
        const n = buffer.length, suffix = n >= 3 && buffer[n-3] === 13 && buffer[n-2] === 10 && buffer[n-1] === 13 ? 3 :
          n >= 2 && buffer[n-2] === 13 && buffer[n-1] === 10 ? 2 : n >= 1 && buffer[n-1] === 13 ? 1 : 0;
        if (n - suffix > 8192) throw Error('Invalid DAP header'); return;
      }
      if (end > 8192) throw Error('Invalid DAP header');
      const header = buffer.subarray(0, end).toString('ascii');
      const matches = header.split('\r\n').map(line => /^Content-Length: (\d+)$/i.exec(line)).filter(Boolean);
      if (matches.length !== 1) throw Error('Invalid DAP length');
      const size = Number(matches[0][1]);
      if (size < 1 || size > MAX_FRAME) throw Error('DAP message exceeds session bound');
      if (buffer.length < end + 4 + size) return;
      let body; try { body = utf8.decode(buffer.subarray(end + 4, end + 4 + size)); }
      catch (error) { throw Error('Invalid UTF-8 in debug adapter message.', { cause: error }); }
      const message = JSON.parse(body);
      buffer = buffer.subarray(end + 4 + size); receive(message);
    }
  };
  decode.finish = () => { if (buffer.length) throw Error('Incomplete debug adapter message at end of stream.'); };
  return decode;
}
const encodeDap = message => { const body = JSON.stringify(message); return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`; };
async function closeDebugEndpointServers(servers) {
  const results = await Promise.allSettled(servers.map(s => new Promise((ok, fail) => s.close(error => error ? fail(error) : ok()))));
  const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
  if (failures.length) {
    const unknown = new AggregateError(failures, 'Debug endpoint release is unconfirmed.');
    unknown.code = 'YNX_DEBUG_ENDPOINT_RELEASE_UNKNOWN'; throw unknown;
  }
}
export async function allocateDebugEndpoints(leased, makeServer = createServer) {
  const servers = [], ports = [];
  const close = () => closeDebugEndpointServers(servers);
  try {
    while (ports.length < 3) {
      const server = makeServer(); await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
      // Register the live listener before inspecting its address, so every
      // subsequent failure passes through the same confirmed cleanup path.
      servers.push(server);
      const address = server.address(), port = address && typeof address === 'object' ? address.port : undefined;
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid debug endpoint address');
      if (leased.has(port)) { servers.pop(); await closeDebugEndpointServers([server]); continue; }
      leased.add(port); ports.push(port);
    }
    let releasing; return { ports, release: () => releasing ||= close() };
  } catch (error) {
    try { await close(); } catch (failure) {
      const unknown = new AggregateError([error, failure], 'Debug endpoint allocation and cleanup failed.', { cause: error });
      unknown.code = 'YNX_DEBUG_ENDPOINT_RELEASE_UNKNOWN'; throw unknown;
    }
    ports.forEach(p => leased.delete(p)); throw error;
  }
}

// Runs OUTSIDE the ordinary workbench sandbox. Each child receives a fresh
// stricter session policy; the workbench itself receives only this Unix socket.
export async function createDebugSessionSupervisor({ context, plugins, runtime, basePolicy, env, pathIdentities = [], pathIdentityHelper, bootstrap = fileURLToPath(new URL('./local-debugpy-bootstrap.py', import.meta.url)), lifetimeMs = 2 * 60 * 60 * 1000, maxSessions = 8, cleanupTimeoutMs = 5000, warn = () => {} }) {
  await canonical(context.ipcTemporary, true); await canonical(bootstrap);
  const directory = await lstat(context.ipcTemporary);
  if (directory.uid !== process.getuid() || (directory.mode & 0o777) !== 0o700) throw Error('Debug supervisor needs its private IPC directory');
  if (!Number.isInteger(lifetimeMs) || lifetimeMs < 1000 || lifetimeMs > 2 * 60 * 60 * 1000 || !Number.isInteger(maxSessions) || maxSessions < 1 || maxSessions > 16 || !Number.isInteger(cleanupTimeoutMs) || cleanupTimeoutMs < 50 || cleanupTimeoutMs > 5000) throw Error('Invalid debug session budget');
  const path = join(context.ipcTemporary, 'debug.sock'), credential = randomBytes(32).toString('hex');
  const sessions = new Set(), sockets = new Set(), leased = new Set(), seen = new Set(), preparations = createDebugPreparationTracker();
  const pty = await loadSealedDebugPty();
  let stopped = false, faulted = false, preparing = 0;
  const cleanupErrors = [];
  const reportCleanup = error => { if (!cleanupErrors.includes(error)) { cleanupErrors.push(error); try { warn(error); } catch {} } };
  const admissionUnavailable = except => stopped || faulted || [...sessions].some(value => value !== except && value.state().stopping);
  const bundledBootstrap = fileURLToPath(new URL('./local-debugpy-bootstrap.py', import.meta.url));
  const inspectBootstrap = bootstrap === bundledBootstrap ? inspectBundledRuntimePathIdentity : inspectWorkspacePathIdentity;
  const bootstrapProof = pathIdentityHelper ? await inspectBootstrap({ helper: pathIdentityHelper, path: bootstrap }) : undefined;
  async function interpreter(path) {
    // Project virtualenv symlinks to the already readable trusted CLT Python
    // qualify by canonical target; other interpreters need their own admission.
    if (!exact(path)) throw Error('Select an absolute local Python interpreter');
    const target = await realpath(path); const stat = await canonical(target);
    if (!(stat.mode & 0o111) || !(inside('/Library/Developer/CommandLineTools', target) && stat.uid === 0 || inside(context.workspace, target))) throw Error('Python interpreter is outside admitted local project/runtime');
    return target;
  }
  async function within(path, allowPlugins = false) {
    await canonical(path, true);
    if (!inside(context.workspace, path) && !(allowPlugins && inside(plugins, path))) throw Error('Debug working directory is outside this project');
    return path;
  }
  async function descriptor(request) {
    const command = await interpreter(request.command), args = request.args;
    if (!Array.isArray(args) || args.length < 1 || args.length > 12 || args.some(a => typeof a !== 'string' || a.includes('\0'))) throw Error('Invalid debug adapter arguments');
    // Interpreter flags from the official resolver precede the adapter entry.
    const index = args.findIndex(a => a.endsWith('/bundled/libs/debugpy/adapter'));
    if (index < 0 || args.slice(0, index).some(a => !['-E', '-s', '-S', '-u', '-B', '-I'].includes(a))) throw Error('Unsupported custom debug adapter; reviewed bundled debugpy is required');
    const adapter = args[index]; await canonical(adapter, true);
    if (!inside(plugins, adapter)) throw Error('Debug adapter is outside sealed project plugin copy');
    const debugpy = dirname(adapter), extension = resolve(debugpy, '../../..');
    const manifest = JSON.parse(await readFile(join(extension, 'package.json'), 'utf8'));
    if (manifest.publisher !== 'ms-python' || manifest.name !== 'debugpy' || manifest.version !== '2026.6.0') throw Error('Unsupported Python debug extension identity');
    for (const [relative, digest] of Object.entries(DEBUGPY_PINS)) {
      const file = join(debugpy, relative); await canonical(file);
      if (createHash('sha256').update(await readFile(file)).digest('hex') !== digest) throw Error('Debugpy source contract changed');
    }
    if (await composedTreeDigest(dirname(debugpy)) !== 'f4d77913f33c887299f3772dbe948cb567a2dc97cfdc171759797699045117ef') throw Error('Debugpy complete retained library closure changed');
    const tail = args.slice(index + 1);
    if (tail.length && !(tail.length === 2 && tail[0] === '--log-dir' && inside(extension, tail[1]) && await within(tail[1], true))) throw Error('Unsupported debug adapter options');
    const cwd = await within(request.options?.cwd || context.workspace);
    return { command, flags: args.slice(0, index), debugpy, args: tail, cwd, env: environment(env, request.options?.env) };
  }
  const server = createServer(socket => {
    sockets.add(socket); let session, opening = false, buffer = '', expired = false, failed = false, stopRequested = false;
    const handshake = setTimeout(() => { expired = true; socket.destroy(); }, 5000);
    const send = message => { if (!socket.destroyed && !socket.writableEnded) { if (socket.writableLength > MAX_FRAME) socket.destroy(); else socket.write(JSON.stringify(message) + '\n'); } };
    const fail = error => { if (failed) return; failed = true; void finishPythonDebugFailure(error, session ? () => session.stop() : undefined, send, () => socket.end()).catch(reportCleanup); };
    async function start(request) {
      if (admissionUnavailable() || expired || opening || session || sessions.size + preparing >= maxSessions || request.credential !== credential || request.projectId !== context.id || !/^[a-f0-9-]{36}$/.test(request.requestId || '') || seen.has(request.requestId) || seen.size >= 4096) throw Error('Debug session admission refused');
      opening = true; seen.add(request.requestId); clearTimeout(handshake);
      const cancelled = () => Object.assign(Error('Debug session was cancelled before spawn'), { code: 'YNX_DEBUG_CANCELLED_BEFORE_SPAWN' });
      if (stopRequested) throw cancelled();
      preparing++;
      let data, allocation;
      try {
        data = await descriptor(request); if (stopRequested) throw cancelled(); if (socket.destroyed || admissionUnavailable()) throw Error('Debug session was cancelled during preparation'); allocation = await allocateDebugEndpoints(leased);
        if (socket.destroyed || admissionUnavailable() || stopRequested) {
          try { await waitForDebugReceipt(allocation.release(), cleanupTimeoutMs, 'Debug endpoint release'); } catch (error) { faulted = true; reportCleanup(error); throw error; }
          allocation.ports.forEach(port => leased.delete(port));
          if (stopRequested) throw cancelled(); throw Error('Debug session was cancelled during endpoint allocation');
        }
      }
      catch (error) { preparing--; if (error?.code === 'YNX_DEBUG_ENDPOINT_RELEASE_UNKNOWN') { faulted = true; reportCleanup(error); } throw error; }
      let child, terminal, childDone, terminalEnded = false, terminated = false, adapterLost = false, cleanupFailed = false, explicitStop = false, stopPromise, launch, reverse;
      const escape = path => path.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
      const policy = debugSessionPolicy(basePolicy, allocation.ports, bootstrap) + (bootstrapProof ? bootstrapProof.paths.map(path => `\n(allow file-read* (literal "${escape(path)}"))`).join('') + bootstrapProof.ancestors.map(path => `\n(allow file-read-metadata (literal "${escape(path)}"))`).join('') : '');
      async function stop() {
        if (stopPromise) return stopPromise;
        terminated = true;
        stopPromise = (async () => {
          clearTimeout(timer);
          const failures = adapterLost ? [Error('Original Python debug adapter exited before cleanup was requested')] : [];
          try {
            try { await waitForDebugReceipt(allocation.release(), cleanupTimeoutMs, 'Debug endpoint release'); } catch (error) { failures.push(new Error('Debug endpoint release could not be verified', { cause: error })); }
            for (const [pid, snapshot, exited] of [[terminal?.pid, false, () => terminalEnded], [child?.pid, true, () => adapterLost || child?.exitCode !== null || child?.signalCode !== null]]) {
              try { await retirePythonDebugTree({ pid, snapshot, exited, run: (root, mode) => exec(join(runtime.root, 'lib/backend/ynx-process-tree'), [root, mode], { timeout: cleanupTimeoutMs }) }); }
              catch (error) { failures.push(new Error('Debug descendant cleanup could not be verified', { cause: error })); }
            }
            try { if (terminal && !terminalEnded) terminal.kill(); } catch (error) { failures.push(error); }
            if (childDone) {
              try { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); } catch (error) { failures.push(error); }
              const timeout = setTimeout(() => { try { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); } catch (error) { failures.push(error); } }, 1500);
              try { await Promise.race([childDone, new Promise((_, reject) => setTimeout(() => reject(Error('Debug adapter did not confirm exit')), 3000).unref())]); }
              catch (error) { failures.push(error); } finally { clearTimeout(timeout); }
            }
          } catch (error) { failures.push(error); }
          finally {
            if (!failures.length) { sessions.delete(session); allocation.ports.forEach(p => leased.delete(p)); }
          }
          if (failures.length) { cleanupFailed = true; faulted = true; const error = new AggregateError(failures, 'Debug cleanup is unverified; endpoint leases retained and new sessions refused'); reportCleanup(error); throw error; }
        })(); return stopPromise;
      }
      const timer = setTimeout(() => { send({ kind: 'error', message: 'Local debug session reached its two-hour limit' }); socket.end(); stop().catch(reportCleanup); }, lifetimeMs);
      session = { id: randomUUID(), ports: allocation.ports, stop, state: () => ({ adapterPid: child?.pid, terminalPid: terminal?.pid, stopping: terminated, cleanupFailed }) }; sessions.add(session);
      preparing--;
      try {
        await waitForDebugReceipt(allocation.release(), cleanupTimeoutMs, 'Debug endpoint release');
        for (const proof of [...pathIdentities, ...(bootstrapProof ? [bootstrapProof] : [])]) await assertWorkspacePathIdentity(proof);
        if (stopRequested) throw cancelled(); if (socket.destroyed || admissionUnavailable(session)) throw Error('Debug session was cancelled before spawn');
        child = spawn('/usr/bin/sandbox-exec', ['-p', policy, data.command, ...data.flags, bootstrap, JSON.stringify({ debugpy: data.debugpy, ports: allocation.ports, args: data.args })], { env: data.env, cwd: data.cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
        observeDebugAdapterInput(child.stdin, fail);
        childDone = new Promise(ok => child.once('close', ok));
        child.once('error', fail);
        const decode = dapDecoder(message => {
          if (message.type === 'request' && message.command === 'runInTerminal') {
            if (reverse) throw Error('Duplicate terminal launch'); reverse = message;
          }
          send({ kind: 'dap', message });
        });
        observeDebugAdapterOutput(child.stdout, decode, fail);
        forwardDebugAdapterStderr(child.stderr, send, fail);
        child.once('close', (code, signal) => { if (!terminated && Number.isSafeInteger(child?.pid) && child.pid > 0) adapterLost = true; if (!explicitStop && !failed) void finishPythonDebugAdapter(code, signal, stop, send, () => socket.end(), () => !failed).catch(reportCleanup); });
        session.receive = async message => {
          if (message.op === 'stop') { explicitStop = true; await finishExplicitPythonDebugStop(stop, () => !failed, send, () => socket.end()); return; }
          if (stopRequested) return;
          if (terminated) throw Error('Debug session has ended');
          if (message.op === 'dap') {
            const dap = message.message;
            if (!dap || typeof dap !== 'object') throw Error('Invalid debug protocol message');
            if (dap.type === 'request' && ['launch', 'attach'].includes(dap.command)) {
              if (launch || dap.command !== 'launch') throw Error('This supervisor admits one local launch');
              const args = dap.arguments || {};
              if (args.console === 'externalTerminal' || args.sudo || args.debugAdapterHost && !['127.0.0.1', 'localhost'].includes(args.debugAdapterHost)) throw Error('Only local internal/integrated Python launch is supported');
              if (args.cwd) args.cwd = await resolveDebugWorkingDirectory(context.workspace, data.cwd, args.cwd);
              if (args.program) {
                const p = await realpath(resolve(args.cwd || data.cwd, args.program)); await canonical(p);
                if (!inside(context.workspace, p) && !inside(plugins, p)) throw Error('Python program is outside this project');
                // Resolve relative launch entries against their actual cwd, as
                // the normal VS Code provider does. Never rewrite launch.json.
                args.program = p;
              }
              args.env = normalizePythonLaunchEnvironment(args.env); launch = args;
            }
            if (terminated || stopped || stopRequested || socket.destroyed) throw Error('The original debug session ended before forwarding the request');
            if (!child.stdin.write(encodeDap(dap)) && child.stdin.writableLength > MAX_FRAME) throw Error('Debug adapter input exceeded buffer bound');
          } else if (message.op === 'terminal') {
            if (!launch || !reverse || terminal || message.requestSeq !== reverse.seq || reverse.arguments?.kind !== 'integrated' || reverse.arguments?.argsCanBeInterpretedByShell) throw Error('Terminal request is not bound to this debug launch');
            const request = reverse.arguments, args = request.args;
            if (!Array.isArray(args) || args.length < 5 || args.length > 1024 || args.some(a => typeof a !== 'string' || a.includes('\0'))) throw Error('Invalid Python launcher argv');
            const command = await interpreter(args[0]);
            const at = args.indexOf(join(data.debugpy, 'launcher'));
            if (at < 1 || args.slice(1, at).some(a => !['-E', '-s', '-S', '-u', '-B', '-I'].includes(a)) || args[at + 1] !== String(allocation.ports[2]) || args[at + 2] !== '--') throw Error('Terminal command is not the pinned session launcher');
            const cwd = await within(request.cwd || launch.cwd || context.workspace);
            const terminalEnv = environment(data.env, request.env);
            await launchVerifiedDebugTerminal({
              verify: async () => { for (const proof of [...pathIdentities, ...(bootstrapProof ? [bootstrapProof] : [])]) await assertWorkspacePathIdentity(proof); },
              active: () => !terminated && !stopped && !stopRequested && !socket.destroyed,
              // Register the exact terminal and its exit observer before
              // yielding so stop() can see and retire the spawned process.
              spawn: () => {
                terminal = pty.spawn('/usr/bin/sandbox-exec', ['-p', policy, command, ...args.slice(1)], { name: 'xterm-256color', cols: 80, rows: 24, cwd, env: terminalEnv });
                terminal.onData(data => send({ kind: 'terminalData', data }));
                terminal.onExit(exit => { terminalEnded = true; send(pythonTerminalExitEvent(exit)); });
                return terminal;
              },
            });
            if (terminated || stopped || stopRequested || socket.destroyed) throw Error('The original debug session ended during terminal launch');
            child.stdin.write(encodeDap({ type: 'response', seq: 0, request_seq: reverse.seq, command: 'runInTerminal', success: true, body: { processId: terminal.pid } }));
            send({ kind: 'terminalReady', pid: terminal.pid });
          } else if (forwardDebugTerminalControl(message, terminal, terminalEnded)) { /* Already delivered or the original PTY has exited. */ }
          else throw Error('Unknown debug session operation');
        };
        send({ kind: 'ready', sessionId: session.id, ports: allocation.ports });
      } catch (error) {
        try { await stop(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Debug startup and cleanup failed.', { cause: error }); }
        throw error;
      }
    }
    const enqueue = createDebugRpcQueue(async message => {
      if (!session) { if (message.op !== 'start') throw Error('Debug handshake required'); try { await preparations.track(start(message)); } catch (error) { if (stopRequested && error?.code === 'YNX_DEBUG_CANCELLED_BEFORE_SPAWN') { send({ kind: 'stop-result' }); socket.end(); return; } throw error; } }
      else await session.receive(message);
    }, () => failed || stopped || socket.destroyed || socket.writableEnded, fail);
    observeDebugRpcInput(socket, chunk => {
      buffer += chunk; if (Buffer.byteLength(buffer) > MAX_FRAME) { fail(Error('Debug RPC exceeded size bound')); return; }
      for (let index; (index = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        try { if (JSON.parse(line)?.op === 'stop') stopRequested = true; } catch {}
        enqueue(line);
      }
    }, fail);
    socket.on('error', () => {});
    socket.once('close', () => { clearTimeout(handshake); sockets.delete(socket); session?.stop().catch(reportCleanup); });
  });
  await listenDebugEndpoint(server, path, chmod, () => { for (const socket of sockets) socket.destroy(); }, cleanupTimeoutMs);
  let closing;
  return { path, credential, projectId: context.id, activeSessions: () => sessions.size, sessionStates: () => [...sessions].map(session => session.state()),
    stop: () => closing ||= (async () => {
      stopped = true; sockets.forEach(s => s.destroy());
      const failures = (await Promise.allSettled([...sessions].map(s => s.stop()).concat(preparations.wait(cleanupTimeoutMs)))).filter(result => result.status === 'rejected').map(result => result.reason);
      try { await new Promise((ok, fail) => server.close(error => error ? fail(error) : ok())); } catch (error) { failures.push(error); }
      try { await unlink(path); } catch (error) { if (error.code !== 'ENOENT') failures.push(error); }
      for (const error of cleanupErrors) if (!failures.includes(error)) failures.push(error);
      if (failures.length) throw new AggregateError(failures, 'Local debug supervisor stopped with unverified child cleanup');
    })() };
}
