// Public identity reads only. A deadline does not cancel the physical IPC.
// Never reuse an earlier view's result: a waiting view starts a fresh read
// after the earlier same-account IPC settles and its own context is current.
// Each component owns its own latest waiter; it cannot supersede another.
export function createReceiveReadQueue({schedule=setTimeout,cancel=clearTimeout}={}){
 const physical=new Map(),waiting=new Map(),defaultOwner={};
 const failure=code=>Object.assign(Error(code),{code});
 return async function read(request,account,{live,onWait=()=>{},onResume=()=>{},owner=defaultOwner}){
  const owners=waiting.get(account);owners?.get(owner)?.cancel();
  if(physical.has(account)){
   let supersede;const cancelled=new Promise(resolve=>{supersede=()=>resolve('superseded');});
   const waiter={cancel:supersede},byOwner=owners??new Map();byOwner.set(owner,waiter);waiting.set(account,byOwner);let timer,active=true;
   try{
    onWait();const deadline=new Promise(resolve=>{timer=schedule(()=>{if(active)resolve('timeout');},15000);timer?.unref?.();});
    while(physical.has(account)){
     const current=physical.get(account),outcome=await Promise.race([current.done.then(()=>'settled'),cancelled,deadline]);
     if(outcome==='timeout')throw failure('RECEIVE_READ_TIMEOUT');
     if(outcome!=='settled'||!live())throw failure('RECEIVE_READ_SUPERSEDED');
    }
   }finally{active=false;if(timer!==undefined)cancel(timer);if(byOwner.get(owner)===waiter)byOwner.delete(owner);if(byOwner.size===0&&waiting.get(account)===byOwner)waiting.delete(account);}
   onResume();
  }
  if(!live())throw failure('RECEIVE_READ_SUPERSEDED');
  if(physical.has(account)||physical.size>=2)throw failure('RECEIVE_READ_BUSY');
  let release;const token={done:new Promise(resolve=>{release=resolve;})};physical.set(account,token);let operation;
  const settled=()=>{if(physical.get(account)===token)physical.delete(account);release();};
  try{operation=Promise.resolve(request(account));}catch(error){settled();throw error;}
  operation.then(settled,settled);
  let timer,active=true;const deadline=new Promise((_,reject)=>{timer=schedule(()=>{if(active)reject(failure('RECEIVE_READ_TIMEOUT'));},15000);timer?.unref?.();});
  try{return await Promise.race([operation,deadline]);}finally{active=false;cancel(timer);}
 };
}
