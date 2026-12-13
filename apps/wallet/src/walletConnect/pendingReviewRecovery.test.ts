import assert from "node:assert/strict";
import test from "node:test";
import {WalletConnectViewOperations} from "./viewOperations";
import {readFileSync} from "node:fs";
import {PendingReviewRecovery,pendingSessionBinding} from "./pendingReviewRecovery";
import {WalletConnectRuntime} from "./runtime";
import {WalletConnectPairingJournal} from "./securityStore";
import {WalletConnectRequestReplayStore,reviewWalletConnectSessionProposal,createWalletConnectSessionApproval,finalizeWalletConnectRequestReview} from "@ynx-chain/wallet-auth";
import {WalletConnectReviewRecovery} from "./reviewRecovery";
import {WalletConnectSecurityStore} from "./securityStore";
import ts from "typescript";
const account="0x"+"a".repeat(40),topic="b".repeat(64),pairTopic="c".repeat(64);
function storage(){const values=new Map<string,string>();return{values,getItem:async(key:string)=>values.get(key)??null,setItem:async(key:string,value:string)=>{values.set(key,value);},deleteItem:async(key:string)=>{values.delete(key);}};}
function fixture(){const now=Date.now(),expiry=Math.floor(now/1000)+250;
 const verification={verified:{origin:"https://example.com",validation:"VALID",verifyUrl:"https://verify.walletconnect.com",isScam:false}};
 const proposal={id:10,verifyContext:verification,params:{id:10,pairingTopic:pairTopic,expiryTimestamp:expiry,proposer:{publicKey:"d".repeat(64),metadata:{name:"Fixture",url:"https://example.com",description:"Isolated SDK fixture",icons:["https://example.com/icon.png"]}},requiredNamespaces:{eip155:{chains:["eip155:6423"],methods:["eth_accounts"],events:[]}},optionalNamespaces:{},relays:[{protocol:"irn"}]}};
 const session={topic,pairingTopic:"e".repeat(64),expiry:expiry+100,namespaces:{eip155:{accounts:[`eip155:6423:${account}`],methods:["eth_accounts"],events:[]}},peer:{metadata:{url:"https://example.com"}}};
 const event={topic,id:11,verifyContext:verification,params:{chainId:"eip155:6423",request:{method:"eth_accounts",params:[]}}};return{now,expiry,proposal,session,event};
}
function client(f:ReturnType<typeof fixture>,requests:any[]=[],proposals:any[]=[]){const handlers=new Map<string,(value:any)=>any>(),responses:any[]=[],rejections:any[]=[];let approves=0;
 return{handlers,responses,rejections,get approves(){return approves;},core:{pairing:{getPairings:()=>[{topic:pairTopic,expiry:f.expiry}],disconnect:async()=>{}}},getPendingSessionRequests:()=>requests,getPendingSessionProposals:()=>proposals,getActiveSessions:()=>({[topic]:f.session}),on:(name:string,handler:any)=>{handlers.set(name,handler);},pair:async()=>{},approveSession:async()=>{approves++;return f.session;},rejectSession:async(value:any)=>{rejections.push(value);},respondSessionRequest:async(value:any)=>{responses.push(value);},disconnectSession:async()=>{}};
}
test("missing original record fails closed before a decision or remembered review",async()=>{
 const s=storage(),f=fixture(),store=new PendingReviewRecovery(s);await store.capture("request",f.event as any,account,pendingSessionBinding(f.session),new Date(f.now),f.now+120000);
 s.values.clear();let signs=0;
 await assert.rejects(async()=>{await store.decide("request",f.event);signs++;},{code:"WALLETCONNECT_ORIGINAL_REVIEW_UNAVAILABLE"});assert.equal(signs,0);
 await assert.rejects(store.remember(f.event as any,{expiresAt:new Date(f.now+100000).toISOString(),requestDigest:"x"} as any,new Date(f.now),()=>{}),{code:"WALLETCONNECT_ORIGINAL_REVIEW_UNAVAILABLE"});
 await store.end("request",f.event); // Cleanup alone is idempotent.
});
test("cold request preserves original arrival/deadline and only original undecided wire/account/session",async()=>{
 const s=storage(),f=fixture();let time=f.now;const store=new PendingReviewRecovery(s,()=>time),binding=pendingSessionBinding(f.session);await store.capture("request",f.event as any,account,binding,new Date(f.now),f.now+120000);time+=30000;
 const cold=new PendingReviewRecovery(s,()=>time),restored=await cold.recover("request",f.event,account,binding);assert.equal(restored.receivedAt,f.now);assert.equal(restored.deadline,f.now+120000);
 for(const [event,who,session] of [[{...f.event,params:{...f.event.params,request:{method:"eth_chainId",params:[]}}},account,binding],[f.event,"0x"+"e".repeat(40),binding],[f.event,account,"changed"]] as any[])await assert.rejects(cold.recover("request",event,who,session));
 await cold.decide("request",f.event);await assert.rejects(new PendingReviewRecovery(s,()=>time).recover("request",f.event,account,binding));
 await assert.rejects(cold.capture("request",f.event as any,account,binding,new Date(time),time+120000));
});
test("write readback failure and original expiry cannot authorize execution",async()=>{
 const s=storage(),f=fixture();let time=f.now;const store=new PendingReviewRecovery(s,()=>time);await store.capture("request",f.event as any,account,"session",new Date(time),time+1000);time+=1001;await assert.rejects(store.decide("request",f.event));
 const unreliable={...storage(),setItem:async()=>{}};await assert.rejects(new PendingReviewRecovery(unreliable).capture("request",f.event as any,account,"session",new Date(f.now),f.now+120000),{code:"WALLETCONNECT_RECOVERY_WRITE_UNCONFIRMED"});
});
test("expired decided and unconfirmed originals survive reconciliation and cold restart",async()=>{
 for(const state of ["decided","outcome-unconfirmed"] as const){
  const s=storage(),f=fixture();let now=f.now;const original=new PendingReviewRecovery(s,()=>now),binding=pendingSessionBinding(f.session);
  await original.capture("request",f.event as any,account,binding,new Date(now),now+1000);
  if(state==="decided")await original.decide("request",f.event);else await original.end("request",f.event);
  const before=await original.get(f.event as any);now+=1001;await original.reconcilePending([]);
  const cold=new PendingReviewRecovery(s,()=>now);assert.deepEqual(await cold.get(f.event as any),before);
  await assert.rejects(cold.recover("request",f.event,account,binding),{code:"WALLETCONNECT_ORIGINAL_REVIEW_UNAVAILABLE"});
  await assert.rejects(cold.capture("request",f.event as any,account,binding,new Date(now),now+1000),{code:"WALLETCONNECT_REQUEST_ALREADY_DECIDED_OR_CHANGED"});
 }
});
test("reconciliation still removes expired undecided drafts absent from the original SDK",async()=>{
 const s=storage(),f=fixture();let now=f.now;const store=new PendingReviewRecovery(s,()=>now),live={...f.event,id:12};
 await store.capture("request",f.event as any,account,"session",new Date(now),now+1000);
 await store.capture("request",live as any,account,"session",new Date(now),now+1000);now+=1001;
 await store.reconcilePending([`request:${topic}:${live.id}`]);const cold=new PendingReviewRecovery(s,()=>now);
 assert.equal(await cold.get(f.event as any),null);assert.equal((await cold.get(live as any))?.state,"undecided");
 await assert.rejects(cold.recover("request",live,account,"session"),{code:"WALLETCONNECT_ORIGINAL_REVIEW_UNAVAILABLE"});
});
test("full unresolved recovery storage refuses new captures without evicting originals",async()=>{
 const s=storage(),f=fixture();let now=f.now;const store=new PendingReviewRecovery(s,()=>now);
 for(let id=0;id<128;id++){const event={...f.event,id};await store.capture("request",event as any,account,"session",new Date(now),now+1000);await store.end("request",event);}
 now+=1001;await store.reconcilePending([]);const cold=new PendingReviewRecovery(s,()=>now);
 await assert.rejects(cold.capture("request",{...f.event,id:128} as any,account,"session",new Date(now),now+1000),{code:"WALLETCONNECT_REQUEST_RECOVERY_UNAVAILABLE"});
 assert.equal((await cold.get({...f.event,id:0} as any))?.state,"outcome-unconfirmed");assert.equal((await cold.get({...f.event,id:127} as any))?.state,"outcome-unconfirmed");
});
test("a damaged identified review is quarantined without inventing its deadline or blocking unrelated fresh requests",async()=>{
 const s=storage(),f=fixture(),store=new PendingReviewRecovery(s);await store.capture("request",f.event as any,account,"session",new Date(f.now),f.now+120000);const key="ynx.wallet.walletconnect.pending-reviews.v1",encoded=JSON.parse(s.values.get(key)!);delete encoded.records[0].deadline;s.values.set(key,JSON.stringify(encoded));const restored=new PendingReviewRecovery(s);
 await assert.rejects(restored.decide("request",f.event));await assert.rejects(restored.capture("request",f.event as any,account,"session",new Date(f.now),f.now+120000));const fresh={...f.event,id:12};await restored.capture("request",fresh as any,account,"session",new Date(f.now),f.now+120000);await restored.decide("request",fresh);await assert.rejects(new PendingReviewRecovery(s).capture("request",f.event as any,account,"session",new Date(f.now),f.now+120000));assert.equal(JSON.parse(s.values.get(key)!).quarantined.length,1);
});
test("native cold pending restores no automatic response and refuses decided or missing original deadline",async()=>{
 for(const mode of ["undecided","decided","missing"]){const s=storage(),f=fixture(),store=new PendingReviewRecovery(s);if(mode!=="missing")await store.capture("request",f.event as any,account,pendingSessionBinding(f.session),new Date(f.now),f.now+120000);if(mode==="decided")await store.decide("request",f.event);
 const sdk=client(f,[f.event]),runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,new WalletConnectPairingJournal(s),new PendingReviewRecovery(s));await runtime.start();await runtime.resumeAfterUnlock(account);
 assert.equal(Boolean(runtime.snapshot().request),mode==="undecided");assert.equal(sdk.responses.some(r=>"result" in r.response),false);if(mode!=="undecided")assert.equal(sdk.responses.length,1);
 }
});
test("direct SDK response cannot bypass the durable original decision",async()=>{
 const s=storage(),f=fixture(),recovery=new PendingReviewRecovery(s),binding=pendingSessionBinding(f.session);
 await recovery.capture("request",f.event as any,account,binding,new Date(f.now),f.now+120000);
 const sdk=client(f,[f.event]),runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,new WalletConnectPairingJournal(s),recovery);
 await runtime.start();await runtime.resumeAfterUnlock(account);assert(runtime.snapshot().request);
 await assert.rejects(runtime.respond([account]),{code:"WALLETCONNECT_ORIGINAL_REVIEW_UNAVAILABLE"});
 assert.equal(sdk.responses.length,0);assert(runtime.snapshot().request);assert.equal((await recovery.get(f.event as any))?.state,"undecided");
});
test("direct SDK response uses the decided original and refuses a late lock",async()=>{
 for(const lock of [false,true]){
  const s=storage(),f=fixture(),recovery=new PendingReviewRecovery(s),binding=pendingSessionBinding(f.session);
  await recovery.capture("request",f.event as any,account,binding,new Date(f.now),f.now+120000);
  const sdk=client(f,[f.event]),runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,new WalletConnectPairingJournal(s),recovery);
  await runtime.start();await runtime.resumeAfterUnlock(account);assert(runtime.snapshot().request);await recovery.decide("request",f.event);
  let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>entered=resolve),check=recovery.assertDecided.bind(recovery);
  recovery.assertDecided=async event=>{await check(event);entered();await gate;};const response=runtime.respond([account]);await started;
  if(lock)runtime.pauseForLock(account);release();if(lock){await assert.rejects(response,/original request changed/);assert.equal(sdk.responses.length,0);}else{await response;assert.equal(sdk.responses.length,1);}
  assert.equal((await recovery.get(f.event as any))?.state,"decided");
 }
});
test("a delayed rejected review cannot clear or reject a newer request",async()=>{
 const s=storage(),f=fixture(),recovery=new PendingReviewRecovery(s),binding=pendingSessionBinding(f.session);
 await recovery.capture("request",f.event as any,account,binding,new Date(f.now),f.now+120000);
 const sdk=client(f,[f.event]),runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,new WalletConnectPairingJournal(s),recovery);
 await runtime.start();await runtime.resumeAfterUnlock(account);const old=runtime.snapshot().request!;
 let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>entered=resolve),end=recovery.end.bind(recovery);
 recovery.end=async(kind,event)=>{entered();await gate;await end(kind,event);};
 const rejecting=runtime.rejectReviewedEvent(old,5103,"Old review failed.");await started;runtime.clearSensitiveReview();
 const fresh={...f.event,id:12};const accepted=new Promise<void>(resolve=>{const off=runtime.subscribe(snapshot=>{if(snapshot.request===fresh){off();resolve();}});});
 sdk.handlers.get("session_request")!(fresh);await accepted;release();await rejecting;
 assert.equal(runtime.snapshot().request,fresh);assert.equal(sdk.responses.length,0);
 assert.equal((await recovery.get(f.event as any))?.state,"outcome-unconfirmed");assert.equal((await recovery.get(fresh as any))?.state,"undecided");
});
test("a current rejected review persists the original and sends its rejection",async()=>{
 const s=storage(),f=fixture(),recovery=new PendingReviewRecovery(s);
 await recovery.capture("request",f.event as any,account,pendingSessionBinding(f.session),new Date(f.now),f.now+120000);
 const sdk=client(f,[f.event]),runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,new WalletConnectPairingJournal(s),recovery);
 await runtime.start();await runtime.resumeAfterUnlock(account);await runtime.rejectReviewedEvent(runtime.snapshot().request!,5103,"Review failed.");
 assert.equal(runtime.snapshot().request,null);assert.equal(sdk.responses.length,1);assert.equal(sdk.responses[0].response.id,f.event.id);
 assert.equal((await recovery.get(f.event as any))?.state,"outcome-unconfirmed");
});
test("a delayed proposal rejection cannot remove a newer review",async()=>{
 const s=storage(),f=fixture(),recovery=new PendingReviewRecovery(s),journal=new WalletConnectPairingJournal(s),pending=[f.proposal.params];
 await recovery.capture("proposal",f.proposal as any,account,null,new Date(f.now),f.now+120000,true);await journal.review(pairTopic,f.expiry);
 const sdk=client(f,[],pending),runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,journal,recovery);
 await runtime.start();await runtime.resumeAfterUnlock(account);assert.equal(runtime.snapshot().proposal?.id,f.proposal.id);
 let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>entered=resolve),end=recovery.end.bind(recovery);
 recovery.end=async(kind,event)=>{entered();await gate;await end(kind,event);};
 const rejecting=runtime.rejectProposal();await started;runtime.pauseForLock(account);await runtime.resumeAfterUnlock(account);
 sdk.handlers.get("proposal_expire")!({id:f.proposal.id});
 const fresh={...f.proposal,id:12,params:{...f.proposal.params,id:12}};const accepted=new Promise<void>(resolve=>{const off=runtime.subscribe(snapshot=>{if(snapshot.proposal===fresh){off();resolve();}});});
 sdk.handlers.get("session_proposal")!(fresh);await accepted;release();await rejecting;
 assert.equal(runtime.snapshot().proposal?.id,fresh.id);assert.equal(sdk.rejections.length,0);
 assert.equal((await recovery.recover("proposal",fresh,account,null)).state,"undecided");
});
test("original proposal needs both eligible pending record and explicit non-quarantined journal review",async()=>{
 for(const quarantined of [false,true]){const s=storage(),f=fixture(),store=new PendingReviewRecovery(s),journal=new WalletConnectPairingJournal(s);await store.capture("proposal",f.proposal as any,account,null,new Date(f.now),f.now+120000,true);await journal.review(pairTopic,f.expiry);if(quarantined)await journal.record(pairTopic,f.expiry);
 const sdk=client(f,[],[f.proposal.params]),runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,journal,new PendingReviewRecovery(s));await runtime.start();await runtime.resumeAfterUnlock(account);
 assert.equal(Boolean(runtime.snapshot().proposal),!quarantined);assert.equal(sdk.approves,0);if(!quarantined){assert.equal(runtime.snapshot().proposal?.verifyContext.verified.validation,"VALID");runtime.pauseForLock(account);assert.equal(runtime.snapshot().proposal,null);assert.equal(await runtime.resumeAfterUnlock(account),true);assert.equal(runtime.snapshot().proposal?.id,10);await runtime.rejectProposal();await assert.rejects(store.recover("proposal",{id:10,params:f.proposal.params},account,null));}else assert.equal(sdk.rejections.length,1);
 }
});
test("native actual Modal authenticates before durable decision and decision precedes key use",()=>{
 const source=readFileSync(new URL("./WalletConnectModal.tsx",import.meta.url),"utf8"),decision=source.slice(source.indexOf("const decideRequest="),source.indexOf("const checkBroadcast="));
 assert.ok(decision.indexOf("withAccountSecret")<decision.lastIndexOf("await commitDecision()"));
 const keyUse=decision.slice(decision.indexOf("result=await withAccountSecret"));assert.ok(keyUse.indexOf("await commitDecision()")<keyUse.indexOf("signNativeSignIn"));assert.ok(keyUse.indexOf("await commitDecision()")<keyUse.indexOf("signPreparedEvmRequest"));assert.match(decision,/if\(committing\)/);
});
test("SDK optional-only namespace yields minimum YNX permission and cold review retains its original durable reservation",async()=>{
 const s=storage(),f=fixture();f.proposal.params.optionalNamespaces=f.proposal.params.requiredNamespaces;f.proposal.params.requiredNamespaces={} as any;
 const proposalReview=reviewWalletConnectSessionProposal(f.proposal,{account,now:new Date(f.now)});assert.deepEqual(proposalReview.namespaces.eip155.methods,["eth_accounts"]);assert.deepEqual(proposalReview.namespaces.eip155.chains,["eip155:6423"]);
 const approval=createWalletConnectSessionApproval(proposalReview,{approved:true,topic},new Date(f.now)),replay=new WalletConnectRequestReplayStore(),warm=new WalletConnectReviewRecovery(),pending=new PendingReviewRecovery(s);
 await pending.capture("request",f.event as any,account,pendingSessionBinding(f.session),new Date(f.now),Math.floor(f.now/1000)*1000+300000);
 const review=warm.review(f.event as any,approval,replay,new Date(f.now));await pending.remember(f.event as any,review,new Date(f.now),()=>{});
 const original=await new PendingReviewRecovery(s).recover("request",f.event,account,pendingSessionBinding(f.session)),cold=new WalletConnectReviewRecovery(),reserved=new WalletConnectRequestReplayStore(replay.snapshot());cold.remember(original.event,original.review!,new Date(original.reviewedAt!));
 assert.deepEqual(cold.review(original.event,approval,reserved,new Date(f.now+10000)),review);assert.equal(reserved.snapshot()[0]?.status,"reserved");
 finalizeWalletConnectRequestReview(review,{approved:false},reserved,new Date(f.now+10000));assert.throws(()=>cold.review(original.event,approval,reserved,new Date(f.now+11000)),/already decided/);
});
test("actual Native approval handler keeps failed authentication undecided, retries once, and never signs a missing original record",async()=>{
 const source=readFileSync(new URL("./WalletConnectModal.tsx",import.meta.url),"utf8"),handler=source.slice(source.indexOf("  const startViewOperation"),source.indexOf("  const disconnect ="))+source.slice(source.indexOf("  const decideRequest="),source.indexOf("  const checkBroadcast="));
 for(const mode of ["auth-retry","missing","stale-view","background","declined"]){const s=storage(),f=fixture();f.proposal.params.requiredNamespaces.eip155.methods=["personal_sign"];f.event.params.request={method:"personal_sign",params:["0x01",account]} as any;f.session.namespaces.eip155.methods=["personal_sign"];
 const approval=createWalletConnectSessionApproval(reviewWalletConnectSessionProposal(f.proposal,{account,now:new Date(f.now)}),{approved:true,topic},new Date(f.now)),securityStore=new WalletConnectSecurityStore(s),pending=new PendingReviewRecovery(s),recovery=new WalletConnectReviewRecovery();await securityStore.saveSession(approval);await pending.capture("request",f.event as any,account,pendingSessionBinding(f.session),new Date(f.now),Math.floor(f.now/1000)*1000+300000);const review=await securityStore.updateReplay(replay=>recovery.review(f.event as any,approval,replay,new Date(f.now)));await pending.remember(f.event as any,review,new Date(f.now),()=>{});if(mode==="missing")s.values.delete("ynx.wallet.walletconnect.pending-reviews.v1");
 let authenticate=false,signs=0;const replies:any[]=[],runtime={requestRecovery:()=>pending.get(f.event as any),decideReviewedRequest:()=>pending.decide("request",f.event),declineReviewedRequest:(event:any,guard:()=>void)=>pending.decline("request",event,account,pendingSessionBinding(f.session),guard),requestOutcomeUnconfirmed:()=>pending.end("request",f.event),bindReviewedRequest:()=>({assertCurrent(){},reject:async(code:number)=>{replies.push({error:code});},respond:async(result:any)=>{await pending.assertDecided(f.event as any);replies.push({result});}})};
 const viewOperations=new WalletConnectViewOperations();viewOperations.setAccount("synthetic-native-account");const context:any={viewOperations,walletConnectNativeOutbox:{read:async()=>null},setNativePending(){},finalizeWalletConnectRequestReview,requestReview:review,reviewedEvent:{current:f.event},walletConnectRuntime:runtime,securityStore,evmAddress:account,account:{account:"synthetic-native-account"},nativePrepared:{kind:"product"},prepared:null,broadcastJournal:{read:async()=>null},setBusy(){},setError(){},setBroadcast(){},setRequestReview(){},setPrepared(){},walletConnectRejection:()=>({code:5000,message:"Rejected"}),message:(error:Error)=>error.message,evmAddressFromYNX:()=>account,signNativeSignIn:()=>{signs++;return "synthetic-result";},withAccountSecret:async(_account:any,_assert:any,use:any)=>{if(!authenticate)throw new Error("Authentication canceled");return use("synthetic-only",()=>{});}};
 // Use the actual render-owned view guard; the entry handler must not regain
 // authority merely because its operation can begin after a stale render.
 context.scanCurrent=viewOperations.captureCurrent("synthetic-native-account");
 context.AppState={currentState:"active"};
 if(mode==="stale-view")viewOperations.cancel();
 if(mode==="background")context.AppState.currentState="background";
 const compiled=ts.transpileModule(handler+"\nreturn decideRequest;",{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText,decide=new Function(...Object.keys(context),compiled)(...Object.values(context));
 if(mode==="declined"){
   await decide(false);
   assert.equal(signs,0);assert.deepEqual(replies,[{error:undefined}]);
   const cold=new PendingReviewRecovery(s);
   assert.equal((await cold.outcomes(account,()=>{}))[0]!.declined,true);
   await assert.rejects(cold.assertDecided(f.event as any));
   assert.equal((await securityStore.load()).replayStore.snapshot()[0]?.status,"consumed");
   continue;
 }
 if(mode==="auth-retry"){await decide(true);assert.equal(signs,0);assert.equal(replies.length,0);assert.equal((await pending.get(f.event as any))?.state,"undecided");assert.equal((await securityStore.load()).replayStore.snapshot()[0]?.status,"reserved");authenticate=true;await decide(true);assert.equal(signs,1);assert.equal(replies.length,1);assert.equal((await securityStore.load()).replayStore.snapshot()[0]?.status,"consumed");await decide(true);assert.equal(signs,1);}else{authenticate=true;await decide(true);assert.equal(signs,0);assert.equal(replies.some(reply=>"result" in reply),false);}
 if(mode==="stale-view"||mode==="background"){
   assert.equal(replies.length,0);assert.equal((await pending.get(f.event as any))?.state,"undecided");
   assert.equal((await securityStore.load()).replayStore.snapshot()[0]?.status,"reserved");
 }
 }
});

for(const action of ["reject","disconnect","disconnect-paused","reject-on-lock"]){
 test(`${action} durably closes the original review despite a lost SDK reply and cold restart`,async()=>{
  const s=storage(),f=fixture(),recovery=new PendingReviewRecovery(s);
  await recovery.capture("request",f.event as any,account,pendingSessionBinding(f.session),new Date(f.now),f.now+120000);
  const sdk=client(f,[f.event]);
  let rejected=0,disconnected=0;
  sdk.respondSessionRequest=async(response:any)=>{
   assert.equal(response.topic,topic);assert.equal(response.response.id,f.event.id);
   assert(response.response.error);rejected++;throw Error("lost reply");
  };
  sdk.disconnectSession=async()=>{disconnected++;throw Error("lost disconnect");};
  const runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,new WalletConnectPairingJournal(s),recovery);
  await runtime.start();await runtime.resumeAfterUnlock(account);assert(runtime.snapshot().request);
  if(action.endsWith("paused")||action==="reject-on-lock")runtime.pauseForLock(account);
  if(action==="reject")await assert.rejects(runtime.rejectRequest(),/lost reply/);
  else if(action==="reject-on-lock")await runtime.rejectPendingForLock();
  else await assert.rejects(runtime.disconnect(topic),/could not disconnect/);
  assert.equal(runtime.snapshot().request,null);
  const coldSDK=client(f,[f.event]);
  const cold=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>coldSDK) as any,30000,new WalletConnectPairingJournal(s),new PendingReviewRecovery(s));
  await cold.start();await cold.resumeAfterUnlock(account);
  assert.equal(cold.snapshot().request,null);
  assert.equal((await recovery.get(f.event as any))?.state,"outcome-unconfirmed");
  assert.equal(rejected,1);assert.equal(disconnected,action.startsWith("disconnect")?1:0);
  assert.equal(coldSDK.approves,0);
 });
}

