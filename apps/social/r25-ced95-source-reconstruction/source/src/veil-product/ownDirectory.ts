/** Device-directory DATA presentation only; never authorizes device/session actions. */
export type OwnDirectoryAction = 'read' | 'observe' | 'close' | 'current';
type LocalCheck = 'CURRENT_AT_CHECK' | 'UNCONFIRMED';
export type DirectoryRow = Readonly<{device:string;generation:string;registrationSHA256:string;state:'committed'|'revoked'}>;
export type DirectoryData = Readonly<{realm:string;epoch:string;sequence:string;headSHA256:string;rootSHA256:string;devices:readonly DirectoryRow[]}>;
export type DirectoryResult = Readonly<{
 version:1|2;state:'NOT_REQUESTED'|'OBSERVED'|'RETAINED'|'CLOSING'|'CLOSED'|'CLOSED_ERROR'|'UNAVAILABLE';
 accountViewRef:string|null;data:DirectoryData|null;firstFailureRetained:boolean;
 checkedViewRevision?:string;registrations?:readonly DirectoryRow[];
}>;
export type OwnDirectoryModule = {observeOwnDeviceDirectory(action:OwnDirectoryAction,account:string):Promise<unknown>};
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||![null,Object.prototype].includes(Object.getPrototypeOf(raw)))throw Error('DIRECTORY_SHAPE');
 const d=Object.getOwnPropertyDescriptors(raw),actual=Reflect.ownKeys(d);
 if(actual.length!==keys.length||actual.some(k=>typeof k!=='string'||!keys.includes(k)))throw Error('DIRECTORY_KEYS');
 const out:Record<string,unknown>={};for(const k of keys){const v=d[k];if(!v?.enumerable||!Object.hasOwn(v,'value'))throw Error('DIRECTORY_ACCESSOR');out[k]=v.value;}return out;
}
const counter=(v:unknown,positive=false):string=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>18446744073709551615n||(positive&&v==='0'))throw Error('DIRECTORY_COUNTER');return v;};
const hex=(v:unknown):string=>{if(typeof v!=='string'||!/^[0-9a-f]{64}$/.test(v))throw Error('DIRECTORY_DIGEST');return v;};
export function decodeDirectory(raw:string):DirectoryData{
 if(raw.length<1||raw.length>4*1024*1024)throw Error('DIRECTORY_BYTES');
 const v=exact(JSON.parse(raw),['realm','epoch','sequence','headSHA256','rootSHA256','devices']);
 if(typeof v.realm!=='string'||!v.realm||v.realm.length>4096||!Array.isArray(v.devices)||v.devices.length<1||v.devices.length>4096)throw Error('DIRECTORY_BOUND');
 const rows:DirectoryRow[]=[];
 for(const item of v.devices){const r=exact(item,['device','generation','registrationSHA256','state']);if(typeof r.device!=='string'||!/^[!-~]{1,128}$/.test(r.device)||(r.state!=='committed'&&r.state!=='revoked'))throw Error('DIRECTORY_ROW');
 const row=Object.freeze({device:r.device,generation:counter(r.generation,true),registrationSHA256:hex(r.registrationSHA256),state:r.state});const previous=rows.at(-1);
 if(previous&&(previous.device>row.device||(previous.device===row.device&&BigInt(previous.generation)>=BigInt(row.generation))))throw Error('DIRECTORY_ORDER');rows.push(row);}
 // JSON.parse keeps the last duplicate, e.g. a second state after "revoked".
 // The closed schema above requires exactly six top-level properties and
 // four per row. Any extra key separator outside strings is a duplicate,
 // including an escaped spelling or a shadowed array of records.
 let separators=0,quoted=false;
 for(let i=0;i<raw.length;i++){
  const ch=raw[i];
  if(quoted && ch==='\\')i++;
  else if(ch==='"')quoted=!quoted;
  else if(!quoted && ch===':')separators++;
 }
 if(separators!==6+4*rows.length)throw Error('DIRECTORY_DUPLICATE');
 return Object.freeze({realm:v.realm,epoch:counter(v.epoch),sequence:counter(v.sequence),headSHA256:hex(v.headSHA256),rootSHA256:hex(v.rootSHA256),devices:Object.freeze(rows)});
}
// Display only. One unambiguous last registration per device. Never fall
// back to an older registration after removal, or join a request by its ID.
function registrations(data:DirectoryData):readonly DirectoryRow[] {
 const result:DirectoryRow[]=[];
 const rows=data.devices;
 for(let i=0;i<rows.length;){
  const id=rows[i]!.device;
  let committed=0;
  while(i<rows.length && rows[i]!.device===id){
   if(rows[i]!.state==='committed')committed++;
   i++;
  }
  const last=rows[i-1]!;
  if(committed===1 && last.state==='committed' && !/^0+$/.test(last.registrationSHA256))result.push(last);
 }
 return Object.freeze(result);
}
export function decodeDirectoryResult(raw:unknown):DirectoryResult{
 const scoped=!!raw && typeof raw==='object' && Object.hasOwn(raw,'checkedViewRevision');
 const r=exact(raw,['version','state','accountViewRef','data','firstFailureRetained',...(scoped?['checkedViewRevision']:[])]);
 const states=['NOT_REQUESTED','OBSERVED','RETAINED','CLOSING','CLOSED','CLOSED_ERROR','UNAVAILABLE'] as const;
 if(r.version!==(scoped?2:1)||!states.includes(r.state as typeof states[number])||typeof r.firstFailureRetained!=='boolean'||!(r.accountViewRef===null||(typeof r.accountViewRef==='string'&&r.accountViewRef.length>0&&r.accountViewRef.length<=512)))throw Error('DIRECTORY_RESULT');
 if(r.state==='OBSERVED'?(typeof r.data!=='string'||!r.accountViewRef||r.firstFailureRetained):r.data!==null)throw Error('DIRECTORY_PUBLICATION');
 const data=r.state==='OBSERVED'?decodeDirectory(r.data as string):null;
 if(scoped){
  if(!data||typeof r.checkedViewRevision!=='string'||!/^[!-~]{1,512}$/.test(r.checkedViewRevision))throw Error('DIRECTORY_SCOPE');
  return Object.freeze({version:2,state:'OBSERVED',accountViewRef:r.accountViewRef as string,data,
   checkedViewRevision:r.checkedViewRevision,registrations:registrations(data),firstFailureRetained:false});
 }
 return Object.freeze({version:1,state:r.state as DirectoryResult['state'],accountViewRef:r.accountViewRef as string|null,data,firstFailureRetained:r.firstFailureRetained});
}
function decodeLocalCheck(raw:unknown, account:string):LocalCheck {
 const r=exact(raw,['version','state','accountViewRef']);
 if(r.version!==1 || r.state!=='CURRENT_AT_CHECK' || r.accountViewRef!==account) return 'UNCONFIRMED';
 return 'CURRENT_AT_CHECK';
}
type DirectorySnapshot = Readonly<{
 scope:string|null; account:string|null; pending:boolean; result:DirectoryResult|null;
 localCheck:LocalCheck|null; checkingLocal:boolean;
 detail:DirectoryRow|'changed'|null;registrationRechecked?:boolean;
}>;
export class OwnDirectoryGate{
 private generation=0;private scope:string|null=null;private account:string|null=null;private listeners=new Set<()=>void>();private active:Promise<void>|null=null;
 private observationRequested: (() => boolean) | null = null;
 private window=0;
 private localCheck:LocalCheck|null=null;
 private checkingLocal=false;
 private snapshot:DirectorySnapshot=Object.freeze({scope:null,account:null,pending:false,result:null,detail:null,localCheck:null,checkingLocal:false});
 constructor(private readonly load:()=>Promise<OwnDirectoryModule|null>){}
 readonly subscribe=(f:()=>void)=>{this.listeners.add(f);return()=>{this.listeners.delete(f);};};
 readonly getSnapshot=()=>this.snapshot;
 private publish(result:DirectoryResult|null, detail=this.snapshot.detail, rechecked=false){
  // A presentation selection never crosses a registration or a realm. A
  // disappearance between React renders also breaks continuity.
  if(!result?.data) detail=null;
  else if(detail && detail!=='changed'){
   const selected=detail;
   const prior=this.snapshot.result;
   const sameWindow=prior?.data?.realm===result.data.realm && prior.checkedViewRevision===result.checkedViewRevision &&
    (!result.registrations || (prior.data.epoch===result.data.epoch && prior.data.sequence===result.data.sequence &&
     prior.data.rootSHA256===result.data.rootSHA256 && prior.data.headSHA256===result.data.headSHA256));
   detail=sameWindow ? (result.registrations??result.data.devices).find(row=>
    row.device===selected.device && row.generation===selected.generation &&
    row.registrationSHA256===selected.registrationSHA256 && row.state===selected.state) ?? 'changed' : 'changed';
  }
  this.snapshot=Object.freeze({scope:this.scope,account:this.account,pending:!!this.active,result,detail,
   registrationRechecked:rechecked && !!detail && detail!=='changed' && !!result?.registrations?.includes(detail),
   localCheck:this.localCheck,checkingLocal:this.checkingLocal});
  for(const f of this.listeners){try{f();}catch{/* An observer cannot discard original work. */}}
 }
 toggleDetail(snapshot:DirectorySnapshot,row:DirectoryRow){
  if(this.active || snapshot!==this.snapshot || !this.account || snapshot.result?.accountViewRef!==this.account ||
     !(snapshot.result.registrations??snapshot.result.data?.devices)?.includes(row))return;
  this.publish(snapshot.result,snapshot.detail===row?null:row);
 }
 recheckRegistration(snapshot:DirectorySnapshot,row:DirectoryRow,admit:()=>boolean){
  if(this.active || snapshot!==this.snapshot || snapshot.detail!==row ||
     !this.account || snapshot.result?.accountViewRef!==this.account ||
     !snapshot.result.registrations?.includes(row) || !admit())return;
  // The row is a local selection only. No identifier is ever sent as a
  // target, and this call cannot open the directory, sign or submit.
  void this.run('observe',admit,row);
 }
 hide(){
  // Invalidate presentation and queued calls, not an in-flight original.
  // Its first failure / close state must survive the background transition.
  ++this.window;this.observationRequested=null;this.localCheck=null;
  this.publish(this.snapshot.result?.data ? null : this.snapshot.result,null);
 }
 select(scope:string|null,account:string|null){
  if(scope===this.scope&&account===this.account)return;
  this.scope=scope;this.account=account;++this.generation;this.observationRequested=null;this.localCheck=null;this.publish(null);
 }
 observeCurrent(admit:()=>boolean=()=>true):void {
  if(!this.scope||!this.account||!admit())return;
  if(this.active){this.observationRequested=admit;return;}
  void this.run('observe',admit);
 }
 async run(action:OwnDirectoryAction,admit?:()=>boolean, selected?:DirectoryRow):Promise<void>{
 if(!this.scope||!this.account)return;
 if(this.active)return this.active; // no replacement call, even across scope changes
 const generation=this.generation,account=this.account,window=this.window;
 const live=()=>generation===this.generation&&window===this.window&&account===this.account&&!!this.scope&&(!admit||admit());
 const operation=Promise.resolve().then(this.load).then(async m=>{
 // Loading may outlive navigation or account selection. Refuse stale actions
 // before the physical bridge call; publication fencing alone is too late.
 if(!live())return null;
 if(action==='current'){
  const status=decodeLocalCheck(await m?.observeOwnDeviceDirectory(action,account),account);
  if(!live())return null;
  this.localCheck=status;
  // A local check alone never republishes rows. If rows were open, require
  // the same frozen read again before displaying them (no new GET or close).
  if(!this.snapshot.result?.data)return null;
  if(status!=='CURRENT_AT_CHECK'||!m)throw Error('DIRECTORY_ACCOUNT_UNCONFIRMED');
  return decodeDirectoryResult(await m.observeOwnDeviceDirectory('observe',account));
 }
 if(!m)return Object.freeze({version:1 as const,state:'UNAVAILABLE' as const,accountViewRef:null,data:null,firstFailureRetained:false});
 return decodeDirectoryResult(await m.observeOwnDeviceDirectory(action,account));}).then(result=>{
 if(result===null||generation!==this.generation)return;
 if(result.accountViewRef!==null&&result.accountViewRef!==account)throw Error('DIRECTORY_ACCOUNT_CHANGED');
 if(action==='current' && result.state!=='OBSERVED' && live())this.localCheck='UNCONFIRMED';
 if(live()||!result.data)this.publish(result,this.snapshot.detail,
   action==='observe' && selected!==undefined && selected===this.snapshot.detail);
 }).catch(()=>{
  if(generation!==this.generation)return;
  if(action==='current'){
   if(live())this.localCheck='UNCONFIRMED';
   if(!this.snapshot.result?.data)return; // keep the original first/close outcome
  }
  this.publish(Object.freeze({version:1,state:'RETAINED',accountViewRef:account,data:null,firstFailureRetained:true}));
 });
 this.localCheck=null;this.checkingLocal=action==='current';
 this.active=operation;this.publish(this.snapshot.result);
 try{await operation;}finally{
  if(this.active===operation){
   this.active=null;this.checkingLocal=false;
   if(generation===this.generation&&!live()){
    this.localCheck=null;
    this.publish(this.snapshot.result?.data?null:this.snapshot.result,null);
   } else this.publish(generation===this.generation?this.snapshot.result:null,
     this.snapshot.detail,this.snapshot.registrationRechecked);
   const requested=this.observationRequested;this.observationRequested=null;
   if(requested&&requested())this.observeCurrent(requested);
  }
 }
 }
}
export const ownDirectoryGate=new OwnDirectoryGate(()=>import('./ownDirectoryModule').then(m=>m.loadOwnDirectoryModule()));
