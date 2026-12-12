import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {createNativeResourceProbe} from './native-resource-probe.mjs';
import {validateNativeResourceSample} from './native-resource-sample.mjs';
import {ownedProcessSet,ownedProcessSetFromNative} from './owned-process-set.mjs';

// One private stable process family; no Go, ports, application state or UI.
export function assertControlledWorkerExit(job) {
  if(job?.exited!==true||job.code!==0||job.signal!==null)throw Error(`private family worker exit is not qualified: ${JSON.stringify(job)}`);
}
// The stop send is not complete until its callback confirms delivery. A
// timeout seals an unresolved delivery as unknown so a late callback cannot
// change the evidence after the cleanup receipt has been written.
export function createStopRequester(job,result,fail) {
  let started=false,settled=false,resolveDelivery;
  const delivery=new Promise(resolve=>{resolveDelivery=resolve});
  const onDisconnect=()=>settle('failed','private worker IPC disconnected before stop delivery');
  function settle(status,message){
    if(settled)return;
    settled=true;
    job?.removeListener?.('disconnect',onDisconnect);
    result.stopDelivery=status;
    if(message)fail(message);
    resolveDelivery(status);
  }
  function requestStop(){
    if(started||settled)return;
    started=true;
    if(!job?.connected){settle('failed','private worker IPC unavailable for stop');return}
    result.stopRequested=true;
    result.stopDelivery='pending';
    job.once('disconnect',onDisconnect);
    try{job.send({type:'stop'},error=>error?settle('failed','private worker stop IPC: '+error.message):settle('delivered'))}
    catch(error){settle('failed','private worker stop IPC: '+error.message)}
  }
  function expire(){settle('unknown','private worker stop delivery unresolved')}
  return {requestStop,delivery,expire};
}
// Both events share the caller's existing cleanup deadline; neither callback
// completion nor worker close alone permits qualification.
export async function waitStopSettlement(jobClosed,delivery,timeoutMs) {
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<0||timeoutMs>15000)throw Error('invalid private cleanup deadline');
  let timer;
  try{
    return await Promise.race([
      Promise.all([jobClosed,delivery]).then(([,status])=>({completed:true,delivery:status})),
      new Promise(resolve=>{timer=setTimeout(()=>resolve({completed:false,delivery:null}),timeoutMs)}),
    ]);
  }finally{clearTimeout(timer)}
}
// Keep the actual parent's IPC transitions testable without spawning a worker.
// A prior failure remains terminal even if later messages appear valid.
export function receiveControlledFamilyMessage(result,message,fail) {
  const reject=reason=>{fail(reason);return {error:Error(reason)}};
  if(!result||typeof result!=='object')return reject('private family state unavailable');
  if(result.firstCause!==null&&result.firstCause!==undefined)return {error:Error('private family already failed')};
  if(message?.type==='child'){
    if(!Array.isArray(result.children)||result.familyReady||result.stopRequested||!Number.isSafeInteger(message.pid)||message.pid<=1||typeof message.group!=='boolean'||result.children.some(c=>c.pid===message.pid)||result.children.length>=2)return reject('invalid private child registration');
    result.children.push({pid:message.pid,group:message.group});
  }else if(message?.type==='error'){
    return reject(typeof message.message==='string'&&message.message?message.message:'private worker error');
  }else if(message?.type==='ready'){
    if(result.familyReady||result.stopRequested||!Array.isArray(result.children)||result.children.length!==2||result.children.filter(c=>c.group).length!==1)return reject('invalid private family readiness');
    result.familyReady=true;
    return {ready:true};
  }else if(message?.type==='stopped'){
    if(!result.familyReady||!result.stopRequested||result.stopAck!==null)return reject('unexpected private family stop acknowledgement');
    result.stopAck=message;
  }
  return {};
}
// The fixed fixture is exactly a launcher, a detached worker and two worker
// children. Agreement on a smaller or larger set cannot qualify the sample.
export function assertControlledFamilyObserved(launcherPID,jobPID,children,nativeOwned,psOwned,nativeRows,psRows) {
  if(!Number.isSafeInteger(launcherPID)||launcherPID<=1||!Number.isSafeInteger(jobPID)||jobPID<=1||launcherPID===jobPID||!Array.isArray(children)||children.length!==2)throw Error('invalid controlled family registration');
  const expected=new Set([launcherPID,jobPID]);
  for(const child of children){
    if(!Number.isSafeInteger(child?.pid)||child.pid<=1||typeof child.group!=='boolean'||expected.has(child.pid))throw Error('invalid controlled child registration');
    expected.add(child.pid);
  }
  if(children.filter(c=>c.group).length!==1)throw Error('controlled family requires one detached child');
  for(const observed of [nativeOwned,psOwned]){
    if(!Array.isArray(observed)||observed.length!==4||new Set(observed).size!==4||observed.some(pid=>!Number.isSafeInteger(pid)||!expected.has(pid)))throw Error('controlled family observation does not match registered PIDs');
  }
  if(!Array.isArray(nativeRows)||!(psRows instanceof Map))throw Error('controlled family identity rows unavailable');
  for(const pid of expected){
    const rows=nativeRows.filter(row=>row?.pid===pid), ps=psRows.get(pid);
    if(rows.length!==1||!ps||![rows[0].parent,rows[0].group,ps.parent,ps.group].every(value=>Number.isSafeInteger(value)&&value>=0)||rows[0].parent!==ps.parent||rows[0].group!==ps.group)throw Error('controlled family native/ps identity mismatch');
    if(pid===jobPID&&(ps.parent!==launcherPID||ps.group!==jobPID))throw Error('controlled worker relationship mismatch');
    const child=children.find(item=>item.pid===pid);
    if(child&&(ps.parent!==jobPID||ps.group!==(child.group?child.pid:jobPID)))throw Error('controlled child relationship mismatch');
  }
}
// Qualification is based on the worker's observed child close events, an IPC
// acknowledgement, the worker's own exit, and independent absence checks.
// A missing observation is not evidence of cleanup.
export function assertControlledFamilyStop(result) {
  const children=result?.children, ack=result?.stopAck;
  if(result?.familyReady!==true||result?.stopRequested!==true||result?.stopDelivery!=='delivered'||!Array.isArray(children)||children.length!==2||ack?.type!=='stopped'||!Array.isArray(ack.children)||ack.children.length!==2)throw Error('private family stop observations are incomplete');
  const seen=new Set();
  for(const child of children){
    if(!Number.isSafeInteger(child?.pid)||child.pid<=1||typeof child.group!=='boolean'||seen.has(child.pid))throw Error('private family child registration is invalid');
    seen.add(child.pid);
  }
  if(children.filter(c=>c.group).length!==1)throw Error('private family requires one detached child');
  const acknowledged=new Set();
  for(const child of ack.children){
    const original=children.find(c=>c.pid===child?.pid);
    if(!original||acknowledged.has(child.pid)||child.group!==original.group||child.closed!==true||child.code!==0||child.signal!==null||child.early!==false)throw Error('private family child close was not qualified');
    acknowledged.add(child.pid);
  }
  assertControlledWorkerExit(result.job);
  if(result.groupGone!==true||result.childrenGone!==true)throw Error('owned cleanup incomplete or unknown');
}
const isMain=process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(isMain&&process.argv[2]==='--worker'){
  if(!process.send)throw Error('private worker requires parent IPC');
  const children=[];
  let closing=false,ready=false,stopping;
  const send=message=>new Promise((resolve,reject)=>{
    if(!process.connected)return reject(Error('private worker IPC unavailable'));
    process.send(message,error=>error?reject(error):resolve());
  });
  const stop=(requested)=>{
    if(stopping)return stopping;
    closing=true;
    stopping=(async()=>{
      const closed=await Promise.all(children.map(c=>c.closed));
      if(!requested||!ready||closed.length!==2||closed.some(c=>c.early||c.code!==0||c.signal!==null))throw Error('private family did not stop cleanly');
      await send({type:'stopped',children:closed});
    })().catch(error=>{console.error('private worker cleanup: '+error.message);process.exitCode=1}).finally(()=>{if(process.connected)process.disconnect()});
    return stopping;
  };
  process.on('message',m=>{if(m?.type==='stop')void stop(true)});
  process.on('SIGTERM',()=>{process.exitCode=1;void stop(false)});
  process.on('disconnect',()=>{if(!closing){process.exitCode=1;void stop(false)}});
  try{
    for(const detached of [false,true]){
      if(closing)break;
      // The bounded private children exit naturally; no bare PID or group is
      // signalled by either process.  Early exit before stop is a failure.
      const child=spawn('/bin/sleep',['8'],{detached,stdio:'ignore'});
      const row={pid:child.pid,group:detached,early:false};children.push(row);
      child.once('exit',()=>{if(!closing)row.early=true});
      row.closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({pid:row.pid,group:row.group,closed:true,code,signal,early:row.early||!closing})));
      await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});
      await send({type:'child',pid:child.pid,group:detached});
    }
    if(!closing){ready=true;await send({type:'ready'})}
  }catch(e){process.exitCode=1;try{await send({type:'error',message:e.message})}catch{}await stop(false)}
}else if(isMain){
  const args=process.argv.slice(2),value=key=>{const i=args.indexOf(key);return i<0?undefined:args[i+1]};
  const binary=path.resolve(value('--binary')??'artifacts/chain-performance-20261017/ynx-consensus-perf-host-owned-v2');
  const caps={activeMs:45000,cleanupMs:15000,ownedRSSBytes:400*1024*1024,threadsWithControlReserve:320,probeMs:1500,probeBytes:1024*1024};
  if(value('--active-ms')!==undefined){const active=Number(value('--active-ms'));if(!Number.isInteger(active)||active<1||active>caps.activeMs)throw Error('active time can only be reduced');caps.activeMs=active;}
  if(!args.includes('--execute')){
    console.log(JSON.stringify({status:'prepared_only_no_processes_started',binary,caps,requires:'fresh Root tiny-native grant; new binary SHA via --sha256; exclusive --output; native pressure1; stable owned family/ps differential and cleanup'}));
  }else{
    const output=value('--output'),expected=value('--sha256');
    if(process.platform!=='darwin'||!output||fs.existsSync(output)||!/^[0-9a-f]{64}$/.test(expected??''))throw Error('new output and exact candidate SHA required on macOS');
    const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    if(hash(binary)!==expected)throw Error('candidate binary pin mismatch');
    const old='artifacts/chain-performance-20261017/ynx-consensus-perf-host-pressure';
    if(hash(old)!=='3025b7f5bac1220e18cac1e9e14051553d918348df07873f392f33c700ba3cc6')throw Error('old frozen binary changed');
    const started=Date.now(),probe=createNativeResourceProbe(binary),exec=promisify(execFile);
    const result={startedAt:new Date().toISOString(),launcher:process.pid,binary,sha256:expected,caps,firstCause:null,probes:probe.records,children:[],checks:[],peakRSS:0,peakThreads:0,familyReady:false,stopRequested:false,stopDelivery:'not_requested',stopAck:null,groupGone:null,childrenGone:null};
    let job,jobClosed,deadline,stopControl;
    const fail=e=>result.firstCause??=String(e);
    const gone=id=>{try{process.kill(id,0);return false}catch(e){if(e.code==='ESRCH')return true;fail('private family absence unknown: '+e.message);return null}};
    const requestStop=()=>stopControl?.requestStop();
    const charge=s=>{
      result.peakRSS=Math.max(result.peakRSS,s.rssWithControlReserveBytes);
      result.peakThreads=Math.max(result.peakThreads,s.threadsWithControlReserve);
      if(result.peakRSS>caps.ownedRSSBytes||result.peakThreads>caps.threadsWithControlReserve)throw Error('original owned resource cap exceeded');
    };
    try{
      deadline=setTimeout(()=>{fail('45s active deadline');requestStop()},caps.activeMs);
      const first=await probe.run(['--full',String(process.pid)]);
      result.preflight=JSON.parse(first.stdout);
      charge(result.preflight);
      validateNativeResourceSample(result.preflight,process.pid,{expectedPIDs:[process.pid]});
      job=spawn(process.execPath,[fileURLToPath(import.meta.url),'--worker'],{detached:true,stdio:['ignore','ignore','pipe','ipc']});
      result.job={pid:job.pid??null,exited:false,stderr:''};
      stopControl=createStopRequester(job,result,fail);
      job.stderr.on('data',data=>{if(Buffer.byteLength(result.job.stderr)+data.length>65536){fail('private worker stderr bound');requestStop()}else result.job.stderr+=data.toString()});
      job.on('error',error=>fail('private worker process: '+error.message));
      jobClosed=new Promise(resolve=>job.once('close',(code,signal)=>{Object.assign(result.job,{exited:true,code,signal});resolve()}));
      await new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(Error('private family readiness deadline')),3000);
        const finish=fn=>v=>{clearTimeout(timeout);fn(v)};
        job.once('error',finish(reject));job.once('close',()=>finish(reject)(Error('private family exited before readiness')));
        job.on('message',m=>{
          const event=receiveControlledFamilyMessage(result,m,fail);
          if(event.error)finish(reject)(event.error);
          else if(event.ready)finish(resolve)();
        });
      });
      const raw=await probe.run(['--owned-full',String(process.pid),String(job.pid)]);
      result.nativeRaw=raw.stdout;result.native=JSON.parse(raw.stdout);charge(result.native);
      const nativeOwned=ownedProcessSetFromNative(result.native,process.pid,job.pid);
      const ps=await exec('/bin/ps',['-axo','pid=,ppid=,pgid='],{timeout:1500,maxBuffer:1024*1024,killSignal:'SIGKILL'});
      result.psRaw=ps.stdout;
      const psOwned=ownedProcessSet(ps.stdout,process.pid,job.pid);
      const psRows=new Map(ps.stdout.trim().split('\n').map(line=>line.trim().split(/\s+/).map(Number)).map(([pid,parent,group])=>[pid,{parent,group}]));
      assertControlledFamilyObserved(process.pid,job.pid,result.children,nativeOwned,psOwned,result.native.inventory.rows,psRows);
      result.checks.push({kind:'real_stable_family_native_ps_identity_equivalence',nativeOwned,psOwned,passed:true});
      const psIDs=new Set(psRows.keys()),nativeIDs=new Set(result.native.inventory.rows.map(r=>r.pid));
      result.hostDifference={onlyNative:[...nativeIDs].filter(p=>!psIDs.has(p)),onlyPs:[...psIDs].filter(p=>!nativeIDs.has(p)),interpretation:'Sequential host observations; differences outside the controlled family are retained, not declared atomic equality.'};
      for(const mutate of [s=>delete s.inventory,s=>s.inventory.complete=false,s=>{s.inventory.rows=s.inventory.rows.filter(r=>r.pid!==job.pid);s.host.processCount--},s=>s.processes.pop(),s=>s.processes.find(p=>p.pid===job.pid).readable=false,s=>s.forkProbe.available=false,s=>s.memoryPressure.dispatchLevel=2]){
        const s=structuredClone(result.native);mutate(s);let refused=false;try{ownedProcessSetFromNative(s,process.pid,job.pid)}catch{refused=true}if(!refused)throw Error('mutated native fault was admitted');
      }
      result.checks.push({kind:'seven_fault_mutations_of_actual_native_sample',passed:true});
    }catch(e){fail(e.message)}finally{
      clearTimeout(deadline);await probe.stop();
      // Only the private worker coordinates its children.  Do not signal a
      // numerical PID/PGID whose original process may already have exited.
      if(job){
        const cleanupStarted=Date.now();
        requestStop();
        let settled;
        try{settled=await waitStopSettlement(jobClosed,stopControl.delivery,Math.max(0,caps.cleanupMs-(Date.now()-cleanupStarted)))}
        catch(error){fail('private family cleanup settlement: '+error.message);settled={completed:false,delivery:null}}
        if(!settled.completed){
          fail('private family cleanup deadline');
          stopControl.expire();
          // Disconnect/unref only releases our handles; it does not signal a
          // possibly reused process identity.  Residual state remains unknown.
          if(job.connected)try{job.disconnect()}catch(e){fail(e.message)}
          job.stderr.destroy();job.unref();
        }else{
          // Signal 0 only observes absence; a denied check remains UNKNOWN.
          // Never extend the original cleanup deadline or signal a stale PID.
          do{
            result.groupGone=gone(-job.pid);
            if(result.familyReady&&result.children.length===2){
              const observations=result.children.flatMap(c=>c.group?[gone(c.pid),gone(-c.pid)]:[gone(c.pid)]);
              result.childrenGone=observations.includes(null)?null:observations.every(v=>v===true);
            }
            if(result.groupGone===null||result.childrenGone===null||(result.groupGone===true&&result.childrenGone===true))break;
            if(Date.now()-cleanupStarted>=caps.cleanupMs)break;
            await delay(Math.min(50,Math.max(1,caps.cleanupMs-(Date.now()-cleanupStarted))));
          }while(Date.now()-cleanupStarted<caps.cleanupMs);
        }
      }
      try{assertControlledFamilyStop(result)}catch(e){fail(e.message)}
      result.elapsedMs=Date.now()-started;
      fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify({firstCause:result.firstCause,launcher:result.launcher,job:result.job,children:result.children,familyReady:result.familyReady,stopRequested:result.stopRequested,stopDelivery:result.stopDelivery,stopAck:result.stopAck,peakRSS:result.peakRSS,peakThreads:result.peakThreads,groupGone:result.groupGone,childrenGone:result.childrenGone,elapsedMs:result.elapsedMs}));
      process.exitCode=result.firstCause?1:0;
    }
  }
}
