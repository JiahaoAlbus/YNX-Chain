#![allow(dead_code)]
use std::{cell::RefCell,thread::ThreadId};
#[derive(Debug,Clone,Copy,PartialEq,Eq)] enum SourceError { Closed, Thread, Unknown, Pair, Foreign(i32) }
#[derive(Debug,Clone,Copy,PartialEq,Eq)] enum AttemptPhase { Ready, Unknown, Partial, Complete }
#[derive(Debug,Clone,Copy,PartialEq,Eq)] enum AttemptStage { Classic, Pq, Panic, Cancel }
struct Attempt {phase:AttemptPhase,cause:Option<(AttemptStage,SourceError)>,uncertain:bool,mode:u8,raw:Vec<u8>}
impl Attempt {
fn fail(&mut self,stage:AttemptStage,error:SourceError){if matches!(stage,AttemptStage::Panic|AttemptStage::Cancel)||matches!(error,SourceError::Unknown|SourceError::Foreign(5)){self.uncertain=true;}if self.cause.is_none(){self.cause=Some((stage,error));}self.phase=if !self.raw.is_empty(){AttemptPhase::Partial}else{AttemptPhase::Unknown};}
 fn collection_eligible(&self)->bool{
  !self.uncertain && matches!(self.phase,AttemptPhase::Partial|AttemptPhase::Complete) && !matches!(self.cause,Some((AttemptStage::Panic|AttemptStage::Cancel,_))|Some((_,SourceError::Unknown|SourceError::Foreign(5))))
 }
fn run_once<C,P>(&mut self,_:C,_:P) where C:FnOnce(&[u8])->Result<Box<[u8]>,SourceError>,P:FnOnce(&[u8],&mut [u8],&mut usize)->i32 {match self.mode{0=>{self.phase=AttemptPhase::Complete;self.raw=vec![1,2]},1=>self.fail(AttemptStage::Classic,SourceError::Pair),2=>{self.raw=vec![1];self.fail(AttemptStage::Pq,SourceError::Foreign(17))},3=>self.fail(AttemptStage::Panic,SourceError::Unknown),_=>unreachable!()}}
}
struct Guard{currents:u8,late_fail:bool} impl Guard{fn current(&mut self)->Result<(),()>{self.currents+=1;if self.late_fail&&self.currents==2{Err(())}else{Ok(())}}fn enter(&mut self)->Result<(),()>{Ok(())}fn invalidate(&mut self){}}
struct Classic;impl Classic{fn sign_pair_transcript(&self,_:&[u8])->Result<Box<[u8]>,()>{Ok(vec![1;64].into_boxed_slice())}}
unsafe fn ynx_source_sealed_role_current(_: *mut u8)->i32{0}
unsafe fn veil_own_sign_public_proof(_: *mut u8,_:*const u8,_:usize,_:*mut u8,_:*mut usize)->i32{0}
struct InfrastructurePair{thread:ThreadId,used:bool,unknown:bool,attempt:Option<Attempt>,role_guard:Option<Guard>,sealed:*mut u8,classic:Option<Classic>,pq:*mut u8}
impl InfrastructurePair{
fn retain_claimed_unknown(&mut self){self.used=true;self.unknown=true;if let Some(g)=self.role_guard.as_mut(){g.invalidate()}if let Some(a)=self.attempt.as_mut(){a.fail(AttemptStage::Cancel,SourceError::Unknown)}}
 fn run_claimed_role(&mut self)->Result<(),SourceError>{
  if self.thread!=std::thread::current().id(){return Err(SourceError::Thread)}if self.used||self.unknown{return Err(SourceError::Unknown)}
  if !self.attempt.as_ref().is_some_and(|a|a.phase==AttemptPhase::Ready){return Err(SourceError::Unknown)}
  let guard=self.role_guard.as_mut().ok_or(SourceError::Closed)?;
  if !self.sealed.is_null()&&unsafe{ynx_source_sealed_role_current(self.sealed)}!=0{return Err(SourceError::Unknown)}
  guard.current().map_err(|_|SourceError::Unknown)?;
  self.used=true;self.unknown=true; // reserve before actual protected enter
  if guard.enter().is_err(){self.attempt.as_mut().unwrap().fail(AttemptStage::Cancel,SourceError::Unknown);return Err(SourceError::Unknown)}
  let classic=self.classic.as_ref().ok_or(SourceError::Closed)?;let pq=self.pq;
  self.attempt.as_mut().unwrap().run_once(|f|classic.sign_pair_transcript(f).map_err(|_|SourceError::Pair),|f,b,n|unsafe{veil_own_sign_public_proof(pq,f.as_ptr(),f.len(),b.as_mut_ptr(),n)});
  if (!self.sealed.is_null()&&unsafe{ynx_source_sealed_role_current(self.sealed)}!=0)||guard.current().is_err(){guard.invalidate();self.attempt.as_mut().unwrap().fail(AttemptStage::Cancel,SourceError::Unknown);return Err(SourceError::Unknown)}
  let attempt=self.attempt.as_ref().ok_or(SourceError::Closed)?;
  if let Some((_,error))=attempt.cause{return Err(error)}
  if attempt.phase!=AttemptPhase::Complete||attempt.uncertain{return Err(SourceError::Unknown)}
  Ok(())
 }
}
struct Credential{checks:std::cell::Cell<u8>,late_fail:bool}impl Credential{fn recheck(&self)->Result<(),()>{let n=self.checks.get()+1;self.checks.set(n);if self.late_fail&&n==3{Err(())}else{Ok(())}}}
struct Held{id:u64,pair:InfrastructurePair,credential:Option<Credential>}
thread_local!{static HELD:RefCell<Option<Held>>=const{RefCell::new(None)};}
fn guarded(f:impl FnOnce()->i32)->i32{std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or(5)}
fn claimed_intent(_: &mut Held)->Result<(),SourceError>{Ok(())}
#[unsafe(no_mangle)]pub extern "C" fn ynx_source_native_run_claimed_v1(id:u64)->i32{guarded(||HELD.with(|slot|{
 let Ok(mut s)=slot.try_borrow_mut()else{return 5};let Some(h)=s.as_mut()else{return 6};if h.id!=id{return 6}
 if h.credential.as_ref().is_none_or(|c|c.recheck().is_err()){h.pair.retain_claimed_unknown();return 5}
 if let Err(_)=claimed_intent(h){h.pair.retain_claimed_unknown();return 5}
 if h.credential.as_ref().is_none_or(|c|c.recheck().is_err()){h.pair.retain_claimed_unknown();return 5}
 let result=h.pair.run_claimed_role();
 if h.credential.as_ref().is_none_or(|c|c.recheck().is_err()){h.pair.unknown=true;if let Some(g)=h.pair.role_guard.as_mut(){g.invalidate()}if let Some(a)=h.pair.attempt.as_mut(){a.fail(AttemptStage::Cancel,SourceError::Unknown)}return 5}
 match result{Ok(())=>0,Err(_)=>{if !h.pair.attempt.as_ref().is_some_and(|a|a.collection_eligible()){h.pair.retain_claimed_unknown()}5}}
}))}
#[cfg(test)]mod tests{use super::*;
fn held(mode:u8,guard_late:bool,cred_late:bool)->Held{Held{id:1,pair:InfrastructurePair{thread:std::thread::current().id(),used:false,unknown:false,attempt:Some(Attempt{phase:AttemptPhase::Ready,cause:None,uncertain:false,mode,raw:vec![]}),role_guard:Some(Guard{currents:0,late_fail:guard_late}),sealed:std::ptr::null_mut(),classic:Some(Classic),pq:std::ptr::null_mut()},credential:Some(Credential{checks:std::cell::Cell::new(0),late_fail:cred_late})}}
fn run(mode:u8,g:bool,c:bool)->(i32,Attempt){HELD.with(|s|*s.borrow_mut()=Some(held(mode,g,c)));let rc=ynx_source_native_run_claimed_v1(1);let a=HELD.with(|s|s.borrow_mut().take().unwrap().pair.attempt.unwrap());(rc,a)}
#[test]fn full_only_success(){let(r,a)=run(0,false,false);assert_eq!(r,0);assert_eq!(a.phase,AttemptPhase::Complete);}
#[test]fn classic_failure_is_not_success(){let(r,a)=run(1,false,false);assert_eq!(r,5);assert_eq!(a.cause,Some((AttemptStage::Classic,SourceError::Pair)));assert!(!a.collection_eligible());}
#[test]fn known_pq_partial_still_collectible(){let(r,a)=run(2,false,false);assert_eq!(r,5);assert_eq!(a.cause,Some((AttemptStage::Pq,SourceError::Foreign(17))));assert_eq!(a.raw,vec![1]);assert!(a.collection_eligible());}
#[test]fn panic_never_collectible(){let(r,a)=run(3,false,false);assert_eq!(r,5);assert!(a.uncertain);assert!(!a.collection_eligible());}
#[test]fn late_guard_keeps_first_and_partial_but_blocks_collection(){let(r,a)=run(2,true,false);assert_eq!(r,5);assert_eq!(a.cause,Some((AttemptStage::Pq,SourceError::Foreign(17))));assert_eq!(a.raw,vec![1]);assert!(a.uncertain);assert!(!a.collection_eligible());}
#[test]fn late_credential_keeps_first_but_blocks_collection(){let(r,a)=run(2,false,true);assert_eq!(r,5);assert_eq!(a.cause,Some((AttemptStage::Pq,SourceError::Foreign(17))));assert!(a.uncertain);assert!(!a.collection_eligible());}
}
