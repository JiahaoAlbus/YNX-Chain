const {uiKey} = require('./local-workbench-storage-keys');
const {readProjectContext} = require('./bounded-project-context');
class LocalWorkbenchStorage {
  constructor(fallback,api,messages,target=window,context,options={}){this.fallback=fallback;this.api=api;this.messages=messages;this.target=target;this.context=context;this.contextTimeoutMs=options.contextTimeoutMs??1000;this.pending=new Set();this.reads=new Set();this.writeSerial=Promise.resolve();this.writeGeneration=0;this.failure=undefined;this.hasFailure=false;this.reported=false;}
  isLocal(){return Boolean(this.target.webkit?.messageHandlers?.ynxLocalWorkbench);}
  isWindowsCandidate(){return Boolean(this.target.chrome?.webview && this.context);}
  windowsLocal(){
    if(!this.isWindowsCandidate())return Promise.resolve(false);
    // A lost project-context reply is not permission to use unrelated browser
    // storage. Retain that failure for the native close barrier.
    return this.windowsContext ??= (async()=>{
      const read=async()=>{
        const value=await readProjectContext(this.context,this.contextTimeoutMs);
        if(value?.mode==='hosted')return false;
        if(value?.mode==='local' && value.platform==='win32')return true;
        throw Error('Project context is unavailable or invalid. Existing workspace data was retained.');
      };
      try{return await read();}catch(first){try{return await read();}catch{throw first;}}
    })();
  }
  report(error){if(!this.hasFailure){this.hasFailure=true;this.failure=error;}if(!this.reported){this.reported=true;try{Promise.resolve(this.messages.error('Your local workspace layout could not be saved or restored. Existing saved data was kept.')).catch(()=>{});}catch{}}throw error;}
  track(job){this.pending.add(job);job.then(()=>this.pending.delete(job),()=>this.pending.delete(job));return job;}
  setData(key,data){if(!uiKey(key)||!this.isLocal()&&!this.isWindowsCandidate())return this.fallback.setData(key,data);this.writeGeneration++;const priorReads=[...this.reads],remove=data===undefined;let value=null,snapshotFailed=false,snapshotFailure;
    // Native layout storage accepts JSON. Capture that exact request before it
    // waits for earlier reads or writes; callers may keep editing their object.
    if(!remove && !this.hasFailure)try{const encoded=JSON.stringify(data);if(encoded===undefined)throw Error('Local layout value cannot be serialized.');value=JSON.parse(encoded);}catch(error){snapshotFailed=true;snapshotFailure=error;}
    const job=this.writeSerial.then(async()=>{await Promise.all(priorReads);if(this.hasFailure)throw this.failure;if(snapshotFailed)throw snapshotFailure;return this.isLocal()?this.api.setData(key,value,remove):await this.windowsLocal()?this.api.setData(key,value,remove):this.fallback.setData(key,remove?undefined:value);});
    const reported=job.catch(error=>this.report(error));this.writeSerial=reported.then(()=>{},()=>{});return this.track(reported);}
  async getData(key,defaultValue){if(!uiKey(key)||!this.isLocal()&&!this.isWindowsCandidate())return this.fallback.getData(key,defaultValue);
    const priorWrites=this.writeSerial;
    const read=(async()=>{try{await priorWrites;if(this.hasFailure)throw this.failure;if(!this.isLocal()&&!await this.windowsLocal())return await this.fallback.getData(key,defaultValue);const row=await this.api.getData(key);
      if(!row || typeof row!=='object' || Array.isArray(row) || !Object.hasOwn(row,'found') || typeof row.found!=='boolean' ||
        (row.found && (!Object.hasOwn(row,'value') || row.value===undefined)) || (!row.found && row.value!=null))
        throw Error('Local layout read receipt is invalid. Existing saved data was retained.');
      return row.found?row.value:defaultValue;}catch(error){return this.report(error);}})();
    this.reads.add(read);read.then(()=>this.reads.delete(read),()=>this.reads.delete(read));return this.track(read);
  }
  async flush(){
    for(;;){
      if(this.hasFailure)throw this.failure;
      try{await Promise.all([...this.pending]);}catch(error){throw this.hasFailure?this.failure:error;}
      if(this.hasFailure)throw this.failure;
      const generation=this.writeGeneration;
      try{if(this.isLocal()||await this.windowsLocal())await this.api.flush();}catch(error){if(this.hasFailure)throw this.failure;return this.report(error);}
      if(this.hasFailure)throw this.failure;
      if(generation===this.writeGeneration && !this.pending.size)return;
    }
  }
}
module.exports={LocalWorkbenchStorage};