test("temporary lock preserves an undecided proposal; explicit locked rejection ends it before a cold reconnect",async()=>{
 const s=storage(),f=fixture(),recovery=new PendingReviewRecovery(s),journal=new WalletConnectPairingJournal(s);
 await recovery.capture("proposal",f.proposal as any,account,null,new Date(f.now),f.now+120000,true);
 await journal.review(pairTopic,f.expiry);
 const sdk=client(f,[],[f.proposal.params]);
 const runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,journal,recovery);
 await runtime.start();await runtime.resumeAfterUnlock(account);assert(runtime.snapshot().proposal);
 runtime.pauseForLock(account);
 assert.equal((await recovery.recover("proposal",f.proposal,account,null)).state,"undecided");
 assert.equal(await runtime.resumeAfterUnlock(account),true);
 assert.equal(runtime.snapshot().proposal?.id,f.proposal.id);
 runtime.pauseForLock(account);await runtime.rejectPendingForLock();
 await assert.rejects(new PendingReviewRecovery(s).recover("proposal",f.proposal,account,null),
   {code:"WALLETCONNECT_ORIGINAL_REVIEW_UNAVAILABLE"});
 assert.equal(sdk.approves,0);assert.equal(sdk.rejections.length,1);
});

test("a failed durable rejection cannot prevent SDK disconnects or report local success",async()=>{
 const s=storage(),f=fixture(),recovery=new PendingReviewRecovery(s);
 await recovery.capture("request",f.event as any,account,pendingSessionBinding(f.session),new Date(f.now),f.now+120000);
 const sdk=client(f,[f.event]),runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,new WalletConnectPairingJournal(s),recovery);
 await runtime.start();await runtime.resumeAfterUnlock(account);assert(runtime.snapshot().request);
 let disconnects=0;sdk.disconnectSession=async()=>{disconnects++};
 s.setItem=async()=>{throw Error("storage unavailable")};
 await assert.rejects(runtime.disconnectSessions([topic,"f".repeat(64)]),/storage unavailable/);
 assert.equal(disconnects,2);assert.equal(runtime.snapshot().request,null);
 assert.equal(sdk.approves,0);assert.equal(sdk.responses.length,1);
});

