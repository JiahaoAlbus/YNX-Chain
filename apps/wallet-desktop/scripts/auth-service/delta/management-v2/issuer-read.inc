 async readWalletRevocationDATA(raw){
   const packet=parse(raw);
   exactPQRecord(packet,['inputOriginal','sessionOriginal']);
   const {inputOriginal,sessionOriginal}=packet;
   const body=parse(inputOriginal),session=parseProductSession(parse(sessionOriginal));
   exactPQRecord(body,['operationId','request','registrationOriginal','account','sessionBinding']);
   if(Buffer.byteLength(inputOriginal)>32768||Buffer.byteLength(sessionOriginal)>16384||
       typeof body.operationId!=='string'||!/^[a-f0-9]{64}$/.test(body.operationId)||
       !body.sessionBinding||body.sessionBinding!==session.sessionBinding||
       body.account!==session.account||sessionOriginal!==canonicalJSON(session)||
       pairV4Digest(canonicalJSON(this.#registry))!=='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68')
     fail('WALLET_V4_MANAGEMENT_TARGET');
   return this.#held(body.request,body.registrationOriginal,body.account,async({r,view,held,actor,current,limit})=>{
     const binding=productPlatformBinding(this.#registry,'wallet','macos');
     const {record,registrationDigest}=view;
     const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
     limit(Date.parse(session.expiresAt));
     const at=await current();
     if(binding.applicationId!=='com.ynxweb4.wallet.macos'||binding.clientId!=='ynx-wallet-macos-v1'||
         session.chainId!==binding.chainId||session.version!=='4'||canonicalJSON(body.request)!==canonicalJSON(r)||
         record.networkId!==network||record.revokedAt!==null||session.accountAuthorization.networkId!==network||
         session.accountAuthorization.canonicalOwner!==record.canonicalOwner||
         ['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback']
           .some(k=>[r,session,record].some(x=>x[k]!==binding[k]))||
         [r,session].some(x=>canonicalJSON(x.scopes)!=='["account:read"]'||x.deviceId!==record.deviceId||
           x.deviceRegistrationDigest!==registrationDigest||x.deviceRegistrationId!==record.registrationId||
           x.deviceRegistrationRevision!==record.revision)||
         session.nonce!==r.nonce||session.state!==r.state||
         session.requestDigest!==productSessionRequestDigest(this.#registry,r,new Date(at))||
         !(record.registeredAt<=r.issuedAt&&r.issuedAt<=session.issuedAt&&Date.parse(session.issuedAt)<=at))
       fail('WALLET_V4_MANAGEMENT_TARGET');
     assertSessionAccountPolicy(session,readProductSessionAccountPolicy(held.policyRef,body.account,new Date(at)));
     const expected=canonicalJSON({registrationId:record.registrationId,sessionBinding:body.sessionBinding,revoked:true});
     const {observation,evidence,outcomeUnknown}=this.#store.readWalletRevocationDATA({actor,
       operation:body.operationId,input:inputOriginal,expected,registrationId:record.registrationId,
       registrationOriginal:body.registrationOriginal,sessionBinding:session.sessionBinding,sessionOriginal,at:await current()});
     if(evidence!==null){
       const {pairOperation,completeOperation,challenge,challengeOperation}=evidence;
       const issue=inspectStoredProductSessionV4IssueOriginalDATA(this.#registry,{
          pairInputOriginal:pairOperation.input_original,completeInputOriginal:completeOperation.input_original,
          sessionOriginal,challengeOriginal:challenge.original,pairCommittedAtMs:pairOperation.terminal_ms,
          completeCommittedAtMs:completeOperation.terminal_ms});
       if(!issue.signatureVerified||!issue.registrationPoPVerified||!issue.deviceCompletionVerified||
           issue.accountApprovalsVerified!==2||issue.registrationOriginal!==body.registrationOriginal||
           issue.pairOperationId!==pairOperation.operation_id||issue.completeOperationId!==completeOperation.operation_id||
           issue.registrationDigest!==registrationDigest||canonicalJSON(issue.request)!==canonicalJSON(r)||
           issue.challenge.challenge!==challenge.challenge_id||Date.parse(issue.challenge.expiresAt)!==challenge.expires_ms||
           challenge.nonce!==r.nonce||challenge.state!==r.state||challenge.request_digest!==session.requestDigest||
           (challengeOperation.kind==='CHALLENGE'&&parse(challengeOperation.input_original).operationId!==challengeOperation.operation_id))
         fail('WALLET_V4_ISSUE_PROVENANCE');
     }
     return Object.freeze({operationId:body.operationId,sessionBinding:session.sessionBinding,
       observation,outcomeUnknown,recoverOnly:true,historical:true,dataOnly:true,
       authorized:false,managementApproved:false,transactionAuthorized:false,retryAuthorized:false,
       globalRevocation:false,newSession:false,sourceAdmission:false,nativeAdmission:false});
   });
 }
