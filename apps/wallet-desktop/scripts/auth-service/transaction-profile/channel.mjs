import {randomBytes} from 'node:crypto';
import {check,openJournal,sha} from './ledger.mjs';
import {checkPeer,published,acquired,step} from './wire.mjs';
import {readInstalled} from './selection.mjs';
import {inspectReviewDATA} from './review.mjs';
import {readCurrent,observeSessionOnce,installedImage} from './live.mjs';

// This implementation handles exactly one parent-owned connection. Creation
// never repairs or initializes a store. Failure is terminal for the channel.
export function profileChannel(){
 let state='ready',site,db,image,held,water=Date.now(),deadline=water+30000;
 const guard=()=>{
   const now=Date.now();
   check(state!=='closed'&&now>=water&&now<deadline,'PQ_PROFILE_LEASE_EXPIRED');
   water=now;
   site.current();db.live();
   return now;
 };
 function close(){
   if(state==='closed')return;
   state='closed';
   let error;
   try{db?.close();}catch(e){error=e;}
   try{image?.close();}catch(e){error??=e;}
   if(error)throw error;
 }
 function compare(q){
   const row=db.lookup(held.op);
   check(row&&row.claimed&&row.digest===held.original&&row.registration===held.registration&&
     row.account===held.account&&q.peer.peerKey===held.peerKey,'PQ_PROFILE_ORIGINAL_CHANGED');
   return row;
 }
 async function begin(q){
   check(q.kind==='publish'||q.kind==='acquire','PQ_PROFILE_FIRST_COMMAND');
   site=readInstalled(q.peer);
   const {reg,selection:x}=site;
   db=openJournal(site.store,x);
   const first=db.lookup(q.op);
   const publish=q.kind==='publish',fresh=q.mode==='1';
   if(publish)check(!first,'PQ_PROFILE_RETAINED');
   else check(first&&(fresh?
       (!first.claimed&&first.peer===q.peer.peerKey&&first.registration===reg.registrationDigest&&first.expires>guard()):
       first.claimed),'PQ_PROFILE_ORIGINAL_UNKNOWN');
   image=installedImage(x.binding);
   const observation=await readCurrent(x,db,guard);
   const start=guard();
   const parsed=inspectReviewDATA(publish?q.packet:first.bytes,q.op,x,observation.scope,start,publish?'1':q.mode,
     publish?reg.registrationDigest:first.registration);
   if(!publish)check(parsed.data.marker.account===first.account,'PQ_PROFILE_ACCOUNT_CHANGED');
   deadline=Math.min(deadline,observation.end);
   if(publish||fresh)deadline=Math.min(deadline,parsed.data.expiresAtMs,first?.expires??Infinity);
   guard();
   await observation.account(parsed,publish?'1':q.mode);
   image.rehash();
   observation.assert();
   if(publish){
     db.publish(q.op,q.peer.peerKey,parsed.data.marker.account,q.packet,guard(),deadline);
     observation.assert();
     const answer=published(q);
     close();return answer;
   }
   if(fresh){
     // Commit the local no-retry tombstone BEFORE the independent issuer
     // consumes the exact proof nonce. Neither side alone may enable signing.
     db.claim(q.op,q.peer.peerKey,first.digest,q.challenge,guard());
     await observeSessionOnce(x,observation,parsed);
     observation.assert();
   }
   const lease=randomBytes(32).toString('hex');
   const line=acquired(q,reg,parsed.operands,lease,deadline);
   held={op:q.op,peerKey:q.peer.peerKey,registration:first.registration,account:first.account,
     original:first.digest,mode:q.mode,challenge:q.challenge,digest:sha(line),next:1,lease};
   compare(q);guard();state='active';
   return line;
 }
 async function follow(q){
   checkPeer(site.reg,q.peer);
   const response=step(q,held);
   if(q.kind==='release'){
     // A cleanup attempt never grants or refreshes a lease.
     compare(q);guard();close();return response;
   }
   const row=compare(q);
   const obs=await readCurrent(site.selection,db,guard);
   const parsed=inspectReviewDATA(row.bytes,held.op,site.selection,obs.scope,guard(),held.mode,row.registration);
   await obs.account(parsed,held.mode);
   image.rehash();compare(q);obs.assert();guard();
   held.next++;return response;
 }
 let entered=false;
 return Object.freeze({close,async handle(q){
   check(!entered&&state!=='closed','PQ_PROFILE_CHANNEL_CLOSED');
   entered=true;
   try{return await (state==='ready'?begin(q):follow(q));}
   catch(e){try{close();}catch{}throw e;}
   finally{entered=false;}
 }});
}
