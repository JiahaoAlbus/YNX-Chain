// Diagnostic link only. Never feed this object or library to an app build.
// Retain the real linker failure when a registered Native owner is absent.
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import assert from 'node:assert/strict';

assert.equal(process.argv.length,7,'Expected component check directory, V2 build directory, NDK bin, Prefab CMake, fresh output directory');
const [objects,core,ndk,prefab,out]=process.argv.slice(2).map(p=>resolve(p));
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const soname='libynx_artifact_release.so',runtime=join(core,soname);
const elf=execFileSync(join(ndk,'llvm-readelf'),['-h','-d','-l','-W',runtime],{encoding:'utf8'});
assert.match(elf,/Machine:\s+AArch64/);
assert.match(elf,/\(SONAME\).*\[libynx_artifact_release\.so\]/);
const loads=elf.split('\n').filter(l=>/^\s*LOAD\s/.test(l));
assert(loads.length>0&&loads.every(l=>l.trim().endsWith(' 0x4000')));
const exports=execFileSync(join(ndk,'llvm-nm'),['-D','--defined-only',runtime],{encoding:'utf8'}).split('\n');
for(const symbol of ['YNXAuthSourceStatementVerifyV2','YNXTransactionBatchSignV1',
                     'YNXTransactionBatchSignOnceV2','YNXTransactionBatchReadOriginalV2']){
  assert.equal(exports.filter(l=>l.endsWith(' T '+symbol)).length,1,symbol);
}
const libraries=new Map();
for(const name of ['ReactAndroid','fbjni']){
  const cfg=readFileSync(join(prefab,name,name+'Config.cmake'),'utf8');
  for(const [,path] of cfg.matchAll(/IMPORTED_LOCATION "([^"]+\/android\.arm64-v8a\/lib(?:jsi|fbjni|reactnative)\.so)"/g)){
    assert(!libraries.has(basename(path)));
    libraries.set(basename(path),path);
  }
}
assert.equal(libraries.size,3);
const files=[join(objects,'uncommissioned-arm64.o'),...['libjsi.so','libreactnative.so','libfbjni.so'].map(n=>libraries.get(n)),runtime];
const pins=files.map(f=>sha(f)+'  '+basename(f)).join('\n')+'\n';
mkdirSync(out,{mode:0o700});
writeFileSync(join(out,'inputs.sha256'),pins,{flag:'wx'});
const command=spawnSync(join(ndk,'aarch64-linux-android24-clang++'),[
  '-shared','-Wl,--no-undefined','-Wl,-z,max-page-size=16384',...files,'-llog',
  '-o',join(out,'uncommissioned-link.so')
],{encoding:'utf8'});
if(command.error)throw command.error;
writeFileSync(join(out,'link.log'),command.stderr,{flag:'wx'});
assert.equal(files.map(f=>sha(f)+'  '+basename(f)).join('\n')+'\n',pins);
if(command.status!==0){
  process.stderr.write(command.stderr);
  process.exitCode=command.status??1;
}
