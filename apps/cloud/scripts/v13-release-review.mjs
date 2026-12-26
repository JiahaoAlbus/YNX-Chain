// Read-only preparation of the first V13 release review. No project or
// runtime credentials are accepted. No receipt can be used as authority.
import {createHash} from 'node:crypto';
import {readFile,realpath,lstat,open} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

const digest=b=>createHash('sha256').update(b).digest('hex');
const pins={
  cloud:'c7fe2e138d05eeaae925eb36e87f79dae4a70dc6e06d1f358b45bd0eb229af44',
  binary:'b5fa3282bb01a2bdee07787de2ea1dcd39b8bab2e54653e8db52b4e35d65efb8',
  node:'0f12fe7fbbaf1731081371967148b3de6e4bc585cabe23489599045e56954aea',
  auth:'1d02d563446acdf6e012f1fac088898a795768fa72b553291a788318c045bf38',
  link:'ead287fcd70a30010265522c745b8e65da53e08b1b6fcff44f48e267975a79b8',
  verifier:'42c242eb29b7e1c5eafedd03dfce4a5df15df23de4aa1db89137ce120020bed0',
  tls:'e39501537c5f407136c9ed4f50e6df6bd6a96a7c2727e25bb8b584db2c0a1681',
  ideCaller:'a8d3fe428f7ce0d4d675dd3c4b88b793c882a58bd1337f339da938d7fefb968b',
  sdkE11:'de32a39b829be2b43b0fe9cb6662387976189ad0c0efe6bccba4a6eb2b763435',
  artifact:'a05b61ff555c796adb284b69450e8360920418b511e5bb86fded7c1a4b2b18eb'
};
async function checked(path,sha,bytes){
  const full=resolve(path);
  const stat=await lstat(full);
  if(!stat.isFile()||await realpath(full)!==full||stat.size>134217728||
      bytes!==undefined&&stat.size!==bytes)throw Error('Invalid V13 input file');
  const b=await readFile(full);
  if(digest(b)!==sha)throw Error('V13 input digest changed');
  return b;
}
async function inventory(root,rows,count){
  if(rows.length!==count||new Set(rows.map(r=>r.path)).size!==count)throw Error('Unexpected SDK inventory');
  for(const r of rows)await checked(join(root,r.path),r.sha256,r.bytes);
}
export async function collectReview([bundle,auth,link,tls,ide,sdk,artifact]){
  const source=JSON.parse(await checked(join(bundle,'evidence/V13-LINK-SOURCE.json'),pins.cloud));
  const supplier=JSON.parse(await checked(join(auth,'SOURCE.json'),pins.auth));
  const transport=JSON.parse(await checked(join(link,'RUNTIME.json'),pins.link));
  if(source.registered!==false||source.deployed!==false||supplier.base!==source.authIntegrationBase||
      supplier.assembled!==pins.cloud||supplier.binary!==pins.binary||source.binaryTransportDelivery!==pins.link)
    throw Error('Unmatched V13 release');
  for(const r of supplier.rows){
    if(source.files[r.path]!==r.after)throw Error('Auth composition mismatch');
    await checked(join(auth,r.path),r.after);
  }
  for(const r of transport.files){
    if(source.files[r.path]!==r.sha256)throw Error('LINK composition mismatch');
    await checked(join(link,'runtime',r.path),r.sha256,r.bytes);
  }
  await checked(join(bundle,'bin/ynx-cloudd'),pins.binary);
  await checked(join(bundle,'bin/node'),pins.node);
  for(const [name,sha] of Object.entries(source.files)){
    if(name.startsWith('apps/cloud/client/'))await checked(join(bundle,'bridge',name.slice('apps/cloud/client/'.length)),sha);
  }
  const verifier=JSON.parse(await checked(join(bundle,'sdk/verifier-inventory.json'),pins.verifier));
  const tlsInfo=JSON.parse(await checked(join(tls,'tls-inventory.json'),pins.tls));
  await inventory(join(bundle,'sdk/verifier-sdk'),verifier.files,224);
  await inventory(join(tls,'sdk'),[tlsInfo.runner,...tlsInfo.runtime],110);
  await checked(join(ide,'services/codeoss-service/src/cloud-deployment-v2-caller.mjs'),pins.ideCaller);
  await checked(sdk,pins.sdkE11);
  await checked(artifact,pins.artifact,1164);
  // Never derive a publisher, request ID, target or authorization from the
  // sample. A new reviewed release will require a new set of input hashes.
  return {schema:'YNX-Cloud-V13-release-review-request/v1',
    subject:'inventory-v2',artifactBytes:1164,cloudCommit:'b6f6ef8e4ca8d4b21e021b31cfba40509e6cf5ea',
    ideCallerCommit:'b912e6a868d26e0891d1cc5c6624d476b187ad2c',sha256:{...pins},
    requestedRegistrations:['reviewedTLSAuthorities','reviewedServerReleases','originalFiniteGETReceiverReleases','binaryRootReleasesV5'],
    requiredDecisions:['independent release reviewer and protected intake','reviewed TLS installation and live Source v3',
      'V4 receiver and V5 binary registration','IDE E11 profile and native holder',
      'independent execution issuer and approved OCI target'],
    releaseReview:'REQUESTED',projectSelection:'NOT_SUPPLIED',signed:false,authorized:false,deployed:false};
}
export async function exchangeReview(mode,file,review){
  const body=Buffer.from(JSON.stringify(review,null,2)+'\n');
  if(mode==='prepare'){
    const fd=await open(file,'wx',0o600);
    try{await fd.writeFile(body);await fd.sync()}finally{await fd.close()}
  }else if(mode!=='verify')throw Error('Expected prepare or verify');
  const readback=await checked(file,digest(body),body.length);
  if(!isDeepStrictEqual(JSON.parse(readback),review))throw Error('Review changed');
  return digest(readback);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [mode,file,...roots]=process.argv.slice(2);
  if(!file||roots.length!==7||!['prepare','verify'].includes(mode))throw Error('Expected prepare|verify FILE BUNDLE AUTH LINK TLS IDE SDK_ARCHIVE ARTIFACT');
  const review=await collectReview(roots);
  console.log(JSON.stringify({reviewSHA256:await exchangeReview(mode,file,review),authorized:false,deployed:false}));
}
