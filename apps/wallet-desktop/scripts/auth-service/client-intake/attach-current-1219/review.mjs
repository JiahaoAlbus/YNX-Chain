// Offline graph review. Never replace either approved program in place.
// The independent issuer and management release decisions remain external.
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {bytes,exact,node,pinnedParent,h} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
import {verifyRelease,linkedSDK} from '../../native-registry/bootstrap/service-runtime/link/standalone.mjs';
import {verifyHost as verifyOutput,outputSDK,outputRelease} from './build.mjs';
const sources={
  'pair-release.mjs':'be7742931ecc9bbc0afdd4b3fada64a7d627ffa70460e2f49b75a94a08aa0789',
  'management-release.mjs':'4d4041d968f6d5ff0bf9ebe36a1591da0374a540b57f5fa44150df75e98efd23',
  'stage.mjs':'21ee275dbcc2a66d8514510476c732be54d50e4838899b6f95d07cd015f448c0'
};
const [before,after,dir]=process.argv.slice(2);
exact(process.argv.length===5&&process.execArgv.includes('--no-addons')&&
  [before,after,dir].every(x=>resolve(x)===x),'WALLET_REVIEW_PATH');
for(const p of [before,after,dirname(dir)])pinnedParent(p);
exact(!fs.existsSync(dir)&&![before,after,dirname(process.execPath),dirname(fileURLToPath(import.meta.url))]
  .some(p=>dir.startsWith(p+'/')),'WALLET_REVIEW_NEW_DIR');
bytes(process.execPath,node);
verifyRelease(join(before,'release'));
const {sdk,release}=verifyOutput(join(after,'release'));
const reviewed={};
fs.mkdirSync(dir,{mode:0o700});
for(const [name,sum] of Object.entries(sources)){
  const original=bytes(join(before,name),sum);
  let updated=original;
  if(name!=='stage.mjs'){
    const old="const reviewed='"+linkedSDK+"';",parts=original.toString().split(old);
    exact(parts.length===2&&original.toString().split('current.count===10433').length===2,
      'WALLET_REVIEW_WRONG_INPUT');
    const t=parts.join("const reviewed='"+outputSDK+"';");
    const marker='  const current=inventory(sdk);',beforeText=t.split(marker);
    exact(beforeText.length===2,'WALLET_REVIEW_COUNT');
    updated=Buffer.from(beforeText.join("  const complete=inventory(join(sdk,'../..'));\n"+
      "  check(complete.count===10447&&complete.digest==='"+outputRelease+"','WALLET_PAIR_INSTALL_GRAPH');\n"+marker));
  }
  const dest=join(dir,name);
  fs.writeFileSync(dest,updated,{mode:0o400,flag:'wx'});
  reviewed[name]=h(bytes(dest,h(updated)));
}
verifyOutput(join(after,'release'));
const report={sdk,release,sources,reviewed,installed:false,reviewGranted:false,
  identityIssued:false,sourceAdmission:false,transactionAuthorized:false};
fs.writeFileSync(join(dir,'unapproved.json'),JSON.stringify(report),{mode:0o400,flag:'wx'});
console.log(JSON.stringify(report));
