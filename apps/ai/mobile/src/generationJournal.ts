// Local recovery locators only: no prompt, answer, token, or authority proof.
export type GenerationLocator={owner:string;conversationId:string;generationId:string};
type Storage={get:()=>Promise<string|null>;set:(value:string)=>Promise<void>};

// A read response belongs to the exact retained row, not just the same chat.
export function observationCurrent(original:GenerationLocator,current:GenerationLocator|null,scopeCurrent:boolean){
 return scopeCurrent&&current===original;
}

// During preflight there is no transport to cancel, even if an older request
// happens to remain in the caller's presentation state.
export function cancellationTarget(stream:{abort:()=>void}|null,request:Record<string,unknown>|null){
 if(!stream)return null;
 return {stream,generationId:typeof request?.generationId==='string'?request.generationId:undefined,prompt:typeof request?.prompt==='string'?request.prompt:''};
}

export class GenerationJournal{
 private queue:Promise<unknown>=Promise.resolve();
 constructor(private storage:Storage){}
 private serial<T>(fn:()=>Promise<T>):Promise<T>{const result=this.queue.then(fn,fn);this.queue=result.catch(()=>{});return result}
 private async read():Promise<GenerationLocator[]>{
  const raw=await this.storage.get();if(raw===null)return [];
  let parsed:unknown;try{parsed=JSON.parse(raw)}catch{throw Error('GENERATION_JOURNAL_UNREADABLE')}
  if(!Array.isArray(parsed)||parsed.length>12)throw Error('GENERATION_JOURNAL_UNREADABLE');
  const rows:GenerationLocator[]=[];
  for(const row of parsed){
   if(!row||typeof row!=='object'||Array.isArray(row))throw Error('GENERATION_JOURNAL_UNREADABLE');
   const value=row as Record<string,unknown>;
   if(Object.keys(value).sort().join(',')!=='conversationId,generationId,owner'||typeof value.owner!=='string'||!/^[a-f0-9]{64}$/.test(value.owner)||typeof value.conversationId!=='string'||!value.conversationId||typeof value.generationId!=='string'||!value.generationId||value.generationId.trim()!==value.generationId||[...value.generationId].length>100)throw Error('GENERATION_JOURNAL_UNREADABLE');
   const locator={owner:value.owner,conversationId:value.conversationId,generationId:value.generationId};
   if(rows.some(item=>item.conversationId===locator.conversationId))throw Error('GENERATION_JOURNAL_UNREADABLE');
   rows.push(locator);
  }
  return rows;
 }
 find(conversationId:string){return this.serial(async()=> (await this.read()).find(row=>row.conversationId===conversationId)||null)}
 reserve(locator:GenerationLocator){return this.serial(async()=>{
  const rows=await this.read();if(rows.some(row=>row.conversationId===locator.conversationId))throw Error('ORIGINAL_GENERATION_UNCONFIRMED');
  if(rows.length>=12)throw Error('GENERATION_JOURNAL_FULL');
  await this.storage.set(JSON.stringify([...rows,locator]));
  const saved=await this.read();if(!saved.some(row=>row.owner===locator.owner&&row.conversationId===locator.conversationId&&row.generationId===locator.generationId))throw Error('GENERATION_JOURNAL_UNCONFIRMED');
 })}
 resolve(locator:GenerationLocator){return this.serial(async()=>{
  const rows=await this.read();const original=rows.find(row=>row.conversationId===locator.conversationId);
  if(!original||original.owner!==locator.owner||original.generationId!==locator.generationId)throw Error('GENERATION_JOURNAL_CONFLICT');
  await this.storage.set(JSON.stringify(rows.filter(row=>row!==original)));
 })}
}
