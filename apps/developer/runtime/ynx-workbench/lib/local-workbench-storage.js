const {uiKey} = require('./local-workbench-storage-keys');
class LocalWorkbenchStorage {
  constructor(fallback,api,messages,target=window){this.fallback=fallback;this.api=api;this.messages=messages;this.target=target;this.pending=new Set();this.writeGeneration=0;this.failure=undefined;this.hasFailure=false;this.reported=false;}
  isLocal(){return Boolean(this.target.webkit?.messageHandlers?.ynxLocalWorkbench);}
  report(error){if(!this.hasFailure){this.hasFailure=true;this.failure=error;}if(!this.reported){this.reported=true;try{Promise.resolve(this.messages.error('Your local workspace layout could not be saved or restored. Existing saved data was kept.')).catch(()=>{});}catch{}}throw error;}
  track(job){this.pending.add(job);job.then(()=>this.pending.delete(job),()=>this.pending.delete(job));return job;}
  setData(key,data){if(!this.isLocal()||!uiKey(key))return this.fallback.setData(key,data);this.writeGeneration++;let job;try{job=Promise.resolve(this.api.setData(key,data===undefined?null:data,data===undefined));}catch(error){job=Promise.reject(error);}return this.track(job.catch(error=>this.report(error)));}
  async getData(key,defaultValue){if(!this.isLocal()||!uiKey(key))return this.fallback.getData(key,defaultValue);try{const row=await this.api.getData(key);return row.found?row.value:defaultValue;}catch(error){return this.report(error);}}
  async flush(){
    for(;;){
      if(this.hasFailure)throw this.failure;
      try{await Promise.all([...this.pending]);}catch(error){throw this.hasFailure?this.failure:error;}
      if(this.hasFailure)throw this.failure;
      const generation=this.writeGeneration;
      if(this.isLocal())try{await this.api.flush();}catch(error){if(this.hasFailure)throw this.failure;return this.report(error);}
      if(this.hasFailure)throw this.failure;
      if(generation===this.writeGeneration && !this.pending.size)return;
    }
  }
}
module.exports={LocalWorkbenchStorage};
