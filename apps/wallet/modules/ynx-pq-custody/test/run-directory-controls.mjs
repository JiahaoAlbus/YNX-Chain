import {mkdtempSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url)),stage=mkdtempSync(join(tmpdir(),'ynx-mobile-dir-public-'));
try{
 execFileSync('clang++',['-std=c++17','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','-fno-omit-frame-pointer','-pthread','-I',join(root,'native'),join(root,'native/SelectedDirectoryInventory.cpp'),join(root,'test/selected-directory.PUBLIC.cpp'),'-o',join(stage,'controls')],{stdio:'inherit'});
 execFileSync(join(stage,'controls'),[],{stdio:'inherit',env:{...process.env,ASAN_OPTIONS:`detect_leaks=${process.platform==='darwin'?0:1}`}});
 const android=join(stage,'android-directories');
 execFileSync('clang++',['-std=c++17','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','-fno-omit-frame-pointer','-I',join(root,'native'),'-I',join(root,'android/auth-component'),join(root,'test/android-original-directory.PUBLIC.cpp'),'-o',android],{stdio:'inherit'});
 execFileSync(android,[stage],{stdio:'inherit'});
}finally{rmSync(stage,{recursive:true,force:true});}