function retainedLocalGrant(address:string,id:string,now:number){
 const f=fixture(),review=reviewWalletConnectSessionProposal(f.proposal,{account:address,now:new Date(now)});
 return createWalletConnectSessionApproval(review,{approved:true,topic:id},new Date(now));
}
test("offline local revocation accepts the original SDK approval, preserves another account and its replay ledger",async()=>{
 const s=storage(),f=fixture(),store=new WalletConnectSecurityStore(s as any);
 const old=retainedLocalGrant(account,topic,f.now),second=retainedLocalGrant("0x"+"2".repeat(40),"7".repeat(64),f.now);
 await store.saveSession(old);await store.saveSession(second);
 const replay=new WalletConnectRequestReplayStore();
 new WalletConnectReviewRecovery().review(f.event as any,old,replay,new Date(f.now));
 await store.saveReplay(replay);
 const rows=await store.localGrants(account,()=>{});
 assert.equal(rows.length,1);assert.equal(rows[0]!.origin,"https://example.com");
 assert.deepEqual(rows[0]!.methods,["eth_accounts"]);assert(!JSON.stringify(rows).includes(topic));
 await assert.rejects(store.revokeLocalGrant({...rows[0]!},account,()=>{}),/GRANT_CHANGED/);
 await assert.rejects(store.revokeLocalGrant(rows[0]!,second.account,()=>{}),/GRANT_CHANGED/);
 await store.revokeLocalGrant(rows[0]!,account,()=>{});
 await assert.rejects(store.revokeLocalGrant(rows[0]!,account,()=>{}),/GRANT_CHANGED/);
 const cold=new WalletConnectSecurityStore(s as any);
 assert.equal(await cold.session(topic),null);assert.deepEqual(await cold.session(second.topic),second);
 assert.equal((await cold.localGrants(account,()=>{})).length,0);
 assert.deepEqual((await cold.load()).replayStore.snapshot(),replay.snapshot());
});
test("local revocation refuses rebound approvals, stale accounts, corrupt rows and unacknowledged storage",async()=>{
 for(const fault of ["rebound","locked","corrupt","duplicate","lost-write"]){
  const s=storage(),store=new WalletConnectSecurityStore(s as any);
  const now=Date.now(),original=retainedLocalGrant(account,topic,now);
  await store.saveSession(original);
  const [row]=await store.localGrants(account,()=>{});
  if(fault==="rebound")await store.saveSession(retainedLocalGrant(account,topic,now+1000));
  if(fault==="corrupt"||fault==="duplicate"){
   const [key,raw]=[...s.values][0]!,state=JSON.parse(raw);
   if(fault==="corrupt")state.sessions[0].peer.metadata.url="https://changed.invalid";
   else state.sessions.push(state.sessions[0]);
   s.values.set(key,JSON.stringify(state));await assert.rejects(store.localGrants(account,()=>{}));
  }
  if(fault==="lost-write")s.setItem=async()=>{};
  const prior=[...s.values];
  await assert.rejects(store.revokeLocalGrant(row!,account,()=>{if(fault==="locked")throw Error("stale")}));
  assert.deepEqual([...s.values],prior);
 }
});

