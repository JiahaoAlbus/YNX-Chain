// Stage one exact Auth SDK in a fresh tree with the original fixed service layout.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,lstatSync,realpathSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
const sha=b=>createHash('sha256').update(b).digest('hex');
const candidate=process.argv.length===5&&process.argv[4]==='--committed-roles';
assert.ok(candidate||process.argv.length===4);
const delta=candidate?new Map(Object.entries({
  "native/original-auth-source-v2-dispatch.mjs": "a41cf4ceb2622127c7f8d910cf3b17555b6a36b44983fe1b2f3dc5810063d159",
  "src/original-auth-source-current-v2.js": "05aac89973d1ee7126cc40948992740438a7689ec18b56d068d35dbc3999fa7a",
  "src/original-auth-source-issuance-v2.js": "2c33ca887c18e31681b9f5891f15d342029dab368c8471da4f40711ec7d46d97",
  "src/original-auth-source-role-set-v2.js": "ecd2765855b08acf63658007b73ac62aa09b857d71f84ab2adb080ffd3d0f234",
  "test/r185-source-current-async-integration.test.mjs": "0104ddb24187e5e276efcb5bf0906d7f32b7bd85fd5486dc7dc21ce21d0eb48e",
  "test/r185-source-current-v2-kernel.test.mjs": "ba6ebc530ed565210bec99a1542dbcab73235a9fe7da62416dc50f2f63185f9e",
  "test/source-current-committed-roles.test.mjs": "1feee93e36c6112b50fe61e7b5ce0a555cf80b951b23aa8aedfb58cbafa39e37"
})):new Map();
const selected=new Map();
function readSelected(name){
  const path=join(import.meta.dirname,'delta',name);
  assert.equal(realpathSync(path),path);
  const raw=readFileSync(path);
  assert.equal(sha(raw),delta.get(name));
  selected.set(name,delta.get(name));
  return raw;
}
const inventory=JSON.parse(readFileSync(process.argv[2]));
const root=resolve(process.argv[3]),receipt=JSON.parse(readFileSync(join(root,'administrative-journals.json')));
assert.equal(realpathSync(root),root);
assert.equal(lstatSync(root).mode&0o777,0o700);
assert.equal(lstatSync(root).uid,process.getuid());
assert.equal(receipt.classification,'administrative-journal-staging-only');
assert.equal(inventory.sourceCommit,receipt.sourceCommit);
assert.equal(inventory.sourceTree,receipt.sourceTree);
assert.equal(sha(JSON.stringify(inventory.files)),'f4eee82073bda87123f8195391c896b5097ac734a8e2736a988f31c492fc3f03');
const destination=join(root,'packages/wallet-auth');
assert.equal(realpathSync(destination),destination);
const sdkFiles=new Set();
let total=0;
for(const item of inventory.files){
  assert.ok(!sdkFiles.has(item.path)&&!item.path.split('/').some(v=>['','..','.'].includes(v)));
  sdkFiles.add(item.path);
  const from=join(inventory.prefix,item.path),to=join(destination,item.path);
  assert.equal(realpathSync(from),from);
  assert.ok(lstatSync(from).isFile());
  const raw=readFileSync(from);
  assert.equal(raw.length,item.bytes);
  assert.equal(sha(raw),item.sha256);
  const output=delta.has(item.path)?readSelected(item.path):raw;
  if(!Object.hasOwn(receipt.pinned,item.path)||!item.path.startsWith('native/')){
    mkdirSync(dirname(to),{recursive:true,mode:0o700});
    assert.equal(realpathSync(dirname(to)),dirname(to));
    writeFileSync(to,output,{flag:'wx',mode:0o600});
  }
  assert.equal(sha(readFileSync(to)),sha(output));
  total+=output.length;
}
for(const name of delta.keys()){
  if(sdkFiles.has(name))continue;
  const to=join(destination,name),raw=readSelected(name);
  assert.equal(realpathSync(dirname(to)),dirname(to));
  writeFileSync(to,raw,{flag:'wx',mode:0o600});
  assert.equal(sha(readFileSync(to)),delta.get(name));
  total+=raw.length;sdkFiles.add(name);
}
assert.equal(selected.size,delta.size);
const status={scope:candidate?'committed-roles-review-only':'original',admitted:false,changes:Object.fromEntries(selected),sdk:receipt.sourceCommit,inventorySHA256:sha(JSON.stringify(inventory.files)),files:sdkFiles.size,total,installed:false};
writeFileSync(join(root,'sdk-stage.json'),JSON.stringify(status)+'\n',{mode:0o600,flag:'wx'});
console.log(JSON.stringify(status));
