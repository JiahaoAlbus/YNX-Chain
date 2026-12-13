// Run the existing unmodified V4 assertions against the combined graph. Only
// test wiring changes. Operate in an empty, private workspace, outside both
// the app and the server. No installed authority or Native addon is loaded.
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join,resolve,dirname} from 'node:path';
import {lstatSync,writeFileSync,readlinkSync,readdirSync,realpathSync,cpSync,mkdtempSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {check,file,sha} from '../../commissioning/stage.mjs';
import {combined,verify} from './compose-service.mjs';

export function selectedInputs(app){
  const paths=[],resource=join(app,'Contents/Resources');
  function collect(relative){
    const path=join(resource,relative),s=lstatSync(path);
    if(s.isDirectory()){
      for(const name of readdirSync(path).sort())collect(join(relative,name));
    }else if(s.isSymbolicLink()){
      const target=readlinkSync(path);
      check(!target.startsWith('/')&&realpathSync(path).startsWith(resource+'/'),'JOINT_APP_LINK');
      paths.push([relative,'link',target]);
    }else{
      const b=file(path);
      paths.push([relative,b.length,sha(b)]);
    }
  }
  for(const name of ['apps/wallet-desktop','packages/wallet-auth'])collect(name);
  return {count:paths.length,digest:sha(JSON.stringify(paths))};
}
function once(src,a,b){
  const parts=src.split(a);check(parts.length===2,'JOINT_TEST_BINDING');
  return parts.join(b);
}
function run(script,args=[],env={}){
  const p=spawnSync(process.execPath,['--no-addons','--no-global-search-paths',script,...args],
    {stdio:['ignore','inherit','inherit'],env:{PATH:'/usr/bin:/bin',HOME:dirname(script),TMPDIR:dirname(script),...env},
      timeout:90000});
  check(!p.error&&p.status===0&&p.signal===null,'JOINT_CONTROL_FAILED');
}
async function checkService(base,gateway,sealed,app,out,work){
  const s=lstatSync(work);
  check(process.execArgv.includes('--no-addons')&&process.getuid()>0&&work===resolve(work)&&
    realpathSync(work)===work&&s.isDirectory()&&(s.mode&0o7777)===0o700&&s.uid===process.getuid()&&
    [base,gateway,sealed,app,out].every(p=>!work.startsWith(p+'/')&&work!==p),'JOINT_TEST_ROOT');
  const observation=selectedInputs(app);
  check(observation.count===20694&&observation.digest==='68a4eaa2d325ef7c99db9fe59c62d818ffb868161a40751aecc16c351a3884e6','JOINT_TEST_APP');
  const report=await verify(base,gateway,sealed,app,out);
  const dir=mkdtempSync(join(work,'combined-')),write=(name,data)=>writeFileSync(join(dir,name),data,{mode:0o600,flag:'wx'});
  const script=file(fileURLToPath(new URL('../../client-scope/v4-service/service.test.mjs',import.meta.url)));
  check(sha(script)==='a98b7b437daa04391882568362cc73d17d40c400db78d45a3618b1d408a174d2','JOINT_TEST_SOURCE');
  for(const name of ['stage.mjs','pair-release.mjs'])write(name,file(join(out,'audit',name)));
  let text=once(script.toString(),"from '../../commissioning/stage.mjs';","from './stage.mjs';");
  text=once(text,"import {prepare,reviewed} from './prepare.mjs';",
    "const reviewed="+JSON.stringify(combined)+";\n");
  text=once(text,'const report=await prepare(root,out);',
    "cpSync("+JSON.stringify(join(out,'release'))+",out,{recursive:true,force:false,errorOnExist:true});\n"+
    "  const report="+JSON.stringify({stamp:report.stamp,adapter:report.adapter})+";");
  // Use the exact packaged modules and their own packaged dependencies. The
  // untrusted client never receives access to service internals.
  const appSrc=join(app,'Contents/Resources/apps/wallet-desktop/src');
  text=once(text,"const client=await import(pathToFileURL(join(src,'wallet-v4-current.mjs')));",
    "const client=await import("+JSON.stringify(pathToFileURL(join(appSrc,'wallet-v4-current.mjs')).href)+");");
  text=once(text,"new URL('../../../../src/'+file,import.meta.url)",
    "new URL(file,"+JSON.stringify(pathToFileURL(appSrc+'/').href)+")");
  text=once(text,"import('../../../../src/transaction-intent-store.mjs')",
    "import("+JSON.stringify(pathToFileURL(join(appSrc,'transaction-intent-store.mjs')).href)+")");
  write('joint.test.mjs',text);
  run(join(dir,'joint.test.mjs'),[],{YNX_WALLET_V4_STAGE:base});
  const cold=join(dir,'cold');
  cpSync(join(out,'release'),cold,{recursive:true,errorOnExist:true,force:false});
  write('cold/UNADMITTED.json',file(join(out,'UNADMITTED.json')));
  // All persisted bytes are sealed. The test wrapping key dies with the parent.
  run(fileURLToPath(new URL('./test.mjs',import.meta.url)),[cold],{HOME:dir,TMPDIR:dir});
  check(JSON.stringify(observation)===JSON.stringify(selectedInputs(app)),'JOINT_CLIENT_CHANGED');
  await verify(base,gateway,sealed,app,out);
  console.log(JSON.stringify({stamp:report.stamp,observedInputs:observation,issuerActivated:false,transactionAuthorized:false}));
}
if(import.meta.main){
  check(process.argv.length===8,'JOINT_TEST_USAGE');
  await checkService(...process.argv.slice(2));
}
