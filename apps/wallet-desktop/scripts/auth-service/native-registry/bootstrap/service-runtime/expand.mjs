// Expand the immutable, unregistered service delta only into a NEW directory.
import fs from 'node:fs';
import {join,dirname,basename,resolve} from 'node:path';
import {bytes,exact,h,joint,stamp,pinnedParent,node} from './pins.mjs';
const delta=join(import.meta.dirname,'delta'),release=join(import.meta.dirname,'release');
const receipt=bytes(join(delta,'UNREGISTERED.json'),'a5336c17f51039311c4601c28afd95c1f6e1b371bdb000acdefa525d252ea2e0');
const rows=JSON.parse(receipt);
const names=role=>['host.mjs',...(role==='device'?['profile.c','current.c']:[]),
  ...Object.keys(rows[role].overlay).map(name=>join('release/packages/wallet-auth/src',name))];
const checkDeps=()=>{
  bytes(process.execPath,node);
  exact(process.getuid()>0&&process.execPath===join(import.meta.dirname,'node')&&process.execArgv.includes('--no-addons')&&
    process.execArgv.includes('--no-global-search-paths')&&process.execArgv.includes('--disable-sigusr1'),'NODE_REVIEW');
  exact(stamp(release).sha256===joint,'JOINT_BYTES');
};
export function expand(out){
  checkDeps();
  pinnedParent(dirname(out));
  exact(out===resolve(out)&&!out.startsWith(release+'/')&&!out.startsWith(delta+'/'),'DESTINATION');
  fs.mkdirSync(out,{mode:0o700});
  for(const role of ['final','device']){
    const tree=join(out,role),overlay=rows[role].overlay;
    fs.mkdirSync(tree,{mode:0o700});
    fs.cpSync(release,join(tree,'release'),{recursive:true,force:false,errorOnExist:true,
      filter:p=>dirname(p)!==join(release,'packages/wallet-auth/src')||!Object.hasOwn(overlay,basename(p))});
    for(const rel of names(role)){
      const body=bytes(join(delta,role,rel));
      if(Object.hasOwn(overlay,basename(rel)))exact(h(body)===overlay[basename(rel)],'DELTA_CHANGED');
      fs.writeFileSync(join(tree,rel),body,{mode:0o400,flag:'wx'});
    }
    exact(stamp(tree).sha256===rows[role].tree.sha256,'PURPOSE_TREE');
  }
  checkDeps();
  fs.writeFileSync(join(out,'UNREGISTERED.json'),receipt,{mode:0o400,flag:'wx'});
}
if(import.meta.main){
  exact(process.argv.length===3,'USAGE');
  expand(process.argv[2]);
  console.log(JSON.stringify({expanded:true,installed:false,activated:false}));
}
