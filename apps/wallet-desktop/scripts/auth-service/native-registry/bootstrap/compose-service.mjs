// Compose two independently pinned extensions of the *same* Wallet SDK.
// Build a separate review tree only. Never overwrite an input or an install.
import {cpSync,mkdirSync,realpathSync,lstatSync,writeFileSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {check,file,inventory,sha,verifiedWalletReview} from '../../commissioning/stage.mjs';

const v4='7ebf78c9a567c62448c1aea5916ee53f410c2b1d5fe8acb8bf8b7a0f61c63841';
const custody='97826c5392cb898f353b665bbf7d727dd111efc3e4adca72afd6d83a8f0de7f9';
export const combined='12d9920c15df3a4af5c6e8b1c95a5983b63b026844d9e20d1cbfae7781f05807';
const changes=['src/original-auth-identity-source-current.js','src/original-auth-source-issuance-v2.js',
  'src/original-auth-source-current-v2.js','src/sealed-material.mjs','src/sealed-release.mjs'];
const paths=['scripts/ynx-wallet-gatewayd.mjs','src/product-session-gateway-node-host.js','src/product-pair-session-v4-daemon.js',
  'src/product-pair-session-v4-source.js','src/product-pair-session-v4-store.js','src/wallet-v4-route.mjs'];
const sdk='packages/wallet-auth';
const adapter='apps/wallet-desktop/scripts/auth-service/client-scope/wallet-current.mjs';
const native=k=>'apps/wallet-desktop/native/original-source-'+k+'-dirfd.node';
const registry=sdk+'/product-session-registry.json';
const srcPath='Resources/apps/wallet-desktop/src/';
const client={
  'Info.plist':'5ca2f6230474bf3a4e283a6f02f5fe087844a8e86bc64b35bc0c89516d110d01',
  'Resources/apps/wallet-desktop/native/original-auth-identity.node':'d864df0cc0380a559fabf4b5f99bfee318337f924d6b40d4f6731be9d8be0297',
  [srcPath+'wallet-v4-current.mjs']:'b4a697d2ab56b4feaeb8522a70aaa02b7fa43eb6b19777042e3a0bfac890e965',
  [srcPath+'wallet-auth-contract.mjs']:'11c519ecd1a7b3f17fe4d2074b27682321ba07a45e2aa00ed2af8d69f26231e7',
  [srcPath+'wallet-session-original.mjs']:'df5df4ffbdf7277b3caa088a252c061992edb0c113e609c3bcfba5a3baa07178',
  [srcPath+'transaction-intent-store.mjs']:'293e48427e63b4e09c0f0f5a7e84f80c84aef1a67115e79fcf1633b19d1d2e87'
};
const fixed=p=>check(p===resolve(p)&&p===realpathSync(p),'JOINT_PATH');
function output(path,bytes){
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  writeFileSync(path,bytes,{flag:'wx',mode:0o600});
}
function stamp(dir,digest,count){
  const found=inventory(join(dir,sdk));
  check(found.digest===digest&&found.count===count,'JOINT_SDK');
  return found;
}
function extras(ctx,dir){
  check(sha(file(join(dir,adapter)))===ctx.inputs.walletCurrentReaderSHA256,'JOINT_ADAPTER');
  for(const k of ['root','current'])check(sha(file(join(dir,native(k))))===ctx.inputs.journals[k],'JOINT_NATIVE');
  check(sha(file(join(dir,registry)))===ctx.inputs.registryFileDigest,'JOINT_REGISTRY');
}
function source(rel,pin){
  const bytes=file(fileURLToPath(new URL(rel,import.meta.url)));
  check(sha(bytes)===pin,'JOINT_REVIEW_SOURCE');
  return bytes;
}
function once(text,before,after){
  const parts=text.split(before);
  check(parts.length===2,'JOINT_REVIEW_EDIT');
  return parts.join(after);
}
function reviewFiles(){
  let raw=source('../../client-scope/v4-service/pair-release.mjs',
    'd44ffadde6d93bb31243f7232ee84e3a97ff2f17059d7ab9aa87c6e9f3249ecd').toString();
  raw=once(raw,"from '../../commissioning/stage.mjs';","from './stage.mjs';");
  raw=once(raw,"import {reviewed} from './prepare.mjs';","const reviewed='"+combined+"';");
  raw=once(raw,'current.count===10428&&current.digest===reviewed','current.count===10430&&current.digest===reviewed');
  return {'pair-release.mjs':Buffer.from(raw),'stage.mjs':source('../../commissioning/stage.mjs',
    '21ee275dbcc2a66d8514510476c732be54d50e4838899b6f95d07cd015f448c0')};
}
export async function checkClient(ctx,app) {
  fixed(app);
  const contents=join(app,'Contents');
  for(const [name,pin] of Object.entries(client))check(sha(file(join(contents,name)))===pin,'JOINT_BUILD10_SOURCE');
  const wire=file(join(contents,'Resources',registry));
  check(sha(wire)===ctx.inputs.registryFileDigest,'JOINT_BUILD10_REGISTRY');
  const {parseProductSessionRegistry,productPlatformBinding}=await ctx.load('src/product-session-registry.js');
  const parsed=parseProductSessionRegistry(JSON.parse(wire));
  const digest=sha(ctx.canonical(parsed));
  const product=productPlatformBinding(parsed,'wallet','macos');
  check(digest===ctx.inputs.registryDigest&&product.applicationId==='com.ynxweb4.wallet.macos'&&
    product.clientId==='ynx-wallet-macos-v1'&&product.chainId==='ynx_6423-1'&&
    ctx.canonical(product.scopes)==='["account:read"]','JOINT_BUILD10_SCOPE');
  return {build:10,pins:client,registeredApplication:product.applicationId,scope:product.scopes,
    bundleIdentifier:'com.ynxweb4.wallet.accountqa',identifierMatch:false,clientAdmitted:false,
    registryDigest:digest,registryFileDigest:sha(wire)};
}
async function evidence(base,gateway,sealed,app,out){
  [base,gateway,sealed,app,out].forEach(fixed);
  const ctx=await verifiedWalletReview(base);
  const release=join(out,'release');
  const clientObservation=await checkClient(ctx,app);
  const gatewayStamp=stamp(gateway,v4,10428),sealedStamp=stamp(sealed,custody,10429);
  const finalStamp=stamp(release,combined,10430);
  extras(ctx,gateway);extras(ctx,release);
  const shaBySource={};
  for(const [dir,names] of [[gateway,paths],[sealed,changes]])for(const name of names){
    const a=file(join(dir,sdk,name)),b=file(join(release,sdk,name));
    check(!Object.hasOwn(shaBySource,name)&&a.equals(b),'JOINT_OVERLAP');
    shaBySource[name]=sha(a);
  }
  const review={};
  for(const [rel,b] of Object.entries(reviewFiles())){
    check(b.equals(file(join(out,'audit',rel))),'JOINT_REVIEW_CHANGED');
    review[rel]=sha(b);
  }
  const receipt={input:ctx.inputs.stamp,gatewayStamp,sealedStamp,stamp:finalStamp,shaBySource,
    adapter:ctx.inputs.walletCurrentReaderSHA256,journals:ctx.inputs.journals,clientObservation,
    releaseDigest:inventory(release).digest,review,issued:false,admitted:false,authorized:false,installed:false};
  check(receipt.releaseDigest==='4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892'&&
    sha(ctx.canonical(receipt))==='160fccf5eb14cd1a16060375c620ceda0371ec9e8e9f4128ee81013df7fb674b','JOINT_RELEASE');
  return {receipt,bytes:ctx.canonical(receipt)};
}
export async function compose(base,gateway,sealed,app,out){
  [base,gateway,sealed,app].forEach(fixed);
  const parent=dirname(out),s=lstatSync(parent);
  check(process.getuid()>0&&process.execArgv.includes('--no-addons')&&out===resolve(out)&&parent===realpathSync(parent)&&
    s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o7777)===0o700&&
    [base,gateway,sealed,app].every(p=>!out.startsWith(p+'/')),'JOINT_OUTPUT');
  const ctx=await verifiedWalletReview(base);
  await checkClient(ctx,app);extras(ctx,gateway);
  stamp(gateway,v4,10428);stamp(sealed,custody,10429);
  mkdirSync(out,{mode:0o700});
  const release=join(out,'release');
  const old=join(gateway,sdk);
  cpSync(old,join(release,sdk),{recursive:true,errorOnExist:true,force:false,
    filter:p=>!changes.some(rel=>p===join(old,rel))});
  for(const rel of changes)output(join(release,sdk,rel),file(join(sealed,sdk,rel)));
  for(const rel of [native('root'),native('current'),adapter])output(join(release,rel),file(join(base,rel)));
  for(const [rel,b] of Object.entries(reviewFiles()))output(join(out,'audit',rel),b);
  const {receipt,bytes}=await evidence(base,gateway,sealed,app,out);
  output(join(out,'UNADMITTED.json'),bytes);
  return receipt;
}
export async function verify(base,gateway,sealed,app,out){
  const {receipt,bytes}=await evidence(base,gateway,sealed,app,out);
  check(file(join(out,'UNADMITTED.json')).equals(Buffer.from(bytes)),'JOINT_REPORT');
  return receipt;
}
if(import.meta.main)try{
  const [mode,...args]=process.argv.slice(2);
  check(process.getuid()>0&&process.execArgv.includes('--no-addons')&&args.length===5&&
    ['build','verify'].includes(mode),'JOINT_USAGE');
  console.log(JSON.stringify(await(mode==='build'?compose:verify)(...args)));
}catch(e){console.error(JSON.stringify({code:e.code||'JOINT_FAILURE',admitted:false}));process.exitCode=1;}
