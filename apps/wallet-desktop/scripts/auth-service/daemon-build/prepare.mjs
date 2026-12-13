// Offline build preparation only. Never import selected modules, launch
// gatewayd, assemble the issuer, open key files, or run Native components.
import {dirname,join,resolve} from 'node:path';
import {mkdirSync,copyFileSync,constants,realpathSync,lstatSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {verifiedStage,check,file,sha,inventory} from '../commissioning/stage.mjs';
import {withSelection} from './reviewed-mode.mjs';
import {graph,files} from './graph.mjs';

const sdkStamp='a0d01ce93d3436210eb0152cb6ffc8709aa104985c35eafbe9ef9477f32c3943';
const nativeStamp='c823251f892b8fc93ff9be835b0fb1a352ec0a81a82008a8cceda3944230c24b';
const nativePath='apps/wallet-desktop/native',sdkPath='packages/wallet-auth';
const empty=()=>{};
async function run(){
  const [stage,host,out,original,expected,nativeReview,reviewDigest]=process.argv.slice(2);
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.execArgv.includes('--no-addons')&&
    [5,7,9].includes(process.argv.length),'OFFLINE_EXPECT_STAGE_HOST_DEST_ORIGINAL_DIGEST');
  const parent=dirname(out),stat=lstatSync(parent);
  check(resolve(out)===out&&parent===realpathSync(parent)&&stat.isDirectory()&&stat.uid===process.getuid()&&
    !(stat.mode&0o077)&&[stage,host].every(p=>realpathSync(p)===p&&!out.startsWith(p+'/')),'PRIVATE_OUTPUT');
  check(process.argv.length===5||(original&&/^[0-9a-f]{64}$/.test(expected)),'REVIEW_INPUTS');
  check(process.argv.length!==9||(nativeReview&&/^[0-9a-f]{64}$/.test(reviewDigest)),'DAEMON_REVIEW_INPUTS');
  const ctx=await verifiedStage(stage);
  const sdk=join(host,sdkPath),native=join(host,nativePath);
  const sdkRows=files(sdk),nativeRows=files(native);
  check(sha(JSON.stringify(sdkRows))===sdkStamp&&sha(JSON.stringify(nativeRows))===nativeStamp,'HOST_VERSION');
  const receipt=file(join(host,'HOST-PREPARATION.json'));
  check(sha(receipt)==='91a4cb284958bb3b29d1439af997c4c52e34e4310cac873461f28e4a590102d9','HOST_PREPARATION');
  const recheck=()=>check(inventory(ctx.sdk).digest===ctx.inputs.stamp.digest&&
    inventory(sdk).digest===sdkStamp&&inventory(native).digest===nativeStamp&&
    file(join(host,'HOST-PREPARATION.json')).equals(receipt),'ORIGINAL_CHANGED');
  const copy=(root,entries,edits)=>{
    const rows=[];
    for(const [path,len,digest] of entries){
      const from=join(host,root,path),to=join(out,root,path);
      mkdirSync(dirname(to),{recursive:true,mode:0o700});
      if(edits.has(path)){
        const raw=edits.get(path);
        writeFileSync(to,raw,{mode:0o600,flag:'wx'});
        rows.push([path,raw.length,sha(raw)]);
      }else{
        copyFileSync(from,to,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);
        rows.push([path,len,digest]);
      }
    }
    return sha(JSON.stringify(rows));
  };
  const build=async(changes,selection,stillCurrent)=>{
    stillCurrent();
    mkdirSync(out,{mode:0o700});
    const candidate=join(out,sdkPath);
    const stamp=copy(sdkPath,sdkRows,changes);
    copy(nativePath,nativeRows,new Map());
    check(inventory(candidate).digest===stamp&&inventory(join(out,nativePath)).digest===nativeStamp,'MATERIALIZATION');
    for(const path of changes.keys())execFileSync(process.execPath,['--no-addons','--check',join(candidate,path)],
      {timeout:5000,env:{PATH:'/usr/bin:/bin'},stdio:'ignore'});
    const manifests=await graph(ctx,candidate,out,changes,stamp);
    recheck();stillCurrent();
    check(inventory(join(out,nativePath)).digest===nativeStamp,'NATIVE_CHANGED');
    const result={version:1,mode:selection?.mode??'unselected',source:ctx.inputs,preparedHost:sha(receipt),
      sdkInventory:stamp,nativeInventory:nativeStamp,selection,manifests,
      candidates:[...changes].map(([path,raw])=>({path,before:sha(file(join(sdk,path))),after:sha(raw)})),
      nativeServiceSelectionVerified:false,admitted:false,deployed:false,serviceStarted:false};
    return ctx.canonical(result);
  };
  // Publish the review index only after all held files close successfully.
  const raw=original?await withSelection(ctx,sdk,original,expected,build,nativeReview,reviewDigest):await build(new Map(),null,empty);
  writeFileSync(join(out,'BUILD-REVIEW.json'),raw,{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({mode:JSON.parse(raw).mode,reviewDigest:sha(raw),admitted:false,deployed:false}));
}
try{await run();}catch(e){
  console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'DAEMON_BUILD_FAILED',admitted:false}));
  process.exitCode=1;
}
