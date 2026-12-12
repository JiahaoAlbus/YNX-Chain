//! Actual same SQLite C component, five-record initial custody. LOCAL only.
//! Construct owner BEFORE any FFI call; error+nonnull remains in that owner.
#![allow(unsafe_code)]
use super::{Bytes,Original,Pair,PairBorrow,Store,Ticket,ResultOwner,Comparison,compare,equal,LocalGenesisInput,CustodyError};
use std::{ffi::{c_void,c_char,CStr},marker::PhantomData,rc::Rc,thread::ThreadId};

#[repr(C)]#[derive(Clone,Copy,Default,PartialEq,Eq)]struct Ids{version:u32,ec_id:u32,signed_id:u32,kyber_id:u32,signed_timestamp_ms:u64}
#[repr(C)]struct Keys{ids:Ids,ec:Bytes,signed_record:Bytes,kyber:Bytes,public_bundle:Bytes}
#[repr(C)]#[derive(Default)]struct Observation{version:u32,size:u32,phase:u32,first_failure:u32,unknown:u32,readback_complete:u32,ids:Ids,operation:[u8;16],incarnation:[u8;16]}
#[repr(C)]#[derive(Clone,Copy,Default,PartialEq,Eq)]struct ReservedReadback{version:u32,size:u32,present:u32,phase:u32,unknown:u32,historical_first_present:u32,historical_first_raw:i32,reserved:u32,ids:Ids,operation:[u8;16],incarnation:[u8;16]}
const _:()=assert!(std::mem::size_of::<ReservedReadback>()==88);
/// Read-only local disposition. No identifier/grant or permission to retry,
/// clear UNKNOWN, release custody, publish a bundle or generate more keys.
#[derive(Debug,PartialEq,Eq)]pub(in crate::private_custodian_ffi)enum HeldObservation{ReservedAndUnknown,CompleteStoredAndUnknown}
/// Only actual committed reserve/readback creates this value, once. Numeric
/// IDs are local durable allocation, NOT a device or Source permission.
pub(in crate::private_custodian_ffi)struct ReservedIds{pub(in crate::private_custodian_ffi)ec:u32,pub(in crate::private_custodian_ffi)signed:u32,pub(in crate::private_custodian_ffi)kyber:u32,pub(in crate::private_custodian_ffi)timestamp_ms:u64}
/// Historical readback DATA; no persisted first cause or current permission.
#[derive(Clone,Copy)]pub(in crate::private_custodian_ffi)struct ColdReservedFact{pub(in crate::private_custodian_ffi)lookup_first:i32,pub(in crate::private_custodian_ffi)ec:u32,pub(in crate::private_custodian_ffi)signed:u32,pub(in crate::private_custodian_ffi)kyber:u32,pub(in crate::private_custodian_ffi)timestamp_ms:u64}
pub(in crate::private_custodian_ffi)struct SealedKeysBorrow<'a>{keys:Keys,loan:PhantomData<&'a[u8]>}
impl<'a>SealedKeysBorrow<'a>{
 pub(in crate::private_custodian_ffi)fn retained(ids:&ReservedIds,ec:&'a[u8],signed_record:&'a[u8],kyber:&'a[u8],public_bundle:&'a[u8])->Self{
  Self{keys:Keys{ids:Ids{version:1,ec_id:ids.ec,signed_id:ids.signed,kyber_id:ids.kyber,signed_timestamp_ms:ids.timestamp_ms},ec:Bytes::borrow(ec),signed_record:Bytes::borrow(signed_record),kyber:Bytes::borrow(kyber),public_bundle:Bytes::borrow(public_bundle)},loan:PhantomData}
 }
}
unsafe extern "C"{
 fn veil_pd_open_initial_prekeys_v1(path:*const c_char,out:*mut *mut Store)->i32;
 fn veil_pd_open_existing_initial_prekeys_v1(path:*const c_char,out:*mut *mut Store)->i32;
 fn veil_pd_reserve_initial_prekeys_v1(store:*mut Store,original:*const Original,expected:u64,timestamp:u64,out:*mut *mut Ticket,ids:*mut Ids)->i32;
 fn veil_pd_commit_initial_prekeys_v1(ticket:*mut Ticket,pair:*const Pair,keys:*const Keys)->i32;
 fn veil_pd_result_borrow_initial_prekeys_v1(result:*mut ResultOwner,callback:extern "C" fn(*const Original,*const Pair,*const Keys,*mut c_void),context:*mut c_void)->i32;
 fn veil_pd_observe_initial_prekeys_v1(ticket:*mut Ticket,out:*mut Observation)->i32;
 fn veil_pd_observe_existing_initial_reservation_v1(store:*mut Store,original:*const Original,out:*mut ReservedReadback)->i32;
 fn veil_pd_result_current_initial_prekeys_v1(result:*mut ResultOwner)->i32;
}
/// READONLY cold ciphertext owner. It is not an authenticated pair, restored
/// plan, Source input or permission. No reserve/RNG/seal/write method exists.
pub(in crate::private_custodian_ffi)struct ColdInitialReader{
 store:*mut Store,result:*mut ResultOwner,open_entered:bool,capture_entered:bool,
 first:std::cell::Cell<Option<i32>>,unknown:std::cell::Cell<bool>,close_entered:bool,close_code:Option<i32>,
 snapshot:Option<ColdInitialSnapshot>,reserved_partial:Option<ReservedReadback>,reserved_readback:Option<ReservedReadback>,reserved_readback_status:Option<i32>,thread:ThreadId,local:PhantomData<Rc<()>>,
}
pub(in crate::private_custodian_ffi)struct ColdInitialSnapshot{
 pub(in crate::private_custodian_ffi)operation:[u8;16],pub(in crate::private_custodian_ffi)incarnation:[u8;16],
 pub(in crate::private_custodian_ffi)ids:ReservedIds,
 pub(in crate::private_custodian_ffi)pair:Vec<u8>,pub(in crate::private_custodian_ffi)ec:Vec<u8>,
 pub(in crate::private_custodian_ffi)signed:Vec<u8>,pub(in crate::private_custodian_ffi)kyber:Vec<u8>,
 pub(in crate::private_custodian_ffi)bundle:Vec<u8>,
}
impl ColdInitialReader{
 pub(in crate::private_custodian_ffi)fn unopened()->Self{Self{store:std::ptr::null_mut(),result:std::ptr::null_mut(),open_entered:false,capture_entered:false,first:std::cell::Cell::new(None),unknown:std::cell::Cell::new(false),close_entered:false,close_code:None,snapshot:None,reserved_partial:None,reserved_readback:None,reserved_readback_status:None,thread:std::thread::current().id(),local:PhantomData}}
 fn thread(&self)->Result<(),CustodyError>{if self.thread!=std::thread::current().id(){Err(CustodyError::Thread)}else{Ok(())}}
 fn failed(&self,code:i32)->CustodyError{if self.first.get().is_none(){self.first.set(Some(code))}self.unknown.set(true);CustodyError::Unknown}
 pub(in crate::private_custodian_ffi)fn current(&self)->Result<(),CustodyError>{
  self.thread()?;if self.unknown.get()||self.first.get().is_some(){return Err(CustodyError::Unknown)}
  if self.close_entered||!self.open_entered||self.store.is_null(){return Err(CustodyError::Phase)}
  if !self.result.is_null(){let code=unsafe{veil_pd_result_current_initial_prekeys_v1(self.result)};if code!=3{return Err(self.failed(code))}}Ok(())
 }
 pub(in crate::private_custodian_ffi)fn open_once(&mut self,path:&CStr)->Result<(),CustodyError>{
  self.thread()?;if self.open_entered||self.close_entered{return Err(CustodyError::Phase)}self.open_entered=true;
  // Preserve error+nonnull before interpreting the status. The original
  // readonly disposer is the only cleanup; never reopen or create a store.
  let code=unsafe{veil_pd_open_existing_initial_prekeys_v1(path.as_ptr(),&mut self.store)};
  if code!=11{return Err(self.failed(code))}if self.store.is_null(){return Err(self.failed(9))}self.current()
 }
 pub(in crate::private_custodian_ffi)fn capture_once(&mut self,input:&LocalGenesisInput,operation:[u8;16],incarnation:[u8;16])->Result<(),CustodyError>{
  self.current()?;if self.capture_entered||!self.result.is_null()||operation.iter().all(|b|*b==0)||incarnation.iter().all(|b|*b==0){return Err(CustodyError::Phase)}self.capture_entered=true;
  let code=unsafe{super::veil_pd_lookup(self.store,operation.as_ptr(),&mut self.result)};
  if code!=3{
   // Adopt the original lookup failure FIRST. A same-owner readonly follow-up
   // may record an exact local reservation, never clear the error or retry.
   let first=self.failed(code);
   if code==4&&self.result.is_null(){
    let original=Original{operation,incarnation,storage_generation:input.generation as i64,protected_record_version:1,alias:Bytes::borrow(input.alias.as_bytes()),original_association:Bytes::borrow(&input.association),classic_aad:Bytes::none(),pq_aad:Bytes::none()};
    let mut facts=ReservedReadback::default();
    let observed=unsafe{veil_pd_observe_existing_initial_reservation_v1(self.store,&original,&mut facts)};
    // Preserve any written partial BEFORE looking at the status, even if the
    // foreign implementation violates its documented all-or-zero contract.
    if facts!=ReservedReadback::default(){self.reserved_partial=Some(facts)}
    self.reserved_readback_status=Some(observed);
    if observed==4&&facts.version==1&&facts.size==88&&facts.present==1&&facts.phase==1&&facts.unknown==1&&facts.historical_first_present==0&&facts.historical_first_raw==0&&facts.reserved==0&&facts.operation==operation&&facts.incarnation==incarnation&&facts.ids.version==1&&facts.ids.ec_id!=0&&facts.ids.signed_id!=0&&facts.ids.kyber_id!=0&&facts.ids.signed_timestamp_ms!=0{self.reserved_readback=Some(facts)}
   }
   return Err(first)
  }if self.result.is_null(){return Err(self.failed(9))}
  let mut sink=ColdSink{input,operation,incarnation,snapshot:None,panicked:false};
  let code=unsafe{veil_pd_result_borrow_initial_prekeys_v1(self.result,cold_copy,&mut sink as *mut _ as *mut c_void)};
  if code!=3{return Err(self.failed(code))}if sink.panicked||sink.snapshot.is_none(){return Err(self.failed(5))}
  self.snapshot=sink.snapshot;self.current()
 }
 pub(in crate::private_custodian_ffi)fn ciphertexts(&self)->Result<&ColdInitialSnapshot,CustodyError>{self.current()?;self.snapshot.as_ref().ok_or(CustodyError::Phase)}
 pub(in crate::private_custodian_ffi)fn reserved_fact(&self)->Result<Option<ColdReservedFact>,CustodyError>{
  self.thread()?;if self.close_entered||self.store.is_null()||!self.unknown.get()||self.first.get().is_none(){return Err(CustodyError::Unknown)}
  let first=self.first.get().ok_or(CustodyError::Unknown)?;
  Ok(self.reserved_readback.map(|r|ColdReservedFact{lookup_first:first,ec:r.ids.ec_id,signed:r.ids.signed_id,kyber:r.ids.kyber_id,timestamp_ms:r.ids.signed_timestamp_ms}))
 }
 /// Disposal of THIS readonly owner only, even after expiry/read failure.
 /// No second close is silently promoted to success; preserve first result.
 pub(in crate::private_custodian_ffi)fn close_readonly(&mut self)->Result<(),CustodyError>{
  self.thread()?;if self.close_entered{return Err(CustodyError::Phase)}self.close_entered=true;
  if !self.result.is_null(){let old=self.result;let code=unsafe{super::veil_pd_result_drop(&mut self.result)};if(code==1&&!self.result.is_null())||(code!=1&&old!=self.result){std::process::abort()}if code!=1{self.close_code=Some(code);return Err(self.failed(code))}}
  if !self.store.is_null(){let old=self.store;let code=unsafe{super::veil_pd_close(&mut self.store)};if(code==1&&!self.store.is_null())||(code!=1&&old!=self.store){std::process::abort()}if code!=1{self.close_code=Some(code);return Err(self.failed(code))}}
  self.close_code=Some(1);Ok(())
 }
}
impl Drop for ColdInitialReader{fn drop(&mut self){if !self.store.is_null()||!self.result.is_null(){std::process::abort()}}}
struct ColdSink<'a>{input:&'a LocalGenesisInput,operation:[u8;16],incarnation:[u8;16],snapshot:Option<ColdInitialSnapshot>,panicked:bool}
extern "C" fn cold_copy(original:*const Original,pair:*const Pair,keys:*const Keys,context:*mut c_void){
 if original.is_null()||pair.is_null()||keys.is_null()||context.is_null(){return}
 let sink=unsafe{&mut *context.cast::<ColdSink<'_>>()};
 let copied=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||->Option<ColdInitialSnapshot>{unsafe{
  let o=&*original;let p=&*pair;let k=&*keys;
  if o.operation!=sink.operation||o.incarnation!=sink.incarnation||o.storage_generation!=sink.input.generation as i64||o.protected_record_version!=1||
   !equal(o.alias,Bytes::borrow(sink.input.alias.as_bytes()),128)||!equal(o.original_association,Bytes::borrow(&sink.input.association),4096)||k.ids.version!=1||k.ids.ec_id==0||k.ids.signed_id==0||k.ids.kyber_id==0||k.ids.signed_timestamp_ms==0{return None}
  let copy=|b:Bytes,max:usize|->Option<Vec<u8>>{if b.bytes.is_null()||b.size==0||b.size>max{return None}Some(std::slice::from_raw_parts(b.bytes,b.size).to_vec())};
  Some(ColdInitialSnapshot{operation:o.operation,incarnation:o.incarnation,ids:ReservedIds{ec:k.ids.ec_id,signed:k.ids.signed_id,kyber:k.ids.kyber_id,timestamp_ms:k.ids.signed_timestamp_ms},pair:copy(p.original_journal,19600)?,ec:copy(k.ec,24632)?,signed:copy(k.signed_record,24632)?,kyber:copy(k.kyber,24632)?,bundle:copy(k.public_bundle,8192)?})
 }}));
 match copied{Ok(snapshot)=>sink.snapshot=snapshot,Err(payload)=>{sink.panicked=true;if std::panic::catch_unwind(std::panic::AssertUnwindSafe(||drop(payload))).is_err(){std::process::abort()}}}
}
pub(in crate::private_custodian_ffi)struct InitialOwner{
 store:*mut Store,ticket:*mut Ticket,result:*mut ResultOwner,captured_result:*mut ResultOwner,capture_entered:bool,ids:Ids,
 operation:[u8;16],incarnation:[u8;16],thread:ThreadId,
 attempted:bool,claimed:bool,commit_entered:bool,verified:bool,first:Option<i32>,unknown:bool,reserved_timestamp:Option<u64>,
 local:PhantomData<Rc<()>>,
}
impl InitialOwner{
 pub(in crate::private_custodian_ffi)fn unopened(operation:[u8;16],incarnation:[u8;16])->Self{
  Self{store:std::ptr::null_mut(),ticket:std::ptr::null_mut(),result:std::ptr::null_mut(),captured_result:std::ptr::null_mut(),capture_entered:false,ids:Ids::default(),operation,incarnation,thread:std::thread::current().id(),attempted:false,claimed:false,commit_entered:false,verified:false,first:None,unknown:false,reserved_timestamp:None,local:PhantomData}
 }
 fn thread(&self)->Result<(),CustodyError>{if self.thread!=std::thread::current().id(){Err(CustodyError::Thread)}else{Ok(())}}
 pub(in crate::private_custodian_ffi)fn live(&self)->Result<(),CustodyError>{
  self.thread()?;if self.unknown{return Err(CustodyError::Unknown)}if let Some(code)=self.first{return Err(CustodyError::Foreign(code))}
  // A cached Rust verified bit is not current database evidence. Actual C
  // retains its first cause/UNKNOWN and rechecks the same five stored rows.
  let current=if !self.captured_result.is_null(){self.captured_result}else{self.result};
  if !current.is_null()&&unsafe{veil_pd_result_current_initial_prekeys_v1(current)}!=3{return Err(CustodyError::Unknown)}Ok(())
 }
 fn failed(&mut self,code:i32)->CustodyError{if self.first.is_none(){self.first=Some(code)}self.unknown=true;CustodyError::Unknown}
 pub(in crate::private_custodian_ffi)fn reserve(&mut self,path:&CStr,input:&LocalGenesisInput,timestamp:u64)->Result<(),CustodyError>{
  self.live()?;if self.attempted||timestamp==0||timestamp>9007199254740991||input.generation==0||input.generation>i64::MAX as u64{return Err(CustodyError::Phase)}
  self.attempted=true;self.reserved_timestamp=Some(timestamp);
  let code=unsafe{veil_pd_open_initial_prekeys_v1(path.as_ptr(),&mut self.store)};
  // No abort/drop of a partial C owner. Caller retains THIS normal owner on
  // every error and cannot regenerate or reconstruct around its first cause.
  if code!=1{return Err(self.failed(code))}if self.store.is_null(){return Err(self.failed(9))}
  let original=Original{operation:self.operation,incarnation:self.incarnation,storage_generation:input.generation as i64,protected_record_version:1,alias:Bytes::borrow(input.alias.as_bytes()),original_association:Bytes::borrow(&input.association),classic_aad:Bytes::none(),pq_aad:Bytes::none()};
  let code=unsafe{veil_pd_reserve_initial_prekeys_v1(self.store,&original,0,timestamp,&mut self.ticket,&mut self.ids)};
  if code!=2{return Err(self.failed(code))}
  if self.ticket.is_null()||self.ids.version!=1||self.ids.ec_id==0||self.ids.signed_id==0||self.ids.kyber_id==0||self.ids.signed_timestamp_ms!=timestamp{return Err(self.failed(9))}
  Ok(())
 }
 pub(in crate::private_custodian_ffi)fn claim_generation(&mut self)->Result<ReservedIds,CustodyError>{
  self.live()?;if self.ticket.is_null()||self.claimed{return Err(CustodyError::Phase)}self.claimed=true;
  Ok(ReservedIds{ec:self.ids.ec_id,signed:self.ids.signed_id,kyber:self.ids.kyber_id,timestamp_ms:self.ids.signed_timestamp_ms})
 }
 pub(in crate::private_custodian_ffi)fn reserved_ready(&self)->Result<(),CustodyError>{self.live()?;if self.ticket.is_null()||self.claimed||self.ids.version!=1{Err(CustodyError::Phase)}else{Ok(())}}
 pub(in crate::private_custodian_ffi)fn commit(&mut self,pair:&PairBorrow<'_>,keys:&SealedKeysBorrow<'_>)->Result<(),CustodyError>{
  self.live()?;if self.ticket.is_null()||!self.claimed||self.commit_entered||keys.keys.ids!=self.ids{return Err(CustodyError::Phase)}
  self.commit_entered=true;let code=unsafe{veil_pd_commit_initial_prekeys_v1(self.ticket,&pair.pair,&keys.keys)};
  if code!=3{return Err(self.failed(code))}Ok(())
 }
 pub(in crate::private_custodian_ffi)fn verify_readback(&mut self,input:&LocalGenesisInput,pair:&PairBorrow<'_>,keys:&SealedKeysBorrow<'_>)->Result<(),CustodyError>{
  self.thread()?;if self.store.is_null()||!self.commit_entered||!self.result.is_null(){return Err(CustodyError::Phase)}
  let code=unsafe{super::veil_pd_lookup(self.store,self.operation.as_ptr(),&mut self.result)};
  if code!=3{return Err(self.failed(code))}if self.result.is_null(){return Err(self.failed(9))}
  let mut view=Readback{pair:Comparison{input,pair:&pair.pair,operation:&self.operation,incarnation:&self.incarnation,matched:false,panicked:false},keys:&keys.keys,matched:false};
  let code=unsafe{veil_pd_result_borrow_initial_prekeys_v1(self.result,readback,&mut view as *mut _ as *mut c_void)};
  if code!=3{return Err(self.failed(code))}if !view.matched||view.pair.panicked{return Err(self.failed(5))}
  if self.unknown{return Err(CustodyError::Unknown)}self.verified=true;Ok(())
 }
 pub(in crate::private_custodian_ffi)fn readback_complete(&self)->Result<bool,CustodyError>{self.live()?;Ok(self.claimed&&self.commit_entered&&self.verified)}
 /// Fresh SQLite read transaction, not the commit-time retained snapshot.
 /// Retain even an error+nonnull result before checking status; never retry.
 pub(in crate::private_custodian_ffi)fn capture_held_complete_set(&mut self,input:&LocalGenesisInput,pair:&PairBorrow<'_>,keys:&SealedKeysBorrow<'_>)->Result<(),CustodyError>{
  self.live()?;if !self.readback_complete()?||self.capture_entered||!self.captured_result.is_null(){return Err(CustodyError::Phase)}
  self.capture_entered=true;
  // The original C store owns at most ONE result. Drop the known successful
  // commit snapshot through its original checked API before a fresh lookup;
  // incomplete disposal remains sticky and cannot be retried/replaced.
  if self.result.is_null(){return Err(self.failed(9))}
  let old=self.result;let code=unsafe{super::veil_pd_result_drop(&mut self.result)};
  if(code==1&&!self.result.is_null())||(code!=1&&old!=self.result){std::process::abort()}
  if code!=1{return Err(self.failed(code))}
  let code=unsafe{super::veil_pd_lookup(self.store,self.operation.as_ptr(),&mut self.captured_result)};
  if code!=3{return Err(self.failed(code))}if self.captured_result.is_null(){return Err(self.failed(9))}
  let mut view=Readback{pair:Comparison{input,pair:&pair.pair,operation:&self.operation,incarnation:&self.incarnation,matched:false,panicked:false},keys:&keys.keys,matched:false};
  let code=unsafe{veil_pd_result_borrow_initial_prekeys_v1(self.captured_result,readback,&mut view as *mut _ as *mut c_void)};
  if code!=3{return Err(self.failed(code))}if !view.matched||view.pair.panicked{return Err(self.failed(5))}self.live()
 }
 fn observation(&self,status:i32,out:&Observation)->Result<HeldObservation,CustodyError>{
  self.thread()?;
  if !self.unknown||out.version!=1||out.size!=80||out.unknown!=1||out.readback_complete!=1||
   self.first.map(|v|v as u32)!=Some(out.first_failure)||out.first_failure==0||
   out.operation!=self.operation||out.incarnation!=self.incarnation||out.ids.version!=1||
   out.ids.ec_id==0||out.ids.signed_id==0||out.ids.kyber_id==0||Some(out.ids.signed_timestamp_ms)!=self.reserved_timestamp{return Err(CustodyError::Unknown)}
  match(status,out.phase){
   (2,1)=>Ok(HeldObservation::ReservedAndUnknown),
   (3,2)if self.commit_entered&&self.claimed&&self.ids==out.ids=>Ok(HeldObservation::CompleteStoredAndUnknown),
   _=>Err(CustodyError::Unknown),
  }
 }
 pub(in crate::private_custodian_ffi)fn observe_held_unknown(&mut self)->Result<HeldObservation,CustodyError>{
  self.thread()?;if !self.unknown||self.ticket.is_null(){return Err(CustodyError::Phase)}
  let mut out=Observation::default();let status=unsafe{veil_pd_observe_initial_prekeys_v1(self.ticket,&mut out)};
  // No assignment to self.ids/claimed/verified/unknown. The same original
  // error remains, including after an exact complete post-commit readback.
  self.observation(status,&out)
 }
 pub(in crate::private_custodian_ffi)fn close_known(&mut self)->Result<(),CustodyError>{
  self.live()?;
  if !self.captured_result.is_null(){let old=self.captured_result;let code=unsafe{super::veil_pd_result_drop(&mut self.captured_result)};if(code==1&&!self.captured_result.is_null())||(code!=1&&old!=self.captured_result){std::process::abort()}if code!=1{return Err(self.failed(code))}}
  if !self.result.is_null(){let old=self.result;let code=unsafe{super::veil_pd_result_drop(&mut self.result)};if(code==1&&!self.result.is_null())||(code!=1&&old!=self.result){std::process::abort()}if code!=1{return Err(self.failed(code))}}
  if !self.ticket.is_null(){let old=self.ticket;let code=unsafe{super::veil_pd_ticket_drop(&mut self.ticket)};if(code==1&&!self.ticket.is_null())||(code!=1&&old!=self.ticket){std::process::abort()}if code!=1{return Err(self.failed(code))}}
  if !self.store.is_null(){let old=self.store;let code=unsafe{super::veil_pd_close(&mut self.store)};if(code==1&&!self.store.is_null())||(code!=1&&old!=self.store){std::process::abort()}if code!=1{return Err(self.failed(code))}}Ok(())
 }
}
impl Drop for InitialOwner{fn drop(&mut self){if !self.store.is_null()||!self.ticket.is_null()||!self.result.is_null()||!self.captured_result.is_null(){std::process::abort()}}}
struct Readback<'a>{pair:Comparison<'a>,keys:&'a Keys,matched:bool}
extern "C" fn readback(original:*const Original,pair:*const Pair,keys:*const Keys,context:*mut c_void){
 if original.is_null()||pair.is_null()||keys.is_null()||context.is_null(){return}
 let v=unsafe{&mut *context.cast::<Readback<'_>>()};
 compare(original,pair,&mut v.pair as *mut _ as *mut c_void);
 // Only bounded ciphertext/public spans. No raw borrowed pointer escapes.
 let result=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||unsafe{
  let actual=&*keys;v.pair.matched&&actual.ids==v.keys.ids&&
   equal(actual.ec,v.keys.ec,24632)&&equal(actual.signed_record,v.keys.signed_record,24632)&&equal(actual.kyber,v.keys.kyber,24632)&&equal(actual.public_bundle,v.keys.public_bundle,8192)
 }));
 match result{Ok(ok)=>v.matched=ok,Err(payload)=>{v.pair.panicked=true;if std::panic::catch_unwind(std::panic::AssertUnwindSafe(||drop(payload))).is_err(){std::process::abort()}}}
}
#[cfg(test)]mod controls{
 use super::*;use std::ffi::CString;use std::os::unix::fs::DirBuilderExt;
 fn input()->LocalGenesisInput{LocalGenesisInput::checked("ynx.social.ownkey.v1.0123456789abcdef0123456789abcdef".to_owned(),1,vec![7],30).unwrap_or_else(|_|panic!("public input"))}
 fn path()->CString{
  let root=std::path::PathBuf::from(std::env::var_os("TMPDIR").expect("owned test namespace"));
  let leaf=root.join(format!("initial-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
  std::fs::DirBuilder::new().mode(0o700).create(&leaf).unwrap();CString::new(leaf.join("pair.sqlite3").as_os_str().as_encoded_bytes()).unwrap()
 }
 fn int(out:&mut[u8],at:usize,value:u32){out[at..at+4].copy_from_slice(&value.to_be_bytes());}
 fn record(kind:u32,id:u32)->Vec<u8>{let mut v=vec![0;58];v[..8].copy_from_slice(b"YNXIPK01");int(&mut v,8,1);int(&mut v,12,kind);int(&mut v,16,id);int(&mut v,20,1);int(&mut v,24,17);v[28]=kind as u8;v}
 fn cold_fixture()->(CString,LocalGenesisInput,Vec<u8>,[u32;3]){
  let path=path();let input=input();let mut warm=InitialOwner::unopened([1;16],[2;16]);warm.reserve(&path,&input,1700000000000).unwrap();let ids=warm.claim_generation().unwrap();
  let mut classic=vec![0;50];classic[..8].copy_from_slice(b"YNXCLK01");int(&mut classic,8,1);int(&mut classic,12,1);int(&mut classic,16,17);classic[20]=8;
  let mut pq=vec![0;4941];pq[..8].copy_from_slice(b"YNXPQK01");int(&mut pq,8,1);int(&mut pq,12,1);pq[16]=7;
  let mut pair=b"YNXOKJ01".to_vec();pair.extend(1u32.to_be_bytes());pair.extend((pq.len()as u32).to_be_bytes());pair.extend((classic.len()as u32).to_be_bytes());pair.extend(&pq);pair.extend(&classic);
  let ec=record(1,ids.ec);let signed=record(2,ids.signed);let kyber=record(3,ids.kyber);let mut bundle=vec![0;32];bundle[..8].copy_from_slice(b"YNXPKB1\0");
  let p=PairBorrow::from_slices(&classic,&pq,&pair,&[8],&[7]);let k=SealedKeysBorrow::retained(&ids,&ec,&signed,&kyber,&bundle);warm.commit(&p,&k).unwrap();warm.verify_readback(&input,&p,&k).unwrap();warm.close_known().unwrap();(path,input,pair,[ids.ec,ids.signed,ids.kyber])
 }
 #[test]fn r258_cold_rust_actual_complete_capture_no_retry_and_first_close_result(){
  let(path,input,pair,ids)=cold_fixture();let mut cold=ColdInitialReader::unopened();assert!(cold.ciphertexts().is_err());cold.open_once(&path).unwrap();assert!(matches!(cold.open_once(&path),Err(CustodyError::Phase)));
  cold.capture_once(&input,[1;16],[2;16]).unwrap();let data=cold.ciphertexts().unwrap();assert_eq!(data.pair,pair);assert_eq!([data.ids.ec,data.ids.signed,data.ids.kyber],ids);assert_eq!(data.ids.timestamp_ms,1700000000000);assert_eq!((data.ec.len(),data.signed.len(),data.kyber.len(),data.bundle.len()),(58,58,58,32));
  assert!(matches!(cold.capture_once(&input,[1;16],[2;16]),Err(CustodyError::Phase)));cold.close_readonly().unwrap();assert_eq!(cold.close_code,Some(1));assert!(matches!(cold.close_readonly(),Err(CustodyError::Phase)));assert_eq!(cold.close_code,Some(1));assert!(cold.ciphertexts().is_err());
 }
 #[test]fn r258_cold_rust_actual_original_mismatch_keeps_first_and_partial_until_disposal(){
  let(path,mut input,_,_)=cold_fixture();input.association.push(9);let mut cold=ColdInitialReader::unopened();cold.open_once(&path).unwrap();assert!(matches!(cold.capture_once(&input,[1;16],[2;16]),Err(CustodyError::Unknown)));assert_eq!(cold.first.get(),Some(5));assert!(!cold.result.is_null()&&!cold.store.is_null()&&cold.snapshot.is_none());
  assert!(cold.capture_once(&input,[1;16],[2;16]).is_err());cold.close_readonly().unwrap();assert_eq!(cold.first.get(),Some(5));assert!(cold.unknown.get());assert!(cold.current().is_err());assert_eq!(cold.close_code,Some(1));
 }
 #[test]fn r258_actual_rust_c_five_record_fresh_capture_checks_original_disposal_and_refuses_retry(){
  let mut owner=InitialOwner::unopened([1;16],[2;16]);assert!(matches!(owner.claim_generation(),Err(CustodyError::Phase)));
  let input=input();owner.reserve(&path(),&input,1700000000000).unwrap();let ids=owner.claim_generation().unwrap();
  assert!(ids.ec>0&&ids.signed>0&&ids.kyber>0&&ids.ec!=ids.signed&&ids.signed!=ids.kyber);
  assert!(matches!(owner.claim_generation(),Err(CustodyError::Phase)));assert!(!owner.readback_complete().unwrap());
  // Deliberately unauthenticated PUBLIC fixture bytes, never an actual seal.
  let mut classic=vec![0;50];classic[..8].copy_from_slice(b"YNXCLK01");int(&mut classic,8,1);int(&mut classic,12,1);int(&mut classic,16,17);classic[20]=8;
  let mut pq=vec![0;4941];pq[..8].copy_from_slice(b"YNXPQK01");int(&mut pq,8,1);int(&mut pq,12,1);pq[16]=7;
  let mut journal=Vec::from(b"YNXOKJ01".as_slice());journal.extend(1u32.to_be_bytes());journal.extend((pq.len() as u32).to_be_bytes());journal.extend((classic.len() as u32).to_be_bytes());journal.extend(&pq);journal.extend(&classic);
  let pair=PairBorrow::from_slices(&classic,&pq,&journal,&[8],&[7]);
  let ec=record(1,ids.ec);let signed=record(2,ids.signed);let kyber=record(3,ids.kyber);let mut bundle=vec![0;32];bundle[..8].copy_from_slice(b"YNXPKB1\0");
  let keys=SealedKeysBorrow::retained(&ids,&ec,&signed,&kyber,&bundle);
  owner.commit(&pair,&keys).unwrap();assert!(matches!(owner.commit(&pair,&keys),Err(CustodyError::Phase)));
  owner.verify_readback(&input,&pair,&keys).unwrap();assert!(owner.readback_complete().unwrap());
  let committed_result=owner.result;assert!(!committed_result.is_null()&&owner.captured_result.is_null());
  owner.capture_held_complete_set(&input,&pair,&keys).unwrap();
  assert!(owner.result.is_null());assert!(!owner.captured_result.is_null());
  let captured=owner.captured_result;assert!(matches!(owner.capture_held_complete_set(&input,&pair,&keys),Err(CustodyError::Phase)));assert_eq!(owner.captured_result,captured);
  owner.close_known().unwrap();assert!(owner.result.is_null()&&owner.captured_result.is_null()&&owner.store.is_null());
 }
 #[test]fn r254_actual_rust_ffi_layout_and_zero_effect_phase_fences(){
  assert_eq!(std::mem::size_of::<Ids>(),24);assert_eq!(std::mem::size_of::<Keys>(),88);
  let mut owner=InitialOwner::unopened([1;16],[2;16]);let input=input();let path=path();
  assert!(matches!(owner.reserve(&path,&input,0),Err(CustodyError::Phase)));assert!(!owner.attempted&&owner.store.is_null()&&owner.ticket.is_null());
  assert!(!std::path::Path::new(path.to_str().unwrap()).exists());assert!(!owner.readback_complete().unwrap());owner.close_known().unwrap();
 }
 #[test]fn r254_actual_rust_observation_cannot_clear_unknown_or_release_generation(){
  assert_eq!(std::mem::size_of::<Observation>(),80);
  let mut owner=InitialOwner::unopened([1;16],[2;16]);assert!(matches!(owner.observe_held_unknown(),Err(CustodyError::Phase)));
  owner.unknown=true;owner.first=Some(4);owner.reserved_timestamp=Some(1700000000000);
  let mut report=Observation{version:1,size:80,phase:1,first_failure:4,unknown:1,readback_complete:1,ids:Ids{version:1,ec_id:7,signed_id:8,kyber_id:9,signed_timestamp_ms:1700000000000},operation:[1;16],incarnation:[2;16]};
  assert_eq!(owner.observation(2,&report).unwrap(),HeldObservation::ReservedAndUnknown);
  assert_eq!(owner.ids.version,0);assert!(!owner.claimed&&!owner.verified&&owner.unknown&&owner.first==Some(4));
  assert!(matches!(owner.claim_generation(),Err(CustodyError::Unknown)));assert!(matches!(owner.close_known(),Err(CustodyError::Unknown)));
  for field in 0..5{
   match field{0=>report.unknown=0,1=>report.first_failure=9,2=>report.operation[0]=3,3=>report.phase=2,_=>report.ids.signed_timestamp_ms+=1}
   assert!(matches!(owner.observation(2,&report),Err(CustodyError::Unknown)));
   report.unknown=1;report.first_failure=4;report.operation=[1;16];report.phase=1;report.ids.signed_timestamp_ms=1700000000000;
  }
  owner.ids=report.ids;owner.claimed=true;owner.commit_entered=true;report.phase=2;
  assert_eq!(owner.observation(3,&report).unwrap(),HeldObservation::CompleteStoredAndUnknown);
  assert!(owner.unknown&&!owner.verified&&owner.first==Some(4));assert!(matches!(owner.readback_complete(),Err(CustodyError::Unknown)));
 }
}
