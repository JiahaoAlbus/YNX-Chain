// Materialize the exact reviewed P04 integration input. This does not issue
// Source authority, install credentials, run a migration or start a service.
import {readFile,writeFile,mkdir,realpath,lstat,symlink} from 'node:fs/promises';
import {resolve,join,relative,dirname,basename,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const HANDOFF={bytes:5777,sha256:'919994a97bd81c3498514d969785b623ba12b614fa2bf851fe2352d079263b62'};
const LINK_HANDOFF={bytes:3008,sha256:'174978f15dcd8f31057a83e9856d3021ce7982f237577925f0fa9d1688cb424e'};
const AUTH_TLS_HANDOFF={bytes:5023,sha256:'f1d8fbd0059a61f75dca9137a83e98f383c4d3dbd83a23bc0bf4e7b03116100f'};
const QUALIFIED_R11={bytes:6507,sha256:'5fd83583e221c1bb932343187e0aba66ebb8af6ae2762fd7e145384db8aca091'};
const AUTH_GET_TRAILER={bytes:5560,sha256:'5be80874fc28175a67312bb7c75ff537a4bf49d44775069f8a3c00529ed0e634'};
const AUTH_GET_CHILD={bytes:3707,sha256:'5f10c72096c66cda6d1364d037fb8e3ff07508c4bca33836f5026148c2bf8c4e'};
const CLOUD_CHILD_DELIVERY={bytes:6491,sha256:'10168a86fb04225e8e7d90d3d892088000c67e3f55cb0c263a0ea2b075648b81'};
const LINK_CONSUMER_TEST={bytes:4527,sha256:'a6acc8d9a057ab6f9963cc4ed4f0cceedf44d979011027780506745f738d588d'};
const LINK_CONSUMER_TEST_R2={bytes:3803,sha256:'9d5eb05b747f06ed7d4aaf910c0c96d803aa3ef4ece8b6b32f24147e78de513d'};
const CLOUD_CHILD_TEST_MATCH={bytes:1697,sha256:'12e3a46c6786a49a99ed0ea1315c2c25dd1967b2a5856504aa2a63ee261f3eee'};
const CLOUD_SINGLE_CONSUME_TEST={bytes:2906,sha256:'5719403c3613d5893d9bfa3a2226c97616dc73ef79051f1bd1ac5bec9b784610'};
const run=promisify(execFile);
const hash=b=>createHash('sha256').update(b).digest('hex');
const contains=(a,b)=>{const r=relative(a,b);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('../'));};
async function checked(path,pin){
  if(!(await lstat(path)).isFile())throw Error('Pinned input is not a regular file: '+path);
  const b=await readFile(path);
  if(b.length!==pin.bytes||hash(b)!==pin.sha256)throw Error('Pinned runtime input differs: '+path);
  return b;
}

async function qualifiedLINK(directory,supplier,out){
  const root=await realpath(directory);
  if(contains(root,out)||contains(out,root))throw Error('Output overlaps frozen LINK supplier');
  const raw=await checked(join(root,'CI-QUALIFIED-HANDOFF.json'),LINK_HANDOFF),h=JSON.parse(raw);
  await checked(h.sourceH.path,h.sourceH);
  const readback=await checked(h.independentReadback.path,h.independentReadback);
  await checked(h.artifact.path,h.artifact);
  const r=JSON.parse(readback);
  if(h.conclusion!=='success'||r.commit!==h.commit||r.compositeFixedGitChecks.length!==91)throw Error('Qualified LINK closure differs');
  const files=[],names=new Set();
  for(const row of r.compositeFixedGitChecks){
    const name=row.name;
    if(typeof name!=='string'||isAbsolute(name)||name.split('/').some(x=>x===''||x==='.'||x==='..')||names.has(name))throw Error('Invalid LINK source name');
    names.add(name);
    const {stdout}=await run('/usr/bin/unzip',['-p',h.artifact.path,'server-tls/sources/'+name],{encoding:'buffer',maxBuffer:4*1024*1024});
    if(stdout.length!==row.bytes||hash(stdout)!==row.sha256)throw Error('Qualified LINK archive source differs: '+name);
    if(name.startsWith('internal/authservertls/'))await checked(join(supplier,name),row);
    if(name.startsWith('internal/securelink/')||name==='cmd/ynx-secure-link-caller/private_client_v1.h')files.push({relative:name,bytes:stdout});
  }
  if(files.filter(f=>f.relative.startsWith('internal/securelink/')).length!==83)throw Error('Qualified LINK source count differs');
  return {root,h,raw,readback,files};
}

