#!/usr/bin/env node
// Local QA adhoc bundles only. No publisher certificate, notarization,
// installation or existing App/data writes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {authSourceInput,captureAuthLink} from './auth-source-input.mjs';
import {nativeNodeInput} from './native-node-input.mjs';
import {NORMAL_NATIVE_HOST_SOURCE_FILES,describeNormalNativeHostSources} from './normal-native-host-sources.mjs';
import {sealNestedConsent,helperConsentLinkerFlags,captureHelperBinding,sealQABundle} from './bundle-seal.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,'../../..');
const args=process.argv.slice(2);
function option(name){const i=args.indexOf(name);return i<0?undefined:args[i+1];}
const plan=args.includes('--plan'),out=option('--out-dir'),expected=option('--expect-head');
const suppliedVerifier=option('--original-verifier'),suppliedPin=option('--original-verifier-sha256'),suppliedSource=option('--original-verifier-source');
const allowed=new Set(['--plan','--out-dir','--expect-head','--original-verifier','--original-verifier-sha256','--original-verifier-source','--auth-source-handoff','--auth-source-handoff-sha256','--native-node-component-handoff','--native-node-component-handoff-sha256']);
for(let i=0;i<args.length;i++){if(!allowed.has(args[i]))throw Error('Unknown QA builder option');if(args[i]!=='--plan'){if(!args[++i])throw Error('Option value required');}}
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function originalVerifierInput(){
  if(!suppliedVerifier&&!suppliedPin&&!suppliedSource)return null;
  if(!suppliedVerifier||!path.isAbsolute(suppliedVerifier)||!suppliedPin||!/^[0-9a-f]{64}$/.test(suppliedPin)||!suppliedSource||!/^[0-9a-f]{40}$/.test(suppliedSource))throw Error('Original verifier path, independent SHA256 and supplier source revision must be supplied together');
  const before=fs.lstatSync(suppliedVerifier);
  if(!before.isFile()||before.isSymbolicLink()||(before.mode&0o022)||!(before.mode&0o111)||before.size<=0||before.size>128<<20||before.uid!==process.getuid())throw Error('Unsafe original verifier artifact; existing source is preserved');
  const fd=fs.openSync(suppliedVerifier,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    const opened=fs.fstatSync(fd),raw=fs.readFileSync(fd),after=fs.fstatSync(fd),named=fs.lstatSync(suppliedVerifier);
    const same=(a,b)=>['dev','ino','size','mtimeMs','ctimeMs','mode'].every(k=>a[k]===b[k]);
    if(!same(before,opened)||!same(opened,after)||!same(after,named)||sha(raw)!==suppliedPin)throw Error('Original verifier capture or independent digest mismatch');
    return {path:fs.realpathSync(suppliedVerifier),bytes:raw.length,sha256:suppliedPin,sourceRevision:suppliedSource,sourceProvenance:'original supplier declaration; local QA artifact, not publisher signing or Source admission'};
  }finally{fs.closeSync(fd);}
}
function run(command,argv,opts={}){const r=spawnSync(command,argv,{cwd:root,encoding:'utf8',maxBuffer:48<<20,env:{...process.env,GOMAXPROCS:'2',GOOS:'darwin',GOARCH:'arm64',CGO_ENABLED:'0',GOFLAGS:'',GOWORK:'off'},...opts});if(r.error||r.status!==0)throw Error(`${command} failed: ${r.error?.message??r.stderr?.slice(-4000)}`);return r.stdout.trim();}
function jsonStream(raw){let start=-1,depth=0,quoted=false,escape=false;const values=[];for(let i=0;i<raw.length;i++){const c=raw[i];if(start<0){if(c==='{'){start=i;depth=1;}continue;}if(quoted){if(escape)escape=false;else if(c==='\\')escape=true;else if(c==='"')quoted=false;continue;}if(c==='"')quoted=true;else if(c==='{')depth++;else if(c==='}'&&!--depth){values.push(JSON.parse(raw.slice(start,i+1)));start=-1;}}if(start>=0)throw Error('Incomplete dependency graph');return values;}
async function snapshot(){
  const head=run('git',['rev-parse','HEAD']);if(!/^[0-9a-f]{40}$/.test(head)||expected&&head!==expected)throw Error('Exact source HEAD does not match');
  const status=run('git',['status','--porcelain=v1','--untracked-files=all']);
  const files=new Set(['go.mod','go.sum','apps/network/qa/build.mjs','apps/network/qa/bundle-seal.mjs','apps/network/qa/auth-source-input.mjs','apps/network/qa/native-node-input.mjs','apps/network/qa/resource_monitor.c','apps/network/qa/launcher.m','apps/network/qa/stop_identity.h','apps/network/qa/stop_identity.m','apps/network/qa/stop_record.h','apps/network/qa/stop_record.m','apps/network/qa/stop_store.h','apps/network/qa/stop_store.m','apps/network/qa/stop_host.h','apps/network/qa/stop_host.m','apps/network/qa/stop_recovery_bridge.h','apps/network/qa/stop_recovery_bridge.m','apps/network/qa/native_chrome_copy.h','apps/network/qa/native_chrome_copy.m','apps/network/qa/proof_profile.h','apps/network/qa/proof_profile.m','apps/network/qa/native_consent.h','apps/network/qa/native_consent.m','apps/network/qa/native_consent_main.m','apps/network/qa/native_consent_info.plist']);
  // The dedicated protected host is a separate original Native link profile.
  // Its sources are recorded even when C25 cannot qualify or package it.
  // Never infer runtime admission from source presence in this plan.
  const normalNativeHostSources=describeNormalNativeHostSources();
  files.add('apps/network/qa/normal-native-host-sources.mjs');
  for(const name of NORMAL_NATIVE_HOST_SOURCE_FILES)files.add(name);
  const workerRoot=path.join(root,'apps/network/wasmworker');
  const workerFiles=dir=>{for(const item of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,item.name);if(item.isDirectory())workerFiles(file);else if(/\.(go|wasm)$/.test(item.name)||['go.mod','go.sum'].includes(item.name))files.add(path.relative(root,file));}};workerFiles(workerRoot);
  const originalVerifier=originalVerifierInput();
  const originalAuthSource=authSourceInput(root,option('--auth-source-handoff'),option('--auth-source-handoff-sha256'));
  const originalNativeNodeComponent=await nativeNodeInput(option('--native-node-component-handoff'),option('--native-node-component-handoff-sha256'));
  const packages=jsonStream(run('go',['list','-mod=readonly',...(originalAuthSource?['-tags','ynx_network_source_native']:[]),'-deps','-json','./cmd/ynx-network-helper',...(originalVerifier?[]:['./cmd/ynx-consensus-proof-verify'])],originalAuthSource?{env:{...process.env,CGO_ENABLED:'1',GOOS:'darwin',GOARCH:'arm64',GOMAXPROCS:'2',GOWORK:'off'}}:{}));
  for(const name of ['SUPPLIER.json','source/network_resource_native.h','source/network_review_private.h'])files.add('apps/network/internal/authresourcesource/'+name);
  for(const p of packages){if(!p.Dir||!(p.Dir===root||p.Dir.startsWith(root+path.sep)))continue;for(const field of ['GoFiles','CgoFiles','CFiles','CXXFiles','MFiles','HFiles','SFiles','SysoFiles','EmbedFiles'])for(const name of p[field]??[]){const relative=path.relative(root,path.join(p.Dir,name));if(!relative.startsWith('..'))files.add(relative);}if(p.Module?.GoMod&&p.Module.GoMod.startsWith(root+path.sep))files.add(path.relative(root,p.Module.GoMod));}
  const inputs=[...files].sort().map(name=>({path:name,bytes:fs.statSync(path.join(root,name)).size,sha256:sha(fs.readFileSync(path.join(root,name)))}));
  const identity={head,inputs,originalVerifier,originalAuthSource,originalNativeNodeComponent,normalNativeHostSources};return {head,branch:run('git',['branch','--show-current']),dirty:status!=='',dirtyPaths:status.split('\n').filter(Boolean),inputs,originalVerifier,originalAuthSource,originalNativeNodeComponent,normalNativeHostSources,inputSHA256:sha(JSON.stringify(identity)),goVersion:run('go',['version'])};
}
const source=await snapshot();
if(plan){await new Promise((resolve,reject)=>process.stdout.write(JSON.stringify({kind:'YNX-NETWORK-QA-BUILD-PLAN/v1',target:'darwin/arm64',source,publisherSigned:false,installed:false},null,2)+'\n',error=>error?reject(error):resolve()));process.exit(0);}
if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('This QA builder requires a native macOS ARM64 host');
if(source.dirty)throw Error('QA package source is dirty; preserve changes and build after the owner commits the complete candidate. --plan records the dirty source without packaging it.');
if(!out||!path.isAbsolute(out)||path.resolve(out)!==out||out==='/Applications'||out.startsWith('/Applications/'))throw Error('An absolute independent QA output directory is required');
fs.mkdirSync(out,{recursive:true,mode:0o700});
const identity=sha(JSON.stringify({head:source.head,input:source.inputSHA256}));
const name=`ynx-network-qa-macos-arm64-${source.head.slice(0,12)}-${identity.slice(0,8)}`;
const destination=path.join(out,name);if(fs.existsSync(destination))throw Error('Existing versioned QA output is preserved; choose a new output parent');
const staging=fs.mkdtempSync(path.join(out,'.network-qa-build-'));
const authLink=source.originalAuthSource?captureAuthLink(source.originalAuthSource,out):null;
const app=path.join(staging,'YNX Network QA.app'),contents=path.join(app,'Contents');
for(const dir of ['MacOS','Helpers','Resources'])fs.mkdirSync(path.join(contents,dir),{recursive:true,mode:0o755});
// originalNativeNodeComponent is an optional prepack byte check, unused by this
// Cocoa/Go runtime. Its original .node/dylib bytes are neither copied nor signed.
const helper=path.join(contents,'Helpers','ynx-network-helper'),proof=path.join(contents,'Helpers','ynx-consensus-proof-verify');
const worker=path.join(contents,'Helpers','ynx-network-task-worker');
const workerCache=process.env.YNX_NETWORK_WORKER_GOMODCACHE||path.join(out,'.worker-module-cache');
if(!path.isAbsolute(workerCache))throw Error('Worker module cache must be an absolute independent directory');
fs.mkdirSync(workerCache,{recursive:true,mode:0o700});
const workerGo=path.join(run('go',['env','GOROOT']),'bin','go');
run(workerGo,['build','-mod=readonly','-trimpath','-buildvcs=false','-p','1','-o',worker,'.'],{cwd:path.join(root,'apps/network/wasmworker'),env:{...process.env,GOTOOLCHAIN:'local',GOMODCACHE:workerCache,GOMAXPROCS:'2',GOOS:'darwin',GOARCH:'arm64',CGO_ENABLED:'0',GOWORK:'off'}});
const workerSHA256=sha(fs.readFileSync(worker));

