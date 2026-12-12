// Explicit local development mode only. Never feeds the spending balance,
// authorization, signing or submission services.
import { get } from 'node:http';
import { inspectCommittedAccountDATA } from './wallet-committed-account-data.mjs';

function unavailable() { return Error('ISOLATED_LEDGER_UNAVAILABLE'); }
function read(port, path) {
  return new Promise((resolve, reject) => {
    const req = get({hostname:'127.0.0.1', port, path, agent:false, headers:{Accept:'application/json'}}, res => {
      if (res.statusCode !== 200 || !/^application\/json(?:;|$)/i.test(res.headers['content-type'] ?? '') ||
          !/\bno-store\b/i.test(res.headers['cache-control'] ?? '') || res.headers['content-encoding']) {
        res.destroy(); reject(unavailable()); return;
      }
      let size = 0;
      const parts = [];
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 16384) { res.destroy(); reject(unavailable()); return; }
        parts.push(chunk);
      });
      res.once('end', () => {
        try {
          if (!res.complete) throw unavailable();
          resolve({status:200, text:new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(parts))});
        } catch { reject(unavailable()); }
      });
      res.once('error', () => reject(unavailable()));
      res.once('aborted', () => reject(unavailable()));
    });
    const timer = setTimeout(() => req.destroy(unavailable()), 4000);
    req.once('close', () => clearTimeout(timer));
    req.once('error', () => reject(unavailable()));
  });
}

export function isolatedLedger(config) {
  const {port,...pins} = JSON.parse(config);
  if (!Number.isInteger(port) || port < 38000 || port > 48000 ||
      Object.keys(pins).length !== 3 ||
      !['nativeGenesisHash','cometGenesisSHA256','migrationStateHash'].every(k =>
        typeof pins[k] === 'string' && /^[0-9a-f]{64}$/.test(pins[k]) && !/^0+$/.test(pins[k]))) throw unavailable();
  const query = new URLSearchParams(pins).toString();
  let highest;
  return async function observe(access, status) {
    const initial = access.status();
    function current() {
      access.assertUnlocked();
      const now = access.status();
      if (initial.locked || initial.authenticating || now.account !== initial.account || now.revision !== initial.revision) throw unavailable();
    }
    current();
    const {account} = await status();
    current();
    if (account !== initial.account || typeof account !== 'string' || !/^0x[0-9a-f]{40}$/.test(account)) throw unavailable();
    const wire = await read(port, '/accounts/'+account+'/committed-observation?'+query);
    const result = inspectCommittedAccountDATA(wire, {owner:account,...pins});
    current();
    const after = await status();
    current();
    if (account !== after.account || (highest && (BigInt(result.stateHeight) < BigInt(highest.stateHeight) ||
        (result.stateHeight === highest.stateHeight && result.stateAppHash !== highest.stateAppHash)))) throw unavailable();
    highest = result;
    return {kind:'isolated-ledger',account,observation:result,transferEnabled:false};
  };
}
