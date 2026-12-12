// Rebuild candidate review material, never update either shipped manifest.
// Keep this offline verifier scoped to the exact prepared successor only.
import {check,inventory,file as checkedFile,sha} from '../commissioning/stage.mjs';
import {realpathSync,mkdirSync,writeFileSync,readdirSync,lstatSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

check(process.argv.length===4&&process.execArgv.includes('--no-addons')&&
  process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4','OFFLINE_HOST_REQUIRED');
const root=realpathSync(process.argv[2]),destination=resolve(process.argv[3]),sdk=join(root,'packages/wallet-auth');
const parent=dirname(destination),stat=lstatSync(parent);
check(realpathSync(parent)===parent&&stat.uid===process.getuid()&&!(stat.mode&0o077)&&
  !destination.startsWith(root+'/'),'NEW_PRIVATE_OUTPUT_REQUIRED');
const stamp='a0d01ce93d3436210eb0152cb6ffc8709aa104985c35eafbe9ef9477f32c3943';
const checkStage=()=>check(inventory(sdk).digest===stamp,'HOST_SDK');
checkStage();
const {generateAuthRuntimeClosure}=await import(pathToFileURL(join(sdk,'scripts/auth-runtime-closure.mjs')));
const {canonicalJSON}=await import(pathToFileURL(join(sdk,'src/canonical.js')));
const read=path=>JSON.parse(checkedFile(join(sdk,path)));
const allowed=new Set(['src/original-auth-source-role-set-v2.js','src/original-auth-source-current-v2.js',
  'src/original-auth-source-issuance-v2.js','native/original-auth-source-v2-dispatch.mjs',
  'src/original-wallet-service-private-dispatch.js']);
const recipe=read('scripts/runtime-image-commissioning/materialization-recipe.json');
const {manifest}=generateAuthRuntimeClosure(sdk,{entries:recipe.entries});
const union=new Map(manifest.files.map(row=>[row.path,row]));
function add(path){
  const entry=join(sdk,path);
  check(entry.startsWith(sdk+'/')&&realpathSync(entry)===entry,'HOST_PATH');
  if(lstatSync(entry).isDirectory()){
    for(const item of readdirSync(entry))add(path+'/'+item);
  } else {
    const raw=checkedFile(entry);
    union.set(path,{path,bytes:raw.length,sha256:sha(raw)});
  }
}
for(const item of recipe.walletConnect.files)add(item.path);
add('node_modules/typescript');
const relay={version:manifest.version,files:[...union.values()].sort((a,b)=>a.path<b.path?-1:1)};
const outputs=[];
for(const [name,next] of [['original-ide-auth-runtime-manifest.json',manifest],['original-ide-contract-relay-runtime-manifest.json',relay]]){
  const old=read('native/'+name);
  assert.equal(next.version,old.version);
  const was=new Map(old.files.map(row=>[row.path,row]));
  assert.equal(was.size,old.files.length);
  const changed=[],seen=new Set();
  assert.ok(!was.has('src/original-auth-source-role-set-v2.js'));
  for(const row of next.files){
    const prev=was.get(row.path);
    assert.ok(!seen.has(row.path),'duplicate path '+row.path);
    seen.add(row.path);
    assert.ok(prev||row.path==='src/original-auth-source-role-set-v2.js','new path '+row.path);
    if(!prev||prev.sha256!==row.sha256||prev.bytes!==row.bytes){
      assert.ok(allowed.has(row.path),'unreviewed graph delta '+row.path);
      changed.push(row.path);
    }
    was.delete(row.path);
  }
  assert.equal(was.size,0,'graph lost prior entries');
  assert.deepEqual(new Set(changed),allowed);
  outputs.push({name,raw:canonicalJSON(next),files:next.files.length,changed});
}
checkStage();
mkdirSync(destination,{mode:0o700});
for(const {name,raw,files,changed} of outputs){
  writeFileSync(join(destination,name),raw,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({name,files,sha256:sha(raw),changed,admitted:false}));
}
