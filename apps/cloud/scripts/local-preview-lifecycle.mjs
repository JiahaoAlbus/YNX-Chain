// Isolated launcher lifecycle, including a first start with no user actions.
// The only process signaled is the child we just created with --local-qa.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,writeFile,lstat} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

const app=process.argv[2];
if(process.platform!=='darwin'||!isAbsolute(app??''))throw Error('Supply absolute Mac preview bundle path');
const run=await mkdtemp('/private/tmp/ynx-cloud-lifecycle-');
const root=join(run,'YNX Cloud Local Preview-v1');
console.log('Preview lifecycle root',run);
const wait=(ms)=>delay(ms,[],{ref:false});
async function session({abrupt=false,reject=false}={}){
  const child=spawn(join(app,'Contents/MacOS/CloudPreview'),['--local-qa',run],{stdio:['pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin',TMPDIR:run}});
  const closed=once(child,'close');
  const binding=randomBytes(32);
  child.stdin.write(binding);
  const lines=createInterface({input:child.stdout});
  try{
    const [ready]=await Promise.race([once(lines,'line'),closed.then(()=>[]),wait(20000)]);
    if(reject){
      assert.ok(!ready,'unexpected user directory must not start a service');
      const [code]=await closed;
      assert.equal(code,1);
      return;
    }
    assert.ok(ready,'the unmodified workspace did not open');
    const url=new URL(ready);
    assert.ok(url.hostname==='127.0.0.1'&&url.protocol==='http:'&&url.pathname==='/cloud/');
    const read=()=>fetch(url,{redirect:'error',headers:{Cookie:'ynx_cloud_local='+binding.toString('hex'),Connection:'close'},signal:AbortSignal.timeout(2000)});
    const page=await read();
    assert.equal(page.status,200);
    await page.arrayBuffer();
    if(abrupt){
      // No user writes or previous service. Simulate loss of this QA parent.
      assert.ok(child.kill('SIGTERM'));
    }else child.stdin.end('quit\n');
    const [code,signal]=await Promise.race([closed,wait(16000)]);
    if(abrupt)assert.equal(signal,'SIGTERM');else assert.equal(code,0);
    for(let i=0;i<80;i++){
      try{
        const response=await fetch(url,{redirect:'error',headers:{Connection:'close'},signal:AbortSignal.timeout(1200)});
        await response.arrayBuffer();
      }catch(error){
        if(error.cause?.code==='ECONNREFUSED')return;
      }
      await delay(75);
    }
    assert.fail('local service still accepted requests after launcher exit');
  }finally{
    lines.close();
    if(!child.stdin.destroyed&&!child.stdin.writableEnded)child.stdin.end('quit\n');
  }
}
await session();
console.log('PASS untouched first start and close');
await session({abrupt:true});
console.log('PASS empty workspace reopen and automatic shutdown after launcher loss');
await session();
console.log('PASS original data lock released and clean third start');
const marker=join(root,'LOCAL-PREVIEW');
assert.ok((await lstat(marker)).isFile());
const original=await readFile(marker);
await writeFile(join(run,'original-marker'),original,{flag:'wx'});
await writeFile(marker,'TEST unexpected state marker\n');
await session({reject:true});
assert.equal(await readFile(marker,'utf8'),'TEST unexpected state marker\n');
console.log('PASS unrecognized test directory preserved and refused');
