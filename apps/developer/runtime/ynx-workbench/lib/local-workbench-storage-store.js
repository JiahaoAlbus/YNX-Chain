const fs = require('node:fs/promises');
const {join,resolve,isAbsolute} = require('node:path');
const {pathToFileURL} = require('node:url');
const {createHash,randomUUID} = require('node:crypto');
const {TextDecoder} = require('node:util');
const {uiKey,UI_KEYS} = require('./local-workbench-storage-keys');
const MAX_FILE=4*1024*1024, MAX_VALUE=1024*1024, MAX_KEYS=256;
const profileOperations=new Map(),profileFailures=new Map();
const sha = value => createHash('sha256').update(value).digest('hex');
const fail = message => Error(message + ' Existing local layout data was retained.');
class LocalWorkbenchStorageStore {
  constructor(environment=process.env,{processLease}={}) { this.mode=environment.YNX_WORKSPACE_MODE; this.workspace=environment.YNX_LOCAL_WORKSPACE; this.profile=environment.YNX_LOCAL_PROFILE; this.projectId=environment.YNX_LOCAL_PROJECT_ID; this.theiaProfile=environment.THEIA_CONFIG_DIR; this.processLease=processLease; }
  async scope() {
    if(this.mode!=='local'||this.theiaProfile!==this.profile||!this.projectId?.match(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/))throw fail('Local layout profile is not bound.');
    const identities=[];
    for(const path of [this.workspace,this.profile]) {if(!path||!isAbsolute(path)||resolve(path)!==path||await fs.realpath(path)!==path)throw fail('Local layout path changed.');const s=await fs.lstat(path,{bigint:true});if(!s.isDirectory()||s.isSymbolicLink())throw fail('Invalid local layout directory.');if(path===this.profile&&(s.uid!==BigInt(process.getuid())||(s.mode&0o077n)))throw fail('Local layout profile is not private.');identities.push({dev:s.dev,ino:s.ino});}
    const binding=join(this.profile,'ynx-local-project.json');
    const value=JSON.parse(await this.readRegular(binding,16384,true));
    if(value.schemaVersion!==1||value.projectId!==this.projectId||value.workspace!==this.workspace||value.profile!==this.profile)throw fail('Local layout project binding changed.');
    if(this.identities&&identities.some((identity,index)=>identity.dev!==this.identities[index].dev||identity.ino!==this.identities[index].ino))throw fail('Local layout directory identity changed.');
    this.identities ||= identities;
    return join(this.profile,'ynx-workbench-ui-v1.json');
  }
  async regular(path,limit=MAX_FILE,allowBindingLinks=false) {const s=await fs.lstat(path);let canonical;try{canonical=await fs.realpath(path);}catch(error){if(error.code==='ENOENT')throw fail('Local layout file changed during validation.');throw error;}if(!s.isFile()||s.isSymbolicLink()||(!allowBindingLinks&&s.nlink!==1)||s.uid!==process.getuid()||(s.mode&0o077)||!Number.isSafeInteger(s.size)||s.size<0||s.size>limit||canonical!==path)throw fail('Local layout file changed or exceeds its limit.');return s;}
  async readRegular(path,limit=MAX_FILE,allowBindingLinks=false) {
    const before=await this.regular(path,limit,allowBindingLinks),flags=require('node:fs').constants;let handle;
    try{handle=await fs.open(path,flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK);}catch(error){if(['ENOENT','ELOOP'].includes(error.code))throw fail('Local layout file changed during reading.');throw error;}
    try{const same=s=>s.isFile()&&s.uid===before.uid&&s.uid===process.getuid()&&!(s.mode&0o077)&&(allowBindingLinks||s.nlink===1)&&['dev','ino','mode','nlink','size','mtimeMs','ctimeMs'].every(key=>s[key]===before[key])&&s.size<=limit;
      if(!same(await handle.stat()))throw fail('Local layout file changed during reading.');
      const bytes=Buffer.alloc(before.size+1);let used=0;
      while(used<bytes.length){const {bytesRead}=await handle.read(bytes,used,bytes.length-used,null);if(!bytesRead)break;used+=bytesRead;}
      if(used!==before.size||!same(await handle.stat()))throw fail('Local layout file changed during reading.');
      let current;try{current=await fs.lstat(path);}catch(error){if(error.code==='ENOENT')throw fail('Local layout file changed during reading.');throw error;}
      if(!same(current)||current.isSymbolicLink())throw fail('Local layout file changed during reading.');
      try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,used));}
      catch(error){throw Error('Local layout encoding is damaged. Existing local layout data was retained.',{cause:error});}
    }finally{await handle.close();}
  }
  key(key) {
    if(!uiKey(key)||!UI_KEYS.has(key)&&!['_global_:',pathToFileURL(this.workspace).href+':'].some(prefix=>key.startsWith(prefix)))throw fail('Only this project’s workbench presentation state can be stored.');
  }
  async load(path) {
    if((await fs.readdir(this.profile)).some(name=>name.startsWith('.ynx-ui-pending-')))throw fail('An interrupted local layout write needs review.');
    let bytes;try{bytes=await this.readRegular(path);}catch(e){
      if(e.code!=='ENOENT')throw e;
      try{await fs.lstat(path);}catch(recheck){
        if(recheck.code!=='ENOENT')throw recheck;
        if((await fs.readdir(this.profile)).some(name=>name.startsWith('.ynx-ui-pending-')))throw fail('An interrupted local layout write needs review.');
        return {entries:Object.create(null),previous:null};
      }
      throw fail('Local layout file changed during reading.');
    }
    let envelope;try{envelope=JSON.parse(bytes);}catch{throw fail('Saved local layout is damaged.');}
    const data=envelope?.data;
    if(data?.schemaVersion!==1||data.projectId!==this.projectId||data.workspace!==this.workspace||!data.entries||typeof data.entries!=='object'||Array.isArray(data.entries)||sha(JSON.stringify(data))!==envelope.sha256||Object.keys(data.entries).length>MAX_KEYS)throw fail('Saved local layout is damaged or belongs to another project.');
    if(data.workspaceIdentity!==undefined&&(!data.workspaceIdentity||data.workspaceIdentity.device!==String(this.identities[0].dev)||data.workspaceIdentity.inode!==String(this.identities[0].ino)))throw fail('Saved local layout workspace identity changed.');
    for(const [key,value] of Object.entries(data.entries)){this.key(key);if(Buffer.byteLength(JSON.stringify(value))>MAX_VALUE)throw fail('Saved local layout exceeds its limit.');}
    return {entries:data.entries,previous:sha(bytes),workspaceIdentity:data.workspaceIdentity};
  }
  operation(task,mutating=false){const key=this.profile,previous=profileOperations.get(key)||Promise.resolve();const result=previous.then(async()=>{if(profileFailures.has(key))throw profileFailures.get(key);if(!this.processLease)return task();await this.scope();
    for(let attempt=0;;attempt++){
      let entered=false,completed=false;
      try{return await this.processLease(this.profile,async()=>{entered=true;const value=await task();completed=true;return value;});}
      catch(error){if(mutating&&completed&&!profileFailures.has(key))profileFailures.set(key,error);if(!entered&&error?.code==='RECOVERY_BUSY'&&attempt<20){await new Promise(resolve=>setTimeout(resolve,25));continue;}throw error;}
    }
  }),tail=result.catch(()=>{});profileOperations.set(key,tail);tail.then(()=>{if(profileOperations.get(key)===tail)profileOperations.delete(key);});return result;}
  getData(key){return this.operation(async()=>{const path=await this.scope();this.key(key);const {entries}=await this.load(path);return Object.hasOwn(entries,key)?{found:true,value:entries[key]}:{found:false};});}
  setData(key,value,remove=false){return this.operation(async()=>{
    if(typeof remove!=='boolean')throw fail('Local layout removal flag is invalid.');
    const path=await this.scope();this.key(key);const state=await this.load(path), entries=Object.assign(Object.create(null),state.entries);
    if(remove)delete entries[key];else{const serialized=JSON.stringify(value);if(serialized===undefined||Buffer.byteLength(serialized)>MAX_VALUE)throw fail('Local layout value exceeds its limit.');entries[key]=JSON.parse(serialized);}
    if(Object.keys(entries).length>MAX_KEYS)throw fail('Local layout contains too many entries.');
    const workspaceIdentity=state.previous===null?{device:String(this.identities[0].dev),inode:String(this.identities[0].ino)}:state.workspaceIdentity;
    const data={schemaVersion:1,projectId:this.projectId,workspace:this.workspace,entries,...(workspaceIdentity?{workspaceIdentity}:{})};const bytes=JSON.stringify({data,sha256:sha(JSON.stringify(data))});if(Buffer.byteLength(bytes)>MAX_FILE)throw fail('Local layout archive exceeds its limit.');
    const pending=join(this.profile,`.ynx-ui-pending-${randomUUID()}`);let started=false;
    try{const handle=await fs.open(pending,'wx',0o600);started=true;try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
    await this.scope();let current=null;try{current=sha(await this.readRegular(path));}catch(e){if(e.code!=='ENOENT')throw e;}
    if(current!==state.previous)throw fail('Local layout changed during saving.');
    await fs.rename(pending,path);const directory=await fs.open(this.profile,'r');try{await directory.sync();}catch(e){if(!['EINVAL','ENOTSUP','EISDIR','EPERM'].includes(e.code))throw e;}finally{await directory.close();}
    }catch(error){if(started&&!profileFailures.has(this.profile))profileFailures.set(this.profile,error);throw error;}
  },true);}
  flush(){return this.operation(async()=>{await this.load(await this.scope());});}
}
module.exports={LocalWorkbenchStorageStore,MAX_FILE,MAX_VALUE,MAX_KEYS};
