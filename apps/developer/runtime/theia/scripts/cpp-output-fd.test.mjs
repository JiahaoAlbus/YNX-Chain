import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, rename, symlink, rm, copyFile, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url),pty=require('node-pty');
const clang='/Library/Developer/CommandLineTools/usr/bin/clang',clangpp='/Library/Developer/CommandLineTools/usr/bin/clang++',sdk='/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk';
const helperSource=fileURLToPath(new URL('../../ynx-workbench/native/cpp-output-fd.c',import.meta.url));
import { buildProcessHelper, verifyProcessHelper } from './process-helper-build.mjs';
function compile(source,output){const result=spawnSync(clang,['-std=c17','-Wall','-Wextra','-Werror','-isysroot',sdk,source,'-o',output],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);}
function runPty(helper,args,cwd,onData=()=>{}) {
 return new Promise((resolve,reject)=>{
  const child=pty.spawn(helper,args,{cwd,env:process.env,name:'xterm-256color',cols:80,rows:24});let output='',settled=false;
  const timer=setTimeout(()=>{if(!settled){settled=true;child.kill();reject(Error('native helper timed out'));}},10000);
  child.onData(data=>{output+=data;Promise.resolve(onData(data,child)).catch(error=>{if(!settled){settled=true;clearTimeout(timer);child.kill();reject(error);}});});
  child.onExit(result=>{if(!settled){settled=true;clearTimeout(timer);resolve({...result,output});}});
 });
}
test('native helper binds compiler output to an exclusive directory descriptor through a real PTY',{skip:process.platform!=='darwin'},async t=>{
 const root=await mkdtemp('/private/tmp/ynx-cpp-fd-test-');t.after(()=>rm(root,{recursive:true,force:true}));
 const helper=join(root,'helper'),source=join(root,'source.cpp'),sentinel=join(root,'user-data');compile(helperSource,helper);
 await writeFile(source,'int main(){return 0;}\n');await writeFile(sentinel,'KEEP_USER_DATA');
 const args=async(dir,compiler=clangpp)=>{const identity=await stat(dir,{bigint:true});return[dir,String(identity.dev),String(identity.ino),compiler,'-isysroot',sdk,source,'-o',join(dir,'program')];};
 const normal=join(root,'normal');await mkdir(normal,{mode:0o700});const first=await runPty(helper,await args(normal),root);assert.equal(first.exitCode,0,first.output);assert.ok((await readFile(join(normal,'program'))).length>0);
 const replaced=join(root,'replaced');await mkdir(replaced,{mode:0o700});const replacedArgs=await args(replaced);await rename(replaced,replaced+'-original');await mkdir(replaced,{mode:0o700});
 const refused=await runPty(helper,replacedArgs,root);assert.equal(refused.exitCode,125);assert.match(refused.output,/directory changed/);
 const linked=join(root,'linked');await mkdir(linked,{mode:0o700});await symlink(sentinel,join(linked,'program'));const blocked=await runPty(helper,await args(linked),root);assert.equal(blocked.exitCode,125);assert.equal(await readFile(sentinel,'utf8'),'KEEP_USER_DATA');
 const wrapperSource=join(root,'wrapper.c'),wrapper=join(root,'compiler-wrapper');await writeFile(wrapperSource,'#include <unistd.h>\nint main(int n,char**v){(void)n;write(1,"READY\\n",6);char c;read(0,&c,1);execv("'+clangpp+'",v);return 126;}\n');compile(wrapperSource,wrapper);
 const raced=join(root,'raced');await mkdir(raced,{mode:0o700});let changed=false;
 const result=await runPty(helper,await args(raced,wrapper),root,async(data,child)=>{if(!changed&&data.includes('READY')){changed=true;await rename(join(raced,'program'),join(raced,'original'));await symlink(sentinel,join(raced,'program'));child.write('\n');}});
 assert.equal(result.exitCode,0,result.output);assert.equal(changed,true);assert.equal(await readFile(sentinel,'utf8'),'KEEP_USER_DATA');assert.ok((await readFile(join(raced,'original'))).length>0);
 const victim=join(root,'victim'),swapped=join(root,'swapped');await mkdir(victim,{mode:0o700});await mkdir(swapped,{mode:0o700});await writeFile(join(victim,'program'),'DO_NOT_TOUCH');let swappedOnce=false;
 const directoryRace=await runPty(helper,await args(swapped,wrapper),root,async(data,child)=>{if(!swappedOnce&&data.includes('READY')){swappedOnce=true;await rename(swapped,swapped+'-original');await symlink(victim,swapped);child.write('\n');}});
 assert.equal(directoryRace.exitCode,0,directoryRace.output);assert.equal(swappedOnce,true);assert.equal(await readFile(join(victim,'program'),'utf8'),'DO_NOT_TOUCH');assert.ok((await readFile(join(swapped+'-original','program'))).length>0);
 const concurrent=join(root,'concurrent');await mkdir(concurrent,{mode:0o700});const concurrentArgs=await args(concurrent);
 const attempts=await Promise.all([runPty(helper,concurrentArgs,root),runPty(helper,concurrentArgs,root)]);assert.deepEqual(attempts.map(value=>value.exitCode).sort((a,b)=>a-b),[0,125]);
 const failed=join(root,'failed'),badSource=join(root,'bad.cpp');await mkdir(failed,{mode:0o700});await writeFile(badSource,'int main(){INVALID_CPP;}');
 const failureArgs=await args(failed);failureArgs[6]=badSource;const failure=await runPty(helper,failureArgs,root);assert.notEqual(failure.exitCode,0);assert.match(failure.output,/INVALID_CPP/);
});
test('packaged C++ output helper is bound to source, binary and toolchain receipt',{skip:process.platform!=='darwin'},async t=>{
 const root=await mkdtemp('/private/tmp/ynx-cpp-fd-package-');t.after(()=>rm(root,{recursive:true,force:true}));
 const source=join(root,'source.c'),output=join(root,'runtime/backend/ynx-cpp-output-fd');await copyFile(helperSource,source);
 await buildProcessHelper({source,output});const copied=join(root,'copy');await cp(join(root,'runtime'),copied,{recursive:true});const packaged=join(copied,'backend/ynx-cpp-output-fd');
 const receipt=await verifyProcessHelper({source,output:packaged});assert.match(receipt.sha256,/^[a-f0-9]{64}$/);
 const original=await readFile(source);await writeFile(source,Buffer.concat([original,Buffer.from('\n/* changed */\n')]));await assert.rejects(verifyProcessHelper({source,output:packaged}),/source is stale/);
 await writeFile(source,original);await writeFile(packaged,'changed binary');await assert.rejects(verifyProcessHelper({source,output:packaged}),/binary differs/);
});
