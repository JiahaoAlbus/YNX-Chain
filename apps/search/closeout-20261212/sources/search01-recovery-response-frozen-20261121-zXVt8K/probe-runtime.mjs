import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const out=dirname(fileURLToPath(import.meta.url));
const root='/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/23-search';
const before='/Volumes/YNX_ARCHIVE_VOLUME/YNX-large-work/coordination-v5-20261031/owners/P05/search01-old-backup-before-20261121-e619j755';
const current=join(before,'isolated-index.json'),manifest=join(before,'backup-before-removal/manifest.json');
const backupData=join(before,'backup-before-removal/search-index-v4.json');
const execute=promisify(execFile),runs=[],observations=[];
const env={PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR};
const hash=b=>createHash('sha256').update(b).digest('hex');
const write=async(name,data)=>writeFile(join(out,name+'.json'),JSON.stringify(data,null,2)+'\n');
const originalHash=hash(await readFile(current)),backupHash=hash(await readFile(backupData));
async function cli(name,args,expected=0){
 let result;
 try{const value=await execute(process.execPath,[join(root,'apps/search/scripts/recovery.mjs'),...args],{cwd:root,env});result={exit:0,...value};}
 catch(error){result={exit:error.code,stdout:error.stdout,stderr:error.stderr};}
 await write(name,result);assert.equal(result.exit,expected);return result.exit===0?JSON.parse(result.stdout):JSON.parse(result.stderr);
}
async function withService(name,path,check){
 const code=`const{server,store}=await import('./src/server.js');server.listen(0,'127.0.0.1',()=>process.send({port:server.address().port}));process.on('SIGTERM',()=>{server.closeAllConnections();server.close(async()=>{await store.queue;process.exit(0)})});`;
 const child=spawn(process.execPath,['--input-type=module','-e',code],{cwd:join(root,'apps/search'),env:{...env,YNX_SEARCH_DATA_PATH:path,YNX_SEARCH_STRUCTURED_LOGS:'off'},stdio:['ignore','ignore','pipe','ipc']});
 let stderr='';child.stderr.on('data',data=>stderr+=data);
 const exited=new Promise(resolve=>child.once('exit',resolve));
 const record={name,pid:child.pid};runs.push(record);
 try{
  const {port}=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('startup timeout')),10000);child.once('message',m=>{clearTimeout(timer);resolve(m)});child.once('exit',code=>{clearTimeout(timer);reject(new Error('startup exit '+code+': '+stderr))})});
  const origin='http://127.0.0.1:'+port;
  const get=async(route,label)=>{const response=await fetch(origin+route);const data=await response.json();await write(name+'-'+label,{httpStatus:response.status,cacheControl:response.headers.get('cache-control'),body:data});assert.equal(response.status,200);return data;};
  await check(get);
 }finally{child.kill('SIGTERM');record.exit=await exited;assert.equal(record.exit,0);await write('PROCESSES',runs);}
}
await cli('unbound-recovery-rejected',['restore','--manifest',manifest,'--destination',join(out,'unbound.json')],1);
for(const action of ['restore','reindex']){
 const destination=join(out,action+'-runtime.json');
 const result=await cli(action,[''+action,'--manifest',manifest,'--destination',destination,'--current-index',current]);
 assert.equal(result.archiveOnly,false);assert.equal(result.snapshotReady,true);assert.equal(result.runtimeReady,false);
 for(const phase of ['start','restart'])await withService(action+'-'+phase,destination,async get=>{
  const query=await get('/api/search?q=amberrollback','query'),status=await get('/api/index/status','status');
  assert.equal(query.total,0);assert.equal(status.sources.length,1);assert.equal(status.sources[0].documentCount,0);
  observations.push({action,phase,total:query.total,sourceCount:status.sources.length,documents:status.sources[0].documentCount});
 });
}
const archive=join(out,'historical-archive-only.json');
const archived=await cli('explicit-archive',['restore','--manifest',manifest,'--destination',archive,'--archive-only','true']);
assert.equal(archived.archiveOnly,true);assert.equal(archived.runtimeReady,false);assert.equal(hash(await readFile(archive)),backupHash);
assert.equal(hash(await readFile(current)),originalHash);assert.equal(hash(await readFile(backupData)),backupHash);
await write('RESULT',{status:'PASS_CURRENT_BOUND_RECOVERY_AND_HTTP_RESTART',observations,
 originalLatestIndexUnchanged:true,originalBackupUnchanged:true,archiveExactBytes:true,archiveNeverActivated:true,
 beforeEvidence:join(before,'RESULT.json'),actualEntry:'original recovery CLI and original server.js numeric loopback',
 originalAuthority:current,publicWrites:0,externalSourceRights:'NOT_SUPPLIED',visibleGUI:false,
 requirement:'quiesce current index/case writes throughout candidate creation and cutover; candidate success is not public deployment'});
console.log(JSON.stringify({status:'PASS_CURRENT_BOUND_RECOVERY_AND_HTTP_RESTART',observations,processes:runs}));
