// Only public, empty SDK review data. No credentials, role issuance,
// expected-positive grants or writes to a protected location.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {file,sha,check} from '../../commissioning/stage.mjs';
import {node} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
import {shell,origin,recipe,table,loader,tooling,directory,requireEmpty} from './base.mjs';
import {location,authority,heldInputs,readSource} from './decision.mjs';
import {warm,withVerifiedSource} from './release.mjs';

const [stage,owner]=process.argv.slice(2);
check(stage&&owner&&process.argv.length===4,'OWNER_TEST_USAGE');
const ctx=await warm(stage,owner),layout=shell(owner);
const prefix=JSON.parse(file(layout.prefix)),index=JSON.parse(file(join(owner,'OWNER-INPUT.json')));
assert.equal(sha(file(process.execPath)),node);
assert.deepEqual(index.origin,origin);
assert.equal(index.files,10427);
assert.equal(ctx.files,index.files);
assert.equal(index.sdkDigest,origin.resultDigest);
assert.equal(prefix.sourceCommit,recipe.sourceCommit);
assert.equal(prefix.sourceTree,recipe.sourceTree);
assert.notEqual(prefix.sourceCommit,origin.baseCommit);
assert.equal(prefix.files.length,index.files);
assert.equal(sha(file(layout.prefix)),index.prefixInventorySHA256);
assert.equal(index.operatorUid,process.getuid());
assert.equal(index.selectionWritten,false);
const source=join(stage,'packages/wallet-auth');
assert.equal(prefix.prefix,source);
assert.equal(file(join(source,table)).toString().includes('const reviewedRuntimeImageBuilds=Object.freeze([]);'),true);
assert.throws(()=>readSource({},file(join(source,loader)),{}),/AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED/);
requireEmpty(source);
for(const leaf of tooling.slice(0,-1))
  assert.ok(file(join(source,directory,leaf)).equals(file(join(layout.tools,directory,leaf))));
assert.throws(()=>location('../invalid'),/OWNER_SEPARATE_DIGEST/);
assert.equal(location(sha('PUBLIC')),join(authority,sha('PUBLIC')+'.json'));
const a=heldInputs({},{}); // Reject operator-owned file before reading or parsing it.
try{
  assert.throws(()=>a.bytes({path:layout.prefix,sha256:index.prefixInventorySHA256,uid:0,gid:0,mode:0o444},
    16*1024*1024),/OWNER_ROOT_ORIGINAL/);
}finally{a.close();}
let invoked=0;
const callback=()=>{invoked++;};
await assert.rejects(withVerifiedSource({...ctx},owner,'',callback),/OWNER_CONTEXT_REQUIRED/);
await assert.rejects(withVerifiedSource(ctx,owner+'-other','',callback),/OWNER_CONTEXT_REQUIRED/);
await assert.rejects(withVerifiedSource(ctx,owner,'',callback),/OWNER_SEPARATE_DIGEST/);
await assert.rejects(withVerifiedSource(ctx,owner,'',callback),/OWNER_CONTEXT_REQUIRED/);
assert.equal(invoked,0);
assert.equal(fs.existsSync(join(layout.tools,table)),false);
assert.equal(fs.existsSync(join(owner,'OWNER-RETURN.json')),false);
assert.deepEqual(fs.readdirSync(layout.output),[]);
console.log(JSON.stringify({files:ctx.files,sdkDigest:ctx.sdkDigest,toolingUnchanged:4,
  originalExit:65,privateSelectionPresent:false,outputCreated:false,consumerInvocations:invoked}));
