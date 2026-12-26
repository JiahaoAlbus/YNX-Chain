// Assemble a separate V13 integration tree. This never updates the supplier
// tree, creates issuer registrations or loads QA-only listener implementations.
import {createHash} from 'node:crypto';
import {lstat,readFile,realpath,mkdir,writeFile} from 'node:fs/promises';
import {isAbsolute,dirname,basename,join,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const [original,delivery,dest,...extra]=process.argv.slice(2);
if(extra.length||![original,delivery,dest].every(x=>x&&isAbsolute(x)))throw Error('Expected absolute V13_SOURCE LINK_DIRECTORY NEW_OUTPUT');
const [base,link,repo,parent]=await Promise.all([original,delivery,fileURLToPath(new URL('../../../',import.meta.url)),dirname(dest)].map(x=>realpath(x)));
const out=join(parent,basename(dest));
for(const root of [base,link,repo]){
  const r=relative(root,out);
  if(!r.startsWith('..'+sep))throw Error('Use fresh output outside every input');
}
const patches={
  "apps/cloud/cmd/ynx-cloudd/main.go": "e4354b583cfae93e77fcfeaa1ad92063a1db1084e5cb18af3a1593ea1e29fb90",
  "apps/cloud/cmd/ynx-cloudd/ide_runtime.go": "1c29e92af952dadcc17cff444f9d01b0b9f5e918255fcea76f766ecaa264c846",
  "apps/cloud/cmd/ynx-cloudd/ide_protected_build.go": "7e09f909cee25e5f17f7266953e6acca5e950e9a1b20016429d89d2b6464cf54",
  "apps/cloud/cmd/ynx-cloudd/ide_protected_build_unavailable.go": "5564f540d281e02e44c9d10ff22118dea15b65f6c0f70d68f51419f147000f6c",
  "apps/cloud/cmd/ynx-cloudd/ide_protected_build_test.go": "f46bcce40af9e04a358d854ff8579617b3cc4bbd6875ae68129cd1068858f31e",
  "internal/cloud/ide_deployment_actual_inventory_v2_test.go": "38c6e9930cb29fd45b02e8f30f8851014e18270730a42ead902a8a7f78c1d1d2"
};
const manifestHash='a0f8801bf07d09c771e302934be8b5df5361045fed84d1b9fdd265a96a376130';
const hash=data=>createHash('sha256').update(data).digest('hex');
async function checked(root,path,digest){
  const name=join(root,path);
  if(relative(root,name)!==path||await realpath(name)!==name||!(await lstat(name)).isFile())
    throw Error('Invalid input '+path);
  const data=await readFile(name);
  if(hash(data)!==digest)throw Error('Input differs: '+path);
  return data;
}
const spec=JSON.parse(await checked(link,'PINS.json',manifestHash));
const v13=JSON.parse(await checked(base,'P04-V13-SOURCE-MANIFEST.json',spec.v13Manifest));
const product=await checked(dirname(base),'input-sha256.txt',spec.productOverlay);
const baseline=new Map(v13.files.map(f=>[f.relative,f.sha256]));
for(const line of product.toString('utf8').trimEnd().split('\n')){
  const [digest,path]=line.split('  ');
  baseline.set(path,digest);
}
for(const [path,digest] of Object.entries(spec.unchanged)){
  if(baseline.get(path)!==digest)throw Error('Unexpected supplier base: '+path);
}
const runtime=spec.files.filter(d=>d.group==='runtime');
const changes=new Map(runtime.map(r=>[r.path,r]));
const output=new Map();
// The Go closure alone cannot run the V2 DATA constructor. Carry the
// original bridge and its matching protocol runtime, never a fixture.
const protocol='apps/cloud/client/node_modules/@ynx-chain/open-protocol/';
for(const {relative:path,sha256} of v13.files){
  if(path==='apps/cloud/client/deployment-v2-bridge.mjs'||path===protocol+'package.json'||
    path.startsWith(protocol+'src/')&&path.endsWith('.js')||
    path.startsWith(protocol+'schema/')&&path.endsWith('.json')){
    output.set(path,await checked(base,path,sha256));
  }
}
for(const [path,digest] of baseline){
  if(path.includes('/node_modules/')||!/[.](go|mod|sum|sql|c|h)$/.test(path))continue;
  const old=await checked(base,path,digest),delta=changes.get(path);
  if(delta&&delta.beforeSHA256!==digest)throw Error('LINK input changed: '+path);
  // Only the three authenticated runtime file pins are selected. Keep the
  // original tests, excluding all separate test issuer overlays.
  output.set(path,delta?await checked(join(link,'runtime'),path,delta.sha256):old);
}
for(const [path,digest] of Object.entries(patches)){
  if(!output.has(path)){
    try{await lstat(join(base,path));throw Error('Would replace a new Cloud input '+path)}
    catch(e){if(e.code!=='ENOENT')throw e}
  }
  output.set(path,await checked(repo,path,digest));
}
if(runtime.length!==3||runtime.some(d=>hash(output.get(d.path))!==d.sha256))throw Error('Incomplete LINK/Auth pair');
await mkdir(out,{mode:0o700});
const files={};
for(const [path,data] of output){
  await mkdir(dirname(join(out,path)),{recursive:true,mode:0o700});
  await writeFile(join(out,path),data,{flag:'wx',mode:0o600});
  files[path]=hash(data);
}
const record={v13:spec.v13Manifest,product:spec.productOverlay,linkDelivery:manifestHash,files,sourceOnly:true,registered:false,deployed:false};
await writeFile(join(out,'V13-LINK-SOURCE.json'),JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});
console.log(JSON.stringify({files:output.size,runtime:runtime.map(d=>d.path),registered:false,deployed:false}));
