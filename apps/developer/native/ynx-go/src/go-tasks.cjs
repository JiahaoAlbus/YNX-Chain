'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {admittedToolchain,verifyToolchain,privateDirectory}=require('./go-toolchain.cjs');
const {createGoMenuTerminal}=require('./go-menu-terminal.cjs');
const {listGoEmbedInputs,couldMatchGoEmbed}=require('./go-embed-inputs.cjs');
const iconv=require('../vendor/iconv-lite');
const pendingRestorationQueries=new WeakMap(),pendingScopeQueries=new WeakMap(),pendingEmbedQueries=new WeakMap(),unconfirmedSaves=new WeakMap();
const validTarget=value=>typeof value==='string' && value.length<=240 && !/[\\:\u0000-\u001f\u007f]/.test(value) && (value==='.' || !value.split('/').some(part=>!part || part==='.' || part==='..') && !value.startsWith('/'));
const containsPath=(parent,child)=>{const relative=path.relative(parent,child);return relative==='' || relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);};
function createGoTasks(api,context,environment,t=text=>text) {
 const mayReuseSavedTarget=document=>!document || ['markdown','plaintext','json','jsonc','yaml','go.mod','go.sum'].includes(document.languageId);
 let active,disposed=false,configuring=false,configurationAbort,recoveryCancellation,workspaceEpoch=0;
 async function saveOriginal(document,file,operation,validate=()=>{}) {
  const signal=operation.cancelController.signal,owner=api.workspace,keys=[JSON.stringify(['path',path.resolve(file)])];
  try {
   const identity=await waitForSignal(async()=>{const canonical=await fs.realpath(file),stat=await fs.stat(canonical,{bigint:true});return {canonical,dev:String(stat.dev),ino:String(stat.ino)};},signal);
   keys.push(JSON.stringify(['path',identity.canonical]),JSON.stringify(['inode',identity.dev,identity.ino]));
  } catch(error) {if(error?.code!=='ENOENT')throw error;}
  signal.throwIfAborted();
  let saves=unconfirmedSaves.get(owner);if(!saves){saves=new Map();unconfirmedSaves.set(owner,saves);}
  const assertNoPrevious=()=>{const previous=keys.map(key=>saves.get(key)).find(Boolean);if(previous)throw Error(t('The original Go save is unconfirmed. Review the file before running again.'),{cause:previous.error});};
  assertNoPrevious();
  return waitForSignal(()=>{
   operation.assertCurrent();validate();signal.throwIfAborted();assertNoPrevious();
   const record={};for(const key of keys)saves.set(key,record);
   let receipt;
   try {receipt=Promise.resolve(document.save());} catch(error){record.error=error;throw error;}
   void receipt.then(value=>{
    if(typeof value!=='boolean')return;
    for(const key of keys)if(saves.get(key)===record)saves.delete(key);
   },error=>{record.error=error;});
   return receipt;
  },signal);
 }
 const recoveredStops=new WeakMap(),foreignProofs=new WeakMap(),menuControllers=new Map();
 async function discoverEmbedInputs(command,cwd,env,root,includeTests,signal) {
  signal.throwIfAborted();const owner=api.commands;
  if(!owner || typeof owner!=='object')throw Error(t('Go embedded resource discovery is unavailable.'));
  let pending=pendingEmbedQueries.get(owner);if(!pending){pending=new Set();pendingEmbedQueries.set(owner,pending);}
  if(pending.size>=2)throw Error(t('Earlier Go embedded resource discovery is still pending. Wait before retrying.'));
  const original=Promise.resolve().then(()=>{signal.throwIfAborted();return listGoEmbedInputs(command,cwd,env,root,includeTests,signal);});pending.add(original);
  void original.then(()=>pending.delete(original),()=>pending.delete(original));
  try{return await waitForSignal(()=>original,signal);}
  catch(error){
   if(error?.code==='YNX_GO_EMBED_UNAVAILABLE' && typeof error.cause?.message==='string') {
    // Go's diagnostic identifies the missing pattern. Keep the original
    // cause, but do not allow control characters into a task terminal.
    const detail=error.cause.message.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ').slice(0,512);
    throw Error(`${t('Go embedded resources are unavailable. Save the original resource files before running.')} ${detail}`,{cause:error});
   }
   throw error;
  }
 }
 async function resolveForeignScopes(signal) {
  const executions=api.tasks?.taskExecutions,root=environment.YNX_LOCAL_WORKSPACE;
  if(!Array.isArray(executions) || !api.commands || typeof api.commands!=='object')throw Error(t('Go task did not return a live execution. Check its task terminal before retrying.'));
  let scopeReads=pendingScopeQueries.get(api.commands);if(!scopeReads){scopeReads=new Set();pendingScopeQueries.set(api.commands,scopeReads);}
  for(const execution of executions){
   const task=execution?.task,definition=task?.definition,scope=task?.scope,uri=scope?.uri,file=uri?.fsPath,type=definition?.type,source=task?.source;
   if((type!=='ynx-go' && source!=='YNX Go') || uri?.scheme!=='file' || typeof file!=='string' || file===root)continue;
   foreignProofs.delete(execution);
   if(!path.isAbsolute(file) || scopeReads.size>=2)throw Error(t('Go task did not return a live execution. Check its task terminal before retrying.'));
   const original=Promise.resolve().then(()=>fs.realpath(file));scopeReads.add(original);void original.then(()=>scopeReads.delete(original),()=>scopeReads.delete(original));let timer,actual;
   try{actual=await waitForSignal(()=>Promise.race([original,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Go task project lookup timed out.')),5000);})]),signal);}
   catch(error){if(signal.aborted)throw error;throw Error(t('Go task did not return a live execution. Check its task terminal before retrying.'),{cause:error});}
   finally{clearTimeout(timer);}
   const current=api.tasks?.taskExecutions;
   if(!Array.isArray(current) || !current.includes(execution) || execution.task!==task || task.definition!==definition || definition?.type!==type || task.source!==source || task.scope!==scope || scope?.uri!==uri || uri?.fsPath!==file || uri?.scheme!=='file' || environment.YNX_LOCAL_WORKSPACE!==root)throw Error(t('The Go project changed. Configure or run it again.'));
   foreignProofs.set(execution,{task,definition,scope,uri,file,root,actual,type,source});
  }
 }
 async function verifyRestoration(owner,signal) {
  if(typeof api.commands?.executeCommand!=='function')throw Error(t('Go task did not return a live execution. Check its task terminal before retrying.'));
  // The owned workbench command resolves only after the current task snapshot
  // and queued lifecycle events have reached this plugin session. A synchronous
  // empty taskExecutions array alone cannot establish that restoration finished.
  signal.throwIfAborted();const commands=api.commands;let pending=pendingRestorationQueries.get(commands);
  if(!pending){pending=new Set();pendingRestorationQueries.set(commands,pending);}
  // Retain unresolved read-only requests across workflow reopen. A timeout or
  // cancellation never turns a late acknowledgement into proof for a retry.
  if(pending.size>=2)throw Error(t('Go task did not return a live execution. Check its task terminal before retrying.'));
  const original=Promise.resolve().then(()=>{signal.throwIfAborted();return commands.executeCommand('ynx.workbench.awaitTaskRestoration',owner.taskRestorationGeneration);});pending.add(original);
  void original.then(()=>pending.delete(original),()=>pending.delete(original));let timer,generation;
  try{generation=await waitForSignal(()=>Promise.race([original,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(t('Go task did not return a live execution. Check its task terminal before retrying.'))),5000);})]),signal);}
  finally{clearTimeout(timer);}
  if(!Number.isSafeInteger(generation) || generation<=0)throw Error(t('Go task did not return a live execution. Check its task terminal before retrying.'));
  if(owner.taskRestorationGeneration!==undefined && owner.taskRestorationGeneration!==generation)throw Error(t('The Go project changed. Configure or run it again.'));
  owner.taskRestorationGeneration=generation;
  await resolveForeignScopes(signal);
 }
 // Restoration readiness and exact visible execution ownership are independent
 // checks. The former must never turn an unproven handle into a cancellable one.
 function recoveredTasks() {
  const owned=[],root=environment.YNX_LOCAL_WORKSPACE,folder=api.workspace.workspaceFolders?.[0];let unknown=false;
  const executions=api.tasks?.taskExecutions;
  // An unavailable or malformed restoration snapshot is not an empty set.
  if(!Array.isArray(executions))return {owned,unknown:true};
  for(const execution of executions) {
   const task=execution?.task;
   if(!task || typeof task!=='object') {unknown=true;continue;}
   const definition=task.definition;
   if(!definition || typeof definition!=='object' || Array.isArray(definition)) {unknown=true;continue;}
   if(definition?.type!=='ynx-go' && task?.source!=='YNX Go')continue;
   const uri=task.scope?.uri;
   if(uri?.scheme==='file' && typeof uri.fsPath==='string' && uri.fsPath!==root){
    const proof=foreignProofs.get(execution);
    if(proof && proof.task===task && proof.definition===definition && proof.scope===task.scope && proof.uri===uri && proof.file===uri.fsPath && proof.root===root && proof.type===definition?.type && proof.source===task.source && typeof proof.actual==='string' && !containsPath(root,proof.actual) && !containsPath(proof.actual,root))continue;
    unknown=true;continue;
   }
   if(!root || disposed || environment.YNX_WORKSPACE_MODE!=='local' || environment.YNX_CORE_SESSION_ID || environment.YNX_CORE_WORKSPACE || !/^[a-f0-9-]{36}$/.test(environment.YNX_LOCAL_PROJECT_ID||'') || !api.workspace.isTrusted || api.workspace.workspaceFolders?.length!==1 || folder?.uri?.scheme!=='file' || folder.uri.fsPath!==root || uri?.scheme!=='file' || uri.fsPath!==root) {unknown=true;continue;}
   if(active?.runId && definition?.runId===active.runId) {
    if(active.execution?.current?.()===execution)continue;
    unknown=true;continue;
   }
   const id=definition?.runId,stage=definition?.stage,target=definition?.target,process=task.execution;
   const command=stage==='run'?path.join(root,'.ynx-go','build','program-'+id):environment.YNX_IDE_GO_ENTRY;
   // Theia's DTO converter can expose a no-argument process as a shell
   // commandLine. Accept only the exact owned executable, never parse a line.
   const actualCommand=process?.command ?? (stage==='run'?process?.commandLine:undefined);
   if(definition?.type!=='ynx-go' || task.source!=='YNX Go' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id||'') || !['build','run','test'].includes(stage) || !validTarget(target) || !command || actualCommand!==command || process.options?.cwd!==path.join(root,target) || typeof execution.terminate!=='function') {unknown=true;continue;}
   owned.push(execution);
  }
  return {owned,unknown};
 }
 function assertNoRecoveredTasks() {
  const {owned,unknown}=recoveredTasks();
  if(unknown)throw Error(t('Go task did not return a live execution. Check its task terminal before retrying.'));
  if(owned.length)throw Error(t('A Go operation is already running. Cancel it before running again.'));
 }
 function cancelRecoveredTasks(binding,signal) {
  const {owned,unknown}=recoveredTasks();
  if(unknown)throw Error(t('Go task did not return a live execution. Check its task terminal before retrying.'));
  if(!owned.length)return false;
  // Request termination only for exact visible handles, once. The framework
  // still owns them until its end event removes them from taskExecutions.
  return Promise.all(owned.map(execution=>{
   const identity=()=>{const task=execution.task,definition=task?.definition,scope=task?.scope,uri=scope?.uri,process=task?.execution;return [task,definition,definition?.type,definition?.runId,definition?.stage,definition?.target,task?.source,scope,uri,uri?.scheme,uri?.fsPath,process,process?.command,process?.commandLine,process?.options,process?.options?.cwd,execution.terminate];};
   const original=identity(),same=other=>original.every((value,index)=>Object.is(value,other[index]));
   let record=recoveredStops.get(execution);
   if(record && !same(record.identity))throw Error(t('The original Go task identity changed. Check its task terminal before retrying.'));
   if(!record){
    record={identity:original};let dispatched=false;
    record.promise=Promise.resolve().then(()=>{
     signal.throwIfAborted();binding.assertCurrent();const current=recoveredTasks(),now=identity();
     if(current.unknown || !current.owned.includes(execution) || !same(now))throw Error(t('The original Go task identity changed. Check its task terminal before retrying.'));
     dispatched=true;const result=original.at(-1).call(execution);if(!result || typeof result.then!=='function')throw Error(t('Go cancellation acknowledgement is unavailable. The original task remains unconfirmed.'));return result;
    }).catch(error=>{if(!dispatched && recoveredStops.get(execution)===record)recoveredStops.delete(execution);throw error;});recoveredStops.set(execution,record);
   }
   return record.promise;
  })).then(()=>true);
 }
 function cancelRestored() {
  if(recoveryCancellation)return recoveryCancellation.promise;
  const owner={cancelController:new AbortController()};recoveryCancellation=owner;
  owner.promise=(async()=>{
   const binding=await project();await verifyRestoration(owner,owner.cancelController.signal);
   await binding.verify();owner.cancelController.signal.throwIfAborted();
   // Recheck the current session after the filesystem/project check as well.
   await verifyRestoration(owner,owner.cancelController.signal);binding.assertCurrent();
   return cancelRecoveredTasks(binding,owner.cancelController.signal);
  })().finally(()=>{if(recoveryCancellation===owner)recoveryCancellation=undefined;});
  return owner.promise;
 }
 async function project() {
  const root=environment.YNX_LOCAL_WORKSPACE,id=environment.YNX_LOCAL_PROJECT_ID,folder=api.workspace.workspaceFolders?.[0],folderPath=folder?.uri?.fsPath;
  const assertCurrent=(message='The Go project changed. Configure or run it again.')=>{
   if(disposed || environment.YNX_LOCAL_WORKSPACE!==root || environment.YNX_LOCAL_PROJECT_ID!==id || environment.YNX_WORKSPACE_MODE!=='local' || !root || !/^[a-f0-9-]{36}$/.test(id||'') || environment.YNX_CORE_SESSION_ID || environment.YNX_CORE_WORKSPACE || !api.workspace.isTrusted || api.workspace.workspaceFolders?.length!==1 || api.workspace.workspaceFolders[0]!==folder || folder?.uri?.scheme!=='file' || typeof folderPath!=='string' || folder.uri.fsPath!==folderPath)throw Error(t(message));
  };
  assertCurrent('Open one trusted local Go project.');
  const [realRoot,realFolder]=await Promise.all([fs.realpath(root),fs.realpath(folderPath)]);
  assertCurrent('Open one trusted local Go project.');
  if(realRoot!==root || realFolder!==root)throw Error(t('Open one trusted local Go project.'));
  const stat=await fs.lstat(root);assertCurrent('Open one trusted local Go project.');
  const binding={root,id,folder,folderPath,dev:stat.dev,ino:stat.ino,assertCurrent};
  binding.verify=async()=>{
   assertCurrent();
   const [current,physical]=await Promise.all([fs.lstat(root),fs.realpath(root)]);
   assertCurrent();
   if(physical!==root || current.dev!==stat.dev || current.ino!==stat.ino)throw Error(t('The Go project changed. Configure or run it again.'));
  };
  return binding;
 }
 const settings=binding=>{binding.assertCurrent();return api.workspace.getConfiguration('ynx.go',binding.folder.uri);};
 function readConfiguration(binding) {
  const value=settings(binding).inspect('project')?.workspaceFolderValue;
  if(value===undefined)return;
  if(!value || Object.keys(value).sort().join()!=='mode,target,toolchain' || !validTarget(value.target) || !['module','package'].includes(value.mode))throw Error(t('The Go project configuration is invalid. Configure Go for this project again.'));
  return value;
 }
 async function configure(request,binding,staleConfiguration) {
  if(active && active!==request || configuring || recoveryCancellation)throw Error(t('A Go operation is already running. Cancel it before configuring.'));
  configuring=true; const abort=new AbortController(); configurationAbort=abort;
  const restorationOwner=request||{};
  const pickerCancellation=new api.CancellationTokenSource(); const stopPicker=()=>pickerCancellation.cancel(); abort.signal.addEventListener('abort',stopPicker,{once:true});
  // Standalone Configure has no Run owner. Capture its source before the
  // first await, and retire the picker even if the user switches away and back.
  const editor=request?.document||api.window?.activeTextEditor?.document;
  const editorChange=api.window?.onDidChangeActiveTextEditor?.(current=>{if(current?.document!==editor)abort.abort();});
  try {
   binding=binding||await project();
   const verify=async()=>{await binding.verify();await verifyRestoration(restorationOwner,abort.signal);binding.assertCurrent();assertNoRecoveredTasks();abort.signal.throwIfAborted();if(api.window?.activeTextEditor?.document!==editor || editor?.isClosed)throw Error(t('The Go project changed. Configure or run it again.'));if(request)await request.verify();};
   await verify();
   let toolchain;
   try {toolchain=await admittedToolchain(environment);}
   catch(error) {
    if(error.code!=='YNX_GO_SELECTION_REQUIRED')throw error;
    // Use the existing native picker and parent admission channel. A selected
    // path cannot expand this running sandbox; the host explains normal reopen.
    await verify();
    await waitForSignal(()=>api.commands.executeCommand('ynx.workbench.selectGoToolchain'),abort.signal);
    await verify();return;
   }
   await verify();
   const chosen=await waitForSignal(()=>api.window.showQuickPick([{label:toolchain.version,description:toolchain.root,toolchain}],{title:t('Choose the installed Go toolchain'),placeHolder:t('Local compilation and running; language service and debugging are separate.')},pickerCancellation.token),abort.signal);
   if(!chosen)return;abort.signal.throwIfAborted();
   await verify();await verifyToolchain(toolchain,environment);await verify();
   if(mayReuseSavedTarget(editor) && request && staleConfiguration) {
    // The saved target identifies the package, but a stale toolchain choice
    // must not be silently overwritten while no source editor is available.
    const target=staleConfiguration.target,directory=await targetDirectory(binding,target);
    const mode=(await moduleInputs(binding,directory,api.workspace.textDocuments||[])).size?'module':'package';
    if(mode!==staleConfiguration.mode)throw Error(t('The Go project changed. Configure or run it again.'));
    await verify();
    try {Promise.resolve(api.window.showInformationMessage(t('The selected Go toolchain is used only for this operation. Open a saved Go source to update the project configuration.'))).catch(()=>undefined);} catch {}
    return {toolchain,target,mode};
   }
   if(!editor || editor.uri.scheme!=='file' || !editor.uri.fsPath.endsWith('.go'))throw Error(t('Open a Go source file inside this project to choose its package.'));
   const directory=path.dirname(editor.uri.fsPath),target=path.relative(binding.root,directory).split(path.sep).join('/')||'.';
   if(!validTarget(target) || await fs.realpath(editor.uri.fsPath)!==editor.uri.fsPath)throw Error(t('Select a regular Go file inside this project.'));
   // Every ancestor must be a real project directory. A folder setting does
   // not authorize following a link to another repository or toolchain.
   await targetDirectory(binding,target);
   // Match the run-time module boundary, including an already open manifest
   // awaiting its normal save. The run still requires that save to succeed
   // and rechecks the actual on-disk boundary before any task is dispatched.
   const mode=(await moduleInputs(binding,directory,api.workspace.textDocuments||[])).size?'module':'package';
   const config={toolchain,target,mode};await verify();
   await settings(binding).update('project',config,api.ConfigurationTarget.WorkspaceFolder);await verify();
   await cacheDirectories(binding,true);
   await verify();
   // A notification without actions may remain unresolved until dismissed.
   // It must not hold configuration ownership or delay the first Run.
   try { Promise.resolve(api.window.showInformationMessage(t('Go project configured. Run Go Project builds and runs this package with local dependencies only. Cgo, language services and debugging are not configured by this command.'))).catch(()=>undefined); }
   catch { /* A disposed notification cannot undo the saved configuration. */ }
   return config;
  } catch(error) {if(!abort.signal.aborted || error!==abort.signal.reason)throw error;}
  finally {editorChange?.dispose();abort.signal.removeEventListener('abort',stopPicker);pickerCancellation.dispose();if(configurationAbort===abort)configurationAbort=undefined;configuring=false;}
 }
 async function targetDirectory(binding,target) {
  if(!validTarget(target))throw Error(t('The Go package path is invalid.'));
  let current=binding.root;
  for(const part of target==='.'?[]:target.split('/')) {
   current=path.join(current,part);const stat=await fs.lstat(current);
   if(!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(current)!==current)throw Error(t('The Go package path changed or uses a symbolic link.'));
  }
  await binding.verify();return current;
 }
 async function cacheDirectories(binding,create) {
  const base=path.join(binding.root,'.ynx-go'),dirs={};
  for(const [name,item] of [['base',base],...['build','cache','modules','gopath','tmp'].map(name=>[name,path.join(base,name)])]) {
   if(create)await privateDirectory(item,binding.root);
   else {const stat=await fs.lstat(item);if(!stat.isDirectory() || stat.isSymbolicLink() || stat.uid!==process.getuid() || (stat.mode&0o777)!==0o700 || await fs.realpath(item)!==item)throw Error(t('Configure Go before enumerating its tasks. Existing cache paths were preserved.'));}
   dirs[name]=item;
  }
  await binding.verify();return dirs;
 }
 async function moduleInputs(binding,cwd,documents=[]) {
  for(let directory=cwd;;directory=path.dirname(directory)) {
   const manifest=path.join(directory,'go.mod');
   try {
    const stat=await fs.lstat(manifest);
    if(!stat.isFile() || stat.isSymbolicLink() || await fs.realpath(manifest)!==manifest)throw Error(t('go.mod must be a regular project file.'));
    await binding.verify();return new Set([manifest,path.join(directory,'go.sum')]);
   } catch(error){if(error.code!=='ENOENT')throw error;}
   // A named editor buffer may precede creation or survive deletion on disk.
   // It still owns this nearest module boundary; never fall through to a
   // parent module while its manifest is waiting for the normal save RPC.
   if(documents.some(document=>document?.uri?.scheme==='file' && document.uri.fsPath===manifest && !document.isClosed)) {
    if(await fs.realpath(directory)!==directory)throw Error(t('The Go package path changed or uses a symbolic link.'));
    await binding.verify();return new Set([manifest,path.join(directory,'go.sum')]);
   }
   if(directory===binding.root)break;
  }
  return new Set();
 }
 async function descriptorIdentity(file,allowMissing=false,expectedPath=file) {
  if(await fs.realpath(path.dirname(file))!==path.dirname(file))throw Error(t('Save the Go sources before running.'));
  try {
   const stat=await fs.lstat(file,{bigint:true});
   if(!stat.isFile() || stat.isSymbolicLink() || await fs.realpath(file)!==expectedPath)throw Error(t('Save the Go sources before running.'));
   return ['dev','ino','uid','mode','size','mtimeNs','ctimeNs'].map(key=>String(stat[key])).join(':');
  } catch(error){if(error.code==='ENOENT' && allowMissing)return 'absent';throw Error(t('Save the Go sources before running.'),{cause:error});}
 }
 async function savedUtf8BOM(file,expectedIdentity){
  let handle,failure,hasBOM=false;
  try {
   const flags=require('node:fs').constants;handle=await fs.open(file,flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK);
   const before=await handle.stat({bigint:true}),signature=value=>['dev','ino','uid','mode','size','mtimeNs','ctimeNs'].map(key=>String(value[key])).join(':');
   if(!before.isFile() || signature(before)!==expectedIdentity)throw Error('File changed before save.');
   const bytes=Buffer.alloc(3);let bytesRead=0;
   while(bytesRead<bytes.length){const part=await handle.read(bytes,bytesRead,bytes.length-bytesRead,bytesRead);if(!part.bytesRead)break;bytesRead+=part.bytesRead;}
   const after=await handle.stat({bigint:true});
   if(signature(before)!==signature(after))throw Error('File changed before save.');
   hasBOM=bytesRead===3 && bytes.equals(Buffer.from([0xef,0xbb,0xbf]));
  } catch(error){failure=error;}
  finally{if(handle)try{await handle.close();}catch(error){if(failure)throw new AggregateError([failure,error],'File check and cleanup failed.',{cause:failure});throw error;}}
  if(failure)throw failure;return hasBOM;
 }
 async function verifySavedText(document,file,operation,embedded) {
  const name=path.basename(file);
  if(!embedded && !file.endsWith('.go') && name!=='go.mod' && name!=='go.sum')return;
  let handle,failure,verified,validationFailed=false;
  try {
   if(typeof document.getText!=='function')throw Error('Editor content is unavailable.');
   const text=document.getText(),version=document.version;
   if(typeof text!=='string')throw Error('Editor content is unavailable.');
   let expected;
   if(embedded) {
    const encoding=embedded.encoding==='utf8bom'?'utf8':embedded.encoding||'utf8';
    if(!iconv.encodingExists(encoding))throw Error('Editor encoding is not available.');
    expected=iconv.encode(text,encoding,{addBOM:embedded.hasBOM});
    // Strip only the file BOM the editor actually writes. A leading U+FEFF
    // belonging to the document itself must survive the round-trip check.
    if(iconv.decode(expected,encoding,{stripBOM:embedded.hasBOM})!==text)throw Error('Editor content cannot be represented in its encoding.');
   } else {expected=Buffer.from(text,'utf8');if(expected.toString('utf8')!==text)throw Error('Editor content is not valid UTF-8.');}
   const flags=require('node:fs').constants;
   handle=await fs.open(file,flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK);
   const before=await handle.stat({bigint:true});
   if(!before.isFile() || (before.size!==BigInt(expected.length) && (embedded || before.size!==BigInt(expected.length+3))))throw Error('File size changed.');
   const actual=Buffer.alloc(Number(before.size));
   for(let offset=0;offset<actual.length;){const {bytesRead}=await handle.read(actual,offset,actual.length-offset,offset);if(!bytesRead)throw Error('File was truncated.');offset+=bytesRead;}
   const after=await handle.stat({bigint:true}),current=await fs.lstat(file,{bigint:true});
   if(['dev','ino','uid','mode','size','mtimeNs','ctimeNs'].some(key=>before[key]!==after[key] || before[key]!==current[key]))throw Error('File changed during verification.');
   const bom=!embedded && actual.length===expected.length+3 && actual[0]===0xef && actual[1]===0xbb && actual[2]===0xbf;
   if(!(bom?actual.subarray(3).equals(expected):actual.equals(expected)))throw Error('Editor and file differ.');
   try{operation.assertCurrent();}catch(error){validationFailed=true;throw error;}
   if(document.isClosed || document.isDirty || document.version!==version || document.uri?.scheme!=='file' || document.uri.fsPath!==file || document.getText()!==text || embedded && document.encoding!==embedded.encoding)throw Error('Editor changed during verification.');
   verified={version,text,identity:['dev','ino','uid','mode','size','mtimeNs','ctimeNs'].map(key=>String(before[key])).join(':')};
  } catch(cause) {
   failure=operation.cancelController.signal.aborted?operation.cancelController.signal.reason:validationFailed?cause:Error(t(embedded?'The Go embedded resource on disk does not match the editor. Save it and run again.':'The Go disk source does not match the editor. Save the Go sources and run again.'),{cause});
  } finally {if(handle)try{await handle.close();}catch(error){if(failure)throw new AggregateError([failure,error],'Go source verification and file cleanup failed.',{cause:failure});throw error;}}
  if(failure)throw failure;
  return verified;
 }
 async function tasks(binding,config,runId=randomUUID(),prepare=true,needsOutput=true,localExecution=false) {
  const toolchain=await verifyToolchain(config.toolchain,environment),cwd=await targetDirectory(binding,config.target);
  const dirs=await cacheDirectories(binding,prepare);
  const output=path.join(dirs.build,'program-'+runId);
  if(needsOutput)try {await fs.lstat(output);throw Error(t('The Go output already exists. Existing content was preserved.'));}catch(error){if(error.code!=='ENOENT')throw error;}
  const env={GOROOT:toolchain.root,GOPROXY:'off',GOSUMDB:'off',GOTOOLCHAIN:'local',GOENV:'off',GOWORK:'off',GOFLAGS:'',GOPATH:dirs.gopath,GOMODCACHE:dirs.modules,GOCACHE:dirs.cache,TMPDIR:dirs.tmp,CGO_ENABLED:'0',GO111MODULE:config.mode==='module'?'on':'off'};
  if(localExecution) {
   const os={darwin:'darwin',linux:'linux',win32:'windows'}[process.platform],arch={x64:'amd64',arm64:'arm64'}[process.arch];
   if(!os || !arch)throw Error(t('The current platform is not supported for local Go execution.'));
   env.GOOS=os;env.GOARCH=arch;
  }
  const definition=stage=>({type:'ynx-go',stage,runId,target:config.target});
  const build=new api.Task(definition('build'),binding.folder,t('Build Go package'),'YNX Go',new api.ProcessExecution(toolchain.executable,['build',...(config.mode==='module'?['-mod=readonly']:[]),'-o',output,'.'],{cwd,env}),['$ynx-go-compile']);
  // runId must stay unique for cancellation/event ownership. Dedicated panels
  // compare that ID and therefore allocate a new terminal on every retry.
  // Shared task panels reuse only idle task terminals, never a running task.
  build.group=api.TaskGroup.Build;build.presentationOptions={reveal:api.TaskRevealKind.Always,panel:api.TaskPanelKind.Shared,clear:true};
  const run=new api.Task(definition('run'),binding.folder,t('Run Go package'),'YNX Go',new api.ProcessExecution(output,[],{cwd,env}),[]);
  run.presentationOptions={reveal:api.TaskRevealKind.Always,panel:api.TaskPanelKind.Shared,clear:false};
  const testTask=new api.Task(definition('test'),binding.folder,t('Test Go package'),'YNX Go',new api.ProcessExecution(toolchain.executable,['test',...(config.mode==='module'?['-mod=readonly']:[]),'-count=1','-v','.'],{cwd,env}),['$ynx-go-compile']);
  testTask.group=api.TaskGroup.Test;testTask.presentationOptions={reveal:api.TaskRevealKind.Always,panel:api.TaskPanelKind.Shared,clear:true};
  await binding.verify();return {build,run,test:testTask,output,cwd};
 }

 async function execute(kind, menuOwner, currentFile=false) {
  if(active || configuring || recoveryCancellation)throw Error(t('A Go operation is already running. Cancel it before running again.'));
  // Claim the original request before the first asynchronous read. Configuration
  // and execution share this owner; callbacks cannot create a second Run.
  const operation={kind,cancelled:false,preparing:true,document:api.window?.activeTextEditor?.document,cancelController:new AbortController(),savedSources:[],descriptorProofs:new Map()};
  if(menuOwner)menuOwner.operation=operation;
  operation.onCleanup=code=>{if(active===operation)active=undefined;menuOwner?.confirmOriginalExit?.(code);};active=operation;
  try {
   const binding=await project();
   operation.binding=binding;
   if(menuOwner) {
    await menuOwner.binding.verify();
    if(binding.root!==menuOwner.binding.root || binding.id!==menuOwner.binding.id || binding.folder!==menuOwner.binding.folder || binding.dev!==menuOwner.binding.dev || binding.ino!==menuOwner.binding.ino)throw Error(t('The Go project changed. Configure or run it again.'));
   }
   operation.assertCurrent=(allowEditorSwitch=false)=>{
    binding.assertCurrent();
    assertNoRecoveredTasks();
    if(active!==operation || operation.cancelled || !allowEditorSwitch && api.window?.activeTextEditor?.document!==operation.document)throw Error(t('The Go project changed. Configure or run it again.'));
    if(operation.retainedConfiguration!==undefined && JSON.stringify(readConfiguration(binding))!==operation.retainedConfiguration)throw Error(t('The Go project changed. Configure or run it again.'));
    if(operation.document?.languageId==='go' && operation.document.uri?.scheme==='untitled')throw Error(t('The current Go file is untitled. Open a saved project source before building or testing.'));
    for(const saved of operation.savedSources)if(saved.document.isClosed || saved.document.isDirty || saved.document.version!==saved.version || saved.document.uri.scheme!=='file' || saved.document.uri.fsPath!==saved.path || Object.hasOwn(saved,'embeddedText') && (saved.document.encoding!==saved.encoding || saved.document.getText()!==saved.embeddedText))throw Error(t(operation.embedInputs?.has(saved.path)?'Go embedded resource changed. Review it and run again.':'Save the Go sources before running.'));
    // The live document collection can grow without an editor switch. A new
    // model has not crossed this request's save RPC, even if its dirty mirror
    // still says clean. Let a fresh request save it instead of chasing edits.
    if(operation.sourcesSaved)for(const document of api.workspace.textDocuments||[]) {
     if(document.isClosed || document.uri?.scheme!=='file' || (!document.uri.fsPath.endsWith('.go') && !operation.inputDescriptors?.has(document.uri.fsPath)) || operation.savedSources.some(saved=>saved.document===document))continue;
     const relative=path.relative(binding.root,document.uri.fsPath);
     if(relative && relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative))throw Error(t(operation.embedInputs?.has(document.uri.fsPath)?'Go embedded resource changed. Review it and run again.':'Save the Go sources before running.'));
    }
   };
   operation.verify=async(allowEditorSwitch=false)=>{
    await binding.verify();await verifyRestoration(operation,operation.cancelController.signal);operation.assertCurrent(allowEditorSwitch);
    // A case-only alias can point inside this project even when path.relative
    // classifies its editor as external. Never compile an older disk version
    // while such an editor is omitted from the owned save/identity checks.
    const observedDocuments=[...(api.workspace.textDocuments||[])],sourceIdentities=new Map();
    for(const document of new Set([...observedDocuments,operation.document])) {
     const file=document?.uri?.fsPath;
     if(document?.isClosed || document?.uri?.scheme!=='file' || typeof file!=='string')continue;
     const source=file.endsWith('.go'),folded=file.normalize('NFC').toLowerCase();
     const moduleAlias=operation.inputDescriptors && [...operation.inputDescriptors].some(input=>['go.mod','go.sum'].includes(path.basename(input)) && input!==file && input.normalize('NFC').toLowerCase()===folded);
     if((!source && !moduleAlias) ||
        !containsPath(binding.root.normalize('NFC').toLowerCase(),file.normalize('NFC').toLowerCase()))continue;
     let parent,actual;
     try {parent=await fs.realpath(path.dirname(file));actual=await fs.realpath(file);}
     catch(error){if(error.code!=='ENOENT')throw error;}
     if(parent && containsPath(binding.root,parent) && (parent!==path.dirname(file) || actual && actual!==file))
      throw Error(t(source?'Go source uses an alternate project path. Reopen the original file before running.':'Go module file uses an alternate project path. Reopen the original file before running.'));
     if(source && actual && containsPath(binding.root,actual)) {
      let stat;try{stat=await fs.lstat(file,{bigint:true});}catch(error){if(error.code!=='ENOENT')throw error;}
      if(stat?.isFile()) {
       const identity=`${stat.dev}:${stat.ino}`,previous=sourceIdentities.get(identity);
       if(previous && previous!==document)throw Error(t('Multiple Go source editors refer to the same file. Review them before running.'));
       sourceIdentities.set(identity,document);
      }
     }
    }
    const currentDocuments=api.workspace.textDocuments||[];
    if(observedDocuments.length!==currentDocuments.length || observedDocuments.some((document,index)=>currentDocuments[index]!==document))throw Error(t('Save the Go sources before running.'));
    operation.assertCurrent(allowEditorSwitch);
    for(const [file,identity] of operation.descriptorProofs) {
     let current;try{current=await descriptorIdentity(file,identity==='absent',operation.descriptorCanonical?.get(file)||file);}catch(error){if(operation.embedInputs?.has(file))throw Error(t('Go embedded resource changed. Review it and run again.'),{cause:error});throw error;}
     if(current!==identity)throw Error(t(operation.embedInputs?.has(file)?'Go embedded resource changed. Review it and run again.':'Save the Go sources before running.'));
    }
    if(operation.verifyEmbeds)await operation.verifyEmbeds();
    await resolveForeignScopes(operation.cancelController.signal);operation.assertCurrent(allowEditorSwitch);
   };
   if(operation.cancelled)return {cancelled:true};await operation.verify();
   let config=readConfiguration(binding),staleConfiguration;
   if(menuOwner && JSON.stringify(config)!==menuOwner.configuration)throw Error(t('The Go project changed. Configure or run it again.'));
   if(config) {
    try {await verifyToolchain(config.toolchain,environment);}
    catch(error) {
     // Persisted choices are not runtime admission. Recover only a typed stale
     // choice through the normal picker, retaining the original request owner.
     // Runtime metadata, permissions and unsafe binary failures remain errors.
     if(error.code!=='YNX_GO_CONFIGURATION_STALE')throw error;
     await operation.verify();
     if(mayReuseSavedTarget(operation.document)) {operation.retainedConfiguration=JSON.stringify(config);staleConfiguration=JSON.parse(operation.retainedConfiguration);}
     config=undefined;
    }
   }
   if(!config){config=await configure(operation,binding,staleConfiguration);if(!config)return;}
   if(operation.cancelled)return {cancelled:true};await operation.verify();
   if(currentFile) {
    operation.retainedConfiguration=JSON.stringify(readConfiguration(binding));
    const document=operation.document,file=document?.uri?.fsPath;
    if(document?.languageId!=='go' || document.uri?.scheme!=='file' || typeof file!=='string' || !file.endsWith('.go') || document.isClosed)throw Error(t('Open a saved Go source file to run its package.'));
    const directory=path.dirname(file),target=path.relative(binding.root,directory).split(path.sep).join('/')||'.';
    if(!validTarget(target) || await fs.realpath(file)!==file)throw Error(t('Select a regular Go file inside this project.'));
    await targetDirectory(binding,target);await operation.verify();
    const mode=(await moduleInputs(binding,directory,api.workspace.textDocuments||[])).size?'module':'package';
    await operation.verify();
    config={...config,target,mode};
   }
   const configuredMode=config.mode;
   const prepared=await tasks(binding,config,randomUUID(),true,kind!=='test',kind==='run'||kind==='test');
   operation.runId=prepared.build.definition.runId;
   if(operation.cancelled)return {cancelled:true};
   const documents=new Set([...(api.workspace.textDocuments||[]),operation.document]);
   const descriptors=await moduleInputs(binding,prepared.cwd,[...documents]);
   operation.inputDescriptors=new Set(descriptors);
   // A newly opened, unsaved nearer manifest can change the owning module.
   for(let directory=prepared.cwd;;directory=path.dirname(directory)) {
    const manifest=path.join(directory,'go.mod');operation.inputDescriptors.add(manifest);
    if(directory===binding.root || descriptors.has(manifest))break;
   }
   // The dirty flag is an asynchronous mirror. Cross the editor's normal save
   // RPC even when it still appears clean; no compiler may read an old disk copy.
   for(const document of documents) {
    if(document?.uri?.scheme!=='file' || !document.uri.fsPath.endsWith('.go') && !descriptors.has(document.uri.fsPath))continue;
    const relative=path.relative(binding.root,document.uri.fsPath);
    if(!relative || relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative))continue;
    if(operation.cancelled)return {cancelled:true};await operation.verify();
    if(document.isClosed)throw Error(t('Save the Go sources before running.'));
    if(descriptors.has(document.uri.fsPath)) {
     if(await fs.realpath(path.dirname(document.uri.fsPath))!==path.dirname(document.uri.fsPath))throw Error(t('Save the Go sources before running.'));
     try {const stat=await fs.lstat(document.uri.fsPath);if(!stat.isFile() || stat.isSymbolicLink() || await fs.realpath(document.uri.fsPath)!==document.uri.fsPath)throw Error(t('Save the Go sources before running.'));}
     catch(error){if(error.code!=='ENOENT')throw error;}
    }
    const savingPath=document.uri.fsPath,preSaveEncoding=document.encoding;let saved,preSaveBOM=false;
    if(preSaveEncoding==='utf8') {const before=await descriptorIdentity(savingPath,true);if(before!=='absent')preSaveBOM=await savedUtf8BOM(savingPath,before);}
    try {saved=await saveOriginal(document,savingPath,operation,()=>{if(document.isClosed || document.uri?.scheme!=='file' || document.uri.fsPath!==savingPath)throw Error(t('Save the Go sources before running.'));});}
    catch(error){if(operation.cancelled)return {cancelled:true};throw error;}
    if(operation.cancelled)return {cancelled:true};await operation.verify();
    if(saved!==true || document.isClosed || document.isDirty || document.uri.scheme!=='file' || document.uri.fsPath!==savingPath)throw Error(t('Save the Go sources before running.'));
    const verified=await verifySavedText(document,savingPath,operation);
    operation.assertCurrent();
    if(document.isClosed || document.isDirty || document.version!==verified.version || document.uri?.scheme!=='file' || document.uri.fsPath!==savingPath || document.getText()!==verified.text)throw Error(t('The Go disk source does not match the editor. Save the Go sources and run again.'));
    const verifiedIdentity=await descriptorIdentity(savingPath);
    operation.assertCurrent();
    if(verifiedIdentity!==verified.identity || document.isClosed || document.isDirty || document.version!==verified.version || document.uri?.scheme!=='file' || document.uri.fsPath!==savingPath || document.getText()!==verified.text)throw Error(t('The Go disk source does not match the editor. Save the Go sources and run again.'));
    operation.savedSources.push({document,path:savingPath,version:verified.version,preSaveEncoding,preSaveBOM});
    // Capture after save so the editor's legitimate atomic replacement is
    // accepted, then reject any later disk or editor change before dispatch.
    operation.descriptorProofs.set(savingPath,verifiedIdentity);
   }
   // Resolve actual embedded files only after saving the Go sources that name
   // them. Do not save unrelated project documents or guess glob semantics.
   await operation.verify();
   const goCommand=prepared.build.execution.process ?? prepared.build.execution.command;
   const embedInputs=await discoverEmbedInputs(goCommand,prepared.cwd,prepared.build.execution.options.env,binding.root,kind==='test',operation.cancelController.signal);
   await operation.verify();
   operation.embedInputs=new Set(embedInputs);
   // go list cannot enumerate an editor buffer which does not yet exist on
   // disk. Do not silently compile a partial wildcard match in that case.
   const resolveEmbedParent=async parent=>{
    const signal=operation.cancelController.signal,owner=api.commands;signal.throwIfAborted();
    let pending=pendingScopeQueries.get(owner);if(!pending){pending=new Set();pendingScopeQueries.set(owner,pending);}
    if(pending.size>=2)throw Error(t('Earlier Go project path lookups are still pending. Wait before retrying.'));
    const original=Promise.resolve().then(()=>{signal.throwIfAborted();return fs.realpath(parent);});pending.add(original);
    void original.then(()=>pending.delete(original),()=>pending.delete(original));let timer;
    try{return await waitForSignal(()=>Promise.race([original,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(t('Go project path lookup timed out.'))),5000);})]),signal);}
    finally{clearTimeout(timer);}
   };
   const verifyNewEmbedCandidates=async documents=>{for(const document of documents) {
    const file=document?.uri?.fsPath;
    if(document?.uri?.scheme!=='file' || document.isClosed || typeof file!=='string')continue;
    let candidate=file;
    if(!embedInputs.patternDirectories?.some(dir=>containsPath(dir,candidate))) {
     // Resolve only plausible case/normalization aliases; never probe an
     // unrelated editor outside the admitted project.
     const folded=file.normalize('NFC').toLowerCase();
     if(!embedInputs.patternDirectories?.some(dir=>containsPath(dir.normalize('NFC').toLowerCase(),folded)))continue;
     let parent=path.dirname(file);const missing=[];
     for(;;) {
      if(!containsPath(binding.root.normalize('NFC').toLowerCase(),parent.normalize('NFC').toLowerCase())){parent=undefined;break;}
      try{parent=await resolveEmbedParent(parent);break;}
      catch(error){if(error.code!=='ENOENT')throw error;const next=path.dirname(parent);if(next===parent){parent=undefined;break;}missing.unshift(path.basename(parent));parent=next;}
     }
     if(!parent)continue;
     candidate=path.join(parent,...missing,path.basename(file));
     if(!embedInputs.patternDirectories.some(dir=>containsPath(dir,candidate)))continue;
    }
    if(embedInputs.patternRecords && !couldMatchGoEmbed(candidate,embedInputs.patternRecords))continue;
    try { await fs.lstat(file); } catch(error) { if(error.code==='ENOENT')throw Error(t('Save new project files before running a package with embedded resources.')); throw error; }
   }};
   await verifyNewEmbedCandidates(api.workspace.textDocuments||[]);
   for(const file of embedInputs)operation.inputDescriptors.add(file);
   const collectEmbedEditors=async()=>{
    const editors=new Map(),identities=new Map(),key=stat=>`${stat.dev}:${stat.ino}`;
    for(const file of embedInputs) {
     const stat=await fs.lstat(file,{bigint:true});if(!stat.isFile() || stat.isSymbolicLink())throw Error(t('Go embedded resource changed. Review it and run again.'));
     const values=identities.get(key(stat))||[];values.push(file);identities.set(key(stat),values);
    }
    if(!embedInputs.length)return editors;
    for(const document of api.workspace.textDocuments||[]) {
     const file=document?.uri?.fsPath;if(document?.uri?.scheme!=='file' || typeof file!=='string' || document.isClosed)continue;
     if(!containsPath(binding.root,file)) {
      // A path outside this workspace is not an input. Permit case-only
      // workspace aliases to reach the identity check without probing wholly
      // unrelated locations that the sandbox may not allow us to read.
      if(!containsPath(binding.root.normalize('NFC').toLowerCase(),file.normalize('NFC').toLowerCase()))continue;
      let parent;try{parent=await fs.realpath(path.dirname(file));}catch(error){if(error.code==='ENOENT')continue;throw error;}
      if(!containsPath(binding.root,parent))continue;
     }
     let input=embedInputs.includes(file)?file:undefined;
     if(!input) {
      let stat;try{stat=await fs.lstat(file,{bigint:true});}catch(error){if(error.code==='ENOENT')continue;throw error;}
      if(stat.isSymbolicLink()) {
       let target;try{target=await fs.stat(file,{bigint:true});}catch(error){if(error.code==='ENOENT')continue;throw error;}
       if(identities.has(key(target)))throw Error(t('Go embedded resource changed. Review it and run again.'));
       continue;
      }
      const matches=stat.isFile()?identities.get(key(stat)):undefined;
      if(matches?.length>1)throw Error(t('The Go embedded resource has multiple open editors. Review them before running.'));
      input=matches?.[0];
     }
     if(!input)continue;
     if(editors.has(input) && editors.get(input)!==document)throw Error(t('The Go embedded resource has multiple open editors. Review them before running.'));
     editors.set(input,document);
    }
    return editors;
   };
   const embedEditors=await collectEmbedEditors();
   const sameDocuments=(left,right)=>left.length===right.length && new Set(left).size===left.length && left.every(document=>right.includes(document));
   const verifyEmbedEditors=async()=>{
    const observed=[...(api.workspace.textDocuments||[])];await verifyNewEmbedCandidates(observed);
    const current=await collectEmbedEditors(),after=api.workspace.textDocuments||[];
    if(!sameDocuments(observed,after) || current.size!==embedEditors.size || [...current].some(([file,document])=>embedEditors.get(file)!==document))throw Error(t('Go embedded resource changed. Review it and run again.'));
    return observed;
   };
   const embeddedIdentity=async(file,expected=file)=>{
    try{return await descriptorIdentity(file,false,expected);}
    catch(error){throw Error(t('Go embedded resource changed. Review it and run again.'),{cause:error});}
   };
   for(const [input,document] of embedEditors) {
    const file=document.uri.fsPath;
    await operation.verify();if(document.isClosed)throw Error(t('Save the Go sources before running.'));
    const beforeIdentity=await embeddedIdentity(file,input);
    if(beforeIdentity!==await embeddedIdentity(input))throw Error(t('Go embedded resource changed. Review it and run again.'));
    let verified;const existing=operation.savedSources.find(saved=>saved.document===document);
    const encoding=document.encoding,codec=encoding==='utf8bom'?'utf8':encoding||'utf8';
    if(typeof encoding!=='undefined' && typeof encoding!=='string' || !iconv.encodingExists(codec))throw Error(t('The Go embedded resource encoding cannot be verified. Save and close its editor before running.'));
    if(existing && existing.preSaveEncoding!==encoding)throw Error(t('Go embedded resource changed. Review it and run again.'));
    const hasBOM=encoding==='utf8bom' || encoding==='utf16le' || encoding==='utf16be' || encoding==='utf8' && (existing?existing.preSaveBOM:await savedUtf8BOM(file,beforeIdentity));
    if(!existing) {
     const observed=await verifyEmbedEditors();
     const saved=await saveOriginal(document,file,operation,()=>{
      const current=api.workspace.textDocuments||[];
      if(!sameDocuments(observed,current) || !current.includes(document) || document.isClosed || document.uri?.scheme!=='file' || document.uri.fsPath!==file || document.encoding!==encoding)
       throw Error(t('Go embedded resource changed. Review it and run again.'));
     });
     if(saved!==true || document.isClosed || document.isDirty || document.uri.scheme!=='file' || document.uri.fsPath!==file)throw Error(t('Save the Go sources before running.'));
    }
    verified=await verifySavedText(document,file,operation,{encoding,hasBOM});
    operation.assertCurrent();
    if(document.isClosed || document.isDirty || document.version!==verified.version || existing && existing.version!==verified.version || document.uri?.scheme!=='file' || document.uri.fsPath!==file || document.encoding!==encoding || document.getText()!==verified.text)throw Error(t('The Go embedded resource on disk does not match the editor. Save it and run again.'));
    const identity=await embeddedIdentity(file,input);
    if(identity!==await embeddedIdentity(input) || identity!==verified.identity)throw Error(t('Go embedded resource changed. Review it and run again.'));
    operation.assertCurrent();
    if(document.isClosed || document.isDirty || document.version!==verified.version || document.uri?.scheme!=='file' || document.uri.fsPath!==file || document.encoding!==encoding || document.getText()!==verified.text)throw Error(t('The Go embedded resource on disk does not match the editor. Save it and run again.'));
    if(existing){existing.encoding=encoding;existing.embeddedText=verified.text;}
    else operation.savedSources.push({document,path:file,version:verified.version,encoding,embeddedText:verified.text});
    operation.descriptorCanonical ||= new Map();operation.descriptorCanonical.set(file,input);
    operation.embedInputs.add(file);operation.inputDescriptors.add(file);
    operation.descriptorProofs.set(file,identity);operation.descriptorProofs.set(input,identity);
   }
   operation.verifyEmbeds=verifyEmbedEditors;
   for(const file of embedInputs)if(!operation.descriptorProofs.has(file))operation.descriptorProofs.set(file,await descriptorIdentity(file));
   operation.sourcesSaved=true;
   if(operation.cancelled)return {cancelled:true};await operation.verify();
   const verifyEmbedSet=async()=>{
    const current=await discoverEmbedInputs(goCommand,prepared.cwd,prepared.build.execution.options.env,binding.root,kind==='test',operation.cancelController.signal);
    if(current.length!==embedInputs.length || current.some((file,index)=>file!==embedInputs[index]))throw Error(t('Go embedded resource changed. Review it and run again.'));
   };
   await verifyEmbedSet();
   await operation.verify();
   const savedDescriptors=await moduleInputs(binding,prepared.cwd);
   await operation.verify();
   // Keep the user's persisted mode and the original task request. Saving a
   // new module does not silently authorize changing either during this run.
   if((savedDescriptors.size?'module':'package')!==configuredMode || [...descriptors].some(file=>!savedDescriptors.has(file)))throw Error(t('The Go project configuration is invalid. Configure Go for this project again.'));
   for(const file of savedDescriptors)if(!operation.descriptorProofs.has(file))operation.descriptorProofs.set(file,await descriptorIdentity(file,true));
   for(const file of operation.inputDescriptors)if(!operation.descriptorProofs.has(file)) {
    const identity=await descriptorIdentity(file,true);
    if(identity!=='absent')throw Error(t('Save the Go sources before running.'));
    operation.descriptorProofs.set(file,identity);
   }
   await operation.verify();
   operation.preparing=false;
   // Tests compile their own test binary, including library packages. Reuse
   // the original operation owner and task lifecycle; never launch a main
   // program or bypass the first-use save/configuration checks to test.
   if(kind==='test') {
    const exitCode=await executeGoTask(api,prepared.test,operation);
    // Cancellation is returned only after the original task has finished its
    // stop handshake. A project switch can already have retired the binding.
    if(operation.cancelled)return {cancelled:true};
    if(operation.detached)return {detached:true,inputUnverified:true,originalProject:binding.root,observedExitCode:exitCode};
    if(exitCode===undefined) { await binding.verify();return {unknown:true}; }
    // Once the test has ended, browsing another tab does not change the
    // original project or its saved inputs. All other identity checks remain.
    try { await verifyEmbedSet();await operation.verify(true); }
    catch(cause) {
     if(operation.detached)return {detached:true,inputUnverified:true,originalProject:binding.root,observedExitCode:exitCode};
     if(operation.cancelled && cause===operation.cancelController.signal.reason)return {cancelled:true,inputUnverified:true,observedExitCode:exitCode};
     const error=Error(t('Go test finished, but the project or sources could not be verified. Check the task terminal and run the test again.'),{cause});
     error.code='YNX_GO_TEST_UNVERIFIED';error.exitCode=exitCode;throw error;
    }
    return {exitCode};
   }
   const buildExit=await executeGoTask(api,prepared.build,operation);
   if(operation.cancelled)return {cancelled:true};
   if(kind==='build' && operation.detached)return {detached:true,inputUnverified:true,originalProject:binding.root,observedExitCode:buildExit};
   if(kind==='build' && Number.isInteger(buildExit) && !operation.cancelled) {
    try { await binding.verify();if(buildExit===0)await verifyEmbedSet();await operation.verify(true); }
    catch(cause) {
     if(operation.detached)return {detached:true,inputUnverified:true,originalProject:binding.root,observedExitCode:buildExit};
     if(operation.cancelled && cause===operation.cancelController.signal.reason)return {cancelled:true,inputUnverified:true,observedExitCode:buildExit};
     const error=Error(t('Go build finished, but the project or sources could not be verified. Check the task terminal and run the build again.'),{cause});
     error.code='YNX_GO_BUILD_UNVERIFIED';error.exitCode=buildExit;throw error;
    }
    return {exitCode:buildExit};
   }
   await binding.verify();
   if(operation.cancelled)return {cancelled:true};
   if(buildExit===0)await verifyEmbedSet();
   await operation.verify(kind==='build');
   if(buildExit===undefined)return {unknown:true};
   if(kind==='build')return {exitCode:buildExit};
   if(buildExit!==0)throw Error(t('Go build failed. Read the task terminal diagnostics, fix the sources or provide local dependencies, and run again.'));
   const stat=await fs.lstat(prepared.output,{bigint:true});
   const sameOutput=value=>value.isFile() && ['dev','ino','uid','mode','size','mtimeNs','ctimeNs'].every(key=>value[key]===stat[key]);
   if(!stat.isFile() || stat.isSymbolicLink() || !(stat.mode&0o111n))throw Error(t('This Go package is a library, not a runnable main package. The build completed; no program was executed.'));
   const flags=require('node:fs').constants,header=await fs.open(prepared.output,flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK);let magic;try{const opened=await header.stat({bigint:true});if(!sameOutput(opened))throw Error(t('The Go output changed. Existing content was preserved.'));const bytes=Buffer.alloc(4);await header.read(bytes,0,4,0);if(!sameOutput(await header.stat({bigint:true})))throw Error(t('The Go output changed. Existing content was preserved.'));magic=bytes.toString('hex');}finally{await header.close();}
   if(!['cffaedfe','feedfacf','7f454c46'].includes(magic) && !magic.startsWith('4d5a'))throw Error(t('This Go package is a library, not a runnable main package. The build completed; no program was executed.'));
   if(operation.cancelled)return {cancelled:true};
   // Executable inspection crosses asynchronous filesystem reads. Recheck the
   // original source/editor/project owner before admitting its program task.
   await operation.verify();
   const current=await fs.lstat(prepared.output,{bigint:true});if(!sameOutput(current) || current.isSymbolicLink())throw Error(t('The Go output changed. Existing content was preserved.'));
   const exitCode=await executeGoTask(api,prepared.run,operation);
   // The original task has finished its cancellation handshake. A workspace
   // switch may have retired its binding in the meantime; that must not turn
   // the confirmed stop into a project-change error or restart the program.
   if(operation.cancelled)return {cancelled:true};
   if(operation.detached)return {detached:true,inputUnverified:true,originalProject:binding.root,observedExitCode:exitCode};
   try { await binding.verify(); }
   catch(error) { if(operation.detached)return {detached:true,inputUnverified:true,originalProject:binding.root,observedExitCode:exitCode}; throw error; }
   return exitCode===undefined ? {unknown:true} : {exitCode};
  } catch(error) {if(operation.cancelled && error===operation.cancelController.signal.reason)return {cancelled:true};throw error;}
  finally {if(active===operation && !operation.cleanupPending)active=undefined;}
 }
 function cancelOriginal(){if(active){active.cancelled=true;active.cancelController.abort();}if(configurationAbort){configurationAbort.abort();return true;}if(!active)return disposed?false:cancelRestored();active.execution?.terminate();return true;}
 function cancelDetached(operation){
  if(operation.pendingCancel)return operation.pendingCancel;
  const binding=operation.binding,epoch=workspaceEpoch;
  if(!binding)return false;
  const folders=api.workspace.workspaceFolders,folder=folders?.[0];
  if(!Array.isArray(folders) || folders.length!==1 || folder?.uri?.scheme!=='file' || folder.uri.fsPath!==binding.folderPath)return false;
  const pending=Promise.resolve().then(project).then(async current=>{
   if(current.root!==binding.root || current.id!==binding.id || current.dev!==binding.dev || current.ino!==binding.ino)throw Error(t('The Go project changed. Configure or run it again.'));
   await current.verify();
   if(active!==operation || disposed || !operation.detached || workspaceEpoch!==epoch)return false;
   current.assertCurrent();return cancelOriginal();
  });
  operation.pendingCancel=pending;
  const release=()=>{if(!operation.cancelled && operation.pendingCancel===pending)operation.pendingCancel=undefined;};
  void pending.then(release,release);return pending;
 }
 const lifetime={configure,build:()=>execute('build'),run:options=>execute('run',undefined,options?.currentFile===true),test:()=>execute('test'),cancelMenu(id,instance){const entry=menuControllers.get(instance);if(!entry || entry.runId!==id)return false;entry.terminal.close();return true;},cancel(){if(active?.detached)return cancelDetached(active);return cancelOriginal();},dispose(){disposed=true;recoveryCancellation?.cancelController.abort();cancelOriginal();},status:()=>{const recovered=recoveredTasks();return {running:!!active||!!recoveryCancellation||recovered.unknown||recovered.owned.length>0,configuring};}};
 if(api.workspace.onDidChangeWorkspaceFolders)context.subscriptions.push(api.workspace.onDidChangeWorkspaceFolders(()=>{
  workspaceEpoch++;
  recoveryCancellation?.cancelController.abort();
  // Once the original build, test or program has been handed to the task host, keep
  // that exact task and its terminal alive. Its exit remains an observation
  // of the old project, not a verified build of the newly selected workspace.
  if(active && !active.cancelled && ['build','test','run'].includes(active.kind) && active.dispatchedStage===active.kind) active.detached=true;
  else if(active || configurationAbort)lifetime.cancel();
 }));
 if(api.window?.onDidChangeActiveTextEditor)context.subscriptions.push(api.window.onDidChangeActiveTextEditor(editor=>{
  if(active?.preparing && editor?.document!==active.document){active.cancelled=true;active.cancelController.abort();configurationAbort?.abort();}
 }));
 async function menuTask(binding,config) {
  const configuration=JSON.stringify(config);
  await tasks(binding,config,randomUUID(),false);
  const definition={type:'ynx-go-menu',target:config.target,runId:randomUUID()};
  const execution=new api.CustomExecution(async resolved=>{
   const instance=resolved?.__ynxGoMenuExecution;
   // A reused instance may still belong to an earlier live controller. Its
   // outcome must remain unconfirmed rather than retiring that identity.
   if(menuControllers.has(instance))return createGoMenuTerminal(api,async()=>{throw Error(t('The original Go build controller identity is unavailable.'));},()=>{},t);
   // Without a backend-issued instance, this callback cannot establish which
   // controller the host would complete. Do not manufacture an exit for it.
   if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(instance||''))
    return createGoMenuTerminal(api,async()=>{throw Error(t('The original Go build controller identity is unavailable.'));},()=>{},t);
   if(resolved?.type!==definition.type || resolved.target!==definition.target || resolved.runId!==definition.runId)
    // Admission failed before the build workflow or any task dispatch. This
    // particular failure is definitive and must not leave a phantom task open.
    return createGoMenuTerminal(api,async()=>({exitCode:1,error:t('The original Go build controller identity is unavailable.')}),()=>{},t);
   const owner={binding,configuration};
   const terminal=createGoMenuTerminal(api,async()=>{
    try{return await execute('build',owner);}
    catch(error){
     if(owner.operation?.cleanupPending)throw error;
     const message=t(error?.message || 'Go build failed.');
     // The controller must fail when inputs cannot be verified, even when
     // the real compiler exited successfully. Show that original exit
     // separately so it is not confused with the controller's status.
     const observed=error?.code==='YNX_GO_BUILD_UNVERIFIED' && Number.isInteger(error.exitCode)
      ? `\r\n${t('Go build process exit code:')} ${error.exitCode}` : '';
     return {exitCode:1,error:message+observed};
    }
   },()=>{if(owner.operation && active===owner.operation)cancelOriginal();},t);
   owner.confirmOriginalExit=code=>terminal.confirmOriginalExit(code);
   const entry={runId:definition.runId,terminal};menuControllers.set(instance,entry);
   terminal.onDidClose(()=>{if(menuControllers.get(instance)===entry)menuControllers.delete(instance);});
   return terminal;
  });
  const task=new api.Task(definition,binding.folder,t('Build Go package'),'YNX Go Build',execution,[]);
  task.group=api.TaskGroup.Build;task.presentationOptions={reveal:api.TaskRevealKind.Always,panel:api.TaskPanelKind.Shared,clear:true};
  return task;
 }
 context.subscriptions.push(api.tasks.registerTaskProvider('ynx-go-menu',{
  async provideTasks(){const binding=await project(),config=readConfiguration(binding);return config?[await menuTask(binding,config)]:[];},
  async resolveTask(saved){
   const binding=await project(),config=readConfiguration(binding),definition=saved?.definition,uri=saved?.scope?.uri;
   if(!config || definition?.type!=='ynx-go-menu' || definition.target!==config.target || uri?.scheme!=='file' || uri.fsPath!==binding.root)return undefined;
   return menuTask(binding,config);
  },
 }),lifetime);
 return lifetime;
}
function waitForSignal(start,signal) {
 signal.throwIfAborted();return new Promise((resolve,reject)=>{const stop=()=>reject(signal.reason);signal.addEventListener('abort',stop,{once:true});Promise.resolve().then(()=>{signal.throwIfAborted();return start();}).then(value=>{signal.removeEventListener('abort',stop);signal.aborted?reject(signal.reason):resolve(value);},error=>{signal.removeEventListener('abort',stop);reject(error);});});
}
function executeGoTask(api,task,operation) {
  return new Promise((resolve,reject)=>{
   let done=false,execution,originalTerminate,dispatched=false,terminationRequested=false,terminationPending=false,observedEnd=false,observedCode,startListener;
   const scopeKey=scope=>scope?.uri ? JSON.stringify([scope.uri.scheme,scope.uri.fsPath]) : scope;
   const original={runId:task.definition.runId,stage:task.definition.stage,type:task.definition.type,target:task.definition.target,source:task.source,scope:scopeKey(task.scope)};
   // Retain a bounded set until a handle or backend-issued marker binds it.
   const earlyEnds=new Map();
   const matches=event=>{
    const candidate=event?.execution?.task,definition=candidate?.definition;
    return (!execution || event.execution===execution) && definition?.runId===original.runId && definition.stage===original.stage && definition.type===original.type &&
      definition.target===original.target && candidate.source===original.source && scopeKey(candidate.scope)===original.scope;
   };
   const ownedExecution={task,terminate:()=>terminateOwned(),current:()=>execution};
   let cleanupResult;
   const cleanup=()=>{
    if(cleanupResult)return cleanupResult;
    // Keep the first attempt's outcome: a throwing disposer may already have
    // acted, and one failed listener must not skip the remaining listeners.
    cleanupResult={pending:true};const failures=[];
    for(const listener of [processEnd,taskEnd,startListener])try{listener?.dispose();}catch(error){failures.push(error);}
    if(failures.length){cleanupResult={failed:true,error:failures.length===1?failures[0]:new AggregateError(failures,'Go task listener cleanup failed.',{cause:failures[0]})};operation.cleanupPending=true;if(!Object.hasOwn(operation,'cleanupFailure'))operation.cleanupFailure=cleanupResult.error;}
    else {cleanupResult={failed:false};if(operation.execution===ownedExecution)operation.execution=undefined;}
    return cleanupResult;
   };
   const finish=(error,code,failed=false)=>{
    // Rejections may carry any JavaScript value. Their truthiness cannot
    // establish process completion or release an observed live execution.
    if(failed && !Object.hasOwn(operation,'failure'))operation.failure=error;
    if(done){
     if(failed){if(!Object.hasOwn(operation,'cleanupFailure'))operation.cleanupFailure=error;return;}
     if(operation.cleanupPending){const result=cleanup();if(!result.failed && !result.pending){operation.cleanupPending=false;operation.onCleanup?.(observedCode);}}
     return;
    }
    done=true;
    if(failed && (execution || dispatched)){operation.cleanupPending=true;reject(error);terminateOwned();return;}
    const result=cleanup();
    if(result.failed){if(!failed && !Object.hasOwn(operation,'failure'))operation.failure=result.error;reject(failed?error:result.error);return;}
    failed?reject(error):resolve(code);
   };
   function terminateOwned(){
    if(!execution || terminationRequested)return;
    terminationRequested=true;terminationPending=true;
    const succeeded=()=>{terminationPending=false;if(observedEnd)finish(undefined,observedCode);};
    const failed=error=>{
     terminationPending=false;
     if(!observedEnd){finish(error,undefined,true);return;}
     if(!Object.hasOwn(operation,'failure'))operation.failure=error;
     if(done){if(!Object.hasOwn(operation,'cleanupFailure'))operation.cleanupFailure=error;if(operation.cleanupPending){const result=cleanup();if(!result.failed && !result.pending){operation.cleanupPending=false;operation.onCleanup?.(observedCode);}}return;}
     done=true;cleanup();reject(error);
    };
    try {if(!matches({execution}) || execution.terminate!==originalTerminate)throw Error('The original Go task identity changed. Check its task terminal before retrying.');const outcome=originalTerminate.call(execution);if(outcome && typeof outcome.then==='function')Promise.resolve(outcome).then(succeeded,failed);else failed(Error('Go cancellation acknowledgement is unavailable. The original task remains unconfirmed.'));}
    catch(error){failed(error);}
   }
   const markEnd=code=>{if(observedEnd)return;observedEnd=true;observedCode=code;if(!terminationPending)finish(undefined,code);};
   const claimEarly=handle=>{
    if(earlyEnds.has(handle)){markEnd(earlyEnds.get(handle));return true;}
    const marker=handle?.task?.definition?.__ynxGoExecution;
    if(typeof marker!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(marker))return false;
    const candidates=[...earlyEnds].filter(([candidate])=>candidate?.task?.definition?.__ynxGoExecution===marker);
    if(candidates.length!==1)return false;
    markEnd(candidates[0][1]);return true;
   };
   const acceptEnd=(event,code)=>{if(!matches(event))return;if(execution){markEnd(code);return;}if(!earlyEnds.has(event.execution) && earlyEnds.size<128)earlyEnds.set(event.execution,code);};
   const processEnd=api.tasks.onDidEndTaskProcess(event=>acceptEnd(event,event.exitCode));
   const taskEnd=api.tasks.onDidEndTask(event=>acceptEnd(event,undefined));
   // The framework start event can precede the executeTask RPC reply. Retain
   // this exact handle even if that reply fails; it is not proof of no process.
   startListener=api.tasks.onDidStartTask?.(event=>{
    if(done && !operation.cleanupPending || !matches(event) || typeof event.execution.terminate!=='function')return;
    execution ||= event.execution;originalTerminate ||= execution.terminate;operation.execution=ownedExecution;
    if(earlyEnds.has(execution)){markEnd(earlyEnds.get(execution));return;}
    if(operation.cancelled || operation.cleanupPending)terminateOwned();
   });
   Promise.resolve().then(async()=>{if(operation.cancelled){finish(undefined,undefined);return;}if(operation.verify)await operation.verify();if(operation.cancelled){finish(undefined,undefined);return;}operation.assertCurrent?.();dispatched=true;operation.dispatchedStage=task.definition.stage;return api.tasks.executeTask(task);}).then(value=>{
    if(done)return;
    if(!value || typeof value.terminate!=='function'){finish(Error('Go task did not return a live execution. Check its task terminal before retrying.'),undefined,true);return;}
    if(!matches({execution:value})){finish(Error('Go task launch reply does not match the original task identity. Check its task terminal before retrying.'),undefined,true);return;}
    execution ||= value;originalTerminate ||= execution.terminate;operation.execution=ownedExecution;if(execution===value && claimEarly(value))return;if(operation.cancelled)terminateOwned();
   }).catch(error=>finish(error,undefined,true));
  });
 }

module.exports={createGoTasks,validTarget,executeGoTask};
