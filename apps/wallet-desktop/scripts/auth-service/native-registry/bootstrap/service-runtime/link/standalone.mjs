// Emit the non-admitted Gateway QA host at the original verified hashes.
// Do not import a caller's runtime, SDK, signer or ledger during assembly.
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {exact,pinnedParent,node,baseSDK,joint,stamp,bytes} from '../pins.mjs';
export const linkedSDK='768846335651f6f089204e4e51804948b6ead72606c8b3ba4e7af4a0de0c7e13';
export const linkedRelease='049ddcdae64ae8cca8a4be3ceee55fcfc37e161748e1b22205bb4f25392cb7f4';
export const sdkDir='packages/wallet-auth';
export function verifyRelease(root){
  const release=stamp(root),sdk=stamp(join(root,sdkDir));
  exact(sdk.sha256===linkedSDK&&sdk.files===10433&&release.sha256===linkedRelease&&release.files===10436,
    'WALLET_LINKED_RELEASE_MISMATCH');
}
function replace(raw,from,to){
  const a=raw.split(from);exact(a.length===2,'WALLET_LINKED_MARKER_CHANGED');return a.join(to);
}
export function standalone(input,out){
  pinnedParent(input);pinnedParent(dirname(out));
  exact(resolve(out)===out&&!fs.existsSync(out)&&!out.startsWith(input+'/')&&!out.startsWith(dirname(process.execPath)+'/'),
    'WALLET_LINKED_OUTPUT');
  const initial=join(input,'release'),dst=join(out,'release');
  verifyRelease(initial);
  let pins=bytes(resolve(import.meta.dirname,'../pins.mjs'),'39d0ebded13d9699bd73d216e64659a83b770ac961503e560b78bcfa0cf71f2e').toString();
  pins=replace(replace(pins,baseSDK,linkedSDK),joint,linkedRelease);
  const probe=bytes(resolve(import.meta.dirname,'../probe.mjs'),'04f99dd6e74069096f22bc46095145e6d129f67e1a3503c83c20f9149b028260').toString();
  const leaves=[
    ['node',bytes(process.execPath,node)],
    ['NODE-LICENSE',bytes(join(dirname(process.execPath),'NODE-LICENSE'),'5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace')],
    ['OPENSSL-LICENSE',bytes(join(dirname(process.execPath),'OPENSSL-LICENSE'),'7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a')],
    ['pins.mjs',pins],['probe.mjs',replace(probe,'actual.files===10430','actual.files===10433')]
  ];
  fs.mkdirSync(out,{mode:0o700});
  fs.cpSync(initial,dst,{recursive:true,force:false,errorOnExist:true});
  for(const [name,b] of leaves)fs.writeFileSync(join(out,name),b,{flag:'wx',mode:name==='node'?0o500:0o600});
  verifyRelease(dst);
  return {standalone:stamp(out),linkedSDK,linkedRelease,node,admitted:false,installed:false,authorized:false};
}
if(import.meta.main){
  exact(process.argv.length===4,'USAGE');
  console.log(JSON.stringify(standalone(...process.argv.slice(2))));
}
