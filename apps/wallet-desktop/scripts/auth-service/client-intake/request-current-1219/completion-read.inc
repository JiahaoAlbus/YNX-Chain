  // Resolve from the issuer's existing database only. No new writer, no nonce
  // consumption and no client-selected COMPLETE operation. This is not proof.
  walletCompletionLocator({actor,sessionBinding,registrationId,at,requestDigest,
      sessionOriginal,registrationOriginal}){
    identity();
    if(unknown)fail('PAIR_V4_UNKNOWN_RECOVER_ONLY');
    hex(actor);hex(requestDigest);hex(sessionBinding);id(registrationId);instant(at);
    const reader=openProductPairSessionV4CurrentStore({path,namespace});
    let out,first;
    try{
      identity();
      const rows=reader.readDeviceCurrent({actor,registrationId,sessionBinding,at});
      identity();
      const {pair,session,challenge,completeOperation:op,pairOperation}=rows;
      const record=JSON.parse(pair.original),s=JSON.parse(session.original);
      const body=JSON.parse(op.input_original),r=body.request,c=body.completion.challenge;
      if(s.productId!=='wallet'||s.platform!=='macos'||s.sessionBinding!==sessionBinding||
          s.requestDigest!==requestDigest||s.deviceRegistrationId!==registrationId||
          record.registrationId!==registrationId||pair.original!==registrationOriginal||
          session.original!==sessionOriginal||op.result_original!==sessionOriginal||
          body.registrationOriginal!==registrationOriginal||body.operationId!==op.operation_id||
          body.approval?.requestDigest!==requestDigest||c?.challenge!==challenge.challenge_id||
          c.requestDigest!==requestDigest||challenge.request_digest!==requestDigest||
          challenge.expires_ms!==Date.parse(c.expiresAt)||r?.nonce!==challenge.nonce||
          r?.state!==challenge.state||r.nonce!==s.nonce||r.state!==s.state||
          op.terminal_ms<pairOperation.terminal_ms||op.operation_id===pairOperation.operation_id)
        fail('WALLET_V4_COMPLETION_CHANGED');
      out=Object.freeze({completionOperationId:op.operation_id,inputSHA256:op.input_sha256,
        pairOperationId:pairOperation.operation_id,registrationDigest:pair.registration_digest,
        sessionSHA256:pairV4Digest(sessionOriginal),dataOnly:true,authorized:false,retryAuthorized:false});
    }catch(error){first={error};}
    try{reader.close();}catch(error){first??={error};}
    if(first)throw first.error;
    identity();return out;
  },
