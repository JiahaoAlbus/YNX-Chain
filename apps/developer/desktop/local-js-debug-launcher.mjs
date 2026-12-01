import { connect } from 'node:net';
import { constants } from 'node:os';
import { TextDecoder } from 'node:util';
// Public runtimeExecutable bridge only. The original official adapter still
// owns DAP/CDP, launch configuration, source maps, breakpoints and stepping.
// The guardian remains the live process-group leader after the true target
// closes. Only the supervisor's identity-checked TERM/force helper retires it.
if (process.argv[2] === '--ynx-watchdog') {
  const {lstat,realpath,readFile}=await import('node:fs/promises');
  const {createHash}=await import('node:crypto');const {createRequire}=await import('node:module');
  const file=process.argv[3],info=JSON.parse(process.env.NODE_INSPECTOR_INFO||'null');
  const stat=file&&await lstat(file),socket=info?.ipcAddress&&await lstat(info.ipcAddress);
  if(process.argv.length!==4||!file.endsWith('/ms-vscode.js-debug-1.140.0/src/watchdog.js')||await realpath(file)!==file||
      !stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o022)||stat.uid!==process.getuid()||
      createHash('sha256').update(await readFile(file)).digest('hex')!=='c50e5a44dd4fde57fa2203c03cd29d550ed5e0d24895f23b936610bdf9759394'||
      Number(info?.pid)!==process.ppid||!info.ipcAddress.startsWith('/private/tmp/yi-')||!socket.isSocket()||socket.uid!==process.getuid()||
      !/^ws:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}\//.test(info.inspectorURL||''))throw Error('Official JavaScript watchdog admission was refused');
  process.argv=[process.execPath,file];createRequire(import.meta.url)(file);
} else if (process.argv[2] === '--ynx-guardian') {
  const { spawn } = await import('node:child_process');
  for (const signal of ['SIGTERM','SIGINT','SIGHUP']) process.on(signal,()=>{});
  const channel=connect(process.env.YNX_JS_DEBUG_SOCKET),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});let buffer='',target,targetOffered=false,resultQueued=false,receiptRequired=false,confirmationRequired=false,resultReceived=false,targetStopRequested=false,protocolFailed=false;
  const send=value=>{if(channel.destroyed||channel.writableEnded)return false;channel.write(JSON.stringify(value)+'\n');return true;};
  channel.on('connect',()=>send({op:'guard',credential:process.env.YNX_JS_DEBUG_CREDENTIAL,projectId:process.env.YNX_LOCAL_PROJECT_ID,launchId:process.env.YNX_JS_DEBUG_LAUNCH,pid:process.pid,outputFenceVersion:1,resultReceiptVersion:1,resultReceiptConfirmationVersion:1}));
  const stopOriginalTarget=()=>{if(target&&!targetStopRequested&&target.exitCode===null&&target.signalCode===null){targetStopRequested=true;target.kill('SIGTERM');}};
  const failGuardian=(message='Invalid JavaScript guardian response.')=>{if(protocolFailed)return;protocolFailed=true;process.stderr.write(message+'\n');process.exitCode=1;try{stopOriginalTarget();}catch{process.stderr.write('Original JavaScript target could not be stopped.\n');}channel.destroy();};
  channel.on('error',()=>failGuardian('Original JavaScript supervisor connection failed.'));
  channel.on('data',data=>{try{buffer+=decoder.decode(data,{stream:true});if(Buffer.byteLength(buffer)>8*1024*1024)throw Error('Guardian response exceeded its bound');for(let end;(end=buffer.indexOf('\n'))>=0;){const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);if(!message||typeof message!=='object'||Array.isArray(message))throw Error('Invalid guardian response');
    if(message.kind==='result-received'){if(!receiptRequired||!resultQueued||resultReceived||message.launchId!==process.env.YNX_JS_DEBUG_LAUNCH)throw Error('Invalid guardian result receipt');if(confirmationRequired&&!send({op:'result-receipt-confirmed',launchId:process.env.YNX_JS_DEBUG_LAUNCH}))throw Error('Guardian receipt confirmation was lost');resultReceived=true;continue;}
    if(message.kind!=='target')throw Error('Invalid guardian response');if(targetOffered)continue;
    targetOffered=true;
    if(message.resultReceiptVersion!==undefined&&message.resultReceiptVersion!==1)throw Error('Invalid guardian receipt capability');receiptRequired=message.resultReceiptVersion===1;
    if(message.resultReceiptConfirmationVersion!==undefined&&(!receiptRequired||message.resultReceiptConfirmationVersion!==1))throw Error('Invalid guardian receipt confirmation capability');confirmationRequired=message.resultReceiptConfirmationVersion===1;
    if(Object.hasOwn(message,'outputFence')&&(typeof message.outputFence!=='string'||!/^[a-f0-9]{64}$/.test(message.outputFence))){resultQueued=send({op:'target-exit',code:null,signal:null,error:'Invalid JavaScript output fence'});continue;}
    const fence=message.outputFence;
    target=spawn(message.executable,message.args,{cwd:message.cwd,env:message.env,stdio:fence?['inherit','pipe','pipe']:'inherit'});
    if(fence){process.stdout.on('error',()=>{});process.stderr.on('error',()=>{});target.stdout.pipe(process.stdout,{end:false});target.stderr.pipe(process.stderr,{end:false});}
    let targetError;
    // ChildProcess emits both error and close after a failed spawn. Publish
    // one original result only after the corresponding close has arrived.
    let pendingTimer;target.once('error',error=>{targetError=error;});
    if(fence)target.once('exit',()=>{pendingTimer=setTimeout(()=>send({op:'target-output-pending'}),2000);pendingTimer.unref?.();});
    target.once('close',(code,signal)=>{
      clearTimeout(pendingTimer);
      const result={op:'target-exit',code,signal,...(targetError?{error:targetError.message}:{})};
      if(!fence){resultQueued=send(result);return;}
      const mark=(stream,name)=>new Promise((resolve,reject)=>stream.write(Buffer.from(`\0YNX-JS-${fence}-${name}\0`),error=>error?reject(error):resolve()));
      Promise.all([mark(process.stdout,'stdout'),mark(process.stderr,'stderr')]).then(()=>{resultQueued=send(result);},error=>{resultQueued=send({...result,error:error.message||'Output fence failed'});});
    });
  }}catch{failGuardian();}});
  channel.on('end',()=>{try{buffer+=decoder.decode();if(buffer.length||!targetOffered)failGuardian();else if(!resultQueued||receiptRequired&&!resultReceived)failGuardian('Original JavaScript target result is unconfirmed.');}catch{failGuardian();}});
  channel.on('close',stopOriginalTarget);
} else {
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') { process.stdout.write(process.version + '\n'); process.exit(0); }
const env = process.env;
if (env.YNX_WORKSPACE_MODE !== 'local' || !/^[a-f0-9]{64}$/.test(env.YNX_JS_DEBUG_CREDENTIAL || '') ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(env.YNX_LOCAL_PROJECT_ID || '') || !/^[a-f0-9-]{36}$/.test(env.YNX_JS_DEBUG_LAUNCH || '') ||
    !env.YNX_JS_DEBUG_SOCKET?.startsWith('/private/tmp/yi-') || Object.keys(env).some(key => key.startsWith('YNX_CORE_'))) {
  process.stderr.write('A current supervised local JavaScript launch is required.\n'); process.exit(64);
}
const socket = connect(env.YNX_JS_DEBUG_SOCKET);
let responseDecoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
let buffer = '', finished = false, admitted = false, stopping = false, protocolFailed = false, outputBroken = false, inputMode, killTimer, waitingDrain = false, inputReceipts = false, inputSequence = 0, inputPending, inputEofPending = false;
const send = message => { if (!socket.destroyed) socket.write(JSON.stringify(message) + '\n'); };
function stop() {
  if (finished || stopping) return;
  stopping = true;send({ op: 'stop' });process.stdin.pause();
  killTimer ||= setTimeout(() => { socket.destroy();process.exitCode = 1; }, 5000);
}
// Output errors may arrive asynchronously even when write() initially
// returned true. Retire the original session and never report success.
function outputFailure() { outputBroken=true;protocolFailed=true;process.exitCode=1;stop(); }
process.stdout.on('error',outputFailure);process.stderr.on('error',outputFailure);
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, stop);
const input = data => {
  if (stopping) return;
  if (inputReceipts) { if (inputPending) { process.stderr.write('JavaScript input acknowledgement is unresolved.\n'); stop(); return; } inputPending=++inputSequence;process.stdin.pause();send({ op:'input',sequence:inputPending,data:data.toString('base64') }); }
  else send({ op: 'input', data: data.toString('base64') });
};
const inputEnded = () => { if (!stopping && inputMode === 'internalConsole') { if(inputPending)inputEofPending=true;else send({ op: 'eof' }); } };
const resize = () => {
  const { columns, rows } = process.stdout;
  if (!stopping && process.stdout.isTTY && Number.isInteger(columns) && columns > 0 && Number.isInteger(rows) && rows > 0)
    send({ op: 'resize', columns: Math.min(columns, 1000), rows: Math.min(rows, 1000) });
};
function dispose() { clearTimeout(killTimer);process.stdin.off('data', input);process.stdin.off('end', inputEnded);process.stdout.off('resize', resize);process.stdin.pause(); }
socket.once('connect', () => { if (!stopping) send({ op: 'start', credential: env.YNX_JS_DEBUG_CREDENTIAL, projectId: env.YNX_LOCAL_PROJECT_ID,
  launchId: env.YNX_JS_DEBUG_LAUNCH, inputReceipts: true, args, cwd: process.cwd(), env: { ...env, NODE_OPTIONS: env.YNX_JS_ORIGINAL_NODE_OPTIONS || '' } }); });
