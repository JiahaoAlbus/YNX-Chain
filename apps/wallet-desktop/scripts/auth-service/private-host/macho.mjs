// Offline only. Never dlopen or require the identity plugin for qualification.
import {execFileSync} from 'node:child_process';
import {dirname,join,relative,resolve} from 'node:path';
import {realpathSync} from 'node:fs';
import {check,file,sha} from '../commissioning/stage.mjs';

const run=(tool,...args)=>execFileSync('/usr/bin/'+tool,args,{
  encoding:'utf8',maxBuffer:8*1024*1024,timeout:15000,
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},stdio:['ignore','pipe','pipe']
});
const lines=text=>text.trim().split('\n').map(x=>x.trim());
const libs=f=>lines(run('otool','-L',f)).slice(1).map(l=>l.split(' (compatibility version')[0]);
const serviceMethods=[
  'acquireOriginalNativePrivateServiceOwner','assertOriginalNativePrivateServiceOwnerReady',
  'readOriginalNativePrivateServiceRequest','writeOriginalNativePrivateServiceResponse',
  'retireOriginalNativePrivateServiceOwner','joinOriginalNativePrivateServiceOwner',
  'closeOriginalNativePrivateServiceOwner','captureOriginalNativePrivateServiceBorrow',
  'assertOriginalNativePrivateServiceCurrent','assertOriginalNativePrivateServiceAdmission',
  'assertOriginalNativePrivateServiceTerminal','retireOriginalNativePrivateService',
  'joinOriginalNativePrivateService','closeOriginalNativePrivateService','readOriginalNativePrivateServiceTerminalResult'
];
const symbole=x=>/^_(napi_|node_api_)/.test(x);
const exported=f=>lines(run('nm','-gjU',f)).filter(symbole);
function host(){
  const executable=realpathSync(process.execPath);
  const nodeLibrary=libs(executable).find(l=>/^@rpath\/libnode\.\d+\.dylib$/.test(l));
  check(nodeLibrary&&run('otool','-l',executable).includes('path @loader_path/../lib '),'NODE_LIBRARY_LAYOUT');
  const target=realpathSync(resolve(dirname(executable),'../lib',nodeLibrary.slice(7)));
  return {executable,library:target,symbols:new Set([...exported(executable),...exported(target)])};
}
export function inspectBinaries(root,inventory){
  const current=host();
  const native=join(root,'apps/wallet-desktop/native');
  const report={};
  for(const [rel,digest] of Object.entries(inventory)){
    if(!/\.(node|dylib)$/.test(rel))continue;
    const path=join(native,rel);
    const bytes=file(path);
    check(sha(bytes)===digest,'BINARY_MISMATCH');
    check(/MH_MAGIC_64\s+ARM64\s/.test(run('otool','-hv',path)),'ARCH_MISMATCH');
    run('codesign','--verify','--strict',path);
    const commands=run('otool','-l',path);
    const minimum=commands.match(/\bminos (\d+(?:\.\d+){1,2})/);
    check(minimum&&!commands.includes('cmd LC_RPATH'),'UNRECOGNIZED_LOAD_COMMANDS');
    const ids=lines(run('otool','-D',path)).slice(1);
    const linked=libs(path).filter(l=>!ids.includes(l));
    const privateLibraries=[];
    for(const lib of linked){
      if(lib.startsWith('/usr/lib/')||lib.startsWith('/System/Library/'))continue;
      check(lib.startsWith('@loader_path/'),'NON_PORTABLE_DEPENDENCY');
      const child=relative(native,resolve(dirname(path),lib.slice(13)));
      check(Object.hasOwn(inventory,child)&&child.endsWith('.dylib')&&sha(file(join(native,child)))===inventory[child],'UNPINNED_LIBRARY');
      privateLibraries.push(child);
    }
    const needs=lines(run('nm','-guj',path)).filter(symbole);
    if(rel.endsWith('.node')){
      const exports=exported(path);
      check(exports.includes('_napi_register_module_v1')&&exports.includes('_node_api_module_get_api_version_v1'),'NO_NODE_REGISTRATION');
      check(needs.length>0&&needs.every(s=>current.symbols.has(s)),'HOST_ABI');
    }
    report[rel]={sha256:digest,minimumMacOS:minimum[1],privateLibraries,
      systemLibraries:linked.length-privateLibraries.length,napiReferences:needs.length};
  }
  const image=join(native,'original-auth-identity.node');
  const names=new Set(lines(run('strings','-a',image)));
  for(const method of serviceMethods)check(names.has(method),'MISSING_SERVICE_NAME');
  const sdk=join(root,'packages/wallet-auth');
  for(const [rel,methods]of [
    ['scripts/original-wallet-private-service-launcher.mjs',serviceMethods.slice(0,7)],
    ['src/original-wallet-service-private-dispatch.js',serviceMethods.slice(7)]
  ]){
    const src=file(join(sdk,rel)).toString();
    const path='../../../apps/wallet-desktop/native/original-auth-identity.node';
    check(src.includes(path)&&resolve(dirname(join(sdk,rel)),path)===image&&
      methods.every(m=>src.includes(m)),'SERVICE_CONSUMER');
  }
  return {node:process.versions.node,napi:process.versions.napi,openssl:process.versions.openssl,
    libnode:current.library.split('/').at(-1),nodeDigest:sha(file(current.executable)),
    libnodeDigest:sha(file(current.library)),macOS:run('sw_vers','-productVersion').trim(),
    report,methodNameEvidence:serviceMethods,methodsCalled:false,addonLoaded:false};
}
