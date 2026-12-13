// New independent QA runtime. Explicitly different from the Homebrew graph.
// No command in this file selects a runtime, owner or service.
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join,resolve,dirname} from 'node:path';
import {check,file,sha,inventory} from '../../../commissioning/stage.mjs';
const archives={
  'node-v26.7.0.tar.xz':'e6b182cbeeab032d1082ca4ac4fe15e3a57de691d3bde78ecf8a761fd56ee356',
  'openssl-3.6.4.tar.gz':'9bffaa1ad1e07b354c21bd3324ec02fa15579f45a7d0494b3e74bc449b7333ef'
};
export function verifyTarget(config,ssl) {
  const {variables:v,target_defaults:t}=config;
  check(v.node_module_version===147&&v.node_prefix==='/Library/YNXWalletRoleRuntime/node-26.7.0'&&
    v.node_shared_openssl==='true'&&v.node_use_openssl==='true'&&v.openssl_version===0x3060004f&&
    v.v8_enable_temporal_support===0&&v.node_install_npm==='false'&&
    Object.entries(v).every(([k,value])=>!k.startsWith('node_shared_')||k==='node_shared_openssl'||value==='false'),
    'QA_RUNTIME_HEADER_GRAPH');
  check(t.include_dirs.length===1&&t.include_dirs[0]===ssl+'/include'&&
    JSON.stringify(t.libraries)===JSON.stringify(['-L'+ssl,'-lssl','-lcrypto'])&&
    t.defines.includes('NODE_OPENSSL_CERT_STORE')&&!/\/opt\/homebrew|\/usr\/local\//.test(JSON.stringify(config)),
    'QA_RUNTIME_INTENDED_INPUT');
}
export function placementEdges(text){
  const lines=text.split(/^Load command [0-9]+$/m).slice(1);
  const deps=[];
  for(const part of lines){
    const cmd=part.match(/^\s*cmd (LC_[A-Z0-9_]+)$/m)?.[1];
    check(cmd,'QA_RUNTIME_BAD_LINK_COMMAND');
    if(cmd==='LC_LOAD_DYLIB'){
      const path=part.match(/^\s*name (.+) \(offset [0-9]+\)$/m)?.[1];
      check(path&&/^\/(usr\/lib|System\/Library)\//.test(path)&&path===resolve(path),'QA_RUNTIME_NOT_STANDALONE');
      deps.push(path);
    }else if(cmd==='LC_LOAD_DYLINKER'){
      check(part.includes('name /usr/lib/dyld (offset '),'QA_RUNTIME_DYLD');
    }else check(!/DYLIB|DYLINKER|DYLD_ENVIRONMENT|RPATH|SUB_FRAMEWORK|SUB_LIBRARY/.test(cmd),'QA_RUNTIME_SEARCH');
  }
  check(deps.includes('/usr/lib/libSystem.B.dylib'),'QA_RUNTIME_INVALID');
  return deps;
}
export function inspectSource(source,out,joint){
  check(process.getuid()>0&&process.platform==='darwin'&&process.arch==='arm64'&&process.execArgv.includes('--no-addons')&&
    [source,out,joint].every(p=>resolve(p)===p&&fs.realpathSync(p)===p),'QA_RUNTIME_USAGE');
  check(sha(file(join(joint,'UNADMITTED.json')))==='160fccf5eb14cd1a16060375c620ceda0371ec9e8e9f4128ee81013df7fb674b'&&
    inventory(join(joint,'release')).digest==='4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892','QA_RUNTIME_REFERENCE');
  for(const [name,expected] of Object.entries(archives))check(sha(file(join(source,name)))===expected,'QA_RUNTIME_ARCHIVE');
  const ssl=join(out,'openssl-3.6.4'),node=join(out,'node-v26.7.0');
  const staticHashes={};
  for(const name of ['libssl.a','libcrypto.a']){
    staticHashes[name]=sha(file(join(ssl,name)));
    check(!fs.existsSync(join(ssl,name.replace('.a','.dylib'))),'QA_RUNTIME_DYNAMIC_INPUT');
  }
  const expected=Object.entries(staticHashes).map(([n,h])=>h+'  '+n+'\n').join('');
  check(file(join(out,'ssl-archive.sha256')).toString()===expected,'QA_RUNTIME_SSL_CHANGED');
  const config=file(join(node,'config.gypi')).toString();
  verifyTarget(JSON.parse(config.slice(config.indexOf('\n')+1)),ssl);
  const mk=file(join(node,'out/node.target.mk'));
  check(mk.includes('-I'+ssl+'/include')&&mk.includes('-L'+ssl)&&!mk.includes('/opt/homebrew'),'QA_RUNTIME_LINK_PATH');
  const closure={};
  for(const name of ['build-source.sh','build-node.sh','check-openssl.c','inspect-build.mjs'])
    closure[name]=sha(file(join(import.meta.dirname,name)));
  return {archives,staticHashes,headers:'3.6.4',node:'26.7.0',abi:147,configSHA256:sha(config),
    targetMakefileSHA256:sha(mk),compilerSHA256:sha(file(join(out,'compiler.log'))),reviewTools:closure,
    issuerApproved:false,runtimeSelected:false,administratorInstalled:false};
}
export function finished(inputs,out,destination){
  const built=join(out,'node-v26.7.0/out/Release/node');
  const bytes=file(built),hashsum=sha(bytes);
  check(file(join(out,'node-archive.sha256')).toString()===hashsum+'  out/Release/node\n','QA_RUNTIME_BINARY_PIN');
  // The public build volume may not enforce file owners. Copy the exact
  // linked image to a new private folder for inspection and execution.
  const test=fs.mkdtempSync(join(destination,'probe-'));
  const bin=join(test,'node');
  fs.writeFileSync(bin,bytes,{mode:0o500,flag:'wx'});
  check(sha(file(bin))===hashsum&&fs.lstatSync(test).uid===process.getuid()&&
    (fs.lstatSync(test).mode&0o7777)===0o700,'QA_RUNTIME_PRIVATE_PROBE');
  const run=(cmd,args)=>{
    const p=spawnSync(cmd,args,{timeout:120000,encoding:'utf8',maxBuffer:8*1024*1024,
      cwd:test,env:{HOME:test,TMPDIR:test,PATH:'/usr/bin:/bin',LC_ALL:'C'}});
    check(p.status===0&&!p.error,'QA_RUNTIME_PROBE');
    return p.stdout;
  };
  check(run('/usr/bin/lipo',['-archs',bin]).trim()==='arm64','QA_RUNTIME_ARCH');
  const dependencies=placementEdges(run('/usr/bin/otool',['-arch','arm64','-l',bin]));
  run('/usr/bin/codesign',['--verify','--strict',bin]);
  // Probe the generated candidate as a plain unprivileged process. Read no
  // account, approval, user trust store or external URL. Use no native addon.
  const body=`
    import {DatabaseSync} from 'node:sqlite';
    const db=new DatabaseSync(':memory:');
    const sql=db.prepare('SELECT 1 AS n').get().n;db.close();
    const external=process.report.getReport().sharedObjects.filter(p=>p!==process.execPath&&!p.startsWith('/usr/lib/')&&!p.startsWith('/System/Library/'));
    console.log(JSON.stringify({version:process.versions.node,openssl:process.versions.openssl,
      abi:process.versions.modules,arch:process.arch,platform:process.platform,
      headers:process.config.variables.openssl_version,external:external.length,sql}));`;
  const observation=JSON.parse(run(bin,['--no-addons','--no-global-search-paths','--disable-sigusr1','--input-type=module','-e',body]));
  check(observation.version===inputs.node&&observation.openssl===inputs.headers&&observation.abi===String(inputs.abi)&&
    observation.arch==='arm64'&&observation.platform==='darwin'&&observation.headers===0x3060004f&&observation.external===0&&
    observation.sql===1,'QA_RUNTIME_MISMATCH');
  check(sha(file(bin))===hashsum&&sha(file(built))===hashsum,'QA_RUNTIME_CHANGED');
  return {...inputs,executableSHA256:hashsum,observation,dependencies,signerIdentityVerified:false,readyForService:false};
}
if(import.meta.main)try{
  const [mode,source,out,joint,result]=process.argv.slice(2);
  check(['sources','probe'].includes(mode)&&process.argv.length===7,'QA_RUNTIME_ARGS');
  const inputs=inspectSource(source,out,joint);
  const dir=dirname(result),s=fs.lstatSync(dir);
  check(result===resolve(result)&&dir===fs.realpathSync(dir)&&s.uid===process.getuid()&&(s.mode&0o7777)===0o700,'QA_RUNTIME_OUTPUT');
  const report=mode==='sources'?inputs:finished(inputs,out,dir);
  const encoded=JSON.stringify(report);
  fs.writeFileSync(result,encoded,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({mode,receiptSHA256:sha(encoded),activated:false}));
}catch(e){console.error(JSON.stringify({code:e.code||'QA_RUNTIME_UNKNOWN',activated:false}));process.exitCode=1;}