function processFrames() {
  for (let end; !waitingDrain && !finished && (end = buffer.indexOf('\n')) >= 0;) {
    const line = buffer.slice(0,end);buffer = buffer.slice(end+1);
    try {
      const message = JSON.parse(line);
      if (message.kind === 'ready' && !stopping) { if(admitted)throw Error('Duplicate JavaScript session readiness');admitted = true;inputMode=message.inputMode;inputReceipts=inputMode==='internalConsole'&&message.inputReceipts===true;process.stdin.on('data',input);process.stdin.once('end',inputEnded);process.stdin.resume();process.stdout.on('resize',resize);resize(); }
      else if (message.kind === 'input-accepted') { if(!inputReceipts||!inputPending||message.sequence!==inputPending)throw Error('Invalid JavaScript input acknowledgement');inputPending=undefined;if(!stopping){if(inputEofPending){inputEofPending=false;send({op:'eof'});}else process.stdin.resume();} }
      else if (message.kind === 'notice') { if(typeof message.message!=='string'||message.message.length>1024)throw Error('Invalid JavaScript session notice');process.stderr.write(message.message+'\n'); }
      else if (message.kind === 'output') {
        if(outputBroken)continue;
        if (!['stdout','stderr'].includes(message.stream) || typeof message.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(message.data)) throw Error('Invalid JavaScript output frame');
        const bytes=Buffer.from(message.data,'base64');if(bytes.toString('base64')!==message.data)throw Error('Invalid JavaScript output frame');
        const stream=message.stream === 'stderr' ? process.stderr : process.stdout;
        if (!stream.write(bytes)) {
          waitingDrain=true;socket.pause();
          const clear=()=>{stream.off('drain',drained);stream.off('close',closed);stream.off('error',closed);};
          const closed=()=>{clear();waitingDrain=false;outputFailure();processFrames();if(!finished&&!socket.destroyed)socket.resume();};
          const drained=()=>{clear();waitingDrain=false;processFrames();if(!waitingDrain&&!finished&&!socket.destroyed)socket.resume();};
          stream.once('drain',drained);stream.once('close',closed);stream.once('error',closed);
        }
      }
      else if (message.kind === 'exit') {
        finished = true;dispose();
        const signal=typeof message.signal==='string'&&Object.hasOwn(constants.signals,message.signal)?constants.signals[message.signal]:undefined;
        // The bridge itself was not killed by the target's signal. Preserve
        // its conventional shell status rather than inventing an ordinary 1.
        process.exitCode=protocolFailed?1:message.signal!=null?(Number.isInteger(signal)&&signal>0&&signal<128?128+signal:1):Number.isInteger(message.code)&&message.code>=0&&message.code<=255?message.code:1;
        socket.end();
      }
      else if (message.kind === 'error') { protocolFailed=true;process.stderr.write('Local JavaScript launch: '+message.message+'\n');stop(); }
    } catch (error) { protocolFailed=true;process.stderr.write('Invalid JavaScript supervisor response: '+error.message+'\n');stop(); }
  }
}
socket.on('data', chunk => {
  try { buffer += responseDecoder.decode(chunk,{stream:true}); }
  catch { buffer='';responseDecoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});protocolFailed=true;process.stderr.write('Invalid UTF-8 in JavaScript supervisor response.\n');stop();return; }
  if (Buffer.byteLength(buffer) > 8 * 1024 * 1024) { protocolFailed=true;process.stderr.write('JavaScript supervisor frame exceeded its bound.\n');stop();return; }
  processFrames();
});
socket.on('end',()=>{try{buffer+=responseDecoder.decode();if(buffer&&!finished&&!waitingDrain)throw Error('truncated response');}catch{if(!finished){protocolFailed=true;process.stderr.write('Invalid or truncated JavaScript supervisor response.\n');stop();}}});
socket.on('error', error => { if (!finished) { process.stderr.write('Local JavaScript supervisor: '+error.message+'\n');process.exitCode = 1; }dispose(); });
socket.on('close', () => { if (!finished) { process.exitCode = 1;if (admitted) process.stderr.write('JavaScript supervisor closed before target exit.\n'); }dispose(); });

}
