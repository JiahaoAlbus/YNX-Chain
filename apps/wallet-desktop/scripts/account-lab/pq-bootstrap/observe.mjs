// Only a frozen local test network. No authorization or transaction is requested.
import assert from 'node:assert/strict';
import {inspect,startPrepared} from '../run-prepared.mjs';
import {captureAuthorizationHTTPOriginal} from '../../../src/original-policy-supplier/operator-policy-original.mjs';
import {inspectCometOperatorProjection} from '../../../src/original-policy-supplier/comet-projection.mjs';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

assert.equal(process.argv.length,5,'expected fresh prepared test network directory, independent config hash and Chain binary directory');
const args=process.argv.slice(2);
const {owner,port,m,pins}=inspect(...args);
const local=readFileSync(join(m.nodes[0].home,'config/genesis.json'));
const origin=JSON.parse(local).pq_initial_accounts;
assert.ok(origin.accounts.some(a=>a.owner===owner && a.preparedFunding?.sourceStateHash===pins.migrationStateHash));
async function get(path) {
  const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(4000),redirect:'error'});
  assert.equal(r.status,200,'local GET '+path.split('/')[1]+' must succeed');
  return Buffer.from(await r.arrayBuffer());
}
const running=await startPrepared(...args);
try {
  const genesis=await get('/node/consensus-genesis');
  assert.equal(createHash('sha256').update(genesis).digest('hex'),pins.cometGenesisSHA256);
  assert.ok(genesis.equals(local));
  for(const account of origin.accounts){
    const raw=await get('/accounts/'+account.owner+'/authorization');
    const projection=inspectCometOperatorProjection(captureAuthorizationHTTPOriginal(raw.toString('utf8')).body,account.owner,pins.nativeGenesisHash);
    const {authorization,nextView,committedView,committedHeight}=projection;
    assert.ok(authorization.enabled);
    assert.equal(authorization.records.length,0);
    assert.equal(authorization.ledgerNonce,'0');
    assert.equal(nextView.authorizationStatus,'legacy');
    assert.equal(nextView.pqSigningEnabled,false);
    assert.equal(committedView.pqSigningEnabled,false);
    assert.equal(projection.dataOnly,true);
    console.log(JSON.stringify({committedHeight,owner:account.owner,registered:false,pqSigningEnabled:false,genesisSHA256:pins.cometGenesisSHA256,authorizationSHA256:createHash('sha256').update(raw).digest('hex')}));
  }
} finally {await running.stop();}
