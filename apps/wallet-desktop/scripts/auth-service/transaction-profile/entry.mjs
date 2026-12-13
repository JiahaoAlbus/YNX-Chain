// The protected daemon measures this complete graph and checks its parent
// connection before and after EVERY exchange. No caller path or plugin.
import {profileChannel} from './channel.mjs';
import {check} from './ledger.mjs';
import {root} from './selection.mjs';
import {request,refused} from './wire.mjs';
import {fstatSync,realpathSync} from 'node:fs';
import {join} from 'node:path';

export async function serve(){
 const runtime=join(root,'runtime');
 check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()!==0&&process.getuid()===process.geteuid()&&
   realpathSync.native(process.execPath)===join(runtime,'node')&&process.cwd()==='/'&&process.argv.length===2&&
   process.argv[1]===join(runtime,'service.mjs')&&process.execArgv.join(' ')==='--no-global-search-paths --no-addons'&&
   Object.keys(process.env).every(k=>k==='LANG'||k==='TZ')&&process.env.LANG==='C'&&process.env.TZ==='UTC'&&
   fstatSync(0).isFIFO()&&fstatSync(1).isFIFO(),'PQ_PROFILE_LAUNCH');
 const channel=profileChannel();
 let list=[],size=0,max=16777216,done=false;
 try{
  for await(const chunk of process.stdin){
   check(!done&&Buffer.isBuffer(chunk)&&chunk.length>0&&chunk.length<=max-size,'PQ_PROFILE_PIPE_LIMIT');
   size+=chunk.length;list.push(chunk);
   const end=chunk.indexOf(10);
   if(end===-1)continue;
   check(end===chunk.length-1,'PQ_PROFILE_PIPE_OVERLAP');
   let result;
   try{
     const q=request(Buffer.concat(list,size));
     result=await channel.handle(q);
     done=q.kind==='publish'||q.kind==='release';
   }catch{
     // No secrets, callback contents, signer response or service internals
     // leave this process on failure. The profile is never opened again.
     channel.close();result=refused();done=true;
   }
   max=1024;list=[];size=0;
   await new Promise((resolve,reject)=>process.stdout.write(result,e=>e?reject(e):resolve()));
   // Remain alive while the parent verifies the response and awaits EOF.
  }
  check(done&&size===0,'PQ_PROFILE_LOST_CHANNEL');
 }finally{channel.close();}
}
