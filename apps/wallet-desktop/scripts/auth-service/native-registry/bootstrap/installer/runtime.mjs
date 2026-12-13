// Offline deployment input review. No installation, mutation or dependency
// loading. Observe the original machine-specific bytes and absolute paths.
// The resulting plan can be compared on an independent build host. It is not
// a code-signing decision and cannot authorize a service.
import {spawnSync} from 'node:child_process';
import {dirname,resolve,join} from 'node:path';
import fs from 'node:fs';
import {check,sha,file} from '../../../commissioning/stage.mjs';
import {root,roles} from './preflight.mjs';
const executable='/opt/homebrew/Cellar/node/26.7.0/bin/node';
const original='1ef99ea25fe70c9b67e7efe768ef8ee22148d3cabc703db6131b57aeb617d040';
const libnode='libnode.147.dylib';
const runtimeDigest='1e6ca1f35bc710fb182be84536624838701d16fa2369f8157cd15ae9a90f7f97';
const system=p=>/^\/(usr\/lib|System\/Library)\//.test(p)&&resolve(p)===p;
function run(cmd,args) {
  const p=spawnSync('/usr/bin/'+cmd,args,{maxBuffer:8*1024*1024,encoding:'utf8',timeout:15000,
    env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',LC_ALL:'C'}});
  check(!p.error&&p.status===0,'ROLE_RUNTIME_LINK_AUDIT');
  return p.stdout+'\n'+p.stderr;
}
function paths(path){
  const chain=[];
  for(let p=path;;p=dirname(p)){
    const s=fs.lstatSync(p);
    chain.push({path:p,rootOwned:s.uid===0,protectedMode:s.isSymbolicLink()||!(s.mode&0o022),
      ...(s.isSymbolicLink()?{link:fs.readlinkSync(p)}:{})});
    if(p==='/')return chain;
  }
}
export function dependencies(text,isNode){
  const dependencies=[],rpaths=[];
  for(const part of text.split(/^Load command [0-9]+$/m).slice(1)){
    const command=part.match(/^\s*cmd (LC_[A-Z0-9_]+)$/m)?.[1];
    check(command,'ROLE_RUNTIME_COMMAND');
    if(command==='LC_LOAD_DYLIB'||command==='LC_RPATH'){
      const location=part.match(/^\s*(name|path) (.+) \(offset [0-9]+\)$/m)?.[2];
      check(location,'ROLE_RUNTIME_PATH');
      if(command==='LC_RPATH')rpaths.push(location);
      else {
        check(system(location)||location.startsWith('/opt/homebrew/')&&resolve(location)===location||
          isNode&&location==='@rpath/'+libnode||!isNode&&[
            '@rpath/libbrotlicommon.1.dylib','@loader_path/libicuuc.78.dylib','@loader_path/libicudata.78.dylib'
          ].includes(location),'ROLE_RUNTIME_DEPENDENCY');
        dependencies.push(location);
      }
    }else if(command==='LC_LOAD_DYLINKER'){
      check(isNode&&part.includes('name /usr/lib/dyld (offset '),'ROLE_RUNTIME_DYLD');
    }else check(!/DYLIB|DYLINKER|DYLD_ENVIRONMENT|RPATH|SUB_FRAMEWORK|SUB_LIBRARY/.test(command)||
      !isNode&&command==='LC_ID_DYLIB','ROLE_RUNTIME_LOAD_KIND');
  }
  check(dependencies.length>0,'ROLE_RUNTIME_EMPTY');
  if(isNode){
    check(JSON.stringify(rpaths)==='["@loader_path","@loader_path/../lib"]'&&
      dependencies.filter(d=>d==='@rpath/'+libnode).length===1,'ROLE_RUNTIME_SEARCH_ORDER');
  }else{
    check(rpaths.length===0||rpaths.length===1&&['@loader_path/../lib','/opt/homebrew/Cellar/sqlite/3.53.4/lib'].includes(rpaths[0]),'ROLE_RUNTIME_ALTERNATE_SEARCH');
    if(dependencies.some(d=>d.startsWith('@rpath/')))check(rpaths[0]==='@loader_path/../lib','ROLE_RUNTIME_LIB_RPATH');
  }
  return {dependencies,rpaths};
}
function inspect(){
  check(process.getuid()>0&&process.platform==='darwin'&&process.arch==='arm64'&&process.execArgv.includes('--no-addons')&&
    process.execPath===executable&&process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&
    sha(file(executable))===original,'ROLE_RUNTIME_HOST');
  const entries=new Map(),mappings=new Map(),unprotected=new Set();
  const pending=[executable];
  check(!fs.existsSync(join(dirname(executable),libnode)),'ROLE_RUNTIME_SHADOW');
  while(pending.length){
    const requested=pending.shift();
    if(mappings.has(requested))continue;
    const path=fs.realpathSync(requested);
    check(path.startsWith('/opt/homebrew/Cellar/'),'ROLE_RUNTIME_RESOLUTION');
    const ancestry=[...paths(requested),...paths(path)];
    for(const step of ancestry)if(!step.rootOwned||!step.protectedMode)unprotected.add(step.path);
    mappings.set(requested,{path,links:ancestry.filter(e=>e.link).map(e=>[e.path,e.link])});
    if(entries.has(path))continue;
    const before=sha(file(path));
    const {dependencies:edges,rpaths}=dependencies(run('otool',['-arch','arm64','-l',path]),path===executable);
    const sign=run('codesign',['-dv',path]);
    run('codesign',['--verify','--strict',path]);
    const adhoc=sign.includes('Signature=adhoc');
    entries.set(path,{path,sha256:before,bytes:fs.lstatSync(path).size,adhoc,edges,rpaths});
    for(const edge of edges)if(!system(edge)){
      if(edge.startsWith('@rpath/')){
        const dylib=edge.slice(7);
        if(dylib!==libnode)for(const other of ['.','../lib'])
          check(!fs.existsSync(resolve(dirname(executable),other,dylib)),'ROLE_RUNTIME_SHADOW');
        pending.push(resolve(dirname(path),'../lib',dylib));
      }else pending.push(edge.startsWith('@loader_path/')?join(dirname(path),edge.slice(13)):edge);
    }
  }
  for(const [name,ref] of mappings){
    check(fs.realpathSync(name)===ref.path&&ref.links.every(([p,l])=>fs.readlinkSync(p)===l),'ROLE_RUNTIME_REALPATH_CHANGED');
  }
  for(const [path,ref] of entries)check(sha(file(path))===ref.sha256,'ROLE_RUNTIME_BYTES_CHANGED');
  const list=[...entries.values()];
  const observed=new Set(process.report.getReport().sharedObjects.filter(p=>!system(p)).map(p=>fs.realpathSync(p)));
  check(observed.size===entries.size&&list.every(row=>observed.has(row.path)),'ROLE_RUNTIME_LIVE_DIVERGENCE');
  const shared='/opt/homebrew/Cellar/openssl@3/3.6.4/lib/';
  check(entries.has(shared+'libcrypto.3.dylib')&&entries.has(shared+'libssl.3.dylib'),'ROLE_OPENSSL_CHANGED');
  const required=list.filter(r=>r.path!==executable&&!r.path.endsWith('/'+libnode)).map(r=>r.path);
  const plan={version:1,node:process.versions.node,openssl:process.versions.openssl,
    originalExecutable:executable,entries:list,absoluteBindings:Object.fromEntries(mappings),
    serviceTargets:roles.map(role=>({role,path:join(root,'ServiceCustody',role),files:['node',libnode]})),
    retainAbsolutePaths:required,opensslConfiguration:'/opt/homebrew/etc/openssl@3',
    staticLinkReviewOnly:true,admissionGranted:false};
  return {plan,unprotected:[...unprotected].sort()};
}
// Inspect provisioned originals only. The operator must determine actual
// binary origin independently and approve it before any protected use.
// This verifier cannot grant admission or provision missing files.
export function inspectPlacement(role){
  const planBytes=file(join(import.meta.dirname,'runtime-review.json'));
  check(sha(planBytes)===runtimeDigest&&roles.includes(role),'ROLE_RUNTIME_REVIEW');
  const plan=JSON.parse(planBytes);
  const target=plan.serviceTargets.find(t=>t.role===role).path;
  const placed=new Map([[plan.originalExecutable,join(target,'node')],
    [resolve(dirname(plan.originalExecutable),'../lib',libnode),join(target,libnode)]]);
  for(const path of [join(target,'libbrotlicommon.1.dylib'),join(target,'../lib/libbrotlicommon.1.dylib')]){
    try{fs.lstatSync(path);check(false,'ROLE_RUNTIME_SHADOW');}catch(e){if(e.code!=='ENOENT')throw e;}
  }
  const protectedChain=p=>check(paths(p).every(s=>s.rootOwned&&s.protectedMode),'ROLE_RUNTIME_UNPROTECTED');
  for(const row of plan.entries){
    const p=placed.get(row.path)??row.path;
    protectedChain(p);
    check(sha(file(p))===row.sha256,'ROLE_RUNTIME_FILE');
    if(placed.has(row.path))check((fs.lstatSync(p).mode&0o7777)===0o555,'ROLE_RUNTIME_MODE');
    run('codesign',['--verify','--strict',p]);
  }
  for(const [path,binding] of Object.entries(plan.absoluteBindings)){
    if(placed.has(path))continue;
    protectedChain(path);
    check(fs.realpathSync(path)===binding.path&&binding.links.every(([p,l])=>fs.readlinkSync(p)===l),'ROLE_RUNTIME_MAPPING');
  }
  protectedChain(plan.opensslConfiguration);
  check(fs.realpathSync(plan.opensslConfiguration)===plan.opensslConfiguration,'ROLE_RUNTIME_OPENSSL_PARENT');
  return {role,filesChecked:plan.entries.length,approvalGranted:false,runtimeStarted:false};
}
if(import.meta.main)try{
  if(process.argv.length===4&&process.argv[2]==='placement'){
    check(process.getuid()>0&&process.execArgv.includes('--no-addons'),'ROLE_UNPRIVILEGED_CHECK');
    console.log(JSON.stringify(inspectPlacement(process.argv[3])));
  }else{
  const [mode,path]=process.argv.slice(2);
  check(process.argv.length===4&&['capture','compare'].includes(mode)&&resolve(path)===path,'ROLE_RUNTIME_USAGE');
  const {plan,unprotected}=inspect(),body=Buffer.from(JSON.stringify(plan));
  check(sha(body)===runtimeDigest,'ROLE_RUNTIME_VERSION');
  const s=fs.lstatSync(dirname(path));
  check(fs.realpathSync(dirname(path))===dirname(path)&&s.uid===process.getuid()&&(s.mode&0o7777)===0o700,'ROLE_RUNTIME_OUTPUT');
  if(mode==='capture')fs.writeFileSync(path,body,{flag:'wx',mode:0o600});
  else check(file(path).equals(body),'ROLE_RUNTIME_DIFFERENCE');
  console.log(JSON.stringify({planSHA256:sha(body),files:plan.entries.length,adhoc:plan.entries.filter(v=>v.adhoc).length,
    mappings:Object.keys(plan.absoluteBindings).length,unprotectedPaths:unprotected.length,
    codeSignatureVerifiedForIntegrityOnly:true,liveProcessFilesMatched:true,systemReady:false,installed:false}));
  }
}catch(e){console.error(JSON.stringify({code:e.code||'ROLE_RUNTIME_FAILURE',installed:false}));process.exitCode=1;}
