import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url)),java=process.env.JAVA_HOME;
const host={darwin:'darwin',linux:'linux'}[process.platform];
if(!host||!java)throw Error('Set JAVA_HOME for a host JDK on Darwin or Linux');
const tmp=mkdtempSync(join(tmpdir(),'ynx-public-source-'));
const vm=join(java,'lib/server');
const run=(exe,args)=>execFileSync(exe,args,{cwd:tmp,encoding:'utf8',timeout:30000});
try{
 // The only class method present in this host VM is the exact public digest.
 const kt=readFileSync(join(root,'android/src/main/java/com/ynx/wallet/pq/NativeSecure43.kt'),'utf8');
 const body='MessageDigest.getInstance("SHA-256").digest(bytes)';
 assert(kt.includes('@JvmStatic fun digest(bytes: ByteArray): ByteArray = '+body+'\n'));
 writeFileSync(join(tmp,'NativeSecure43.java'),'package com.ynx.wallet.pq; import java.security.MessageDigest; '+
   'final class NativeSecure43 {static byte[] digest(byte[] bytes) throws Exception {return '+body+';}}');
 run(join(java,'bin/javac'),['-d',tmp,'NativeSecure43.java']);
 run('clang++',['-std=c++17','-pthread','-Wall','-Wextra','-Werror','-ffunction-sections','-fdata-sections',
   '-I',join(root,'native'),'-I',join(java,'include'),'-I',join(java,'include',host),
   join(root,'test/android-source-digest/digest.cpp'),join(root,'android/src/main/cpp/OS43Android.cpp'),
   host==='darwin'?'-Wl,-dead_strip':'-Wl,--gc-sections','-L',vm,'-ljvm','-Wl,-rpath,'+vm,'-o','digest']);
 const b=Buffer.alloc(8388608);
 for(let i=0;i<b.length;i++)b[i]=i*41+Math.floor(i/251);
 const expected=[1,159,8192,98304,98305,196608,393216,2097152,8388608,98305].map(n=>
   n+' '+createHash('sha256').update(b.subarray(0,n)).digest('hex'));
 assert.deepEqual(run(join(tmp,'digest'),[tmp]).trim().split('\n'),[...expected,...expected]);
 console.log('PASS JNI Source SHA-256: attached + detached, 20 exact digests, empty/oversize/oversize Member refused');
}finally{rmSync(tmp,{recursive:true,force:true});}