async function qualifiedAuthTLS(directory,supplier,out){
  const root=await realpath(directory);
  if(contains(root,out)||contains(out,root))throw Error('Output overlaps frozen Auth TLS supplier');
  const raw=await checked(join(root,'HANDOFF.json'),AUTH_TLS_HANDOFF),h=JSON.parse(raw);
  const inventoryRaw=await checked(h.SOURCEFILES.path,h.SOURCEFILES);
  const inventory=JSON.parse(inventoryRaw);
  for(const row of inventory){
    if(!contains(root,row.path)||row.path===root)throw Error('Auth TLS source escapes frozen supplier');
    await checked(row.path,row);
  }
  const casRaw=await checked(h.GoCAS.path,h.GoCAS),cas=JSON.parse(casRaw);
  if(cas.length!==5)throw Error('Auth TLS Go closure differs');
  const names=new Set(),files=[];
  for(const row of cas){
    if(!/^internal\/authservertls\/[a-z_]+\.go$/.test(row.target)||names.has(row.target))throw Error('Auth TLS target differs');
    names.add(row.target);
    if(row.kind==='ADD'){
      try{await lstat(join(supplier,row.target));throw Error('Auth TLS ADD target already exists');}catch(e){if(e.code!=='ENOENT')throw e;}
    }else{
      await checked(row.before.path,row.before);await checked(join(supplier,row.target),row.before);
    }
    if(!contains(root,row.after.path))throw Error('Auth TLS CAS escapes frozen supplier');
    files.push({relative:row.target,bytes:await checked(row.after.path,row.after)});
  }
  return {root,raw,inventoryRaw,casRaw,files,sourcePins:inventory.length};
}

