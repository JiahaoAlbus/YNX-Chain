import {CANONICAL_RPC_URL,LEGACY_RPC_URL} from "./rpc.mjs";
import {uint64} from "./transaction-durability.mjs";

const HASH=/^0x[0-9a-f]{64}$/,ACCOUNT=/^0x[0-9a-f]{40}$/;
const FIELDS=["hash","account","to","amount","actualFee","blockNumber","origin","successful","confirmed","confirmationScope","consensusFinality"];
function publicValues(value,fields){
  if(!value||typeof value!=="object"||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error("Invalid public history");
  const descriptors=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(descriptors);
  if(keys.length!==fields.length||keys.some(key=>!fields.includes(key)||!Object.hasOwn(descriptors[key],"value")))throw Error("Invalid public history");
  return Object.fromEntries(fields.map(key=>[key,descriptors[key].value]));
}
function publicRows(value){
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)throw Error("Invalid public history rows");
  const length=Object.getOwnPropertyDescriptor(value,"length")?.value;
  if(!Number.isSafeInteger(length)||length<0||length>50)throw Error("Invalid public history rows");
  const descriptors=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(descriptors).length!==length+1)throw Error("Invalid public history rows");
  const rows=[];
  for(let index=0;index<length;index++){
    const descriptor=descriptors[index];
    if(!descriptor||!Object.hasOwn(descriptor,"value"))throw Error("Invalid public history rows");
    rows.push(descriptor.value);
  }
  return rows;
}
// Only the existing producer's primitive display DTO crosses this boundary.
// This validates presentation, not a new receipt proof or consensus finality.
function projectRecord(value,account){
  const record=publicValues(value,FIELDS);
  const decimal=value=>typeof value==="string"&&value.length<=128&&/^(?:0|[1-9][0-9]*)\.(?:0|[0-9]{0,17}[1-9])$/.test(value);
  if(record.account!==account||typeof record.hash!=="string"||!HASH.test(record.hash)||typeof record.to!=="string"||!ACCOUNT.test(record.to)||
      !decimal(record.amount)||record.amount==="0.0"||!decimal(record.actualFee)||typeof record.successful!=="boolean"||
      ![CANONICAL_RPC_URL,LEGACY_RPC_URL].includes(record.origin)||record.confirmed!==true||record.confirmationScope!=="local-snapshot"||record.consensusFinality!==false)throw Error("Unverified history");
  uint64(record.blockNumber,{positive:true});
  return Object.freeze(record);
}
/** Account-bound public history. Refresh retires pending reads, not already
 * verified rows for this same account. A retained snapshot is not a fresh read. */
export function createTransactionHistoryUI({ getAccount, request, render, schedule = setTimeout, cancel = clearTimeout }) {
  let revision = 0, records = Object.freeze([]), recordsAccount = null, cursor = null, busy = false, queuedRefresh = null, automaticRefresh = null, activeRefresh = null;
  const physicalReads=new Set(),MAX_PHYSICAL_READS=2,WAIT_MS=15000;
  // UI deadline never pretends to cancel an IPC. A physical slot is released
  // only by settlement, including after the view has timed out or changed.
  function boundedRead(requestedCursor){
    if(physicalReads.size>=MAX_PHYSICAL_READS)return Promise.reject(Error('Earlier history reads are still running'));
    let value;try{value=request(requestedCursor);}catch(error){return Promise.reject(error);}
    const token={},physical=Promise.resolve(value);physicalReads.add(token);
    const settled=()=>{
      physicalReads.delete(token);
      const queued=queuedRefresh;
      if(!queued||queued.revision!==revision||getAccount()!==queued.account)return;
      queuedRefresh=null;
      const promise=load(false), owner={account:queued.account,revision,promise};automaticRefresh=owner;
      promise.then(()=>{if(automaticRefresh===owner)automaticRefresh=null;},()=>{if(automaticRefresh===owner)automaticRefresh=null;});
    };
    physical.then(settled,settled);
    let timer;const deadline=new Promise((_,reject)=>{timer=schedule(()=>reject(Error('History read timed out')),WAIT_MS);timer?.unref?.();});
    return Promise.race([physical,deadline]).finally(()=>cancel(timer));
  }
  function clear() { revision++; queuedRefresh = null; automaticRefresh = null; records = Object.freeze([]); recordsAccount = null; cursor = null; busy = false; render({ records, nextCursor: null, busy: false, loaded: false, error: null }); }
  async function load(more = false) {
    const selected = getAccount();
    if (recordsAccount !== null && recordsAccount !== selected) { clear(); if (more) return; }
    if (more && (busy || cursor === null)) return;
    if (!more) {
      queuedRefresh = null;
      if (recordsAccount === null) clear();
      else { revision++; busy = false; }
    }
    const account = getAccount(), current = revision, requestedCursor = more ? cursor : null;
    if (!account) return;
    busy = true; render({ records, nextCursor: cursor, busy, loaded: false, error: null });
    if (!more && physicalReads.size>=MAX_PHYSICAL_READS) queuedRefresh={account,revision:current};
    try {
      const response = await boundedRead(requestedCursor);
      if (current !== revision || getAccount() !== account) return;
      const envelope=publicValues(response,["ok","value"]);
      if(envelope.ok!==true)throw Error("Unverified history");
      const value=publicValues(envelope.value,["records","nextCursor"]);
      // Never run response iterators/index getters to derive completed facts.
      const page=publicRows(value.records).map(record=>projectRecord(record,account)),next=value.nextCursor;
      if(next!==null&&(typeof next!=="string"||!HASH.test(next)||page.length===0))throw Error("Invalid page");
      // Original TransactionSubmissions.history uses an inclusive cursor: it is
      // the first as-yet-undisplayed hash, never the last row of this page.
      if(more&&page[0]?.hash!==requestedCursor)throw Error("Wrong history page");
      const combined = more ? [...records, ...page] : page;
      if (new Set(combined.map(record => record.hash)).size !== combined.length) throw new Error("Repeated history");
      if(next!==null&&combined.some(record=>record.hash===next))throw Error("Repeated history cursor");
      if(current!==revision||getAccount()!==account)return;
      records = Object.freeze(combined); recordsAccount = account; cursor = next; busy = false;
      render({ records, nextCursor: cursor, busy, loaded: true, error: null });
    } catch {
      if (current !== revision || getAccount() !== account) return;
      busy = false; render({ records, nextCursor: cursor, busy, loaded: false, error: "Saved transaction history could not be verified. Original records remain on this device." });
    }
  }
  function refresh(force=false) {
    const account=getAccount();
    if(!force&&automaticRefresh&&automaticRefresh.account===account&&automaticRefresh.revision===revision)return automaticRefresh.promise;
    const promise=load(false),owner={account,revision,promise};activeRefresh=owner;
    promise.then(()=>{if(activeRefresh===owner)activeRefresh=null;},()=>{if(activeRefresh===owner)activeRefresh=null;});
    return promise;
  }
  function refreshCoalesced() {
    const account=getAccount();
    if(automaticRefresh&&automaticRefresh.account===account&&automaticRefresh.revision===revision)return automaticRefresh.promise;
    if(activeRefresh&&activeRefresh.account===account&&activeRefresh.revision===revision)return activeRefresh.promise;
    return refresh();
  }
  return { clear, refresh, refreshCoalesced, older: () => load(true) };
}
