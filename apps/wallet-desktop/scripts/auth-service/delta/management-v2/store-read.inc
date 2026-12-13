  // Private historical DATA on the existing read-only connection. This does
  // not relax the current-device reader, nor does it consume a nonce.
  readWalletRevocationDATA({actor,operation,input,expected,registrationId,registrationOriginal,
                            sessionBinding,sessionOriginal,at}){
    hex(actor);hex(operation);hex(sessionBinding);id(registrationId);instant(at);
    raw(input);raw(expected);raw(registrationOriginal);raw(sessionOriginal);
    identity();
    const inspect=()=>{
      const floor=get('SELECT clock_floor_ms FROM issuer_v4_meta WHERE namespace=?',namespace)?.clock_floor_ms;
      if(!Number.isSafeInteger(floor)||floor<0||at<floor)fail('PAIR_V4_CLOCK_ROLLBACK');
      const row=get('SELECT * FROM issuer_v4_operations WHERE namespace=? AND operation_id=?',namespace,operation);
      const observed=(observation,evidence=null)=>Object.freeze({observation,evidence,dataOnly:true,
        outcomeUnknown:evidence===null,authorized:false,retryAuthorized:false});
      if(!row||row.phase!=='COMMITTED'){
        if(get('SELECT 1 FROM issuer_v4_audit WHERE namespace=? AND operation_id=?',namespace,operation))
          fail('WALLET_V4_UNRESOLVED_AUDIT');
        if(!row)return observed('missing');
      }
      if(row.actor_digest!==actor||row.operation_id!==operation||row.kind!=='REVOKE'||
          row.input_original!==input||row.input_sha256!==pairV4Digest(input)||instant(row.created_ms)>floor)
        fail('WALLET_V4_DIFFERENT_OPERATION');
      if(row.phase!=='COMMITTED'){
        if(!['ENTERED','UNKNOWN'].includes(row.phase)||row.terminal_ms!==null||row.result_original!==null)
          fail('WALLET_V4_CONTRADICTORY_RESULT');
        return observed('entered');
      }
      originalOperation(row,actor,at);
      if(instant(row.terminal_ms)>floor||row.result_original!==expected)fail('WALLET_V4_RESULT_MISMATCH');
      const pair=get('SELECT * FROM issuer_v4_pairs WHERE namespace=? AND registration_id=?',namespace,registrationId);
      const session=get('SELECT * FROM issuer_v4_sessions WHERE namespace=? AND session_binding=?',namespace,sessionBinding);
      if(!pair||pair.actor_digest!==actor||pair.original!==registrationOriginal||pair.status!=='ACTIVE'||
          pair.registration_digest!==pairV4Digest(registrationOriginal)||instant(pair.expires_ms)<=at||
          !session||session.actor_digest!==actor||session.registration_id!==registrationId||
          session.original!==sessionOriginal||session.status!=='REVOKED'||instant(session.expires_ms)<=at||
          session.expires_ms>pair.expires_ms)fail('WALLET_V4_REVOKED_BINDING');
      const challenge=get('SELECT * FROM issuer_v4_challenges WHERE namespace=? AND challenge_id=?',namespace,session.challenge_id);
      if(!challenge||challenge.actor_digest!==actor||challenge.registration_id!==registrationId||
          challenge.status!=='CONSUMED')fail('PAIR_V4_CURRENT_CHALLENGE');
      raw(challenge.original);
      // Exact SDK issue provenance, including a fresh challenge after pair.
      /*ISSUE_PROVENANCE*/
      if(instant(pairOperation.terminal_ms)>instant(challengeOperation.terminal_ms)||
          challengeOperation.terminal_ms>instant(completeOperation.terminal_ms)||
          completeOperation.terminal_ms>row.created_ms)fail('WALLET_V4_COMMIT_ORDER');
      return observed('matching-committed-record',Object.freeze({
        pairOperation,challengeOperation,completeOperation,challenge:Object.freeze({...challenge})}));
    };
    let begun=false;
    try{
      const version=get('PRAGMA data_version').data_version;
      db.exec('BEGIN');begun=true;
      const result=inspect();
      identity();db.exec('COMMIT');begun=false;
      if(get('PRAGMA data_version').data_version!==version)fail('PAIR_V4_CURRENT_CONCURRENT_CHANGE');
      identity();return result;
    }catch(error){if(begun)try{db.exec('ROLLBACK');}catch{}throw error;}
  },