export async function composePinnedCloudRuntime(supplierPath,outputPath,qualifiedLINKDirectory,authTLSDirectory){
  const supplier=await realpath(supplierPath);
  const requested=resolve(outputPath);
  // Resolve the existing parent before checking overlap; a parent symlink
  // must not allow a write back into the frozen supplier.
  const out=join(await realpath(dirname(requested)),basename(requested));
  if(contains(supplier,out)||contains(out,supplier))throw Error('Output overlaps frozen runtime');
  const raw=await checked(join(supplier,'HANDOFF.json'),HANDOFF),h=JSON.parse(raw);
  const manifestRaw=await checked(join(supplier,'SOURCE_MANIFEST.json'),h.sourceManifest);
  const manifest=JSON.parse(manifestRaw);
  if(manifest.schema!=='YNX-P04-runtime-pin-normal-inputs/1'||!Array.isArray(manifest.inputs))throw Error('Runtime source manifest differs');
  const names=new Set();
  // Validate the entire closure before creating output. Only manifest files
  // are selected; old binaries, caches and unlisted dirty files stay behind.
  for(const row of manifest.inputs){
    const name=row.relative;
    if(typeof name!=='string'||isAbsolute(name)||name.split('/').some(p=>p===''||p==='.'||p==='..')||names.has(name))throw Error('Invalid runtime source target');
    if(!/^(internal\/|apps\/|cmd\/|binary-source\/|go\.mod$|go\.sum$)/.test(name))throw Error('Unexpected runtime source scope');
    names.add(name);
    const path=join(supplier,name);
    if(await realpath(path)!==path)throw Error('Runtime source traverses a symlink');
    await checked(path,row);
  }
  for(const name of ['go.mod','go.sum',h.sourceCAS.relative])if(!names.has(name))throw Error('Incomplete runtime source manifest');
  await checked(join(supplier,h.sourceCAS.relative),h.sourceCAS.after);
  const link=qualifiedLINKDirectory?await qualifiedLINK(qualifiedLINKDirectory,supplier,out):null;
  if(authTLSDirectory&&!link)throw Error('Auth TLS successor requires the fixed common LINK source');
  const authTLS=authTLSDirectory?await qualifiedAuthTLS(authTLSDirectory,supplier,out):null;
  const comet=await realpath(join(supplier,'third_party/cometbft'));
  if(!(await lstat(comet)).isDirectory())throw Error('Original public module dependency is unavailable');
  await mkdir(out,{recursive:false,mode:0o700});
  for(const row of manifest.inputs){
    if(link&&row.relative.startsWith('internal/securelink/'))continue;
    const target=join(out,row.relative);await mkdir(dirname(target),{recursive:true});
    // Recheck at copy time rather than trusting the earlier preflight read.
    await writeFile(target,await checked(join(supplier,row.relative),row),{flag:'wx',mode:0o600});
    await checked(target,row);
  }
  if(link)for(const file of link.files){
    const target=join(out,file.relative);await mkdir(dirname(target),{recursive:true});
    // The caller header already belongs to the base closure. Replace only
    // that fixed original file; all LINK leaves were omitted above.
    await writeFile(target,file.bytes,{flag:file.relative.startsWith('internal/securelink/')?'wx':'w',mode:0o600});
  }
  if(authTLS)for(const file of authTLS.files)await writeFile(join(out,file.relative),file.bytes,{mode:0o600});
  await mkdir(join(out,'third_party'));await symlink(comet,join(out,'third_party/cometbft'),'dir');
  for(const name of ['bin','tmp','go-cache','evidence','supplier-provenance'])await mkdir(join(out,name),{mode:0o700});
  await writeFile(join(out,'supplier-provenance/HANDOFF.json'),raw,{flag:'wx'});
  await writeFile(join(out,'supplier-provenance/SOURCE_MANIFEST.json'),manifestRaw,{flag:'wx'});
  if(link){
    await writeFile(join(out,'supplier-provenance/LINK-CI-QUALIFIED-HANDOFF.json'),link.raw,{flag:'wx'});
    await writeFile(join(out,'supplier-provenance/LINK-INDEPENDENT-READBACK.json'),link.readback,{flag:'wx'});
  }
  if(authTLS){
    await writeFile(join(out,'supplier-provenance/AUTH-TLS-HANDOFF.json'),authTLS.raw,{flag:'wx'});
    await writeFile(join(out,'supplier-provenance/AUTH-TLS-SOURCEFILES.json'),authTLS.inventoryRaw,{flag:'wx'});
    await writeFile(join(out,'supplier-provenance/AUTH-TLS-GO-CAS.json'),authTLS.casRaw,{flag:'wx'});
  }
  const receipt={schema:'ynx-cloud-pinned-runtime-composition/v1',supplier,out,handoff:HANDOFF,sourceManifest:h.sourceManifest,tags:h.normalBuild.tags,originalPublicModule:comet,referenceBuild:h.normalBuild,
    qualifiedLINK:link?{handoff:LINK_HANDOFF,commit:link.h.commit,sourcePinsVerified:91,installedSecureLINKLeaves:83,run:link.h.run,job:link.h.job}:null,
    qualifiedAuthTLS:authTLS?{handoff:AUTH_TLS_HANDOFF,sourcePinsVerified:authTLS.sourcePins,GoCASLeaves:5,SDKCASApplied:false}:null,
    sourceFiles:manifest.inputs.length+(link?83-manifest.inputs.filter(x=>x.relative.startsWith('internal/securelink/')).length:0)+(authTLS?2:0),
    buildExecuted:false,testsRerun:false,LINKFrozenRelease:Boolean(link),RootAdmission:false,issuerMathQualified:false,genuineApprovalSignature:false,actualNativeTLS:false,serviceStarted:false,publicDeployment:false};
  await writeFile(join(out,'CLOUD_PINNED_RUNTIME_COMPOSITION.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
  return receipt;
}

// Apply the original Auth owner's exact CAS to the already qualified R11
// closure. This copies SOURCE only; its old binary/tests are not new evidence.
export async function composeAuthFiniteGETCloudRuntime(basePath,authPath,outputPath,childPath,cloudPath){
  // The former live Cloud overlay copied only a partial, unpinned set of
  // files. New finite-GET build-tag and Auth owner dependencies must be
  // supplied as one reviewed, pinned closure before this path can return.
  // Reject even an explicitly empty argument, before reading or writing.
  if(cloudPath!==undefined)throw Error('Cloud source overlay disabled: complete pinned finite-GET Cloud and Auth owner closure required');
  const [base,auth]=await Promise.all([basePath,authPath].map(p=>realpath(p)));
  const requested=resolve(outputPath),out=join(await realpath(dirname(requested)),basename(requested));
  if([base,auth].some(p=>contains(p,out)||contains(out,p)))throw Error('Output overlaps frozen supplier');
  const baseRaw=await checked(join(base,'HANDOFF.json'),QUALIFIED_R11),b=JSON.parse(baseRaw);
  const authRaw=await checked(join(auth,'HANDOFF.json'),AUTH_GET_TRAILER),a=JSON.parse(authRaw);
  if(a.schema!=='AUTH_IDE_CLOUD_FINITE_GET_ENVELOPE_SUCCESSOR/v1'||a.base.bytes!==QUALIFIED_R11.bytes||a.base.sha256!==QUALIFIED_R11.sha256)throw Error('Auth successor base differs');
  const manifestRaw=await checked(join(base,'SOURCE_MANIFEST.json'),b.sourceManifest),manifest=JSON.parse(manifestRaw);
  if(manifest.schema!=='YNX-P04-Source-qualified-normal-inputs/1'||manifest.inputs.length!==437)throw Error('Qualified R11 source manifest differs');
  const logical='internal/developerauthority/original_finite_get_principal.go';
  if(a.CAS.logical!==logical||!contains(auth,a.CAS.after.path)||a.CAS.before.bytes!==31548||a.CAS.before.sha256!=='1e419323c117790c544eea47d39e2647fd7bfff3b7ed516099b9a1a0c38c3c07')throw Error('Auth finite GET CAS differs');
  const after=await checked(a.CAS.after.path,a.CAS.after),files=[],names=new Set();
  for(const row of manifest.inputs){
    const name=row.relative;
    if(typeof name!=='string'||isAbsolute(name)||name.split('/').some(x=>x===''||x==='.'||x==='..')||names.has(name)||!/^(internal\/|apps\/|cmd\/|binary-source\/|go\.mod$|go\.sum$)/.test(name))throw Error('Invalid qualified source target');
    names.add(name);const source=join(base,name);
    if(await realpath(source)!==source)throw Error('Qualified source traverses a symlink');
    const before=await checked(source,row);
    if(name===logical)await checked(source,a.CAS.before);
    files.push({relative:name,bytes:name===logical?after:before});
  }
  if(!names.has(logical)||!names.has('go.mod')||!names.has('go.sum'))throw Error('Incomplete qualified source');
  // Supplier validation is checked and retained, never re-labelled as a new
  // full-package test or an accepted request/TLS/Root resource.
  const references=[a.callerContract,a.newTest,a.runner,a.green,...a.greenRaw,a.verbatimSourceExtraction,a.red,a.tests.originalFullTestCompileFailure];
  for(const pin of references)await checked(pin.path,pin);
  let child=null;
  if(childPath){
    const root=await realpath(childPath);
    if(contains(root,out)||contains(out,root))throw Error('Output overlaps frozen request child');
    const raw=await checked(join(root,'HANDOFF.json'),AUTH_GET_CHILD),h=JSON.parse(raw);
    if(h.parentTrailer.sha256!==AUTH_GET_TRAILER.sha256)throw Error('Request child trailer parent differs');
    const inventory=JSON.parse(await checked(h.sourcefiles.path,h.sourcefiles));
    if(inventory.files.length!==92||inventory.dependencies.length!==40)throw Error('Request child closure differs');
    for(const pin of inventory.files){if(!contains(root,pin.path))throw Error('Child source escapes supplier');await checked(pin.path,pin);}
    for(const pin of inventory.dependencies)await checked(pin.path,pin);
    const cas=JSON.parse(await checked(h.CAS.path,h.CAS));
    if(!cas.selected||!cas.parentTrailerPreserved||cas.operations.length!==2)throw Error('Selected child CAS required');
    for(const op of cas.operations){
      const target=op.target,old=files.find(f=>f.relative===target);
      if(!contains(root,op.after.path)||!['internal/developerauthority/original_finite_get_principal.go','internal/developerauthority/original_finite_get_request_child.go'].includes(target))throw Error('Unexpected child target');
      if(op.kind==='MOD'){
        if(!old||old.bytes.length!==op.before.bytes||hash(old.bytes)!==op.before.sha256)throw Error('Request child CAS before differs');
        old.bytes=await checked(op.after.path,op.after);
      }else if(op.kind==='ADD'&&!old){files.push({relative:target,bytes:await checked(op.after.path,op.after)});}
      else throw Error('Request child ADD/MOD differs');
    }
    child={root,raw,sourcePins:inventory.files.length+inventory.dependencies.length+2,normalCaller:h.normalCaller};
  }
  const comet=await realpath(join(base,'third_party/cometbft'));
  if(!(await lstat(comet)).isDirectory())throw Error('Original public module dependency is unavailable');
  const tags=b.normalNativeBuild?.tags;
  if(!Array.isArray(tags)||tags.length!==6||!tags.includes('cloud_auth_finite_get')||!tags.includes('cloud_link_finite_get'))throw Error('Qualified normal build tags differ');
  await mkdir(out,{mode:0o700});
  const inputs=[];
  for(const file of files){
    const target=join(out,file.relative);await mkdir(dirname(target),{recursive:true});
    await writeFile(target,file.bytes,{flag:'wx',mode:0o600});
    const pin={relative:file.relative,bytes:file.bytes.length,sha256:hash(file.bytes)};await checked(target,pin);inputs.push(pin);
  }
  await mkdir(join(out,'third_party'));await symlink(comet,join(out,'third_party/cometbft'),'dir');
  for(const name of ['tmp','evidence','supplier-provenance'])await mkdir(join(out,name),{mode:0o700});
  await writeFile(join(out,'supplier-provenance/R11-HANDOFF.json'),baseRaw,{flag:'wx'});
  await writeFile(join(out,'supplier-provenance/AUTH-GET-HANDOFF.json'),authRaw,{flag:'wx'});
  if(child)await writeFile(join(out,'supplier-provenance/AUTH-GET-CHILD-HANDOFF.json'),child.raw,{flag:'wx'});
  await writeFile(join(out,'SOURCE_MANIFEST.json'),JSON.stringify({schema:'YNX-P04-Auth-GET-qualified-normal-inputs/1',inputs},null,2)+'\n',{flag:'wx'});
  const receipt={schema:'ynx-cloud-auth-finite-get-runtime-composition/1',out,base:{path:base,...QUALIFIED_R11},supplier:{path:auth,...AUTH_GET_TRAILER},sourceFiles:inputs.length,CAS:{logical,before:a.CAS.before,after:a.CAS.after},supplierControlsReused:a.tests,requestChild:child?{handoff:AUTH_GET_CHILD,sourcePins:child.sourcePins,normalCaller:child.normalCaller}:null,cloudConsumer:null,tags,buildExecuted:false,fullTestsExecuted:false,perRequestLifecycleSupplied:Boolean(child),RootAdmission:false,SourceAdmission:false,serviceStarted:false,publicDeployment:false};
  await writeFile(join(out,'CLOUD_AUTH_FINITE_GET_COMPOSITION.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
  return receipt;
}

// Explicit test-only successor. The PUBLIC fixture tag is never added to the
// normal runtime build tags and no production Auth/LINK leaf is replaced.
export async function composeCloudFiniteGETTLSTest(deliveryPath,fixturePath,outputPath,fixtureR2Path,childTestPath,singleConsumePath){
  const delivery=await realpath(deliveryPath),fixture=await realpath(fixturePath);
  const requested=resolve(outputPath),out=join(await realpath(dirname(requested)),basename(requested));
  const deliveryRaw=await checked(delivery,CLOUD_CHILD_DELIVERY),d=JSON.parse(deliveryRaw),base=dirname(d.sourceManifest.path);
  if([base,fixture,dirname(delivery)].some(p=>contains(p,out)||contains(out,p)))throw Error('Output overlaps frozen test supplier');
  const raw=await checked(join(fixture,'CODE-HANDOFF.json'),LINK_CONSUMER_TEST),h=JSON.parse(raw);
  const manifest=JSON.parse(await checked(d.sourceManifest.path,d.sourceManifest));
  if(manifest.inputs.length!==443)throw Error('Matching request-child source required');
  const composition=JSON.parse(await checked(d.normalComposition.path,d.normalComposition));
  const inputRaw=await checked(h.inputPins.path,h.inputPins),before=JSON.parse(inputRaw);
  for(const row of before.originalInputs){await checked(join(base,'internal/developerauthority',basename(row.path)),row);}
  for(const row of [...h.linkSources,...h.consumerDelta,h.patch,h.readme])await checked(row.path,row);
  const files=new Map();
  for(const row of manifest.inputs){
    if(isAbsolute(row.relative)||row.relative.split('/').some(p=>p===''||p==='.'||p==='..')||files.has(row.relative))throw Error('Invalid matching test source');
    const source=join(base,row.relative);if(await realpath(source)!==source)throw Error('Matching source traverses a symlink');
    files.set(row.relative,await checked(source,row));
  }
  const testChanges=[];
  for(const row of h.consumerDelta){
    const name=basename(row.path),target='internal/developerauthority/'+name;
    if(!['original_finite_get_principal_test.go','original_finite_get_context_test.go','original_finite_get_schema_test.go'].includes(name)||!contains(fixture,row.path))throw Error('Unexpected consumer test target');
    if(name.endsWith('_schema_test.go')&&files.has(target))throw Error('Default schema test already exists');
    files.set(target,await checked(row.path,row));testChanges.push(target);
  }
  for(const name of ['original_server_tls_public_fixture.go','original_server_tls_public_fixture_test.go']){
    const row=h.linkSources.find(p=>basename(p.path)===name),target='internal/securelink/'+name;
    if(!row||files.has(target))throw Error('Unexpected PUBLIC helper target');
    files.set(target,await checked(row.path,row));testChanges.push(target);
  }
  let r2=null;
  if(fixtureR2Path){
    const root=await realpath(fixtureR2Path);
    if(contains(root,out)||contains(out,root))throw Error('Output overlaps R2 test supplier');
    const raw=await checked(join(root,'CODE-HANDOFF-R2.json'),LINK_CONSUMER_TEST_R2),next=JSON.parse(raw);
    if(next.priorHandoff.sha256!==LINK_CONSUMER_TEST.sha256||next.sourceFiles.length!==3||next.productionChanged!==false)throw Error('R2 test parent differs');
    for(const pin of [next.priorInputs,next.incrementalPatch,next.completeR11Patch,next.readme])await checked(pin.path,pin);
    for(const row of next.sourceFiles){
      if(!contains(root,row.path))throw Error('R2 test source escapes supplier');
      const target='internal/developerauthority/'+basename(row.path),old=files.get(target),bytes=await checked(row.path,row);
      if(!old||!testChanges.includes(target))throw Error('R2 changes an unselected test');
      if(row.unchangedFromR1){if(!old.equals(bytes))throw Error('R2 context/schema changed');}
      else{
        if(basename(row.path)!=='original_finite_get_principal_test.go'||old.length!==20878||hash(old)!=='c0d78248f5dfdc0126aa35d9fa8f41ec23cfb4cbcd06b380fcea83b318eedf69')throw Error('R2 principal CAS before differs');
        files.set(target,bytes);
      }
    }
    r2={root,raw};
  }
  let matchingChild=null;
  if(childTestPath){
    if(!r2)throw Error('Matching child test requires original R2');
    const root=await realpath(childTestPath);
    if(contains(root,out)||contains(out,root))throw Error('Output overlaps matching child test');
    const raw=await checked(join(root,'HANDOFF.json'),CLOUD_CHILD_TEST_MATCH),delta=JSON.parse(raw),target='internal/developerauthority/original_finite_get_principal_test.go',old=files.get(target);
    if(delta.logical!==target||delta.productionChanged!==false||!contains(root,delta.after.path)||!old||old.length!==delta.before.bytes||hash(old)!==delta.before.sha256)throw Error('Matching child test CAS differs');
    files.set(target,await checked(delta.after.path,delta.after));matchingChild={root,raw};
  }
  let singleConsume=null;
  if(singleConsumePath){
    if(!matchingChild)throw Error('Single-consume test requires matching child contract');
    const root=await realpath(singleConsumePath);
    if(contains(root,out)||contains(out,root))throw Error('Output overlaps single-consume test');
    const raw=await checked(join(root,'HANDOFF.json'),CLOUD_SINGLE_CONSUME_TEST),delta=JSON.parse(raw),target='internal/developerauthority/original_finite_get_principal_test.go',old=files.get(target);
    if(delta.logical!==target||delta.productionChanged!==false||!contains(root,delta.after.path)||!old||old.length!==delta.before.bytes||hash(old)!==delta.before.sha256)throw Error('Single-consume test CAS differs');
    files.set(target,await checked(delta.after.path,delta.after));singleConsume={root,raw};
  }
  if(testChanges.length!==5||files.size!==446)throw Error('Test-only source count differs');
  const comet=await realpath(join(base,'third_party/cometbft'));
  await mkdir(out,{mode:0o700});const inputs=[];
  for(const [relative,bytes]of files){const target=join(out,relative);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes,{mode:0o600,flag:'wx'});const row={relative,bytes:bytes.length,sha256:hash(bytes)};await checked(target,row);inputs.push(row);}
  await mkdir(join(out,'third_party'));await symlink(comet,join(out,'third_party/cometbft'),'dir');
  await mkdir(join(out,'supplier-provenance'));await writeFile(join(out,'supplier-provenance/CLOUD-CHILD-HANDOFF.json'),deliveryRaw,{flag:'wx'});await writeFile(join(out,'supplier-provenance/LINK-TEST-HANDOFF.json'),raw,{flag:'wx'});
  if(r2)await writeFile(join(out,'supplier-provenance/LINK-TEST-R2-HANDOFF.json'),r2.raw,{flag:'wx'});
  if(matchingChild)await writeFile(join(out,'supplier-provenance/P04-CHILD-TEST-HANDOFF.json'),matchingChild.raw,{flag:'wx'});
  if(singleConsume)await writeFile(join(out,'supplier-provenance/P04-SINGLE-CONSUME-TEST-HANDOFF.json'),singleConsume.raw,{flag:'wx'});
  await writeFile(join(out,'SOURCE_MANIFEST.json'),JSON.stringify({schema:'YNX-P04-finite-get-native-test-inputs/1',inputs},null,2)+'\n',{flag:'wx'});
  const receipt={schema:'ynx-cloud-finite-get-native-test-composition/1',out,sourceFiles:files.size,baseDelivery:{path:delivery,...CLOUD_CHILD_DELIVERY},testSupplier:{path:fixture,...LINK_CONSUMER_TEST},sameRequestR2:r2?{path:r2.root,...LINK_CONSUMER_TEST_R2}:null,matchingChildContract:matchingChild?{path:matchingChild.root,...CLOUD_CHILD_TEST_MATCH}:null,singleConsumeContract:singleConsume?{path:singleConsume.root,...CLOUD_SINGLE_CONSUME_TEST}:null,testChanges,normalBuildTags:composition.tags,testTags:['securelink_openssl','securelink_reviewed_server_tls','securelink_public_server_tls_test'],requiredTops:h.runtimeTestsRequired.consumer,requiredEnvironment:['YNX_IDE_TEST_OWNED_ROOT','YNX_IDE_TEST_NODE','YNX_PUBLIC_R5_FACTORY_SDK','YNX_PUBLIC_R5_VECTOR'],testOnly:true,productionBytesUnchanged:true,GoExecuted:false,OpenSSLExecuted:false,fullTestsExecuted:false,RootAdmission:false,SourceAdmission:false,serviceStarted:false,publicDeployment:false};
  await writeFile(join(out,'CLOUD_FINITE_GET_TLS_TEST_COMPOSITION.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});return receipt;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--auth-finite-get-test'){
    if(![6,7,8,9].includes(process.argv.length))throw Error('--auth-finite-get-test CLOUD_CHILD_HANDOFF LINK_TEST_FIXTURE FRESH_OUTPUT [LINK_SAME_REQUEST_R2 [P04_CHILD_CONTRACT_TEST [P04_SINGLE_CONSUME_TEST]]] required');
    const r=await composeCloudFiniteGETTLSTest(process.argv[3],process.argv[4],process.argv[5],process.argv[6],process.argv[7],process.argv[8]);process.stdout.write(JSON.stringify({out:r.out,sourceFiles:r.sourceFiles,testOnly:true,GoExecuted:false})+'\n');
  }else{
  const finiteGET=process.argv[2]==='--auth-finite-get';
  if(finiteGET?![6,7,8].includes(process.argv.length):![4,5,6].includes(process.argv.length))throw Error('PINNED_P04_RUNTIME FRESH_OUTPUT [FIXED_LINK_CI_DIRECTORY [FIXED_AUTH_TLS_SOURCE_DIRECTORY]] or --auth-finite-get QUALIFIED_R11 AUTH_SUCCESSOR FRESH_OUTPUT [AUTH_CHILD] required; CLOUD_SOURCE overlay is disabled pending a pinned closure');
  const receipt=finiteGET?await composeAuthFiniteGETCloudRuntime(process.argv[3],process.argv[4],process.argv[5],process.argv[6],process.argv[7]):await composePinnedCloudRuntime(process.argv[2],process.argv[3],process.argv[4],process.argv[5]);
  process.stdout.write(JSON.stringify({out:receipt.out,sourceFiles:receipt.sourceFiles,RootAdmission:false,serviceStarted:false})+'\n');
  }
}