test("declined request is terminal before the response, readable after restart and never a positive decision",async()=>{
 const s=storage(),f=fixture(),store=new PendingReviewRecovery(s);
 await store.capture("request",f.event as any,account,pendingSessionBinding(f.session),new Date(f.now),f.now+120000);
 const sdk=client(f,[f.event]),runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,new WalletConnectPairingJournal(s),store);
 await runtime.start();await runtime.resumeAfterUnlock(account);
 const current=runtime.snapshot().request!;
 assert.ok(current);
 await runtime.declineReviewedRequest(current,()=>{});
 assert.equal(sdk.responses.length,0);
 await assert.rejects(runtime.respond([account]),{code:"WALLETCONNECT_ORIGINAL_REVIEW_UNAVAILABLE"});
 assert.equal(sdk.responses.length,0);
 const before=[...s.values];
 const cold=new PendingReviewRecovery(s,()=>f.now+400000);
 const rows=await cold.outcomes(account,()=>{});
 assert.equal(rows.length,1);assert.equal(rows[0]!.declined,true);
 assert.equal(rows[0]!.kind,"request");assert.equal(rows[0]!.id,f.event.id);
 assert.deepEqual(Object.keys(rows[0]!).sort(),["declined","digest","id","kind","receivedAt"]);
 assert.ok(!JSON.stringify(rows).includes(topic));
 assert.deepEqual(await cold.outcomes("0x"+"2".repeat(40),()=>{}),[]);
 await assert.rejects(cold.assertDecided(f.event as any));
 await assert.rejects(cold.recover("request",f.event,account,pendingSessionBinding(f.session)));
 assert.deepEqual([...s.values],before);
 await store.end("request",current);
 assert.deepEqual(await cold.outcomes(account,()=>{}),rows);
});

