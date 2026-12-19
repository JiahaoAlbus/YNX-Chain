// Public engineering inputs only. No SDK build, grant, signer or runtime.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {sha,check,file,verifiedStage,verifiedWalletReview,retainedDigest} from '../../commissioning/stage.mjs';
import {issuance,withOriginal,native} from '../../retention/stage.mjs';
import {candidate} from '../../client-scope/candidate.mjs';
import {host,listing,origin,recipe,normal,denied} from '../selection-owner-1219/base.mjs';

const service=resolve(import.meta.dirname,'../..');
const registry='product-session-registry.json';
const schema='ynx-complete-normal-sdk-prefix/v1';
const sourceFileDigest='f4eee82073bda87123f8195391c896b5097ac734a8e2736a988f31c492fc3f03';
const bundleDigest='700319161cd4159fb0c1fd4b41b2e2aa4c745e51274339e4a28071b3af236622';
const added=['src/original-auth-source-role-set-v2.js','test/source-current-committed-roles.test.mjs'];
const encoded=v=>sha(JSON.stringify(v));
const target=(bytes)=>[bytes.length,sha(bytes)];
const describe=([bytes,sha256])=>({bytes,sha256});

function sources(){
  // Read only the literal JSON map from the pinned materializer. Never run
  // the materializer or treat a path from the input inventory as a module.
  const raw=file(join(service,'materialize.mjs'));
  check(sha(raw)==='9f0023d61c87edb46e0d1f490838a9a97dd25ba409c62a8d701e033819c1cc2e','PROVENANCE_MATERIALIZER');
  const body=raw.toString().split('const delta=candidate?new Map(Object.entries(');
  check(body.length===2,'PROVENANCE_DELTA');
  const pins=JSON.parse(body[1].split(')):new Map();')[0]);
  const inputs=['commissioning/stage.mjs','materialize.mjs','retention/stage.mjs',
    'client-scope/candidate.mjs','client-scope/compose.mjs','client-scope/wallet-current.mjs'];
  const bundle=inputs.map(p=>[p,sha(file(join(service,p)))]);
  const delta=new Map();
  for(const [p,h] of Object.entries(pins)){
    const rel='delta/'+p,b=file(join(service,rel));
    check(sha(b)===h,'PROVENANCE_DELTA_PIN');
    bundle.push([rel,h]);delta.set(p,b);
  }
  check(bundle.length===13&&encoded(bundle)===bundleDigest,'PROVENANCE_RECIPE');
  return delta;
}
export function parseInventory(bytes){
  const d=JSON.parse(bytes);
  check(d.schema===schema&&d.sourceCommit===origin.baseCommit&&d.sourceTree===origin.baseTree&&
    typeof d.prefix==='string'&&resolve(d.prefix)===d.prefix&&Array.isArray(d.files)&&
    d.files.length===origin.baseFiles&&encoded(d.files)===sourceFileDigest,'PROVENANCE_BASE');
  check(bytes.equals(Buffer.from(JSON.stringify({files:d.files,prefix:d.prefix,schema,
    sourceCommit:origin.baseCommit,sourceTree:origin.baseTree}))),'PROVENANCE_FORMAT');
  return d;
}
function actualPrefix(d){
  const rows=listing(d.prefix);
  const records=new Map(rows.map(([p,n,h])=>[p,[n,h]]));
  check(rows.length===d.files.length&&records.size===rows.length&&
    d.files.every(v=>records.get(v.path)?.[0]===v.bytes&&records.get(v.path)?.[1]===v.sha256),
    'PROVENANCE_BASE_FILES');
  return {rows,records};
}
// SDK stamps traverse each directory's names in lexical order. Sorting
// slash-separated strings globally produces a different stamp for siblings.
function stamp(records){
  const rows=Array.from(records,([p,pair])=>[p,...pair]);
  rows.sort(([x],[y])=>{
    const a=x.split('/'),b=y.split('/');
    for(let i=0;i<Math.min(a.length,b.length);i++){
      if(a[i]!==b[i])return a[i]<b[i]?-1:1;
    }
    return a.length-b.length;
  });
  return {rows,digest:encoded(rows)};
}
export function assertDiff(rows){
  const delta=sources();
  const expected=[...delta.keys(),registry].sort();
  check(Array.isArray(rows)&&rows.length===8&&
    JSON.stringify(rows.map(r=>r.path).sort())===JSON.stringify(expected),'PROVENANCE_CHANGE_SET');
  for(const r of rows){
    check(added.includes(r.path)===(r.before===null)&&r.after.sha256!==r.before?.sha256,
      'PROVENANCE_CHANGE_KIND');
    const digest=r.path===registry?'5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6':
      r.path===issuance?sha(withOriginal(delta.get(issuance))):sha(delta.get(r.path));
    check(r.after.sha256===digest,'PROVENANCE_CHANGE_VALUE');
  }
}
export async function verifySDK9(prefixFile,service6Root,sdk9Root){
  host();
  check([prefixFile,service6Root,sdk9Root].every(p=>typeof p==='string'&&resolve(p)===p&&
    fs.realpathSync.native(p)===p)&&service6Root!==sdk9Root,'PROVENANCE_LOCATION');
  const delta=sources();
  const raw=file(prefixFile),inventory=parseInventory(raw);
  check(fs.realpathSync.native(inventory.prefix)===inventory.prefix,'PROVENANCE_ALIAS');
  const {rows,records}=actualPrefix(inventory);
  const projected=new Map(records);
  for(const [p,b] of delta)projected.set(p,target(b));
  const six=await verifiedStage(service6Root);
  check(projected.size===six.inputs.stamp.count&&stamp(projected).digest===six.inputs.stamp.digest,
    'PROVENANCE_STAGE6');
  for(const [p,b] of delta)
    check(file(join(six.sdk,p)).equals(b),'PROVENANCE_STAGE6_LEAF');
  const kept=withOriginal(file(join(six.sdk,issuance)));
  projected.set(issuance,target(kept));
  check(stamp(projected).digest===retainedDigest,'PROVENANCE_RETENTION');
  const generated=await candidate(six);
  check(generated.report.parentWalletBinding==='UNKNOWN_PRODUCT'&&generated.report.binding.applicationId==='com.ynxweb4.wallet.macos'&&
    JSON.stringify(generated.report.binding.scopes)==='["account:read"]'&&
    generated.report.dataOnly===true&&generated.report.approved===false,'PROVENANCE_REGISTRY');
  projected.set(registry,target(generated.bytes));
  const result=stamp(projected),files=normal(result.rows);
  const nine=await verifiedWalletReview(sdk9Root);
  check(result.digest===nine.inputs.stamp.digest&&files.length===nine.inputs.stamp.count&&
    generated.report.candidateRegistryDigest===nine.inputs.registryDigest&&
    generated.report.candidateSHA256===nine.inputs.registryFileDigest,'PROVENANCE_STAGE9');
  const changes=[];
  for(const [path,diff] of [...delta,[registry,generated.bytes]]){
    const produced=path===issuance?kept:diff;
    check(produced.equals(file(join(nine.sdk,path))),'PROVENANCE_STAGE9_LEAF');
    changes.push({path,before:records.has(path)?describe(records.get(path)):null,
      after:describe(target(produced)),via:path===issuance?'retention/stage.mjs#withOriginal':
        path===registry?'client-scope/candidate.mjs#candidate':'delta/'+path});
  }
  assertDiff(changes);
  for(const role of ['current','root']){
    const b=file(native(service6Root,role));
    check(b.equals(file(native(sdk9Root,role)))&&sha(b)===nine.inputs.journals[role],'PROVENANCE_JOURNAL');
  }
  check(file(join(service,'client-scope/wallet-current.mjs')).equals(file(join(sdk9Root,
    'apps/wallet-desktop/scripts/auth-service/client-scope/wallet-current.mjs'))),'PROVENANCE_READER');
  check(raw.equals(file(prefixFile))&&sources().size===delta.size,'PROVENANCE_CHANGED');
  const next=nine.canonical({schema,...recipe,prefix:nine.sdk,files});
  return {version:'YNX-WALLET-SDK9-OFFLINE-PROVENANCE/v1',origin,
    originalManifestSHA256:sha(raw),originalListDigest:sourceFileDigest,originalContentDigest:encoded(rows),
    recipeFilesDigest:bundleDigest,service6:six.inputs.stamp,retainedDigest,registryDigest:nine.inputs.registryDigest,
    sdk9:nine.inputs.stamp,sdk9PrefixInventorySHA256:sha(next),journals:nine.inputs.journals,
    walletCurrentReaderSHA256:nine.inputs.walletCurrentReaderSHA256,changes,unchanged:rows.length-changes.filter(r=>r.before!==null).length,
    baseGitObjectVerified:false,recipeIsRawSDKTree:false,originalRebuilt:false,...denied};
}
if(import.meta.main)try{
  check(process.argv.length===5,'PROVENANCE_USAGE');
  console.log(JSON.stringify(await verifySDK9(...process.argv.slice(2))));
}catch(e){
  console.error(JSON.stringify({code:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'PROVENANCE_FAILED',...denied}));
  process.exitCode=1;
}