const sdk=run('xcrun',['--sdk','macosx','--show-sdk-path']);
const monitor=path.join(contents,'Helpers','ynx-network-resource-monitor');
run('xcrun',['--sdk','macosx','clang','-arch','arm64','-mmacosx-version-min=12.0','-isysroot',sdk,'-Wall','-Wextra','-Werror',path.join(here,'resource_monitor.c'),'-o',monitor],{env:process.env});
const resourceMonitorSHA256=sha(fs.readFileSync(monitor));
const nativeBundle=path.join(contents,'Helpers','YNX Network Consent.app');
fs.mkdirSync(path.join(nativeBundle,'Contents','MacOS'),{recursive:true,mode:0o755});
const nativeConsentBundleID=`dev.ynx.network.consent.qa.h${identity.slice(0,16)}`;
const nativeInfo=path.join(nativeBundle,'Contents','Info.plist');
const nativeInfoBytes=fs.readFileSync(path.join(here,'native_consent_info.plist'),'utf8').replace('__YNX_CONSENT_BUNDLE_ID__',nativeConsentBundleID);
if(nativeInfoBytes.includes('__YNX_'))throw Error('Unresolved fixed native identity');
fs.writeFileSync(nativeInfo,nativeInfoBytes,{flag:'wx'});
const nativeConsentInfoSHA256=sha(Buffer.from(nativeInfoBytes));
const nativeProducer=path.join(nativeBundle,'Contents','MacOS','ynx-network-native-consent');
run('xcrun',['--sdk','macosx','clang','-arch','arm64','-mmacosx-version-min=12.0','-isysroot',sdk,'-fobjc-arc','-fblocks','-Wall','-Wextra','-Werror','-framework','Cocoa',path.join(here,'native_consent_main.m'),'-o',nativeProducer],{env:process.env});
// A nested bundle seal changes its executable bytes. Capture its final digest
// BEFORE Go embeds that digest; the same record also binds qa-build.json.
const consentSeal=await sealNestedConsent(app);
const nativeConsentSHA256=consentSeal.nativeConsentSHA256;
if(consentSeal.nativeConsentInfoSHA256!==nativeConsentInfoSHA256)throw Error('Native consent Info changed during QA seal');
const consentLinkerFlags=helperConsentLinkerFlags(consentSeal);
const helperLinkerFlags=`-X main.sourceRevision=${source.head} -X main.resourceWorkerSHA256=${workerSHA256} -X main.resourceMonitorSHA256=${resourceMonitorSHA256} ${consentLinkerFlags}`;
run('go',['build','-mod=readonly','-trimpath','-buildvcs=false','-p','1',...(authLink?['-tags','ynx_network_source_native']:[]),'-ldflags',helperLinkerFlags,'-o',helper,'./cmd/ynx-network-helper'],authLink?{env:authLink.env}:{});
captureHelperBinding(consentSeal,helper,helperLinkerFlags);
if(authLink&&/libcrypto.*\.dylib/.test(run('otool',['-L',helper],{env:process.env})))throw Error('Native Auth crypto must be statically linked in the QA helper');
if(source.originalVerifier){
  fs.copyFileSync(source.originalVerifier.path,proof,fs.constants.COPYFILE_EXCL);
  if(sha(fs.readFileSync(proof))!==source.originalVerifier.sha256)throw Error('Copied original verifier differs from pinned supplier input');
}else run('go',['build','-mod=readonly','-trimpath','-buildvcs=false','-p','1','-o',proof,'./cmd/ynx-consensus-proof-verify']);
const launcher=path.join(contents,'MacOS','ynx-network-qa');
run('xcrun',['--sdk','macosx','clang','-arch','arm64','-mmacosx-version-min=12.0','-isysroot',sdk,'-fobjc-arc','-Wno-deprecated-declarations','-framework','Cocoa','-framework','WebKit' ,'-framework','Security',path.join(here,'launcher.m'),path.join(here,'proof_profile.m'),'-o',launcher],{env:process.env});
const version=run(helper,['--version']);if(!version.includes(source.head))throw Error('Helper build identity does not match source');
let minimumMacOS='12.0';
const compareVersion=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<Math.max(x.length,y.length);i++){const d=(x[i]??0)-(y[i]??0);if(d)return d;}return 0;};
for(const executable of [launcher,helper,proof,worker,monitor,nativeProducer]){
  fs.chmodSync(executable,0o755);if(!run('lipo',['-archs',executable],{env:process.env}).split(/\s+/).includes('arm64'))throw Error('QA executable architecture mismatch');
  const loadCommands=run('xcrun',['vtool','-show-build',executable],{env:process.env}),platforms=[...loadCommands.matchAll(/^\s*platform\s+(\S+)\s*$/gm)],versions=[...loadCommands.matchAll(/^\s*minos\s+(\d+\.\d+(?:\.\d+)?)\s*$/gm)];
  if(!platforms.length||platforms.some(m=>m[1]!=='MACOS')||platforms.length!==versions.length)throw Error('QA executable macOS deployment target unavailable');
  for(const [,version]of versions)if(compareVersion(version,minimumMacOS)>0)minimumMacOS=version;
}
if(compareVersion(run('sw_vers',['-productVersion'],{env:process.env}),minimumMacOS)<0)throw Error('Original verifier requires a newer macOS than this QA host');
const config={version:'YNX-NETWORK-LOCAL-QA/v1',buildID:`qa-${identity.slice(0,16)}`,sourceRevision:source.head,sourceInputSHA256:source.inputSHA256,helperSHA256:sha(fs.readFileSync(helper)),proofSHA256:sha(fs.readFileSync(proof)),resourceWorkerSHA256:workerSHA256,resourceMonitorSHA256,nativeConsentSHA256,nativeConsentInfoSHA256,nativeConsentBundleID,minimumMacOS,defaultRPC:'https://rpc.ynxweb4.com',publisherSigned:false,notarized:false,installed:false};
if(source.originalVerifier)config.proofSourceRevision=source.originalVerifier.sourceRevision;
fs.writeFileSync(path.join(contents,'Resources','qa-build.json'),JSON.stringify(config,null,2)+'\n');
fs.copyFileSync(path.join(root,'apps/network/web/app-icon.png'),path.join(contents,'Resources','Network.png'),fs.constants.COPYFILE_EXCL);
const plist=`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleExecutable</key><string>ynx-network-qa</string><key>CFBundleIdentifier</key><string>dev.ynx.network.qa.h${identity.slice(0,16)}</string><key>CFBundleIconFile</key><string>Network.png</string><key>CFBundleName</key><string>YNX Network QA</string><key>CFBundleDisplayName</key><string>YNX Network QA</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>0.3.0</string><key>CFBundleVersion</key><string>0.3.1</string><key>LSMinimumSystemVersion</key><string>${minimumMacOS}</string><key>NSHighResolutionCapable</key><true/><key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/><key>NSAllowsArbitraryLoadsInWebContent</key><true/></dict></dict></plist>`;
fs.writeFileSync(path.join(contents,'Info.plist'),plist);run('plutil',['-lint',path.join(contents,'Info.plist')],{env:process.env});
fs.writeFileSync(path.join(staging,'START.command'),'#!/bin/sh\nset -eu\nqa_bundle_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$qa_bundle_dir/YNX Network QA.app/Contents/MacOS/ynx-network-qa" "$@"\n',{mode:0o755});
fs.writeFileSync(path.join(staging,'START_HERE.txt'),`YNX Network local QA candidate\nSource: ${source.head}\nNormal entry: open YNX Network QA.app, or double-click START.command.\nCLI service: ./START.command --headless\nNative readback: ./START.command --native-status\nVersion: ./START.command --version\nThe displayed one-use code pairs receipt.read/receipt.verify, node.read and read-only native.status. Quit stops only the helper launched by this app.\nPrivate version-specific data: ~/.ynx-network-qa/${config.buildID}/\nOptional isolated QA root: YNX_NETWORK_QA_DIRECTORY must be an existing current-user 0700 directory; it changes only the QA root, never HOME.\nNo original source/trust context is supplied by this package. Use the native Configure independent proof materials button: choose the original public context and manually enter its independent 64-hex SHA256. Headless uses the same version-private profile; configure while this version is stopped: ./START.command --configure-proof-context /absolute/original-context.json --context-sha256 INDEPENDENT_64HEX. Inspect public configuration: ./START.command --proof-profile. The App never generates independent pins. Proof configuration cannot select an executable. The optional node-material check reads a user-selected public runtime file only; it does not execute it, verify a publisher signature or authorize installation. Configuration grants no verification or Wallet/node authority. Receipt queries remain RPC_ONLY without independently configured original context. The original proof executable is included under Contents/Helpers.\nThis is an independent QA bundle, not formally publisher signed, notarized or installed. It does not replace an installed app, formal download or existing user directory.\n`);
const bundleSeal=await sealQABundle(consentSeal);
const final=await snapshot();if(final.head!==source.head||final.inputSHA256!==source.inputSHA256||final.dirty)throw Error('Source changed during build; staging preserved, no candidate published');
const signatureObservations=[launcher,helper,proof,worker,monitor,nativeProducer].map(file=>{const r=spawnSync('/usr/bin/codesign',['--display','--verbose=4',file],{encoding:'utf8'});return {path:path.relative(staging,file),exit:r.status,display:(r.stderr??'').trim(),observationOnly:true,verification:false};});
const outputFiles=[];function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())walk(file);else outputFiles.push({path:path.relative(staging,file),bytes:fs.statSync(file).size,sha256:sha(fs.readFileSync(file))});}}walk(staging);
fs.writeFileSync(path.join(staging,'source-manifest.json'),JSON.stringify({kind:'YNX-NETWORK-QA-PROVENANCE/v1',builtAt:new Date().toISOString(),target:'darwin/arm64',source,helperVersion:version,resourceWorker:{sha256:workerSHA256,kind:'fixed-no-import-closed-byte-profiles',profiles:[{algorithm:'byte-histogram-v1',outputBytes:1024,sha256:sha(fs.readFileSync(path.join(root,'apps/network/wasmworker/histogram.wasm')))},{algorithm:'fnv1a32-v1',outputBytes:4,sha256:sha(fs.readFileSync(path.join(root,'apps/network/wasmworker/fnv1a32.wasm')))}],wasmSHA256:sha(fs.readFileSync(path.join(root,'apps/network/wasmworker/histogram.wasm'))),moduleGoModSHA256:sha(fs.readFileSync(path.join(root,'apps/network/wasmworker/go.mod'))),moduleGoSumSHA256:sha(fs.readFileSync(path.join(root,'apps/network/wasmworker/go.sum'))),productionEnabled:false},toolchain:{go:source.goVersion,clang:run('xcrun',['clang','--version'],{env:process.env}),macOSSDK:sdk},buildArguments:{go:'-mod=readonly -trimpath -buildvcs=false -p1; sourceRevision exact HEAD',native:'system clang, Cocoa/WebKit/Security, arm64, launcher target12; effective bundle minimum macOS'+minimumMacOS},embeddedWeb:source.inputs.filter(x=>x.path.startsWith('apps/network/web/')),dataDirectory:`~/.ynx-network-qa/${config.buildID}`,publisherSigned:false,notarized:false,installed:false,bundleSeal,signatureObservations,outputs:outputFiles},null,2)+'\n');
fs.renameSync(staging,destination);process.stdout.write(JSON.stringify({bundle:destination,app:path.join(destination,'YNX Network QA.app'),source:source.head,buildID:config.buildID,publisherSigned:false,installed:false})+'\n');
