// Exercise the three real trees once. Mutations below are in memory only.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {file,sha} from '../../commissioning/stage.mjs';
import {issuance,withOriginal} from '../../retention/stage.mjs';
import {verifySDK9,parseInventory,assertDiff} from './verify.mjs';

const [prefix,six,nine,ownerInventory]=process.argv.slice(2);
assert.ok([5,6].includes(process.argv.length));
const result=await verifySDK9(prefix,six,nine);
assert.equal(result.sdk9.count,10427);
assert.equal(result.originalContentDigest,'95c9d2ff16f74c6510bf008b2a599d7a4b0254efdf483541962a4948680eb930');
assert.equal(result.unchanged,10419);
assert.equal(result.changes.filter(v=>v.before===null).length,2);
assert.equal(result.changes.filter(v=>v.via.startsWith('delta/')).length,6);
assert.equal(result.changes.find(v=>v.path===issuance).via,'retention/stage.mjs#withOriginal');
assert.equal(result.changes.find(v=>v.path==='product-session-registry.json').via,'client-scope/candidate.mjs#candidate');
assert.equal(result.registryDigest,'3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68');
for(const key of ['admitted','activated','installed','issued','baseGitObjectVerified','originalRebuilt','recipeIsRawSDKTree'])
  assert.equal(result[key],false);
if(ownerInventory)assert.equal(sha(file(ownerInventory)),result.sdk9PrefixInventorySHA256);
const old=file(prefix);
const tamper=f=>{
  const doc=JSON.parse(old);f(doc);
  assert.throws(()=>parseInventory(Buffer.from(JSON.stringify(doc))),/PROVENANCE_BASE/);
};
tamper(d=>{d.sourceTree=result.origin.sourceTree;});
tamper(d=>d.files.pop());
tamper(d=>{d.files[0].bytes++;});
tamper(d=>{d.files[1]=d.files[0];});
assert.throws(()=>parseInventory(Buffer.concat([old,Buffer.from('\n')])),/PROVENANCE_FORMAT/);
const rows=result.changes;
assert.throws(()=>assertDiff(rows.slice(1)),/PROVENANCE_CHANGE_SET/);
assert.throws(()=>assertDiff([...rows.slice(1),rows[1]]),/PROVENANCE_CHANGE_SET/);
assert.throws(()=>assertDiff(rows.map(r=>r.before===null?{...r,before:rows[0].before}:r)),/PROVENANCE_CHANGE_KIND/);
assert.throws(()=>assertDiff(rows.map(r=>r.path===issuance?{...r,after:{...r.after,sha256:sha(old)}}:r)),
  /PROVENANCE_CHANGE_VALUE/);
assert.throws(()=>withOriginal(file(join(nine,'packages/wallet-auth',issuance))),/RETENTION_SOURCE/);
await assert.rejects(verifySDK9(prefix,nine,nine),/PROVENANCE_LOCATION/);
console.log(JSON.stringify({stage:result.version,files:result.sdk9.count,unchanged:result.unchanged,
  ownerInventoryCompared:Boolean(ownerInventory),sdk9PrefixInventorySHA256:result.sdk9PrefixInventorySHA256,
  issued:false,admitted:false}));
