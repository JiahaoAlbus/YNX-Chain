// For offline comparison only. Restore the exact service6 parent of an
// independently checked retention stage. Never use this output for issuance.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {verifiedRetainedIssuer,verifiedStage,check,file,sha} from '../../../../commissioning/stage.mjs';
import {issuance,native,withOriginal} from '../../../../retention/stage.mjs';
const [source,out,...rest]=process.argv.slice(2);
check(!rest.length&&out&&resolve(out)===out&&process.getuid()>0&&
  fs.realpathSync(dirname(out))===dirname(out)&&!out.startsWith(resolve(source)+'/'),'RECOVERY_OUTPUT');
const st=fs.lstatSync(dirname(out));
check(st.uid===process.getuid()&&st.isDirectory()&&(st.mode&0o7777)===0o700,'RECOVERY_DIRECTORY');
const original=await verifiedRetainedIssuer(source);
const pathname=join(original.sdk,issuance),retained=file(pathname);
const parts=retained.toString().split('const terminal=canonical({version:2,marker,originalSHA256:sha(raw),original:raw});');
check(parts.length===2,'RECOVERY_RETENTION_FORMAT');
const parent=Buffer.from(parts.join('const terminal=canonical({version:1,originalSHA256:sha(raw)});'));
check(withOriginal(parent).equals(retained),'RECOVERY_RETENTION_ROUNDTRIP');
fs.mkdirSync(out,{mode:0o700});
const sdk=join(out,'packages/wallet-auth');
fs.cpSync(original.sdk,sdk,{recursive:true,errorOnExist:true,force:false,filter:p=>p!==pathname});
fs.writeFileSync(join(sdk,issuance),parent,{mode:0o600,flag:'wx'});
fs.mkdirSync(dirname(native(out,'root')),{recursive:true,mode:0o700});
for(const k of ['root','current']){
  const b=file(native(source,k));
  check(sha(b)===original.inputs.journals[k],'RECOVERY_NATIVE');
  fs.writeFileSync(native(out,k),b,{mode:0o600,flag:'wx'});
}
const result=await verifiedStage(out);
console.log(JSON.stringify({parent:result.inputs.stamp,source:original.inputs.stamp,
  native:result.inputs.journals,installed:false,admitted:false}));
