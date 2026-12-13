// Build an unadmitted, review-only SDK delta. Existing loaders, approvals and
// selectors stay untouched on the source graph. Never modify it in place.
import {cpSync,mkdirSync,lstatSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifiedWalletReview,check,file,sha,inventory} from '../../commissioning/stage.mjs';

const files=[
  ['issuance','835024b21aafc24b0163c4259dc3d62538acefc607010a2c5e17eee38fcc6c28'],
  ['current','05aac89973d1ee7126cc40948992740438a7689ec18b56d068d35dbc3999fa7a']
];
function once(input,from,to) {
  const parts=input.split(from);
  check(parts.length===2,'SEALED_LOADER_CONTRACT');
  return parts.join(to);
}
function adapt(bytes,isIssuer){
  const original="keys=importKeyMaterial({format:KEY_MATERIAL_FORMAT,algorithmVersion:'YNX-BATCH/v0.1',suite:SUITE,pkcs8A:a.raw,pkcs8B:b.raw,pkA:Buffer.from(record.pkA,'hex'),pkB:Buffer.from(record.pkB,'hex')},{provider:'native'});";
  const binding=isIssuer?"entry.plan.role==='enrollment'?'root':'profile',entry.plan.policy":"'current',entry.policy";
  const pair=isIssuer?'entry.roleKeys':'entry.currentKeys';
  const target='keys=openSealedRole('+binding+'.signatureContract.purpose,selected.owner,selected.networkId,record,'+pair+',a,b);';
  let next=once(bytes.toString(),original,target);
  next=once(next,'a.assertCurrent();b.assertCurrent();','a.assertCurrent();b.assertCurrent();assertRoleCurrent();');
  next=once(next,'importKeyMaterial,destroyKey,KEY_MATERIAL_FORMAT,SUITE','destroyKey');
  return Buffer.from("import {openSealedRole,assertRoleCurrent} from './sealed-release.mjs';\n"+next);
}
export async function stage(source,out) {
  const ctx=await verifiedWalletReview(source);
  const parent=dirname(out),s=lstatSync(parent);
  check(process.getuid()>0&&s.uid===process.getuid()&&s.isDirectory()&&(s.mode&0o7777)===0o700&&
    out===resolve(out)&&realpathSync(parent)===parent&&!out.startsWith(resolve(source)+'/'),'SEALED_OUTPUT');
  const delta={};
  for(const [name,hash] of files){
    const rel='src/original-auth-source-'+name+'-v2.js';
    const before=file(join(ctx.sdk,rel));
    check(sha(before)===hash,'SEALED_LOADER_SOURCE');
    delta[rel]=adapt(before,name==='issuance');
  }
  const selector='src/original-auth-identity-source-current.js';
  const bytes=file(join(ctx.sdk,selector));
  check(sha(bytes)==='d070a8efd603f7410e20dc6698b77039fab14070b5318accb063c4314171a724','SEALED_SELECTOR_SOURCE');
  // A normal legacy daemon can run with no selected service. The dedicated
  // role broker must reject this state BEFORE requesting a wrapping key.
  delta[selector]=Buffer.from(bytes.toString()+`
export function requireSealedSourceSelection(role,purpose){
 const current=role==='current';
 const rows=current?admittedSourceServices:admittedSourceIssuance;
 if(!['current','root','profile'].includes(role)||rows.length!==1)fail('AUTH_SEALED_SELECTION_MISSING');
 const entry=rows[0];
 if(current?entry.version!==2||entry.policy?.signatureContract?.purpose!==purpose:
     entry.plan?.role!==(role==='root'?'enrollment':'profile')||entry.plan?.policy?.signatureContract?.purpose!==purpose)
   fail('AUTH_SEALED_SELECTION_MISMATCH');
}
`);
  for(const name of ['sealed-material.mjs','sealed-release.mjs']){
    delta['src/'+name]=file(fileURLToPath(new URL(name,import.meta.url)));
  }
  mkdirSync(out,{mode:0o700});
  const sdk=join(out,'packages/wallet-auth');
  cpSync(ctx.sdk,sdk,{recursive:true,errorOnExist:true,force:false,
    filter:p=>!Object.keys(delta).some(name=>p===join(ctx.sdk,name))});
  const changes={};
  for(const [rel,data] of Object.entries(delta)){
    writeFileSync(join(sdk,rel),data,{flag:'wx',mode:0o600});
    changes[rel]=sha(data);
  }
  const stamp=inventory(sdk);
  check(stamp.count===ctx.inputs.stamp.count+2&&inventory(ctx.sdk).digest===ctx.inputs.stamp.digest,'SEALED_GRAPH');
  const report={parent:ctx.inputs.stamp,stamp,changes,admitted:false,issued:false};
  writeFileSync(join(out,'UNADMITTED.json'),ctx.canonical(report),{flag:'wx',mode:0o600});
  return report;
}
if(import.meta.main)try{
  check(process.argv.length===4,'SEALED_USAGE');
  console.log(JSON.stringify(await stage(...process.argv.slice(2))));
}catch(e){console.error(JSON.stringify({code:e.code||'SEALED_FAILURE',admitted:false}));process.exitCode=1;}
