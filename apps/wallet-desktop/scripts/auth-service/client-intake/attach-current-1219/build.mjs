// Reproducible review only. Creation of an image never selects it.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {bytes,exact,h,node,pinnedParent,stamp} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
import {outputSDK as previousSDK,outputRelease as previousRelease,verifyOutput as previous} from '../request-current-1219/build.mjs';
import {change,delta} from './delta.mjs';
import {sha256} from './inputs.mjs';
export const outputSDK='347662ab729509dcebf74b3c0a0cd05fa46c92169050c85d7aa13c4661e33ba4';
export const outputRelease='ecbd06a7b890493c2e6a93e6ef74da4da3725ff807f0fb1805bdac0e526aa9bf';
const emit=(p,b,mode=0o600)=>fs.writeFileSync(p,b,{mode,flag:'wx'});
export function verifyOutput(root){
  const sdk=stamp(join(root,'packages/wallet-auth')),release=stamp(root);
  exact(sdk.files===10433&&sdk.sha256===outputSDK&&release.files===10447&&
    release.sha256===outputRelease,'WALLET_ATTACHMENT_GRAPH');
  return {sdk,release};
}
export function verifyHost(root){
  const host=dirname(root);
  exact(root===join(host,'release')&&resolve(root)===root&&fs.realpathSync(root)===root,'WALLET_ATTACHMENT_LAYOUT');
  bytes(join(host,'pins.mjs'),'672a9690684c942f9a35518dba141c1bcdd405a7521d04c3f165f72744f84880');
  bytes(join(host,'node'),node);
  bytes(join(host,'probe.mjs'),sha256['probe.mjs']);
  return verifyOutput(root);
}
export function assemble(parent,out){
  exact(process.getuid()>0&&process.execArgv.includes('--no-addons'),'WALLET_ATTACHMENT_PROCESS');
  const parentHost=dirname(parent);
  pinnedParent(parentHost);
  pinnedParent(dirname(out));
  exact(parent===join(parentHost,'release')&&resolve(parent)===parent&&fs.realpathSync(parent)===parent&&
    resolve(out)===out&&!fs.existsSync(out)&&!out.startsWith(parentHost+'/')&&
    !out.startsWith(dirname(process.execPath)+'/'),'WALLET_ATTACHMENT_PATH');
  previous(parent);
  const helpers=['pins.mjs','probe.mjs'];
  const expected={...sha256,node,'NODE-LICENSE':'5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace',
    'OPENSSL-LICENSE':'7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a'};
  const inputs=[...helpers,'node','NODE-LICENSE','OPENSSL-LICENSE'];
  bytes(process.execPath,node);
  const artifacts=Object.fromEntries(inputs.map(k=>[k,bytes(join(parentHost,k),expected[k])]));
  const target=join(out,'release'),files=delta(parent);
  fs.mkdirSync(out,{mode:0o700});
  fs.cpSync(parent,target,{recursive:true,force:false,errorOnExist:true,
    mode:fs.constants.COPYFILE_FICLONE,filter:p=>!files.has(p.slice(parent.length+1))});
  const changes={};
  for(const [key,data] of files){
    const path=join(target,key);
    fs.mkdirSync(dirname(path),{mode:0o700,recursive:true});
    emit(path,data);
    changes[key]=h(bytes(path));
  }
  previous(parent);
  const {sdk,release}=verifyOutput(target);
  const again=delta(parent);
  exact(files.size===again.size&&[...files].every(([k,b])=>b===again.get(k)),'WALLET_ATTACHMENT_DRIFT');
  const pins=change(change(artifacts['pins.mjs'].toString(),previousSDK,outputSDK),previousRelease,outputRelease);
  const tools={};
  for(const name of inputs){
    bytes(join(parentHost,name),expected[name]);
    const b=name==='pins.mjs'?pins:artifacts[name];
    emit(join(out,name),b,name==='node'?0o500:0o600);
    tools[name]=h(bytes(join(out,name),h(b)));
  }
  verifyHost(target);
  const result={previousSDK,previousRelease,sdk,release,changes,tools,issued:false,
    installed:false,selected:false,authorized:false,transactionAuthorized:false};
  emit(join(out,'UNADMITTED.json'),JSON.stringify(result));
  return result;
}
if(import.meta.main){
  exact(process.argv.length===4,'USAGE');
  console.log(JSON.stringify(assemble(...process.argv.slice(2))));
}
