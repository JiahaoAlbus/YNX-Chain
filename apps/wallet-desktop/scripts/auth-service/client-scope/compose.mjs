// Build an isolated, UNADMITTED service tree. A Wallet client registry and
// full signed-envelope retention must travel together for a new deployment.
// No selector, administrative approval, device key or old role is installed.
import {mkdirSync,cpSync,lstatSync,realpathSync,writeFileSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {verifiedStage,check,file,verifiedWalletReview} from '../commissioning/stage.mjs';
import {candidate} from './candidate.mjs';
import {issuance,withOriginal,native} from '../retention/stage.mjs';

const registry='product-session-registry.json';
const adapter='apps/wallet-desktop/scripts/auth-service/client-scope/wallet-current.mjs';
const write=(p,b)=>{mkdirSync(dirname(p),{recursive:true,mode:0o700});writeFileSync(p,b,{mode:0o600,flag:'wx'});};

async function inspect(out){
  const ctx=await verifiedWalletReview(out);
  const current=await import(pathToFileURL(join(out,adapter)));
  const {parseProductSessionRegistry,productPlatformBinding}=await ctx.load('src/product-session-registry.js');
  const products=parseProductSessionRegistry(JSON.parse(file(join(ctx.sdk,registry))));
  const client=productPlatformBinding(products,'wallet','macos');
  const publisher=productPlatformBinding(products,'developer','macos');
  check(client.applicationId==='com.ynxweb4.wallet.macos'&&client.callback==='ynxwallet://wallet-auth/callback'&&
    client.chainId==='ynx_6423-1'&&ctx.canonical(client.scopes)==='["account:read"]'&&
    publisher.applicationId==='com.ynxweb4.developer.testnetpreview'&&
    typeof current.readWalletRequestCurrentDATA==='function','WALLET_REVIEW_PRODUCTS');
  const service=await ctx.load('src/original-auth-identity-source-current.js');
  check(await service.loadOriginalAuthSourceIssuanceService()===null&&
    await service.loadOriginalAuthSourceCurrentService()===null,'WALLET_REVIEW_UNEXPECTED_SELECTION');
  const launcher=await ctx.load('scripts/original-device-v4-server-current-launcher.mjs');
  const reference=await launcher.openOriginalDeviceV4ServerCurrentBeforeHost();
  try{
    const state=launcher.originalDeviceV4ServerCurrentStartupStatus(reference);
    check(!state.configured&&state.failure?.code==='PAIR_V4_SOURCE_NOT_CONFIGURED','WALLET_REVIEW_UNEXPECTED_PAIR');
  }finally{await launcher.closeOriginalDeviceV4ServerCurrentAfterHost(reference);}
  const final=launcher.originalDeviceV4ServerCurrentStartupStatus(reference);
  check(final.closed&&!final.cleanupFailurePresent&&!final.unknown,'WALLET_REVIEW_CLOSE');
  return {sdk:ctx.inputs.stamp,registry:ctx.inputs.registryDigest,client:client.applicationId,
    publisher:publisher.applicationId,issuance:'retained-terminal-v2',currentHost:final.failure.code,
    hostClosed:final.closed,admitted:false,transactionAuthorized:false};
}
async function compose(source,out){
  const base=await verifiedStage(source);
  const next=await candidate(base);
  const parent=dirname(out),st=lstatSync(parent);
  check(process.getuid()>0&&resolve(out)===out&&realpathSync(parent)===parent&&st.uid===process.getuid()&&
    (st.mode&0o7777)===0o700&&!out.startsWith(resolve(source)+'/'),'WALLET_REVIEW_DESTINATION');
  mkdirSync(out,{mode:0o700});
  const sdk=join(out,'packages/wallet-auth');
  cpSync(base.sdk,sdk,{recursive:true,errorOnExist:true,force:false,
    filter:p=>![registry,issuance].some(name=>p===join(base.sdk,name))});
  write(join(sdk,registry),next.bytes);
  write(join(sdk,issuance),withOriginal(file(join(base.sdk,issuance))));
  for(const key of ['root','current'])write(native(out,key),file(native(source,key)));
  write(join(out,adapter),file(fileURLToPath(new URL('./wallet-current.mjs',import.meta.url))));
  const report=await inspect(out);
  write(join(out,'UNADMITTED.json'),base.canonical(report));
  return report;
}
if(import.meta.main){
  try{
    const [mode,...args]=process.argv.slice(2);
    check(process.getuid()>0&&((mode==='build'&&args.length===2)||(mode==='verify'&&args.length===1)),'WALLET_REVIEW_USAGE');
    console.log(JSON.stringify(await(mode==='build'?compose(...args):inspect(...args))));
  }catch(e){
    console.error(JSON.stringify({code:/^[A-Z][A-Z0-9_]*$/.test(e.code)?e.code:'WALLET_REVIEW_FAILED',admitted:false}));
    process.exitCode=1;
  }
}
