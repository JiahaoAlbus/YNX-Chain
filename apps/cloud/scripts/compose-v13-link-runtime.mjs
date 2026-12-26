// Assemble a separate V13 integration tree. This never updates the supplier
// tree, creates issuer registrations or loads QA-only listener implementations.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstat,readFile,realpath,mkdir,writeFile} from 'node:fs/promises';
import {isAbsolute,dirname,basename,join,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const [original,delivery,dest,binaryDelivery,authDelivery,recoveryDelivery,...extra]=process.argv.slice(2);
if(extra.length||![original,delivery,dest].every(x=>x&&isAbsolute(x))||[binaryDelivery,authDelivery,recoveryDelivery].some(x=>x!==undefined&&!isAbsolute(x)))throw Error('Expected absolute V13_SOURCE LINK_DIRECTORY NEW_OUTPUT [BINARY_LINK_DIRECTORY [AUTH_DIRECTORY [AUTH_RECOVERY_DIRECTORY]]]');
const recovery=recoveryDelivery===undefined?null:await realpath(recoveryDelivery);
const auth=authDelivery===undefined?null:await realpath(authDelivery);
const binary=binaryDelivery===undefined?null:await realpath(binaryDelivery);
const [base,link,repo,parent]=await Promise.all([original,delivery,fileURLToPath(new URL('../../../',import.meta.url)),dirname(dest)].map(x=>realpath(x)));
const out=join(parent,basename(dest));
for(const root of [base,link,repo,binary,auth,recovery].filter(Boolean)){
  const r=relative(root,out);
  if(!r.startsWith('..'+sep))throw Error('Use fresh output outside every input');
}
const authIntegration={
  "internal/developerauthority/original_http_binary_principal_v5.go": "a9fb7ccabc77bdd4b9ecfe60ffb28048f0ad4c805dfa54a2c3fc2cb2fe5673fc",
  "internal/developerauthority/original_binary_claim_link.go": "3c5c45f12c047a6a767c3c5f053373df2726e0ebb150a85fe906718f88c35dd2",
  "internal/developerauthority/original_binary_claim_legacy.go": "6c2852191141284795765e874fff6806b6d380f5e09c02e8a58252e124ff9130",
  "internal/authservertls/cloud_v13_registry.go": "88adf4e3925dfdaa98b429be2a3aa24f24de68624ecf9d094719badb4377d4e5",
  "binary-source/cloud_v13_registry.go": "b5949041034c50aaef805ad58913e957ee3ad01c7e003a7bc94ef4578d5f3dff",
  "internal/developerauthority/cloud_v13_registry.go": "5b2c3f498d105206d9199205e93666b90ddc2c2b9d8ff388fe58af9c47775780",
  "apps/cloud/cmd/ynx-cloudd/main.go": "afc85049635b8c1ac47de25ecb65a7ad50bcee8655dbd747fd21ac2b83673f72",
  "apps/cloud/cmd/ynx-cloudd/ide_runtime_source.go": "c32da426eed808b4b771f5a309bd026d034da0f73a91778906fade17351aeeff",
  "apps/cloud/cmd/ynx-cloudd/ide_registrations.go": "4d86e904986b27bae293b62cf05b6f20bf3415d9b767fb0cb89a3259c1847803",
  "apps/cloud/cmd/ynx-cloudd/ide_registrations_unavailable.go": "09392bd53f3997aa1bc529aa1efa564651b9ebb55b503b7a36b4efeb6b8b8eaa",
  "apps/cloud/cmd/ynx-cloudd/ide_verifier_delivery_test.go": "494356b96173df3dc4dd57069eedb6f265e7e38ee6119f57e254bb6951f322cc",
  "apps/cloud/cmd/ynx-cloudd/ide_runtime_source_test.go": "183596737a7209fc529eba00a3dd26d976844fc628aecefc097591142b385b61"
};
const patches={
  "apps/cloud/cmd/ynx-cloudd/main.go": "e4354b583cfae93e77fcfeaa1ad92063a1db1084e5cb18af3a1593ea1e29fb90",
  "apps/cloud/cmd/ynx-cloudd/ide_runtime.go": "1c29e92af952dadcc17cff444f9d01b0b9f5e918255fcea76f766ecaa264c846",
  "apps/cloud/cmd/ynx-cloudd/ide_protected_build.go": "7e09f909cee25e5f17f7266953e6acca5e950e9a1b20016429d89d2b6464cf54",
  "apps/cloud/cmd/ynx-cloudd/ide_protected_build_unavailable.go": "5564f540d281e02e44c9d10ff22118dea15b65f6c0f70d68f51419f147000f6c",
  "apps/cloud/cmd/ynx-cloudd/ide_protected_build_test.go": "f46bcce40af9e04a358d854ff8579617b3cc4bbd6875ae68129cd1068858f31e",
  "internal/cloud/ide_deployment_actual_inventory_v2_test.go": "38c6e9930cb29fd45b02e8f30f8851014e18270730a42ead902a8a7f78c1d1d2"
};
// Preserve the original three-argument composition for exact historical rebuilds.
// The binary transport consumer must be introduced together with its LINK peer.
const binaryPatches={
  "internal/cloud/ide_deployment.go": "ef014386b94a0aeb4ecc64ab5b28afe0f7992aef14f2b988d693217ccc9b91d8",
  "internal/cloud/ide_deployment_binary_transport.go": "ca71105bfe728066a013bfaa09236968dc7f4c942884ad2481831a8e19685ea5",
  "internal/cloud/ide_deployment_binary_unavailable.go": "b52e46cab15101daee7782f7b99e6258e240020a52937a7c92892f80a389cb86",
  "internal/cloud/ide_deployment_binary_transport_test.go": "e5ff4e8d455333871f4073b15a354c60017bdfea70eab7ff102e855d10ba98b6"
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
async function applyCloud(files){
  for(const [path,digest] of Object.entries(files)){
    if(!output.has(path)){
      try{await lstat(join(base,path));throw Error('Would replace a new Cloud input '+path)}
      catch(e){if(e.code!=='ENOENT')throw e}
    }
    // Reproduce the frozen predecessor exactly before adding the new
    // startup code. Never silently compile the old handler as the new one.
    if(path==='apps/cloud/cmd/ynx-cloudd/main.go'){
      const old=execFileSync('git',['cat-file','blob','49719bcc5cfcf7013bafcda73c25e9b9ae289c88:'+path],{cwd:repo});
      if(hash(old)!==digest)throw Error('Unexpected historical main.go');
      output.set(path,old);
    }else output.set(path,await checked(repo,path,digest));
  }
}
await applyCloud(patches);
if(runtime.length!==3||runtime.some(d=>hash(output.get(d.path))!==d.sha256))throw Error('Incomplete LINK/Auth pair');
function sourceRecord(){
  const files=Object.fromEntries(Array.from(output,([path,data])=>[path,hash(data)]));
  return {v13:spec.v13Manifest,product:spec.productOverlay,linkDelivery:manifestHash,files,sourceOnly:true,registered:false,deployed:false};
}
const binaryPin='ead287fcd70a30010265522c745b8e65da53e08b1b6fcff44f48e267975a79b8';
const selected=new Set(changes.keys());
if(binary){
  const input=JSON.parse(await checked(binary,'RUNTIME.json',binaryPin));
  if(input.baseSourceManifest!==hash(JSON.stringify(sourceRecord(),null,2)+'\n'))throw Error('V13 binary transport base mismatch');
  for(const item of input.files){
    const old=output.get(item.path);
    if((old?hash(old):null)!==item.before)throw Error('Unexpected LINK predecessor '+item.path);
    output.set(item.path,await checked(join(binary,'runtime'),item.path,item.sha256));
    selected.add(item.path);
  }
  await applyCloud(binaryPatches);
}
const binaryBase='0f59bb505ca3e1db1f7a4c6f60ef8312c61c278c52f01ef697af29d3a69c8177';
if(auth){
  const predecessor={...sourceRecord(),binaryTransportDelivery:binaryPin};
  if(hash(JSON.stringify(predecessor,null,2)+'\n')!==binaryBase)throw Error('Unexpected V13 binary predecessor');
  for(const [path,pin] of Object.entries(authIntegration)){
    const cloud=path.startsWith('apps/cloud/');
    output.set(path,await checked(cloud?repo:auth,path,pin));
    if(!cloud)selected.add(path);
  }
}
const recoveryBase='c7fe2e138d05eeaae925eb36e87f79dae4a70dc6e06d1f358b45bd0eb229af44';
const recoveryIndex='926d14d5debbd8c39cca955906b370017395422ad1e332b339791649e374edc1';
if(recovery){
  const predecessor={...sourceRecord(),binaryTransportDelivery:binaryPin,authIntegrationBase:binaryBase};
  if(hash(JSON.stringify(predecessor,null,2)+'\n')!==recoveryBase)throw Error('Unexpected V13 recovery predecessor');
  // Never follow external paths embedded in the supplier index.
  await checked(recovery,'SOURCE_INDEX.json',recoveryIndex);
  const changes={
    "internal/developerauthority/deployment_v2_source.go": "7f8a3c7e5c5fb7d7d68b89443bd5b3d467d9fa2176d1128082e62f8e2b41252f",
    "internal/developerauthority/deployment_v2_recovery.go": "6c655182f8efebb4698d5e1f4d22febefc79a788192295a154bc92ea2427e8fe",
    "internal/developerauthority/cloud_v13_recovery_test.go": "049b4b63528acc2098ce987f4fdd3f85b451873d0f6601d6ba590fd9e32bd797",
    "internal/developerauthority/cloud_v13_registry.go": "d78b70bf4e8486c603f9009a3f1abe80da334fdb1560ce7c8eae100f5edb01db",
    "internal/developerauthority/cloud_v13_selection_test.go": "d1a50756027ecb29fac73d895bbc8c81b77ddf8fb3d1cde6dc23e4725726edc7"
  };
  for(const [path,pin] of Object.entries(changes)){
    output.set(path,await checked(recovery,path,pin));
    if(!path.endsWith('_test.go'))selected.add(path);
  }
}
await mkdir(out,{mode:0o700});
for(const [path,data] of output){
  await mkdir(dirname(join(out,path)),{recursive:true,mode:0o700});
  await writeFile(join(out,path),data,{flag:'wx',mode:0o600});
}
const record=sourceRecord();
if(binary)record.binaryTransportDelivery=binaryPin;
if(auth)record.authIntegrationBase=binaryBase;
if(recovery)Object.assign(record,{recoveryBase,recoveryIndex});
await writeFile(join(out,'V13-LINK-SOURCE.json'),JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});
console.log(JSON.stringify({files:output.size,runtime:[...selected],binaryTransport:!!binary,authPreflight:!!auth,registered:false,deployed:false}));
