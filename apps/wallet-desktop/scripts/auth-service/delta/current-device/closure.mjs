// New incomplete build directories only. Does not patch an installed package,
// sign an image or select a role. Check all preimages before the first write.
import {dirname,join,resolve} from 'node:path';
import {lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {check,file,sha} from '../../commissioning/stage.mjs';
import {SDK49_NORMAL_AUTH} from '../../../sdk49-normal-profile.mjs';
const manifest='native/original-ide-auth-runtime-manifest.json';
const registry='product-session-registry.json';
const prior='fbfc333f3b4e53616ea6406c1037a388d85214035200ae99686e0baa9f3450dc';
const target='443c28b8f7812408b98d2a14ac4cf8a2b96f04d243d51af0d5e9bb44e9cec177';
const changes=[
  ['native/original-auth-source-v2-dispatch.mjs',9415,'a41cf4ceb2622127c7f8d910cf3b17555b6a36b44983fe1b2f3dc5810063d159'],
  ['src/original-auth-source-current-v2.js',42320,'05aac89973d1ee7126cc40948992740438a7689ec18b56d068d35dbc3999fa7a'],
  ['src/original-auth-source-issuance-v2.js',21423,'835024b21aafc24b0163c4259dc3d62538acefc607010a2c5e17eee38fcc6c28'],
  ['src/original-auth-source-role-set-v2.js',3085,'ecd2765855b08acf63658007b73ac62aa09b857d71f84ab2adb080ffd3d0f234']
].map(([path,bytes,sha256])=>({bytes,path,sha256}));
export const currentDeviceFiles=Object.freeze(changes.map(row=>row.path));
// Auth6 is a service-stage source with the pinned full manifest and these
// exact, independently observed differences. It is not the Build10 client.
const auth6=changes.map(row=>row.path==='src/original-auth-source-issuance-v2.js'?
  {...row,bytes:21403,sha256:'2c33ca887c18e31681b9f5891f15d342029dab368c8471da4f40711ec7d46d97'}:row);
const client={bytes:10912,path:registry,sha256:'5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6'};
const exists=path=>lstatSync(path,{throwIfNoEntry:false})!==undefined;
function directory(input){
  const path=resolve(input);
  check(realpathSync.native(path)===path&&lstatSync(path).isDirectory(),'DEVICE_GRAPH_ALIAS');
  return path;
}
function bytes(root,row){
  const path=join(root,row.path);
  check(lstatSync(path).size===row.bytes,'DEVICE_GRAPH_LENGTH');
  const data=file(path);
  check(data.length===row.bytes&&sha(data)===row.sha256,'DEVICE_GRAPH_DIGEST');
  return data;
}
function project(ordinary,review){
  const normal=JSON.parse(bytes(ordinary,{path:manifest,...SDK49_NORMAL_AUTH}));
  check(normal.files.length===SDK49_NORMAL_AUTH.files,'DEVICE_GRAPH_SOURCE_COUNT');
  const baseRows=new Map(normal.files.map(row=>[row.path,row]));
  for(const row of auth6)bytes(ordinary,row);
  bytes(ordinary,baseRows.get(registry));
  const files=normal.files.filter(r=>!r.path.startsWith('native/tests/')&&
    !r.path.startsWith('native/test-')&&!r.path.endsWith('.test.mjs'))
    .map(r=>r.path===registry?client:r);
  check(files.length===822&&sha(JSON.stringify({...normal,files}))===prior,'DEVICE_GRAPH_BASE');
  const delta={};
  for(const row of changes){
    const i=files.findIndex(r=>r.path===row.path);
    const prev=files[i];
    delta[row.path]={from:prev?.sha256??null,auth6:auth6.find(r=>r.path===row.path).sha256,to:row.sha256};
    if(prev)files[i]=row;else files.push(row);
  }
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  const raw=Buffer.from(JSON.stringify({...normal,files}));
  check(files.length===823&&raw.length===118676&&sha(raw)===target,'DEVICE_GRAPH_PROJECTED');
  // The service review stage has an obsolete runtime manifest. Compare its
  // actual leaves to the entire projected graph and never use its manifest.
  for(const row of files)bytes(review,row);
  return {files,raw,delta};
}
function write(root,path,data){
  const dest=join(root,path);
  let p=root;
  for(const part of path.split('/').slice(0,-1)){
    p=join(p,part);
    if(!exists(p))mkdirSync(p,{mode:0o755});
    directory(p);
  }
  writeFileSync(dest,data,{mode:0o644,flag:'wx'});
}
export function verifyWalletCurrentAuthClosure(destination){
  const root=directory(destination);
  const raw=bytes(root,{path:manifest,bytes:118676,sha256:target});
  const {files}=JSON.parse(raw);
  check(files.length===823,'DEVICE_GRAPH_COUNT');
  for(const row of files)bytes(root,row);
  return Object.freeze({files:files.length,manifestSHA256:target,admitted:false});
}

export function installWalletCurrentAuthClosure(authInputs,destination,walletV4SDK){
  const ordinary=directory(authInputs),sdk=directory(destination),review=directory(walletV4SDK);
  check(![ordinary,review].some(root=>root===sdk||sdk.startsWith(root+'/')||root.startsWith(sdk+'/'))&&
    ![registry,manifest,...currentDeviceFiles].some(path=>exists(join(sdk,path))),'DEVICE_FRESH_STAGING_REQUIRED');
  directory(join(sdk,'native'));directory(join(sdk,'src'));
  const {files,raw}=project(ordinary,review);
  const pending=[];
  for(const row of files){
    if(exists(join(sdk,row.path))){bytes(sdk,row);continue;}
    const reviewed=currentDeviceFiles.includes(row.path)||row.path===registry;
    check(reviewed||row.path.startsWith('native/'),'DEVICE_GRAPH_INCOMPLETE');
    pending.push([row.path,bytes(reviewed?review:ordinary,row)]);
  }
  for(const [path,data] of pending)write(sdk,path,data);
  for(const row of files)bytes(sdk,row);
  write(sdk,manifest,raw);
  return {...verifyWalletCurrentAuthClosure(sdk),added:pending.length};
}

// Produce only a reviewable delta and its preimage map. A publisher cannot
// treat the delta alone as a complete product graph.
export function exportWalletCurrentDelta(authInputs,walletV4SDK,output){
  const ordinary=directory(authInputs),review=directory(walletV4SDK),out=resolve(output);
  const parent=directory(dirname(out)),st=lstatSync(parent);
  check(st.uid===process.getuid()&&(st.mode&0o7777)===0o700&&
    ![ordinary,review].some(root=>out.startsWith(root+'/')),'DEVICE_GRAPH_OUTPUT');
  const {delta,raw}=project(ordinary,review);
  mkdirSync(out,{mode:0o700});
  for(const r of changes)write(out,r.path,bytes(review,r));
  write(out,manifest,raw);
  const report={from:prior,to:target,delta,files:823,admitted:false,installed:false};
  write(out,'REVIEW.json',JSON.stringify(report,null,2)+'\n');
  return report;
}
if(import.meta.main){
  check(process.argv.length===5,'DEVICE_GRAPH_USAGE');
  console.log(JSON.stringify(exportWalletCurrentDelta(...process.argv.slice(2))));
}
