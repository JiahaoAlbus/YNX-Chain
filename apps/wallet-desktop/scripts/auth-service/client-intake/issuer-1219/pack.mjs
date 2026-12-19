// Private intake host, never an application bundle or an admission selector.
import {mkdirSync,lstatSync,realpathSync,cpSync,copyFileSync,constants,symlinkSync,readlinkSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {check,file,sha,verifiedWalletReview} from '../../commissioning/stage.mjs';
const here=dirname(fileURLToPath(import.meta.url)),desktop=resolve(here,'../../../..');
const base='apps/wallet-desktop',j='scripts/auth-service/';
const inputs=[
 'src/wallet-client-application.mjs','src/wallet-client-ledger.mjs','src/wallet-client-review.mjs',
 ...['client-intake/receive.mjs','client-intake/issuer-1219/bridge.mjs','client-intake/issuer-1219/host.mjs',
 'commissioning/stage.mjs','commissioning/source.mjs','delta/current-device/scope.mjs'].map(f=>j+f)];
const suffix=['native/original-source-current-dirfd.node','native/original-source-root-dirfd.node',
 j+'client-scope/wallet-current.mjs'];
const alias='node_modules/@ynx-chain/wallet-auth',target='../../../../packages/wallet-auth';
export async function pack(stage,dest){
 const s=lstatSync(dirname(dest));
 check(process.getuid()>0&&process.getuid()===process.geteuid()&&process.umask()===0o077&&
  resolve(dest)===dest&&realpathSync(dirname(dest))===dirname(dest)&&s.isDirectory()&&
  s.uid===process.getuid()&&(s.mode&0o7777)===0o700,'INTAKE_HOST_DEST');
 const c=await verifiedWalletReview(stage);
 mkdirSync(dest,{mode:0o700});
 const app=join(dest,base),files={};
 const copy=(src,rel)=>{
  const out=join(app,rel),pin=sha(file(src));
  mkdirSync(dirname(out),{recursive:true,mode:0o700});
  copyFileSync(src,out,constants.COPYFILE_EXCL);
  check(sha(file(out))===pin&&sha(file(src))===pin,'INTAKE_HOST_COPY');
  files[rel]=pin;
 };
 for(const f of inputs)copy(join(desktop,f),f);
 for(const f of suffix)copy(join(stage,base,f),f);
 cpSync(c.sdk,join(dest,'packages/wallet-auth'),{recursive:true,errorOnExist:true,force:false,mode:constants.COPYFILE_FICLONE});
 mkdirSync(dirname(join(app,alias)),{recursive:true,mode:0o700});
 symlinkSync(target,join(app,alias),'dir');
 const after=await verifiedWalletReview(dest);
 check(realpathSync(join(app,alias))===after.sdk&&readlinkSync(join(app,alias))===target&&
  c.canonical(after.inputs)===c.canonical(c.inputs),'INTAKE_HOST_GRAPH');
 const data=c.canonical({version:1,files,alias,target,inputs:after.inputs,authorized:false,installed:false});
 writeFileSync(join(dest,'INTAKE-HOST.json'),data,{flag:'wx',mode:0o600});
 return {manifestSHA256:sha(data),sdk:after.inputs.stamp,installed:false,authorized:false};
}
if(import.meta.main)try{
 check(process.argv.length===4,'INTAKE_PACK_USAGE');
 console.log(JSON.stringify(await pack(...process.argv.slice(2))));
}catch(e){console.error({error:e.code||'INTAKE_HOST_PACK'});process.exitCode=1;}
