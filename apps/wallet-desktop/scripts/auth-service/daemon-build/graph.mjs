// The app verifier and IDE relay graphs intentionally omit scripts/*.mjs.
// Bind all daemon sources separately, keeping the two app inventories intact.
import {join} from 'node:path';
import {lstatSync,readdirSync,writeFileSync} from 'node:fs';
import {check,sha,file} from '../commissioning/stage.mjs';
import {observerPath,currentPath} from './reviewed-mode.mjs';
const digest={
  auth:'39a1e2ee1eeacb1ff82172a43cdb1dab3f6ddde0a30b95c3306c2ff335ff2c62',
  relay:'40128eb7f65e2a906f6c34c0c6ea37c6ca383c366dbd6c1e91a6d4ed43f4a69e'
};
export const launch=[
  'scripts/ynx-wallet-gatewayd.mjs','scripts/original-wallet-runtime-observer-launcher.mjs',
  observerPath,'scripts/original-wallet-private-service-launcher.mjs',
  'src/original-wallet-service-private-dispatch.js',currentPath,
  'src/original-wallet-service-admission.js','src/original-wallet-service-runtime-observer.js',
  'native/policy-revocation-source-r35-20261018/source/service-publisher.mjs'
];
function put(dest,path,raw){
  writeFileSync(join(dest,path),raw,{mode:0o600,flag:'wx'});
}
export function files(root){
  const rows=[];
  function walk(path){
    for(const entry of readdirSync(join(root,path)).sort()){
      const rel=join(path,entry),item=join(root,rel);
      if(lstatSync(item).isDirectory()){walk(rel);continue;}
      const bytes=file(item);
      rows.push([rel,bytes.length,sha(bytes)]);
    }
  }
  walk('');
  return rows;
}
export async function graph(ctx,sdk,dest,changes,expected){
  const {generateAuthRuntimeClosure}=await ctx.load('scripts/auth-runtime-closure.mjs');
  const recipe=JSON.parse(file(join(sdk,'scripts/runtime-image-commissioning/materialization-recipe.json')));
  const {manifest}=generateAuthRuntimeClosure(sdk,{entries:recipe.entries});
  const union=new Map(manifest.files.map(row=>[row.path,row]));
  function add(path){
    const item=join(sdk,path);
    if(lstatSync(item).isDirectory()){
      for(const entry of readdirSync(item))add(join(path,entry));
    }else{
      const raw=file(item);union.set(path,{path,bytes:raw.length,sha256:sha(raw)});
    }
  }
  for(const item of recipe.walletConnect.files)add(item.path);
  add('node_modules/typescript');
  const relay={version:manifest.version,files:[...union.values()].sort((a,b)=>a.path<b.path?-1:1)};
  const result={};
  for(const [name,docs]of [['auth',manifest],['relay',relay]]){
    check(!docs.files.some(r=>r.path===observerPath),'GRAPH_OBSERVER_SCOPE');
    const row=docs.files.find(r=>r.path===currentPath);
    check(row,'GRAPH_CURRENT_SCOPE');
    // Remove only the exact, verified current-table edit when comparing
    // against the pinned host. Write the real candidate inventory unchanged.
    if(changes.has(currentPath)){
      const edit=changes.get(currentPath);
      check(row.sha256===sha(edit)&&row.bytes===edit.length,'GRAPH_CURRENT_MISMATCH');
    }
    const previous=file(join(ctx.sdk,currentPath));
    const normalized={...docs,files:docs.files.map(r=>r.path===currentPath?
      {path:currentPath,bytes:previous.length,sha256:sha(previous)}:r)};
    check(sha(ctx.canonical(normalized))===digest[name],'GRAPH_DRIFT');
    const raw=ctx.canonical(docs);
    result[name]={files:docs.files.length,sha256:sha(raw)};
    put(dest,name+'.candidate.json',raw);
  }
  const actual=files(sdk);
  check(sha(JSON.stringify(actual))===expected,'GRAPH_PACKAGE_DRIFT');
  const stages=launch.map(path=>actual.find(r=>r[0]===path));
  check(stages.every(Boolean),'GRAPH_MISSING_LAUNCH_SOURCE');
  const raw=ctx.canonical({version:1,kind:'offline-unsigned-daemon-inventory',files:actual});
  put(dest,'daemon-inventory.json',raw);
  return {...result,daemon:{files:actual.length,sha256:sha(raw),stages}};
}
