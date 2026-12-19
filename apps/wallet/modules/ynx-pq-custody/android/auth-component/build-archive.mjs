// Build the original Android Auth C++ cohort only. No runtime, application
// objects, test drivers or private keys. Four arguments always produce zero
// rows. The optional release mode accepts no row, path or compiler override.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const input=process.argv.slice(2);
const requested=input.length===5&&input[4]==='--reviewed-release';
if(requested)input.pop();
assert(input.length===4&&input.every(Boolean),
 'Usage: node build-archive.mjs AUTH_SOURCE CORE18_INCLUDE NDK FRESH_OUTPUT [--reviewed-release]');
const review=requested?(await import('./reviewed-release-1219/inputs.mjs')).openReviewedBuild():null;
const [auth,core,ndk,out]=input.map(p=>resolve(p));
const here=fileURLToPath(new URL('.',import.meta.url));
const mod=resolve(here,'../..');
const host=process.platform==='darwin'?'darwin-x86_64':'linux-x86_64';
const tools=join(ndk,'toolchains/llvm/prebuilt',host,'bin');
review?.checkCompiler(tools);
const bytes=file=>{assert(lstatSync(file).isFile(),file);return readFileSync(file);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const checked=(file,hash)=>{
 const b=bytes(file);
 assert.equal(sha(b),hash,'Source pin mismatch '+basename(file));
 return b;
};
assert.match(bytes(join(ndk,'source.properties')).toString(),/^Pkg.Revision = 27\.1\.12297006$/m);
const pinFile=bytes(join(here,'source-pins.json'));
const pins=JSON.parse(pinFile);
const write=(path,data)=>writeFileSync(path,data,{flag:'wx',mode:0o600});
const stage=join(out,'source');
mkdirSync(out,{mode:0o700});
mkdirSync(stage,{mode:0o700});
// Stage every quoted include from pinned bytes. No extra source tree, caller
// flags, local include search path, public clock or enrollment override.
const run=(exe,args)=>execFileSync(exe,args,{
 cwd:stage,encoding:'utf8',maxBuffer:16*1024*1024,
 env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:out},
});
const tool=(exe,...args)=>run(join(tools,exe),args);
for(const [key,hash] of Object.entries(pins.inputs)){
 const [owner,...path]=key.split('/');
 assert(['auth','core'].includes(owner));
 write(join(stage,basename(key)),checked(join(owner==='auth'?auth:core,...path),hash));
}
for(const [key,hash] of Object.entries(pins.module)){
 const b=checked(join(mod,key),hash);
 if(key.startsWith('android/src/')||key==='native/MobileSecure43.cpp')continue;
 const dst=join(stage,basename(key));
 if(key==='native/MobileSelectedOriginalPrivate.h')checked(dst,hash);
 else write(dst,b);
}
run('/usr/bin/patch',['-s','-f','-p1','-i','final-r1-current.patch']);
for(const [key,hash] of Object.entries(pins.inputs)){
 const name=basename(key);
 checked(join(stage,name),pins.patched[name]??hash);
}
const names=['MobileCanonicalDATA','MobileHeldOriginals','MobileOriginalJournal',
 'MobileQualifiedOriginal','MobileRegisteredCapture','MobileRegisteredSlot',
 'MobileSourceMath','AndroidSelectedOriginal'];
const compiler='aarch64-linux-android24-clang++';
const flags=['-std=c++17','-fPIC','-Os','-fvisibility=hidden','-ffile-prefix-map='+out+'=.','-I.'];
const header='ReviewedAndroidRows.hpp';
const recheck=()=>{
 if(!review)return;
 review.recheck();
 checked(join(here,'source-pins.json'),sha(pinFile));
 checked(join(stage,header),review.comparison.headerSHA256);
 for(const [key,hash] of Object.entries(pins.inputs)){
  const name=basename(key);
  checked(join(stage,name),pins.patched[name]??hash);
 }
 for(const [key,hash] of Object.entries(pins.module)){
  if(!key.startsWith('android/src/')&&key!=='native/MobileSecure43.cpp')checked(join(stage,basename(key)),hash);
 }
};
if(review)write(join(stage,header),review.header);
recheck();
for(const name of names){
 const extra=review&&name==='MobileQualifiedOriginal'?['-include',header]:[];
 tool(compiler,...flags,...extra,'-c',name+'.cpp','-o',name+'.o');
}
recheck();
const objects=names.map(name=>name+'.o');
const archive='libynx_auth_mobile.a';
const target=join(out,archive);
tool('llvm-ar','rcsD',target,...objects);
assert.deepEqual(tool('llvm-ar','t',target).trimEnd().split('\n'),objects);
const symbols=tool('llvm-nm','-C',target);
assert.doesNotMatch(symbols,/PUBLIC|_cgo_|runtime\.main|YNXTransactionBatch/);
assert.match(symbols,/ U YNXAuthSourceStatementVerifyV2$/m);
for(const name of ['ynx_auth_mobile_pq_capture_v1','ynx_auth_mobile_pq_begin_sign_once_v1',
 'ynx_auth_mobile_pq_dispatch_once_v1','ynx_mobile_pq_selected_original_claim_review_v1',
 'ynx_mobile_pq_selected_original_claim_submit_review_v1','ynx_mobile_pq_registered_account_acquire_v1',
 'ynx::mobilepq::original::transactionOriginal']){
 assert.equal(symbols.split('\n').filter(line=>line.split(' T ')[1]?.split('(')[0]===name).length,1,name);
}
const result={archive,sha256:sha(bytes(target)),abi:'arm64-v8a',api:24,ndk:'27.1.12297006',
 sourcePinsSHA256:sha(pinFile),compiler:tool(compiler,'--version').split('\n')[0],
 objects:Object.fromEntries(objects.map(name=>[name,sha(bytes(join(stage,name)))])),
 reviewedRows:review?.comparison.reviewedRows??0,deviceRegistration:false,authenticatedDispatch:false,releaseQualified:false};
if(review){
 const {members}=await import('./reviewed-release-1219/archive.mjs');
 assert.deepEqual(members(checked(target,result.sha256)),result.objects);
 review.checkCompiler(tools);
 result.review=review.comparison;
 recheck();
}
write(join(out,'archive.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result));
