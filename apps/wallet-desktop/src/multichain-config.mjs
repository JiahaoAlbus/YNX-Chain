import {randomUUID} from 'node:crypto';
import {open,readFile,rename,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {exactObject,multiError,validateNetwork,validateToken} from './original-network-fields.mjs';
export * from './original-network-fields.mjs';

export class AtomicMultiFile{
  #tail=Promise.resolve();
  constructor({filePath,initial,validate,maxBytes=2_000_000}){this.filePath=filePath;this.initial=initial;this.validate=validate;this.maxBytes=maxBytes}
  async read(){let text;try{text=await readFile(this.filePath,'utf8')}catch(e){if(e.code==='ENOENT')return this.validate(structuredClone(this.initial));throw e}if(Buffer.byteLength(text)>this.maxBytes)throw multiError('MULTICHAIN_STORE_INVALID','The network data file is too large. Keep the original file.');try{return this.validate(JSON.parse(text))}catch{throw multiError('MULTICHAIN_STORE_INVALID','The network data could not be verified. Keep the original file.')}}
  mutate(fn){const task=this.#tail.then(async()=>{const before=await this.read(),next=await fn(structuredClone(before));const checked=this.validate(next);await this.write(checked);return structuredClone(checked)});this.#tail=task.catch(()=>{});return task}
  async write(value){
    const text=JSON.stringify(value);if(Buffer.byteLength(text)>this.maxBytes)throw multiError('MULTICHAIN_STORE_FULL','The network data file is full.');
    const dir=path.dirname(this.filePath),temp=this.filePath+'.'+randomUUID()+'.tmp';
    let file,directory,created=false,renamed=false,failed=false,cause,cleanupCausePresent=false,cleanupCause,writePhase='directory-create';
    try{
      await mkdir(dir,{recursive:true,mode:0o700});writePhase='file-create';file=await open(temp,'wx',0o600);created=true;
      writePhase='file-write';await file.writeFile(text);writePhase='file-sync';await file.sync();
      // Retire each descriptor before its first close. A rejected close may
      // already have released it; never retry it from finally.
      writePhase='file-close';const owned=file;file=null;await owned.close();
      writePhase='rename';await rename(temp,this.filePath);renamed=true;
      writePhase='directory-open';directory=await open(dir,'r');writePhase='directory-sync';await directory.sync();
      writePhase='directory-close';const parent=directory;directory=null;await parent.close();
    }catch(error){failed=true;cause=error;}
    finally{
      for(const owned of [file,directory])if(owned){
        try{await owned.close();}catch(error){if(!failed){failed=true;cause=error;}else if(!cleanupCausePresent){cleanupCausePresent=true;cleanupCause=error;}}
      }
    }
    // A failed temporary may contain the only original signed-result bytes.
    // Leave it private and intact. After rename, retain the actual target and
    // report uncertainty rather than deleting it or claiming durable success.
    if(failed)throw Object.assign(multiError('MULTICHAIN_STORE_WRITE_UNCONFIRMED','The data save is unconfirmed. Keep the original records and check the existing operation.'),{cause,cleanupCausePresent,cleanupCause,writePhase,renamed,temporaryFile:created&&!renamed?temp:null});
  }
}
export function validateConfig(value){
  exactObject(value,['version','revision','selected','networks','tokens']);
  if(value.version!==1||!Number.isSafeInteger(value.revision)||value.revision<0||!Array.isArray(value.networks)||value.networks.length>32||!Array.isArray(value.tokens)||value.tokens.length>256)throw Error('Invalid config');
  const networks=value.networks.map(n=>{exactObject(n,['id','family','name','rpcUrl','chainId','symbol','decimals','genesis']);const {id,family,...input}=n;const checked=validateNetwork(input);if(id!==checked.id||family!=='evm')throw Error('Network identity changed');return checked});
  const tokens=value.tokens.map(validateToken);if(new Set(networks.map(n=>n.id)).size!==networks.length||new Set(tokens.map(t=>t.networkId+':'+t.address)).size!==tokens.length||tokens.some(t=>!networks.some(n=>n.id===t.networkId))||value.selected!==null&&!networks.some(n=>n.id===value.selected))throw Error('Invalid selection');
  return {version:1,revision:value.revision,selected:value.selected,networks,tokens};
}
export class MultiConfigStore{
  constructor({filePath,file}={}){this.file=file??new AtomicMultiFile({filePath,initial:{version:1,revision:0,selected:null,networks:[],tokens:[]},validate:validateConfig})}
  read(){return this.file.read()}
  async update(fn){return this.file.mutate(value=>{const next=fn(value);next.revision++;return next})}
  async putNetwork(network){return this.update(value=>{const n=validateNetwork(network);const old=value.networks.findIndex(x=>x.id===n.id);if(old<0)value.networks.push(n);else value.networks[old]=n;value.selected=n.id;return value})}
  async select(id){return this.update(value=>{if(!value.networks.some(n=>n.id===id))throw multiError('MULTICHAIN_UNKNOWN_NETWORK','Select a saved network.');value.selected=id;return value})}
  async remove(id){return this.update(value=>{value.networks=value.networks.filter(n=>n.id!==id);value.tokens=value.tokens.filter(t=>t.networkId!==id);if(value.selected===id)value.selected=null;return value})}
  async putToken(token){return this.update(value=>{const checked=validateToken(token);const old=value.tokens.findIndex(t=>t.networkId===checked.networkId&&t.address===checked.address);if(old<0)value.tokens.push(checked);else value.tokens[old]=checked;return value})}
  async removeToken(networkId,address){return this.update(value=>{value.tokens=value.tokens.filter(t=>t.networkId!==networkId||t.address!==address);return value})}
}
