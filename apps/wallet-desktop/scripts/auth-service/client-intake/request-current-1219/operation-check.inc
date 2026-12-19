   // The SQLite row and its audit line can agree with each other yet name
   // a different operation than the retained input. Never substitute a
   // different lookup ID, even for the same session and same account.
   const walletScope=JSON.parse(session.original);
   if(walletScope.productId==='wallet'&&walletScope.platform==='macos'){
     for(const operation of new Set([pairOperation,completeOperation,challengeOperation])){
       if(JSON.parse(operation.input_original)?.operationId!==operation.operation_id)
         fail('WALLET_V4_OPERATION_CHANGED');
     }
   }
