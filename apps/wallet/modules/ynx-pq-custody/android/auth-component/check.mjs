// Build the uncommissioned Android object graph only. No release link,
// reviewed rows, dispatch, Go library substitution, or key material.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,statSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const here=fileURLToPath(new URL('.',import.meta.url));
const mod=resolve(here,'../..');
const [auth,core,out,ndkBin,prefab]=process.argv.slice(2);
assert(auth&&core&&out&&Boolean(ndkBin)===Boolean(prefab),
 'Usage: node check.mjs AUTH_SOURCE CORE18_INCLUDE FRESH_DIR [NDK_BIN PREFAB_CMAKE]');
const pins=JSON.parse(readFileSync(join(here,'source-pins.json'),'utf8'));
const sha=b=>createHash('sha256').update(b).digest('hex');
const pinned=(path,expected)=>{
 const bytes=readFileSync(path);
 assert.equal(sha(bytes),expected,'source pin mismatch: '+basename(path));
 return bytes;
};
const run=(exe,args,cwd=mod)=>execFileSync(exe,args,{cwd,stdio:'inherit'});
const output=resolve(out), stage=join(output,'auth'),journal=join(output,'public-journal');
mkdirSync(output,{mode:0o700}); // only a new output directory
mkdirSync(stage,{mode:0o700});
const sources=[];
for(const [file,expected] of Object.entries(pins.inputs)){
 const [owner,...path]=file.split('/');
 assert(['auth','core'].includes(owner));
 const bytes=pinned(join(owner==='auth'?auth:core,...path),expected);
 const name=basename(file);
 writeFileSync(join(stage,name),bytes,{flag:'wx'});
 if(name.endsWith('.cpp'))sources.push(join(stage,name));
}
for(const [file,expected] of Object.entries(pins.module))pinned(join(mod,file),expected);
run('patch',['-s','-f','-p1','-i',join(here,'final-r1-current.patch')],stage);
for(const [file,expected] of Object.entries(pins.inputs)){
 const name=basename(file);
 pinned(join(stage,name),pins.patched[name]??expected);
}
const inc=['-std=c++17','-I'+join(mod,'native')];
const authInc=['-I'+stage,'-I'+here,...inc];
const driver=join(output,'public-journal-controls');
run('clang++',[...authInc,'-ffunction-sections','-fdata-sections',
 process.platform==='darwin'?'-Wl,-dead_strip':'-Wl,--gc-sections',
 '-fsanitize=address,undefined','-fno-omit-frame-pointer',
 'test/auth-current.PUBLIC.cpp',join(stage,'MobileOriginalJournal.cpp'),...(process.platform==='darwin'?[]:['-lcrypto']),'-o',driver]);
mkdirSync(journal,{mode:0o700});
run(driver,[journal]);
if(ndkBin){
 const tool=name=>resolve(ndkBin,name);
 const headers=[];
 for(const name of ['ReactAndroid','fbjni']){
  const cfg=readFileSync(join(prefab,name,name+'Config.cmake'),'utf8');
  for(const [,path] of cfg.matchAll(/INTERFACE_INCLUDE_DIRECTORIES "([^"]+)"/g)){
   if(!/\/(jsi|reactnative|fbjni)\/include$/.test(path))continue;
   assert(statSync(path).isDirectory());
   headers.push('-I'+path);
  }
 }
 assert.equal(headers.length,3);
 const spec=readFileSync(join(mod,'android/CMakeLists.txt'),'utf8');
 const files=spec.match(/add_library\(ynx_pq_custody SHARED ([^)]+)\)/)[1].trim().split(/\s+/);
 const objects=[];
 const build=(file,options)=>{
  const obj=join(output,basename(file)+'.o');
  assert(!objects.includes(obj));
  run(tool('aarch64-linux-android24-clang++'),[...options,'-fPIC','-c',file,'-o',obj]);
  objects.push(obj);
 };
 // Android selection needs final-r1's private verified Source and row types.
 sources.push(join(here,'AndroidSelectedOriginal.cpp'));
 for(const file of sources)build(file,authInc);
 for(const file of files)build(resolve(mod,'android',file),[...inc,...headers]);
 const combined=join(output,'uncommissioned-arm64.o');
 run(tool('ld.lld'),['-r',...objects,'-o',combined]);
 const symbols=execFileSync(tool('llvm-nm'),['-uC',combined],{encoding:'utf8'});
 writeFileSync(join(output,'unresolved.txt'),symbols,{flag:'wx'});
 const definitions=execFileSync(tool('llvm-nm'),['-C','-g','--defined-only',join(output,'AndroidSelectedOriginal.cpp.o')],{encoding:'utf8',maxBuffer:8*1024*1024}).split('\n');
 for(const name of ['ynx_mobile_pq_registered_account_acquire_v1',
  ...['acquire','current','read','retire','close','release_closed','claim_review','claim_submit_review'].map(op=>'ynx_mobile_pq_selected_original_'+op+'_v1'),
  'ynx::mobilepq::directories::selectedDirectoryInventory(YNXMobilePQSelectedOriginal*)']){
  assert.equal(definitions.filter(line=>line.endsWith(' T '+name)).length,1,'one strong implementation required for '+name);
 }
 const remaining=symbols.split('\n').filter(line=>/ynx/i.test(line));
 for(const name of ['YNXTransactionBatchSignOnceV2','YNXTransactionBatchReadOriginalV2']){
  assert.equal(remaining.filter(line=>line.endsWith(' U '+name)).length,1,name);
 }
 assert(!remaining.some(line=>line.includes('YNXTransactionBatchSignV1')));
 console.log('arm64 Android24 Wallet + Auth component objects',files.length,sources.length);
 console.log('Outstanding project symbols (no archive, install or identity claim)',remaining.length);
 console.log(remaining.join('\n'));
 assert(!remaining.some(line=>/ynx_auth_mobile_pq_|ynx_auth_pq_native_/i.test(line)));
}
