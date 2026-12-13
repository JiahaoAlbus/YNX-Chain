/** Explicit service-owner entry, loopback only, behind the owner's existing HTTPS site. */
import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startNymProofServer } from './normal-proof-server.mjs';
import { createProofConsumptionStore, createScopedProofSite } from './scoped-proof-site.mjs';

export async function readProofAdmission(path) {
  if (resolve(path) !== path || await realpath(dirname(path)) !== dirname(path)) throw new Error('Canonical admission path required');
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.uid !== process.getuid() || before.nlink !== 1
        || (before.mode & 0o777) !== 0o600 || before.size < 1 || before.size > 1024) throw new Error('Private small admission required');
    const bytes = Buffer.alloc(before.size + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const after = await file.stat();
    if (bytesRead !== before.size || before.dev !== after.dev || before.ino !== after.ino
        || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('Admission changed');
    return JSON.parse(bytes.subarray(0, bytesRead));
  } finally { await file.close(); }
}

export async function startScopedProofServer({ origin, responseSHA256, port, admission, stateDirectory }) {
  const site = createScopedProofSite({ origin, responseSHA256 }, admission, createProofConsumptionStore(stateDirectory));
  const runtime = await startNymProofServer({ origin, responseSHA256, port, scopedSite: site });
  let closing;
  let timer;
  let resolveClosed;
  const closed = new Promise(accept => { resolveClosed = accept; });
  const stop = () => {
    if (closing) return closing;
    // Local revocation and its durable hash-only tombstone precede async listener close.
    site.revoke();
    clearTimeout(timer);
    closing = runtime.stop();
    closing.then(resolveClosed, resolveClosed);
    return closing;
  };
  timer = setTimeout(() => { stop().catch(() => {}); }, Math.ceil(site.remainingMilliseconds()));
  return Object.freeze({ address: runtime.address, stop, closed,
    snapshot() {
      const transport = runtime.snapshot();
      return { ...site.snapshot(), pid: process.pid, requests: transport.requests,
        responsesFinished: transport.responsesFinished, responsesClosedEarly: transport.responsesClosedEarly,
        loopbackPort: runtime.address.port, listenerStopped: transport.listenerStopped,
        publicDeploymentStarted: false, normalTLSValidated: false, productionEligibility: false };
    } });
}

async function command(args) {
  if (args[0] !== '--serve-scoped-loopback') throw new Error('Explicit service-owner invocation required');
  const options = {};
  for (let index = 1; index < args.length; index += 2) {
    const key = args[index];
    if (!['--origin', '--response-sha256', '--port', '--admission', '--state-directory', '--receipt'].includes(key)
        || options[key] !== undefined || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Exact server options required');
    options[key] = args[index + 1];
  }
  if (Object.keys(options).length !== 6 || !/^(0|[1-9][0-9]{0,4})$/.test(options['--port'])) throw new Error('Complete server options required');
  const admission = await readProofAdmission(options['--admission']);
  const path = options['--receipt'];
  const parent = dirname(path);
  const metadata = await stat(parent);
  if (resolve(path) !== path || await realpath(parent) !== parent || metadata.uid !== process.getuid()
      || (metadata.mode & 0o777) !== 0o700) throw new Error('Private receipt directory required');
  const receipt = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let runtime;
  let closing;
  const close = () => {
    if (closing) return closing;
    closing = (async () => {
      if (runtime) await runtime.stop();
      await receipt.writeFile(JSON.stringify(runtime?.snapshot() ?? { started: false, productionEligibility: false }) + '\n');
      await receipt.sync();
      await receipt.close();
      process.off('SIGTERM', close);
      process.off('SIGINT', close);
    })();
    closing.catch(() => { process.exitCode = 1; });
    return closing;
  };
  try {
    runtime = await startScopedProofServer({ origin: options['--origin'], responseSHA256: options['--response-sha256'],
      port: Number(options['--port']), admission, stateDirectory: options['--state-directory'] });
    process.once('SIGTERM', close);
    process.once('SIGINT', close);
    runtime.closed.then(() => { close(); });
    process.stdout.write(JSON.stringify({ ...runtime.snapshot(), ready: true }) + '\n');
  } catch (error) { await close(); throw error; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  command(process.argv.slice(2)).catch(() => {
    process.stderr.write('Scoped proof service rejected input or failed locally\n');
    process.exitCode = 1;
  });
}