test("original proposal refusal survives loss of the SDK response without marking automatic rejection as a user choice",async()=>{
 for(const explicit of [true,false]){
  const s=storage(),f=fixture(),store=new PendingReviewRecovery(s),journal=new WalletConnectPairingJournal(s);
  await store.capture("proposal",f.proposal as any,account,null,new Date(f.now),f.now+120000);
  await journal.review(pairTopic,f.expiry);
  const sdk=client(f,[],[f.proposal.params]);
  sdk.rejectSession=async()=>{throw Error("lost reply")};
  const runtime=new WalletConnectRuntime({projectId:"f".repeat(32)},(async()=>sdk) as any,30000,journal,store);
  await runtime.start();await runtime.resumeAfterUnlock(account);assert.ok(runtime.snapshot().proposal);
  await assert.rejects(runtime.rejectProposal(explicit?()=>{}:undefined),/lost reply/);
  const rows=await new PendingReviewRecovery(s).outcomes(account,()=>{});
  assert.equal(rows.length,1);assert.equal(rows[0]!.declined,explicit);assert.equal(rows[0]!.kind,"proposal");
  assert.equal(sdk.approves,0);
 }
});

test("decline rejects stale or changed originals, and read-only history stops on ambiguity and account changes",async()=>{
 const s=storage(),f=fixture(),store=new PendingReviewRecovery(s),session=pendingSessionBinding(f.session);
 await store.capture("request",f.event as any,account,session,new Date(f.now),f.now+120000);
 assert.deepEqual(await store.outcomes(account,()=>{}),[]);
 const before=[...s.values];
 await assert.rejects(store.decline("request",f.event as any,account,session,()=>{throw Error("locked")}));
 await assert.rejects(store.decline("request",f.event as any,"0x"+"2".repeat(40),session,()=>{}));
 await assert.rejects(store.decline("request",f.event as any,account,session+"!",()=>{}));
 assert.deepEqual([...s.values],before);
 await store.decline("request",f.event as any,account,session,()=>{});
 let count=0;
 await assert.rejects(store.outcomes(account,()=>{if(++count===2)throw Error("locked")}),/locked/);
 const [key,bytes]=[...s.values][0]!;
 const data=JSON.parse(bytes);data.records[0].state="decided";
 s.values.set(key,JSON.stringify(data));
 const cold=new PendingReviewRecovery(s);
 await assert.rejects(cold.outcomes(account,()=>{}),{code:"WALLETCONNECT_RECOVERY_STORAGE_INVALID"});
 await assert.rejects(cold.assertDecided(f.event as any));
});
