import {randomUUID} from 'node:crypto';
// Local inspection only. There is no request URL, account, file or cursor from
// the renderer. Recheck selection, lock generation and focus on every read.
export function installLocalRecordReaders({handle,reply,security,authority,changing,networkId,allowLocalRemoval=false}){
  const register=(name,read)=>handle('wallet:'+name,(_event,...args)=>reply(async()=>{
    const refused=()=>{throw Object.assign(Error('Unlock the selected Wallet and refresh its records.'),{code:'WALLET_LOCAL_RECORDS_UNAVAILABLE'});};
    if(args.length)refused();
    const {account,revision}=security.status(),wallet=authority();
    const current=()=>{
      security.assertUnlocked();
      const now=security.status();
      if(!wallet||authority()!==wallet||changing()||now.locked||now.authenticating||
        !/^0x[0-9a-f]{40}$/.test(account??'')||now.account!==account||now.revision!==revision)refused();
    };
    current();
    const selected=await wallet.accountStatus();
    current();
    if(!selected.initialized||selected.account!==account)refused();
    const rows=await read(wallet,account,current);
    current();
    return Object.freeze({account,rows});
  }));
  register('local-payment-records',async(wallet,account,current)=>{
    const store=wallet.transactionSender.submissions.intentStore;
    const guard=()=>{
      current();
      if(wallet.transactionSender.submissions.intentStore!==store)throw Error('STALE_PAYMENT_STORE');
    };
    const rows=await store.localPaymentRecords(account,networkId,guard,true);
    guard();
    return rows;
  });
  if(!allowLocalRemoval){
    register('local-app-permissions',(wallet,account,current)=>wallet.permissions.localAccountGrants(account,current));
    return;
  }
  // No renderer-selected origin, account or timestamp. One ticket from the
  // latest completed list authorizes removal only. Never grants access.
  let generation=0;
  const active=new Map();
  register('local-app-permissions',async(wallet,account,current)=>{
    active.clear();
    const generationAtRead=++generation;
    const grants=await wallet.localPermissionSelections(account,current);
    current();
    if(generationAtRead!==generation)throw Error('STALE_LIST');
    return grants.map(({row,remove})=>{
      const removalId=randomUUID();
      active.set(removalId,{current,remove,account});
      return Object.freeze({...row,removalId});
    });
  });
  handle('wallet:remove-local-grant',(_event,...args)=>reply(async()=>{
    const entry=args.length===1&&active.get(args[0]);
    if(!entry)throw Error('STALE_PERMISSION');
    generation++;active.clear();
    entry.current();
    if(await entry.remove()!==true)throw Error('LOCAL_REMOVAL_UNCONFIRMED');
    entry.current();
    return {account:entry.account,removalId:args[0],removedLocally:true};
  }));
}
