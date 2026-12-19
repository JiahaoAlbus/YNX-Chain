// Explicit local development mode only. Never feeds the spending balance,
// authorization, signing or submission services.
import { get } from 'node:http';
import { isolatedLoopbackRead, isRejectedAccountRead } from './isolated-loopback-read.mjs';
import {captureAuthorizationHTTPOriginal} from './original-policy-supplier/operator-policy-original.mjs';
import {inspectCometOperatorProjection} from './original-policy-supplier/comet-projection.mjs';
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
  const secure=typeof config==='string'&&config.startsWith('YLO1.')?isolatedLoopbackRead(config):null;
  const {port,...pins} = JSON.parse(secure?secure.config:config);
  if (!Number.isInteger(port) || port < 38000 || port > 48000 ||
      Object.keys(pins).length !== 3 ||
      !['nativeGenesisHash','cometGenesisSHA256','migrationStateHash'].every(k =>
        typeof pins[k] === 'string' && /^[0-9a-f]{64}$/.test(pins[k]) && !/^0+$/.test(pins[k]))) throw unavailable();
  const query = new URLSearchParams(pins).toString();
  let highest;
  return async function observe(access, status, {review=false}={}) {
    const initial = access.status();
    function current() {
      access.assertUnlocked();
      const now = access.status();
      if (initial.locked || initial.authenticating || now.locked || now.authenticating || now.account !== initial.account || now.revision !== initial.revision) throw unavailable();
    }
    current();
    const {account} = await status();
    current();
    if (account !== initial.account || typeof account !== 'string' || !/^0x[0-9a-f]{40}$/.test(account)) throw unavailable();
    // Preserve the independent balance path. Never treat a policy observation
    // as device/current authority. Discard it unless both reads agree exactly.
    // Only a user-initiated balance check may repeat this one GET. Keep the
    // original selected account and pins. Never retry a review, timeout,
    // authentication failure, malformed reply or transaction operation.
    const readBalance=async()=>{
      const startWall=Date.now(),start=performance.now(),timeout=4000;
      const remaining=()=>{
        current();
        const wall=Date.now()-startWall,elapsed=performance.now()-start;
        if(wall<0||elapsed<0||Math.max(wall,elapsed)>=timeout)throw unavailable();
        return Math.ceil(timeout-Math.max(wall,elapsed));
      };
      try{return await secure.read(account,current);}
      catch(error){
        if(review||!isRejectedAccountRead(error))throw error;
        if(remaining()<=180)throw unavailable();
        await new Promise(resolve=>setTimeout(resolve,180));
        remaining();
        const selected=await status();
        if(selected.account!==account)throw unavailable();
        const value=await secure.read(account,remaining,remaining());
        remaining();
        return value;
      }
    };
    const [balance,policy] = await Promise.allSettled([
      secure ? readBalance() : read(port, '/accounts/'+account+'/committed-observation?'+query),
      review && !secure ? read(port, '/accounts/'+account+'/authorization') : null
    ]);
    current();
    if(balance.status!=='fulfilled')throw unavailable();
    const result = inspectCommittedAccountDATA(balance.value, {owner:account,...pins});
    let registration='unknown';
    if(review && !secure && policy.status==='fulfilled'){
      try{
        const body=captureAuthorizationHTTPOriginal(policy.value.text).body;
        const view=inspectCometOperatorProjection(body,account,pins.nativeGenesisHash);
        if(view.dataOnly===true&&view.signingAuthorized===false&&view.committedHeight===result.stateHeight&&
           view.committedAppHash===result.stateAppHash&&view.authorization.ledgerNonce===result.nonce){
          if(!view.authorization.records.length&&!view.committedView.pqSigningEnabled)registration='absent';
          else if(view.authorization.records.length)registration='recorded';
        }
      }catch{ /* The balance remains a separate, explicitly untrusted observation. */ }
    }
    current();
    const after = await status();
    current();
    if (account !== after.account || (highest && (BigInt(result.stateHeight) < BigInt(highest.stateHeight) ||
        (result.stateHeight === highest.stateHeight && result.stateAppHash !== highest.stateAppHash)))) throw unavailable();
    highest = result;
    return {kind:'isolated-ledger',account,observation:result,transferEnabled:false,...(review?{registration}:{})};
  };
}
