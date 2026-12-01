import { createReadStream } from 'node:fs';
import { createServer } from 'node:net';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFile, realpath, lstat, chmod, unlink } from 'node:fs/promises';
import { join, resolve, relative, dirname, isAbsolute, sep } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { StringDecoder } from 'node:string_decoder';
import { loadSealedDebugPty } from './local-debug-session.mjs';
import { TextDecoder } from 'node:util';
export function observeJsDebugRpcInput(stream,receive,fail){
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});let failed=false;
 const decode=(bytes,options)=>{if(failed)return;let text;try{text=decoder.decode(bytes,options);}catch(error){failed=true;fail(Error('Invalid UTF-8 in JavaScript debug RPC.',{cause:error}));return;}try{if(text)receive(text);}catch(error){failed=true;fail(error);}};
 stream.on('data',bytes=>decode(bytes,{stream:true}));stream.once('end',()=>decode());
}
import { assertWorkspacePathIdentity } from './workspace-path-identity.mjs';
const exec = promisify(execFile), MAX_FRAME = 1024 * 1024;
export function createJsDebugRpcQueue(receive, isClosed, fail) {
  let queue=Promise.resolve(),pending=0,bytes=0,failed=false;
  const abort=error=>{if(!failed){failed=true;fail(error);}};
  return line=>{
    if(failed||isClosed())return Promise.resolve();
    const size=Buffer.byteLength(line,'utf8');
    if(pending>=1024||size>MAX_FRAME||bytes+size>MAX_FRAME){abort(Error('JavaScript debug RPC queue exceeded its bound'));return Promise.resolve();}
    pending++;bytes+=size;
    queue=queue.then(async()=>{try{if(!failed&&!isClosed())await receive(JSON.parse(line));}finally{pending--;bytes-=size;}}).catch(abort);
    return queue;
  };
}
export async function prepareConnectedJsLaunch(isClosed, prepare, retire) {
  if (isClosed()) throw Error('JavaScript debug connection closed before preparation');
  const prepared = await prepare();
  if (isClosed()) { await retire(prepared); return undefined; }
  return prepared;
}
export async function acknowledgeJsDebugResult(entry,socket,timeoutMs=5000) {
  entry.resultReceiptPending=true;
  let timer;
  try {
    await Promise.race([new Promise((resolve,reject)=>{
      if(socket.destroyed||socket.writableEnded)return reject(Error('Original JavaScript result receipt was lost'));
      socket.write(JSON.stringify({kind:'result-received',launchId:entry.id})+'\n',error=>error?reject(error):resolve());
    }),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Original JavaScript result receipt is unconfirmed')),timeoutMs);})]);
  } finally {clearTimeout(timer);}
  entry.resultReceiptSent=true;
  if(!entry.resultReceiptConfirmation)entry.resultReceiptPending=false;
}
export function confirmJsDebugResultReceipt(entry,launchId) {
  if(!entry.resultReceiptConfirmation||!entry.resultReceiptPending||!entry.resultReceiptSent||entry.resultReceiptConfirmed||Object.hasOwn(entry,'resultReceiptFailure')||launchId!==entry.id)throw Error('Original JavaScript result receipt confirmation is invalid');
  clearTimeout(entry.resultReceiptTimer);entry.resultReceiptConfirmed=true;entry.resultReceiptPending=false;
}
function announceJsTargetFailure(entry,failure) {
  const socket=entry.launchSocket;
  if(entry.targetFailureNotified||!socket||socket.destroyed||socket.writableEnded)return;
  socket.write(JSON.stringify({kind:'notice',message:'Original JavaScript target or output could not be confirmed: '+failure.slice(0,512)})+'\n');
  entry.targetFailureNotified=true;
}
// This handles the original guardian's result on its authenticated channel.
// The receipt is in-memory evidence; retirement still requires cleanup.
export async function receiveJsGuardianResult(entry,message,socket,retire,{confirmationTimeoutMs=5000}={}) {
  if(message.op==='result-receipt-confirmed'){
    confirmJsDebugResultReceipt(entry,message.launchId);
    if(!entry.outputFence||entry.outputFence.complete()||entry.targetExit?.error){if(entry.outputFence?.complete())entry.outputFlow.releaseAfterFence();await retire(entry);}return;
  }
  if(message.op==='target-output-pending'&&entry.outputFence&&!entry.targetExit&&!entry.outputPendingNotified){entry.outputPendingNotified=true;if(!entry.launchSocket.destroyed&&!entry.launchSocket.writableEnded)entry.launchSocket.write(JSON.stringify({kind:'notice',message:'The program exited; waiting for its original output streams to close. You may stop the session.'})+'\n');return;}
  if(message.op!=='target-exit'||entry.targetExit)throw Error('Invalid guardian result');
  if(message.error!==undefined&&(typeof message.error!=='string'||!message.error||message.error.length>4096))throw Error('Invalid guardian error');
  // Older guardians report spawn error before the original child close. Keep
  // the first cause, but do not treat that preliminary event as an exit.
  if(message.error&&!Object.hasOwn(message,'code')){if(entry.targetFailure)throw Error('Duplicate guardian error');entry.targetFailure=message.error;announceJsTargetFailure(entry,message.error);return;}
  const failure=entry.targetFailure||message.error,validCode=message.code===null||Number.isInteger(message.code)&&message.code>=0&&message.code<=255;
  if(!Object.hasOwn(message,'code')||!validCode&&!(failure&&Number.isInteger(message.code)&&message.code<0&&message.code>=-2147483648))throw Error('Invalid guardian exit code');
  if(!(message.signal===null||typeof message.signal==='string'&&/^SIG[A-Z0-9]{1,16}$/.test(message.signal)))throw Error('Invalid guardian exit signal');
  if(message.error&&!entry.targetFailure)entry.targetFailure=message.error;
  entry.targetExit={code:validCode?message.code:null,signal:message.signal,...(failure?{error:true}:{})};
  if(entry.resultReceipt){
    try {await acknowledgeJsDebugResult(entry,socket);} catch(error) {if(!Object.hasOwn(entry,'resultReceiptFailure'))entry.resultReceiptFailure=error;throw error;}
    if(entry.resultReceiptConfirmation){entry.resultReceiptTimer=setTimeout(()=>{if(!entry.resultReceiptPending)return;if(!Object.hasOwn(entry,'resultReceiptFailure'))entry.resultReceiptFailure=Error('Original JavaScript result receipt confirmation timed out');socket.destroy();},confirmationTimeoutMs);entry.resultReceiptTimer.unref?.();}
  }
  if(failure)announceJsTargetFailure(entry,failure);
  if(!entry.resultReceiptPending&&(!entry.outputFence||entry.outputFence.complete()||failure)){if(entry.outputFence?.complete())entry.outputFlow.releaseAfterFence();await retire(entry);}
}
// Shutdown must observe requests already in flight. A timeout
// is unconfirmed cleanup, not evidence that the operation stopped.
export function createJsPreparationTracker() {
 const pending=new Set();
 return {
  track(operation){pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;},
  async wait(timeoutMs){if(!pending.size)return;let timer;try{await Promise.race([Promise.allSettled([...pending]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('JavaScript request cleanup is unconfirmed.')),timeoutMs);})]);}finally{clearTimeout(timer);}},
 };
}
// Record the requested identity before asynchronous source checks. Only a
// failure observed before prepare() is called proves no allocation was made.
export async function withJsPreparationIdentity(requestedId, launches, retired, preparingIds, operation) {
  const id = requestedId === undefined ? randomUUID() : requestedId;
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) || launches.has(id) || retired.has(id) || preparingIds.has(id)) throw Error('JavaScript launch identity is invalid or already used');
  // Preflight itself is asynchronous; reserve capacity before it starts.
  // An identity already published in launches is counted only once.
  if (launches.size + [...preparingIds].filter(value => !launches.has(value)).length >= 8) {
    retired.add(id); if (retired.size > 256) retired.delete(retired.values().next().value);
    throw Error('JavaScript debug session admission is unavailable');
  }
  let dispatched = false; preparingIds.add(id);
  try { return await operation(id, () => { dispatched = true; }); }
  catch (error) {
    if (!dispatched) { retired.add(id); if (retired.size > 256) retired.delete(retired.values().next().value); }
    throw error;
  } finally { preparingIds.delete(id); }
}
export async function reserveJsDebugPort(allocate, unavailable, release, create = port => port) {
  const port = await allocate();
  if (unavailable()) { release(port); throw Error('JavaScript debug session admission is unavailable'); }
  return create(port);
}
export function beginJsDebugPreparation({stopped,faulted,launches,preparing,leased,consoleMode},markDispatched) {
  if(stopped||faulted||launches+preparing>=8||leased>=32)throw Error('JavaScript debug session admission is unavailable');
  if(!['internalConsole','integratedTerminal'].includes(consoleMode))throw Error('External JavaScript terminals are not supported by the local sandbox');
  markDispatched();
}
export function assertJsDebugLaunchActive(isClosed, entry, unavailable = () => false) {
  if (isClosed() || entry.stopping) throw Error('JavaScript debug connection closed before target launch');
  if (unavailable()) throw Error('JavaScript debug session admission is unavailable');
}
export function createJsDebugOutputFlow(entry, socket) {
  let paused=false,disposed=false;
  const active=()=>!disposed&&!socket.destroyed&&!socket.writableEnded&&!entry.closed&&!entry.stopping;
  const sources=()=>entry.consoleMode==='integratedTerminal'?[entry.child]:[entry.child.stdout,entry.child.stderr];
  const onDrain=()=>{
    paused=false;
    if(!active())return;
    try { for(const source of sources())source.resume(); } catch { socket.destroy(); }
  };
  const dispose=()=>{if(disposed)return;disposed=true;socket.off('drain',onDrain);socket.off('close',dispose);};
  socket.once('close',dispose);
  return {
    write(stream,data) {
      if(!active())return;
      try {
        const writable=socket.write(JSON.stringify({kind:'output',stream,data:Buffer.from(data).toString('base64')})+'\n');
        if(!writable&&!paused){paused=true;for(const source of sources())source.pause();socket.once('drain',onDrain);}
      } catch { socket.destroy(); }
    },
    // After both fenced streams have ended, only the guardian's pipe EOFs
    // remain. Resume those pipes so its close can be observed even if the
    // client socket is still draining already-enqueued output.
    releaseAfterFence() { if(!paused||!active())return;paused=false;socket.off('drain',onDrain);try{for(const source of sources())source.resume();}catch{socket.destroy();} },
    dispose,
  };
}
export function createJsDebugOutputFence(token, output, complete) {
  if(!/^[a-f0-9]{64}$/.test(token||''))throw Error('Invalid JavaScript output fence');
  const states=Object.fromEntries(['stdout','stderr'].map(stream=>[stream,{marker:Buffer.from(`\0YNX-JS-${token}-${stream}\0`),buffer:Buffer.alloc(0),seen:false}]));
  return {
    write(stream,chunk) {
      const state=states[stream];if(!state||state.seen)throw Error('Unexpected JavaScript output after its fence');
      const bytes=Buffer.concat([state.buffer,Buffer.from(chunk)]),at=bytes.indexOf(state.marker);
      if(at>=0){if(at)output(stream,bytes.subarray(0,at));if(at+state.marker.length!==bytes.length)throw Error('Unexpected JavaScript output after its fence');state.buffer=Buffer.alloc(0);state.seen=true;if(states.stdout.seen&&states.stderr.seen)complete();return;}
      let keep=Math.min(bytes.length,state.marker.length-1);
      while(keep>0&&!bytes.subarray(bytes.length-keep).equals(state.marker.subarray(0,keep)))keep--;
      if(bytes.length>keep)output(stream,bytes.subarray(0,bytes.length-keep));state.buffer=keep?Buffer.from(bytes.subarray(bytes.length-keep)):Buffer.alloc(0);
    },
    complete:()=>states.stdout.seen&&states.stderr.seen,
  };
}
export const JS_DEBUG_PINS = Object.freeze({
  'src/extension.js': '06ec7bec3fc7023f09c1ee2ebad2f0e360f62abb5ecc77401a89e4a8fa11b846',
  'src/bootloader.js': 'd5d4ca4d1e87d5840042a4ad93221bae84596d69c459e9c3d3210d77a4401ff2',
  'src/watchdog.js': 'c50e5a44dd4fde57fa2203c03cd29d550ed5e0d24895f23b936610bdf9759394',
});
export const isDebugPathInside = (root,candidate) => { if(typeof root!=='string'||typeof candidate!=='string'||!isAbsolute(root)||!isAbsolute(candidate))return false;const part=relative(root,candidate);return part !== '..' && !part.startsWith('..'+sep) && !isAbsolute(part); };
const inside = isDebugPathInside;
export function decodeJsDebugInput(value) {
  if(typeof value!=='string'||value.length>131072||!/^[A-Za-z0-9+/]*={0,2}$/.test(value))throw Error('Invalid JavaScript target input');
  const bytes=Buffer.from(value,'base64');if(bytes.toString('base64')!==value)throw Error('Invalid JavaScript target input');return bytes;
}
export function writeJsDebugInput(entry, bytes) {
  if(entry.inputEnded)throw Error('JavaScript target input is already closed');
  if(entry.consoleMode==='integratedTerminal') {
    const text=(entry.inputDecoder ||= new StringDecoder('utf8')).write(bytes);
    if(text)entry.child.write(text);return true;
  } else return entry.child.stdin.write(bytes);
}
// An acknowledgement means only that the original pipe accepted the bytes,
// not that the target program consumed them. Never resend an unacknowledged frame.
export function acceptJsDebugInput(entry, bytes, sequence, acknowledge, active) {
  if(entry.consoleMode!=='internalConsole'||!Number.isSafeInteger(sequence)||sequence<1||sequence!==(entry.inputSequence||0)+1||entry.inputPending)throw Error('Invalid JavaScript input sequence');
  entry.inputSequence=sequence;entry.inputPending=sequence;
  const ready=writeJsDebugInput(entry,bytes);
  const complete=()=>{if(entry.inputPending!==sequence)return;entry.inputPending=undefined;if(active()&&!entry.inputEnded)acknowledge(sequence);};
  if(ready===false)entry.child.stdin.once('drain',complete);else complete();
}
export function endJsDebugInput(entry) {
  if(entry.consoleMode!=='internalConsole'||entry.inputEnded||entry.inputPending)throw Error('JavaScript target input cannot be closed');
  entry.inputEnded=true;entry.child.stdin.end();
}
export function observeJsDebugInputFailure(entry, onFailure) {
  entry.child.stdin.on('error', error => {entry.inputEnded=true;if(!entry.inputFailure){entry.inputFailure=error;onFailure(error);}});
}
export function observeJsDebugOutputFailure(entry, onFailure) {
  for (const stream of [entry.child.stdout, entry.child.stderr]) stream.on('error', error => {
    if (!Object.hasOwn(entry, 'outputFailure')) { entry.outputFailure = error; onFailure(error); }
  });
}
// An error reports the first failure, but only close confirms that the
// original child's stdio has finished. In particular spawn errors precede it.
export function observeJsGuardianProcess(child, onError, onClose, onSpawn = () => {}) {
  child.once('spawn', onSpawn);
  child.once('error', onError);
  child.once('close', onClose);
}
export async function confirmUnspawnedJsGuardian(entry, timeoutMs = 1000) {
  if (!entry.spawnError || entry.guardianSpawned || entry.child?.pid != null) return false;
  if (!entry.closed) {
    let timer;
    try { await Promise.race([entry.done, new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); })]); }
    finally { clearTimeout(timer); }
  }
  return !!entry.closed && !entry.guardianSpawned && entry.child?.pid == null;
}
export async function waitForJsGuardianAdmission(entry, timeoutMs = 1000) {
  if (!entry.guardianSpawned && !entry.spawnError && !entry.closed && entry.guardianStart) {
    let timer;
    try { await Promise.race([entry.guardianStart, new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); })]); }
    finally { clearTimeout(timer); }
  }
  return !!(entry.guardianSpawned || entry.spawnError || entry.closed);
}
export function notifyJsDebugOutputFailure(socket) {
  if(socket.destroyed || socket.writableEnded)return;
  const timer=setTimeout(()=>socket.destroy(),1000);timer.unref?.();
  socket.once('close',()=>clearTimeout(timer));
  try { socket.end(JSON.stringify({kind:'error',message:'JavaScript target output could not be verified.'})+'\n'); }
  catch { clearTimeout(timer);socket.destroy(); }
}
export function jsDebugRetirementFailure(entry, failure) {
  if(!Object.hasOwn(entry,'outputFailure'))return failure;
  const output=Error('Original JavaScript output could not be verified',{cause:entry.outputFailure});
  return failure ? new AggregateError([failure,output],'JavaScript output and cleanup are unverified',{cause:failure}) : output;
}
// The guardian is intentionally retired after the target completes; its
// termination signal is not evidence about the user's program.
export function jsTargetExitFrame(targetExit) {
  return targetExit && !targetExit.error ? {kind:'exit',code:targetExit.code??null,signal:targetExit.signal??null} : {kind:'exit',code:null,signal:null};
}
export async function reportJsDebugExit(targetExit, retire, reply) {
  try { await retire(); reply(jsTargetExitFrame(targetExit)); }
  catch (error) { reply({kind:'error',message:'JavaScript process cleanup could not be verified'});reply({kind:'exit',code:null,signal:null});throw error; }
}
export function jsLaunchObservation(targetExit, failure) {
  return {kind:'ended',code:targetExit?.code??null,signal:targetExit?.signal??null,cancelled:!targetExit,...(failure?{error:'JavaScript process cleanup could not be verified'}:targetExit?.error?{error:'JavaScript target could not be started'}:{})};
}
async function canonical(path,directory=false) {
  if (typeof path !== 'string' || resolve(path) !== path || await realpath(path) !== path) throw Error('JavaScript debug path must be canonical');
  const stat = await lstat(path);if(stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile())) throw Error('JavaScript debug path is not regular');return stat;
}
async function projectSource(root,unit) {
  let path=root;for(const part of unit.split('/')){if(!part||part==='.'||part==='..')throw Error('Invalid JavaScript source path');path=join(path,part);const stat=await lstat(path);if(stat.isSymbolicLink()||(path!==join(root,unit)&&!stat.isDirectory()))throw Error('JavaScript source has a symbolic ancestor');}
  const stat=await lstat(path);if(!stat.isFile())throw Error('JavaScript entry source is not a regular file');return stat;
}
export function trustedJsNodeAncestor(path,stat) {
  if(stat.isSymbolicLink()||!stat.isDirectory()||![0,process.getuid()].includes(stat.uid))return false;
  // macOS's system installation parent is root:admin 0775. App internals
  // remain protected by their normal owner/mode and sealed byte checks.
  return !(stat.mode&0o022)||(path==='/Applications'&&stat.uid===0&&stat.gid===80&&(stat.mode&0o777)===0o775);
}
export function jsDebugSessionPolicy(base,port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !base.includes('(deny network*)')) throw Error('Invalid JavaScript debug endpoint allocation');
  return base + `\n(allow network-bind (local ip "localhost:${port}"))\n(allow network-inbound (local ip "localhost:${port}"))\n(allow network-outbound (remote ip "localhost:${port}"))`;
}
export async function inspectJsExecutionNode(node = process.execPath) {
  const alias = join(dirname(node),'ynx-js-node');
  const aliasStat=await canonical(alias),executionStat=await canonical(node);
  if(aliasStat.uid!==executionStat.uid||![0,process.getuid()].includes(executionStat.uid)||(aliasStat.mode&0o022)||(executionStat.mode&0o022)||!(aliasStat.mode&0o111)||!(executionStat.mode&0o111))throw Error('The sealed JavaScript Node entry is not trusted');
  for(let directory=dirname(alias);;directory=dirname(directory)){
    const stat=await lstat(directory);if(!trustedJsNodeAncestor(directory,stat))throw Error('The sealed JavaScript Node entry has a writable ancestor');if(directory==='/')break;
  }
  const sha=async path=>{const h=createHash('sha256');for await(const b of createReadStream(path))h.update(b);return h.digest('hex');};
  const originalHash=await sha(process.execPath);
  if(await sha(alias)!==originalHash||await sha(node)!==originalHash)throw Error('The JavaScript Node entry differs from the sealed runtime');
  const version=await exec(alias,['--version'],{env:{OPENSSL_CONF:'/dev/null',PATH:dirname(node)},timeout:5000,maxBuffer:1024});
  if(version.stdout.trim()!==process.version)throw Error('The JavaScript Node entry version differs');
  for(const [path,before] of [[alias,aliasStat],[node,executionStat]]){const after=await lstat(path);if(after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size||after.mtimeMs!==before.mtimeMs)throw Error('The JavaScript Node entry changed during validation');}
  return alias;
}
export async function createJsDebugSessionSupervisor({ context, plugins, runtime, basePolicy, pathIdentities = [], node = process.execPath, deadlineMs = 30*60*1000, warn = console.error }) {
  await canonical(context.workspace,true);await canonical(context.ipcTemporary,true);
  const extension = join(plugins,'ms-vscode.js-debug-1.140.0');await canonical(extension,true);
  const metadata = JSON.parse(await readFile(join(extension,'package.json'),'utf8'));
  if(metadata.publisher!=='ms-vscode'||metadata.name!=='js-debug'||metadata.version!=='1.140.0')throw Error('Unsupported official JavaScript debugger identity');
  for(const [name,pin] of Object.entries(JS_DEBUG_PINS)) {await canonical(join(extension,name));if(createHash('sha256').update(await readFile(join(extension,name))).digest('hex')!==pin)throw Error('Official JavaScript debugger bytes changed');}
  const alias = await inspectJsExecutionNode(node);
  const workspaceProof=pathIdentities.find(proof=>proof.canonical===context.workspace);if(!workspaceProof)throw Error('JavaScript debugging requires verified project paths');await assertWorkspacePathIdentity(workspaceProof);
  const sourceMapping=workspaceProof.paths.length===2?{localRoot:context.workspace,remoteRoot:workspaceProof.paths[1]}:undefined;
  const pty = await loadSealedDebugPty();
  const credential = randomBytes(32).toString('hex'), path = join(context.ipcTemporary,'js-debug.sock');
  const launches = new Map(), retired = new Set(), leased = new Set(), connections = new Set(), preparations=createJsPreparationTracker();let stopped=false, preparing=0, faulted=false, closing;
  async function allocatePort() {
    const reservation=createServer();await new Promise((ok,bad)=>{reservation.once('error',bad);reservation.listen(0,'127.0.0.1',ok);});
    const port=reservation.address().port;await new Promise(ok=>reservation.close(ok));if(leased.has(port))return allocatePort();leased.add(port);return port;
  }
  async function retire(entry) {
    if(entry.stopping)return entry.stopping;
    entry.stopping=(async()=>{
      clearTimeout(entry.timer);clearTimeout(entry.resultReceiptTimer);let failure=entry.resultReceiptFailure|| (entry.guardianLost?Error('Original JavaScript guardian exited before cleanup was requested'):entry.resultReceiptPending?Error('Original JavaScript result receipt remains unconfirmed'):undefined);
      if(entry.child && !entry.closed) {
        const admissionKnown = !entry.guardianStart || await waitForJsGuardianAdmission(entry);
        if(!admissionKnown) {
          failure ||= Error('JavaScript guardian admission is unconfirmed');
        } else if(entry.closed) {
          // An already-started guardian may have left descendants; closing
          // before the identity snapshot is not proof that they retired.
          if(!entry.spawnError || entry.guardianSpawned || entry.child.pid != null)failure ||= Error('JavaScript guardian closed before its cleanup snapshot');
        } else if(entry.spawnError && !entry.guardianSpawned && entry.child.pid == null) {
          if(!await confirmUnspawnedJsGuardian(entry))failure ||= Error('JavaScript guardian spawn failure has not closed');
        } else {
          try {const result=await exec(join(runtime.root,'lib/backend/ynx-process-tree'),[String(entry.child.pid),'--force-snapshot'],{timeout:5000});if(result.stdout!=='YNX_PROCESS_TREE_SNAPSHOT_CAPTURED\n')throw Error('Original JavaScript process snapshot was not confirmed');}catch(error){failure=failure?new AggregateError([failure,error],'JavaScript process cleanup is unverified',{cause:failure}):error;}
          await Promise.race([entry.done,new Promise(ok=>setTimeout(ok,1000))]);if(!entry.closed)failure ||= Error('JavaScript target exit was not verified');
        }
        }
      entry.data?.dispose();entry.exit?.dispose();
      entry.outputFlow?.dispose();
      failure=jsDebugRetirementFailure(entry,failure);
      if(!failure){launches.delete(entry.id);leased.delete(entry.port);retired.add(entry.id);if(retired.size>256)retired.delete(retired.values().next().value);}
      for(const observer of entry.observers||[]){if(!observer.destroyed)observer.end(JSON.stringify(jsLaunchObservation(entry.targetExit,failure))+'\n');}
      entry.observers?.clear();
      if(failure){entry.cleanupError=true;faulted=true;throw Error('JavaScript cleanup is unverified; endpoint lease retained: '+failure.message,{cause:failure});}
    })();return entry.stopping;
  }
  const preparingIds=new Set();
  function prepare(consoleMode,noDebug,id,markDispatched) {
    beginJsDebugPreparation({stopped,faulted,launches:launches.size,preparing,leased:leased.size,consoleMode},markDispatched);
    preparing++;return reserveJsDebugPort(allocatePort,()=>stopped||faulted,port=>leased.delete(port),port=>{
      const entry={id,port,consoleMode,noDebug:noDebug===true,phase:'prepared'};entry.timer=setTimeout(()=>retire(entry).catch(warn),30000);entry.timer.unref();launches.set(entry.id,entry);return entry;
    }).finally(()=>{preparing--;});
  }
  const server=createServer(socket=>{
    connections.add(socket);let buffer='',entry,guard=false;const reply=value=>{if(!socket.destroyed)socket.write(JSON.stringify(value)+'\n');};
    const cleanup=()=>{connections.delete(socket);if(guard&&entry&&!entry.stopping)entry.guardianLost=true;if(entry)retire(entry).catch(warn);};socket.on('error',()=>{});socket.on('close',cleanup);
    const isClosed=()=>stopped||socket.destroyed||socket.writableEnded;
    const receive=async message=>{
        if(!entry && message.op!=='input' && message.op!=='resize' && message.op!=='stop') {
          if(message.credential!==credential||message.projectId!==context.id||stopped)throw Error('JavaScript debug project admission was refused');
          if(message.op==='guard'){
            entry=launches.get(message.launchId);if(!entry||entry.phase!=='running'||entry.guard||entry.child?.pid!==message.pid)throw Error('JavaScript guardian binding was refused');entry.guard=socket;guard=true;
            if(message.resultReceiptVersion!==undefined&&message.resultReceiptVersion!==1)throw Error('Unsupported JavaScript result receipt');entry.resultReceipt=message.resultReceiptVersion===1;
            if(message.resultReceiptConfirmationVersion!==undefined&&(!entry.resultReceipt||message.resultReceiptConfirmationVersion!==1))throw Error('Unsupported JavaScript result receipt confirmation');entry.resultReceiptConfirmation=message.resultReceiptConfirmationVersion===1;
            let outputFence;
            if(message.outputFenceVersion===1&&entry.consoleMode==='internalConsole'){
              outputFence=randomBytes(32).toString('hex');entry.outputFlow=createJsDebugOutputFlow(entry,entry.launchSocket);
              entry.outputFence=createJsDebugOutputFence(outputFence,(stream,bytes)=>entry.outputFlow.write(stream,bytes),()=>{if(entry.targetExit&&!entry.resultReceiptPending){entry.outputFlow.releaseAfterFence();void retire(entry).catch(warn);}});
            }
            reply({kind:'target',args:entry.targetArgs,cwd:entry.targetCwd,env:entry.targetEnv,executable:entry.noDebug?node:alias,...(outputFence?{outputFence}:{}),...(entry.resultReceipt?{resultReceiptVersion:1}:{}),...(entry.resultReceiptConfirmation?{resultReceiptConfirmationVersion:1}:{})});return;
          }
          if(message.op==='observe'){const selected=launches.get(message.launchId);if(!selected||selected.stopping||!selected.noDebug||selected.consoleMode!=='integratedTerminal'||selected.observers?.size)throw Error('JavaScript launch observation was refused');selected.observers ||= new Set();selected.observers.add(socket);socket.once('close',()=>selected.observers.delete(socket));reply({kind:'observing'});return;}
          if(message.op==='status'){const selected=launches.get(message.launchId);reply({kind:'status',status:selected?(selected.cleanupError?'failed':selected.stopping?'pending':'active'):preparingIds.has(message.launchId)?'pending':retired.has(message.launchId)?'retired':'unknown'});return;}
          if(message.op==='cancel'){const selected=launches.get(message.launchId);if(selected)await retire(selected);else if(!retired.has(message.launchId))throw Error('Original JavaScript session status is unavailable');reply({kind:'cancelled',retirementConfirmed:true});return;}
          if(message.op==='prepare'){
            return withJsPreparationIdentity(message.launchId,launches,retired,preparingIds,async(id,markDispatched)=>{
            if(message.program!==undefined){
              if(typeof message.program!=='string'||!message.program||message.program.includes('\0')||message.cwd!==undefined&&typeof message.cwd!=='string')throw Error('Invalid JavaScript entry source');
              await assertWorkspacePathIdentity(workspaceProof);
              const supplied=resolve(message.cwd||context.workspace,message.program);
              const root=workspaceProof.paths.find(path=>inside(path,supplied));
              if(!root)throw Error('JavaScript entry source is outside its verified project');
              const unit=relative(root,supplied),source=await projectSource(root,unit);
              const canonicalSource=await projectSource(context.workspace,unit);
              if(source.dev!==canonicalSource.dev||source.ino!==canonicalSource.ino)throw Error('JavaScript entry source alias changed');
              await assertWorkspacePathIdentity(workspaceProof);
            }
            const prepared=await prepareConnectedJsLaunch(isClosed,()=>prepare(message.console,message.noDebug,id,markDispatched),retire);
            if(!prepared)return;
            reply({kind:'prepared',launchId:prepared.id,sourceMapping});
            });
          }
          if(message.op!=='start')throw Error('Invalid JavaScript debug request');
          entry=launches.get(message.launchId);if(!entry||entry.phase!=='prepared')throw Error('JavaScript launch request expired or was replayed');
          let cwd=await realpath(message.cwd);
          if(workspaceProof){await assertWorkspacePathIdentity(workspaceProof);const alias=workspaceProof.paths.find(path=>inside(path,cwd));if(alias)cwd=join(context.workspace,relative(alias,cwd));}
          if(!inside(context.workspace,cwd))throw Error('JavaScript target working directory is outside its project');await canonical(cwd,true);
          if(!Array.isArray(message.args)||message.args.length>1024||message.args.some(x=>typeof x!=='string'||x.includes('\0'))||Buffer.byteLength(JSON.stringify(message.args))>128*1024)throw Error('Invalid JavaScript target arguments');
          const env=message.env;if(!env||typeof env!=='object'||Array.isArray(env)||Object.keys(env).length>256||Object.entries(env).some(([k,v])=>!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)||typeof v!=='string'||v.includes('\0')||v.length>65536))throw Error('Invalid JavaScript target environment');
          if(message.args.some(x=>/^--(?:inspect(?:-brk|-wait|-port)?|debug(?:-brk|-port)?)(?:=|$)/.test(x))||/(?:^|\s)--(?:inspect(?:-brk|-wait|-port)?|debug(?:-brk|-port)?)(?:=|\s|$)/.test(env.NODE_OPTIONS||''))throw Error('A user-specified Inspector endpoint conflicts with supervised local debugging');
          if(!entry.noDebug){const options=JSON.parse((env.VSCODE_INSPECTOR_OPTIONS||'').split(':::').reverse().find(value=>value)||'null');if(!options||typeof options.inspectorIpc!=='string'||!inside(context.ipcTemporary,options.inspectorIpc)||!String(env.NODE_OPTIONS||'').includes(join(extension,'src/bootloader.js')))throw Error('The official JavaScript bootloader is required');const socketStat=await lstat(options.inspectorIpc);if(await realpath(options.inspectorIpc)!==options.inspectorIpc||socketStat.isSymbolicLink()||!socketStat.isSocket()||socketStat.uid!==process.getuid())throw Error('Official Inspector IPC is not an owned socket');}
          const targetEnv={...env};
          if(entry.noDebug){
            // The official adapter injects its bootloader even for noDebug.
            // Remove only this known preload, preserving all user Node flags
            // and preloads. Clearing its control environment also makes any
            // official compatibility shim inert without removing user code.
            const bootloader=join(extension,'src/bootloader.js');
            for(const preload of [` --require ${bootloader} `,` --require "${bootloader}" `]){
              if(targetEnv.NODE_OPTIONS?.startsWith(preload)){targetEnv.NODE_OPTIONS=targetEnv.NODE_OPTIONS.slice(preload.length);break;}
            }
            delete targetEnv.VSCODE_INSPECTOR_OPTIONS;
          }else{const parts=env.VSCODE_INSPECTOR_OPTIONS.split(':::');const last=parts.findLastIndex(value=>value);const options=JSON.parse(parts[last]);options.execPath=join(dirname(node),'local-js-debug-launcher.sh');parts[last]=JSON.stringify(options);targetEnv.VSCODE_INSPECTOR_OPTIONS=parts.join(':::');}
          for(const key of Object.keys(targetEnv))if(key.startsWith('YNX_JS_DEBUG_')||key==='YNX_JS_ORIGINAL_NODE_OPTIONS')delete targetEnv[key];
          for(const key of ['TMPDIR','TMP','TEMP','XDG_RUNTIME_DIR'])targetEnv[key]=context.ipcTemporary;
          for(const proof of pathIdentities)await assertWorkspacePathIdentity(proof);
          assertJsDebugLaunchActive(isClosed,entry,()=>faulted);
          if(message.inputReceipts!==undefined&&message.inputReceipts!==true)throw Error('Invalid JavaScript input receipt capability');
          entry.inputReceipts=entry.consoleMode==='internalConsole'&&message.inputReceipts===true;
          clearTimeout(entry.timer);entry.phase='running';entry.timer=setTimeout(()=>retire(entry).catch(warn),deadlineMs);entry.timer.unref();
          entry.targetArgs=[...(entry.noDebug?[]:[`--inspect=127.0.0.1:${entry.port}`]),...message.args];entry.targetEnv=targetEnv;entry.targetCwd=cwd;
          const guardianEnv={...targetEnv,YNX_JS_DEBUG_SOCKET:path,YNX_JS_DEBUG_CREDENTIAL:credential,YNX_JS_DEBUG_LAUNCH:entry.id,YNX_LOCAL_PROJECT_ID:context.id};delete guardianEnv.NODE_OPTIONS;delete guardianEnv.VSCODE_INSPECTOR_OPTIONS;
          const argv=['-p',entry.noDebug?basePolicy:jsDebugSessionPolicy(basePolicy,entry.port),node,join(dirname(node),'local-js-debug-launcher.mjs'),'--ynx-guardian'];
          entry.launchSocket=socket;
          const output=(stream,data)=>{if(!entry.outputFence){reply({kind:'output',stream,data:Buffer.from(data).toString('base64')});return;}try{entry.outputFence.write(stream,data);}catch(error){warn(error);socket.destroy();}};
          let resolveDone;entry.done=new Promise(ok=>resolveDone=ok);
          const ended=(code,signal)=>{if(entry.closed)return;if(!entry.stopping&&Number.isSafeInteger(entry.child?.pid)&&entry.child.pid>0)entry.guardianLost=true;entry.closed=true;resolveDone();void reportJsDebugExit(entry.targetExit,()=>retire(entry),reply).catch(warn);};
          const ready=()=>{if(!isClosed()&&!entry.stopping)reply({kind:'ready',pid:entry.child.pid,inputMode:entry.consoleMode,...(entry.inputReceipts?{inputReceipts:true}:{})});};
          if(entry.consoleMode==='integratedTerminal') {entry.child=pty.spawn('/usr/bin/sandbox-exec',argv,{cwd,env:guardianEnv,cols:80,rows:24,name:'xterm-256color'});entry.data=entry.child.onData(data=>output('stdout',data));entry.exit=entry.child.onExit(event=>ended(event.exitCode,event.signal));ready();}
          else {entry.child=spawn('/usr/bin/sandbox-exec',argv,{cwd,env:guardianEnv,detached:true,stdio:['pipe','pipe','pipe']});let settleAdmission;entry.guardianStart=new Promise(resolve=>{settleAdmission=resolve;});observeJsDebugInputFailure(entry,error=>reply({kind:'error',message:'JavaScript target input failed: '+error.message}));observeJsDebugOutputFailure(entry,()=>{notifyJsDebugOutputFailure(socket);void retire(entry).catch(warn);});entry.child.stdout.on('data',data=>output('stdout',data));entry.child.stderr.on('data',data=>output('stderr',data));observeJsGuardianProcess(entry.child,error=>{if(!entry.guardianSpawned && entry.child.pid==null)entry.spawnError=error;settleAdmission();reply({kind:'error',message:error.message});},ended,()=>{entry.guardianSpawned=true;settleAdmission();ready();});}
          return;
        }
        if(!entry||entry.phase!=='running')throw Error('JavaScript target is not active');
        if(guard)return receiveJsGuardianResult(entry,message,socket,retire);
        if(message.op==='stop'){await retire(entry);return;}
        if(message.op==='input'){
          const bytes=decodeJsDebugInput(message.data);
          if(entry.inputReceipts)acceptJsDebugInput(entry,bytes,message.sequence,sequence=>reply({kind:'input-accepted',sequence}),()=>!isClosed()&&!entry.closed&&!entry.stopping);
          else {if(message.sequence!==undefined||entry.inputPending)throw Error('Original JavaScript input is unconfirmed');writeJsDebugInput(entry,bytes);}
          return;
        }
        if(message.op==='eof'){endJsDebugInput(entry);return;}
        if(message.op==='resize'){if(!Number.isInteger(message.columns)||!Number.isInteger(message.rows)||message.columns<1||message.columns>1000||message.rows<1||message.rows>1000)throw Error('Invalid JavaScript terminal size');if(entry.consoleMode==='integratedTerminal')entry.child.resize(message.columns,message.rows);return;}
        throw Error('Unsupported JavaScript debug request');
    };
    const enqueue=createJsDebugRpcQueue(message=>preparations.track(receive(message)),isClosed,error=>{reply({kind:'error',message:error.message});socket.end();});
    observeJsDebugRpcInput(socket,chunk=>{buffer+=chunk;if(Buffer.byteLength(buffer)>MAX_FRAME){socket.destroy();return;}
      for(let end;(end=buffer.indexOf('\n'))>=0;){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);enqueue(line);}
    },error=>{reply({kind:'error',message:error.message});socket.end();});
  });
  await new Promise((ok,bad)=>{server.once('error',bad);server.listen(path,ok);});await chmod(path,0o600);
  return {path,credential,activeSessions:()=>launches.size,sessionStates:()=>[...launches.values()].map(entry=>({phase:entry.phase,pid:entry.child?.pid,closed:entry.closed,stopping:!!entry.stopping,targetExit:entry.targetExit})),stop:()=>closing||=(async()=>{stopped=true;const results=await Promise.allSettled([...launches.values()].map(retire).concat(preparations.wait(5000)));for(const socket of connections)socket.destroy();await new Promise(ok=>server.close(ok));try{await unlink(path);}catch(error){if(error.code!=='ENOENT')throw error;}const errors=results.filter(x=>x.status==='rejected').map(x=>x.reason);if(errors.length)throw new AggregateError(errors,'JavaScript session cleanup failed');})()};
}
