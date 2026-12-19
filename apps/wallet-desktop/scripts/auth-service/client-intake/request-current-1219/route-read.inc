    // The signed HTTP request can select a session, never a completion ID.
    // The same writer supplies the retained operation on each side of the
    // fresh proof. No original IDs or completion bytes go out on the wire.
    const completion=()=>{
      const link=store.walletCompletionLocator({actor,registrationId:expected.registrationId,
        requestDigest:session.requestDigest,sessionBinding:session.sessionBinding,
        registrationOriginal:row.registration,sessionOriginal:row.session,at:now()});
      if(link.registrationDigest!==expected.registrationDigest||
          link.sessionSHA256!==pairV4Digest(row.session))fail('WALLET_V4_CHANGED');
      now();
      return canonicalJSON(link);
    };
    let retainedCompletion;
