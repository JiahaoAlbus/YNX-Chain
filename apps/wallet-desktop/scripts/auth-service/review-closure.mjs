// Recompute both offline runtime inventories. Do not modify SDK or signing inputs.
// Any unreviewed difference outside the named candidate sources is fatal here.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {realpathSync,readFileSync,lstatSync,mkdirSync,writeFileSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
assert.equal(process.argv.length,4,'expected QA candidate SDK and new review output');
const sdk=realpathSync(process.argv[2]),destination=resolve(process.argv[3]);
const {generateAuthRuntimeClosure}=await import(pathToFileURL(join(sdk,'scripts/auth-runtime-closure.mjs')));
const {canonicalJSON}=await import(pathToFileURL(join(sdk,'src/canonical.js')));
const read=path=>JSON.parse(readFileSync(join(sdk,path)));
const digest=b=>createHash('sha256').update(b).digest('hex');
const allowed=new Set(['src/original-auth-source-role-set-v2.js','src/original-auth-source-current-v2.js','src/original-auth-source-issuance-v2.js','native/original-auth-source-v2-dispatch.mjs']);
const recipe=read('scripts/runtime-image-commissioning/materialization-recipe.json');
const {manifest}=generateAuthRuntimeClosure(sdk,{entries:recipe.entries});
function file(path){
  const f=join(sdk,path);
  assert.ok(f.startsWith(sdk+'/')&&realpathSync(f)===f&&lstatSync(f).isFile());
  const b=readFileSync(f);
  return {path,bytes:b.length,sha256:digest(b)};
}
const union=new Map(manifest.files.map(row=>[row.path,row]));
function add(path){
  if(lstatSync(join(sdk,path)).isDirectory()){
    for(const item of readdirSync(join(sdk,path)))add(path+'/'+item);
  }else union.set(path,file(path));
}
for(const item of recipe.walletConnect.files)add(item.path);
add('node_modules/typescript');
const relay={version:manifest.version,files:[...union.values()].sort((a,b)=>a.path<b.path?-1:1)};
mkdirSync(destination,{mode:0o700});
for(const [name,next] of [['original-ide-auth-runtime-manifest.json',manifest],['original-ide-contract-relay-runtime-manifest.json',relay]]){
  const old=read('native/'+name);
  assert.equal(next.version,old.version);
  const was=new Map(old.files.map(row=>[row.path,row]));
  const changed=[];
  for(const row of next.files){
    if(was.get(row.path)?.sha256!==row.sha256){
      assert.ok(allowed.has(row.path),'unreviewed graph delta '+row.path);
      changed.push(row.path);
    }
    was.delete(row.path);
  }
  assert.equal(was.size,0,'graph lost prior entries');
  assert.deepEqual(new Set(changed),allowed);
  const raw=canonicalJSON(next);
  writeFileSync(join(destination,name),raw,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({name,files:next.files.length,sha256:digest(raw),changed,admitted:false}));
}
