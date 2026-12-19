    if(!revoke){
      const assertFresh=()=>{
        now();
        assertOriginalWalletV4Resources(owner,resources);
        if(!walletIntakeReady(reference)||res.headersSent||
          source.readSessionOriginal(held)!==row.session||
          !Buffer.from(source.readRegistrationOriginal(held)).equals(Buffer.from(row.registration))||
          completion()!==retainedCompletion||now()>=Date.parse(session.expiresAt))fail('WALLET_V4_CHANGED');
      };
      await observeOriginal(owner,resources,reference,Object.freeze({
        registrationDigest:expected.registrationDigest,requestDigest:session.requestDigest,
        sessionBinding:session.sessionBinding,lease:held
      }),abortContext,assertFresh);
      assertFresh();
    }
