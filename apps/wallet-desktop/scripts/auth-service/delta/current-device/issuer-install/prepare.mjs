// Non-privileged assembly and offline verification. No source-approval,
// selector, credential, role secret or customer database enters this graph.
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {digest,requireOK as check,checkedFile,inventory,runtime,destination,noGrant,nodePin,roleInfo} from './reader.mjs';
const anchor='b16dbce9641d9108d08a52e30958c8328d51023e1c5b988aa1ecad69dfb434b0';
const source=resolve(import.meta.dirname,'../../..');
const reader=fileURLToPath(new URL('reader.mjs',import.meta.url));
const files={
  'commissioning/stage.mjs':'21ee275dbcc2a66d8514510476c732be54d50e4838899b6f95d07cd015f448c0',
  'commissioning/source.mjs':'b389608e1989d2361bf7217e08bada98aaa11921e91fb4aed0c71e6fd4158506',
  'retention/read.mjs':'064281c1e8a03d3cecef56b6942843c89f1ae3c4591a52fb583aa99f6650178b',
  'retention/stage.mjs':'e3fa01229ac1404d03469fc4746343994e33c2cdc0683b6841a0ac3fdf0538df',
  'native-registry/bootstrap/service-runtime/pins.mjs':'39d0ebded13d9699bd73d216e64659a83b770ac961503e560b78bcfa0cf71f2e',
  'delta/current-device/commission-service.mjs':'baa9238d572d88a9ddc5d23a32321241ad8c70e0d01b325cff50f0868e7f0d3a',
  'delta/current-device/issuer-input.mjs':'fe73e0d69bf50ae7773dd9defb808ebc057517f6765f4016dd099b78900b3b48',
  'delta/current-device/read-issuer.mjs':'4151c40f9a4cdd08a37ab0f58b8efb66a9501cc71da4be729ff1b25555bf89b4',
  'delta/current-device/scope.mjs':'47d5ec92861fc01f6ac0fb1a2343bf8dc9581fea9872138b2e7ca5f46262e944'
};
const originals={
  'apps/wallet-desktop/native/original-source-current-dirfd.node':'80c5c685ee33ded45d625bf84e38fa782c93adc51456e51fd3c82fd108c8ef5e',
  'apps/wallet-desktop/native/original-source-root-dirfd.node':'c83aac86e0f48e6694a1ab0cefa551a970173b1aa5f29195d7a8502a42d5867d',
  'apps/wallet-desktop/scripts/auth-service/client-scope/wallet-current.mjs':'bf0248d9bd2525f1de98c5ce8c6807829c711d1bd9832880186ecf9516958757'
};
const sdkDigest='9d50b939c79c448903c2389a700bf16b13020e9ca851d75a2944ca4297dc30a6';
const verified=(p,pin)=>{
  const b=checkedFile(p);
  check(digest(b)===pin,'READER_SOURCE_CHANGED');
  return b;
};
const write=(path,b)=>{
  fs.mkdirSync(dirname(path),{recursive:true,mode:0o700});
  fs.writeFileSync(path,b,{flag:'wx',mode:0o400});
};
const load=p=>import(pathToFileURL(p));
async function audit(output,expected){
  const observed=inventory(output);
  check(observed.files===10440&&observed.sha256===expected,'READER_GRAPH');
  verified(join(output,'reader.mjs'),anchor);
  const base=join(output,'auth-service'),stage=join(output,'stage');
  for(const [rel,pin] of Object.entries(files))verified(join(base,rel),pin);
  for(const [rel,pin] of Object.entries(originals))verified(join(stage,rel),pin);
  const {inventory:count}=await load(join(source,'commissioning/stage.mjs'));
  const graph=count(join(stage,'packages/wallet-auth'));
  check(graph.count===10427&&graph.digest===sdkDigest,'READER_SDK');
  // Deliberately never import a reviewer-supplied path on audit. Reader
  // linkage is tested separately from a fresh prepared graph only.
  return {version:1,mode:'offline',graph:observed,sdk:graph,destination:destination(expected),
    roles:[roleInfo(481),roleInfo(484)],nodeSHA256:nodePin,readerSHA256:anchor,
    installedByTool:false,loggedIn:false,launched:false,...noGrant};
}
async function stage(input,out){
  check(resolve(input)===input&&resolve(out)===out&&fs.realpathSync.native(input)===input&&
    !out.startsWith(input+'/')&&fs.realpathSync.native(dirname(out))===dirname(out),'READER_PATH');
  const parent=fs.lstatSync(dirname(out));
  check(parent.isDirectory()&&parent.uid===process.getuid()&&(parent.mode&0o7777)===0o700,'READER_PRIVATE_OUTPUT');
  const ctx=await load(join(source,'commissioning/stage.mjs'));
  const sdk=join(input,'packages/wallet-auth');
  const dir=fs.lstatSync(sdk);
  check(dir.isDirectory()&&fs.realpathSync.native(sdk)===sdk,'READER_SDK_PATH');
  const before=ctx.inventory(sdk);
  check(before.count===10427&&before.digest===sdkDigest,'READER_SDK');
  fs.mkdirSync(out,{mode:0o700});
  write(join(out,'reader.mjs'),verified(reader,anchor));
  for(const [rel,pin] of Object.entries(files))write(join(out,'auth-service',rel),verified(join(source,rel),pin));
  for(const [rel,pin] of Object.entries(originals))write(join(out,'stage',rel),verified(join(input,rel),pin));
  const rows=[];
  function copy(rel){
    const p=join(sdk,rel);
    if(fs.lstatSync(p).isDirectory()){
      check(fs.realpathSync.native(p)===p,'READER_SDK_PATH');
      for(const leaf of fs.readdirSync(p).sort())copy(join(rel,leaf));
    }else{
      const b=checkedFile(p);
      rows.push([rel,b.length,digest(b)]);
      write(join(out,'stage/packages/wallet-auth',rel),b);
    }
  }
  copy('');
  check(rows.length===10427&&digest(JSON.stringify(rows))===sdkDigest,'READER_SDK_CHANGED');
  const image=inventory(out),report=await audit(out,image.sha256);
  // Exercise JS resolution from only the selected output, with addons
  // disabled. Loading the reader MUST NOT open Native or a retained journal.
  const base=join(out,'auth-service');
  const {verifiedWalletReview}=await load(join(base,'commissioning/stage.mjs'));
  const c=await verifiedWalletReview(join(out,'stage'));
  const api=await load(join(base,'delta/current-device/read-issuer.mjs'));
  const result=await api.verifyRetainedDATA(c,null,null,{state:'UNKNOWN'},0);
  check(result.state==='UNKNOWN'&&Object.keys(noGrant).every(k=>result[k]===false)&&
    inventory(out).sha256===image.sha256,'READER_NOT_ISOLATED');
  return {...report,checkedColdUnknown:true};
}
if(import.meta.main)try{
  runtime(false);
  const [mode,first,last]=process.argv.slice(2);
  check(process.argv.length===5&&['stage','audit'].includes(mode),'READER_COMMAND');
  verified(reader,anchor);
  verified(join(source,'commissioning/stage.mjs'),files['commissioning/stage.mjs']);
  const result=mode==='stage'?await stage(first,last):await audit(first,last);
  console.log(JSON.stringify(result));
}catch(e){
  console.error(JSON.stringify({state:'UNKNOWN',...noGrant,code:/^[A-Z_0-9]+$/.test(e?.code)?e.code:'READER_FAILED'}));
  process.exitCode=2;
}
