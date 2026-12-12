// Local inspection only. There is no request URL, account, file or cursor from
// the renderer. Recheck selection, lock generation and focus on every read.
export function installLocalRecordReaders({handle,reply,security,authority,changing,networkId}){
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
  register('local-payment-records',(wallet,account,current)=>
    wallet.transactionSender.submissions.intentStore.localPaymentRecords(account,networkId,current));
  register('local-app-permissions',(wallet,account,current)=>wallet.permissions.localAccountGrants(account,current));
}
