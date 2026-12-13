// Review the service6 source as built. Never import JavaScript from an unchecked stage.
import {lstatSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
export const sha=b=>createHash('sha256').update(b).digest('hex');
export function check(pass,code){if(!pass)throw Object.assign(new Error(code),{code});}
export function file(path){
  const before=lstatSync(path);
  check(before.isFile() && before.nlink===1 && realpathSync(path)===path,'SERVICE6_FILE');
  const bytes=readFileSync(path),after=lstatSync(path);
  check(['dev','ino','uid','mode','nlink','ctimeMs','mtimeMs','size'].every(k=>before[k]===after[k]),'SERVICE6_CHANGED');
  return bytes;
}
export function inventory(dir){
  const files=[];
  function walk(rel){
    const path=join(dir,rel),stat=lstatSync(path);
    if(stat.isDirectory()){
      for(const name of readdirSync(path).sort())walk(join(rel,name));
    }else{
      const bytes=file(path);
      files.push([rel,bytes.length,sha(bytes)]);
    }
  }
  walk('');
  return {count:files.length,digest:sha(JSON.stringify(files))};
}

const baseline='b1697c15973dfbd5200a2d54dbfdfb08ddf5540011e3ab72325e0fd59985c9af';
export const retainedDigest='18d064ef6af38dcc7ec1920eabcb9a6fab834fd7d35fb8bf5ce09a2245522a75';
export function verifiedStage(root){return verified(root,baseline);}
// Issuer review only. No existing runtime selector accepts this successor.
export function verifiedRetainedIssuer(root){return verified(root,retainedDigest);}
async function verified(root,expectedSDK){
  const stage=resolve(root),sdk=join(stage,'packages/wallet-auth');
  check(realpathSync(stage)===stage&&process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4','SERVICE6_HOST');
  const stamp=inventory(sdk);
  check(stamp.count===10427&&stamp.digest===expectedSDK,'SERVICE6_SDK');
  const journals={};
  for(const kind of ['current','root']){
    const digest=sha(file(join(stage,'apps/wallet-desktop/native/original-source-'+kind+'-dirfd.node')));
    const expected=kind==='current'?'80c5c685ee33ded45d625bf84e38fa782c93adc51456e51fd3c82fd108c8ef5e':'c83aac86e0f48e6694a1ab0cefa551a970173b1aa5f29195d7a8502a42d5867d';
    check(expected===digest,'SERVICE6_NATIVE');
    journals[kind]=digest;
  }
  const load=rel=>import(pathToFileURL(join(sdk,rel)));
  const {canonicalJSON:canonical,exactFields:exact}=await load('src/canonical.js');
  const {parseProductSessionRegistry}=await load('src/product-session-registry.js');
  const registry=file(join(sdk,'product-session-registry.json'));
  const registryDigest=sha(canonical(parseProductSessionRegistry(JSON.parse(registry))));
  const inputs={sdkCommit:'84d489866a37f7bb22a2d378ff001e4ac252d33d',stageCommit:'181c076a6e698410269f2b5be95aeb6347a5acd8',
    stamp,journals,registryDigest,registryFileDigest:sha(registry),
    daemonDigest:sha(file(join(sdk,'scripts/ynx-wallet-gatewayd.mjs')))};
  return {sdk,load,canonical,exact,inputs};
}

// This graph can be inspected but cannot qualify through a service6 decision.
// The accompanying request-current reader is not part of the SDK inventory.
export const walletReviewDigest='9d50b939c79c448903c2389a700bf16b13020e9ca851d75a2944ca4297dc30a6';
export async function verifiedWalletReview(root){
  const ctx=await verified(root,walletReviewDigest);
  const adapter=join(resolve(root),'apps/wallet-desktop/scripts/auth-service/client-scope/wallet-current.mjs');
  const readerSHA256=sha(file(adapter));
  check(readerSHA256==='bf0248d9bd2525f1de98c5ce8c6807829c711d1bd9832880186ecf9516958757'&&
    ctx.inputs.registryFileDigest==='5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6'&&
    ctx.inputs.registryDigest==='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68',
    'WALLET_REVIEW_BINDING');
  ctx.inputs.walletCurrentReaderSHA256=readerSHA256;
  return ctx;
}
