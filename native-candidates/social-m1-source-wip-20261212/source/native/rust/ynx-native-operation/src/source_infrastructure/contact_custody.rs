//! Auth private held Contact request. No public DTO/actor/Source constructor.
//! Native device proof registry is produced by original Main, not this schema.
//! This owner retains actual partials and refuses uncertain reservation retries.
use super::{SourceError,SourceRole};
use crate::source_evidence::{FixedStartupSourceEvidence,contact_purpose::{ContactOriginalInput,contact_custody_input_digests}};
use std::{cell::RefCell,collections::HashMap,ffi::c_void,rc::{Rc,Weak},thread::{self,ThreadId},time::Instant};

use crate::contact_request_codec::{ContactRequestSnapshot,contact_request_operation_valid};
#[repr(C)]
pub(crate)struct ContactCustodyQuery{
 version:u32,size:u32,request:ContactRequestSnapshot,role:u32,custodian_size:u32,
 custodian:[u8;512],classic:[u8;33],pq:[u8;2592],reserved:[u8;7],
 sealed_selection_digest:[u8;32],
}
unsafe extern "C"{
 fn ynx_contact_device_request_query_v1(owner:*mut c_void,out:*mut ContactRequestSnapshot)->i32;
 fn ynx_contact_device_request_current_v1(owner:*mut c_void)->i32;
 fn ynx_contact_device_request_reserve_v1(owner:*mut c_void,kind:u32,bit:u32,digest:*const u8)->i32;
 fn ynx_contact_device_request_close_v1(owner:*mut *mut c_void)->i32;
 fn ynx_source_sealed_role_monotonic_ns(out:*mut u64)->i32;
}
fn clock()->Result<(i64,u64),SourceError>{
 let ms=crate::source_evidence::contact_purpose::contact_custody_now_ms().map_err(|_|SourceError::Unknown)?;
 let mut ns=0;let rc=unsafe{ynx_source_sealed_role_monotonic_ns(&mut ns)};
 if rc!=0||ms<0||ns==0{return Err(if rc!=0{SourceError::Foreign(rc)}else{SourceError::Unknown})}Ok((ms,ns))
}
fn source_current(source:&Rc<FixedStartupSourceEvidence>)->Result<(),SourceError>{
 source.contact_custody_recheck().map_err(|_|SourceError::Pair)
}
pub(crate)struct ContactAuthenticatedBinding{
 pub(crate)actor:String,pub(crate)generation:u64,pub(crate)floor:u64,
 pub(crate)not_before_ms:i64,pub(crate)expires_ms:i64,pub(crate)monotonic_deadline:Instant,
}
struct Held{
 source:Rc<FixedStartupSourceEvidence>,native:*mut c_void,ambiguous_native:*mut c_void,thread:ThreadId,
 expected:[[u8;32];12],operation:u32,snapshot:Option<ContactRequestSnapshot>,last_raw:ContactRequestSnapshot,
 deadline:Instant,wall_floor:i64,ns_floor:u64,policy:Option<[u8;32]>,key_mask:u8,children:u32,pair_mask:u8,
 first:Option<SourceError>,close_selected:bool,close_result:Option<Result<(),SourceError>>,
}
impl Held{
 fn fail(&mut self,e:SourceError)->SourceError{if self.first.is_none(){self.first=Some(e)}self.first.unwrap_or(e)}
 fn window(&mut self)->Result<(),SourceError>{
  let(ms,ns)=clock()?;let s=self.snapshot.as_ref().ok_or(SourceError::Closed)?;
  if ms<self.wall_floor||ns<self.ns_floor||ms<s.not_before_ms||ms>=s.expires_ms||ns>=s.monotonic_deadline_ns||Instant::now()>=self.deadline{return Err(SourceError::Unknown)}
  self.wall_floor=ms;self.ns_floor=ns;Ok(())
 }
 fn current(&mut self)->Result<(),SourceError>{
  if self.thread!=thread::current().id(){return Err(SourceError::Thread)}
  if let Some(e)=self.first{return Err(e)}
  if self.close_selected||self.native.is_null(){return Err(SourceError::Closed)}
  let result=(||{
   self.window()?;source_current(&self.source)?;
   let rc=unsafe{ynx_contact_device_request_current_v1(self.native)};if rc!=0{return Err(SourceError::Foreign(rc))}
   let mut fresh=ContactRequestSnapshot::default();let rc=unsafe{ynx_contact_device_request_query_v1(self.native,&mut fresh)};
   self.last_raw=fresh.clone(); // Retain partial BEFORE checking status.
   if rc!=0{return Err(SourceError::Foreign(rc))}
   if self.snapshot.as_ref()!=Some(&fresh)||fresh.digests!=self.expected{return Err(SourceError::Pair)}
   source_current(&self.source)?;self.window()
  })();result.map_err(|e|self.fail(e))
 }
}
thread_local!{static CONTACT_REQUESTS:RefCell<HashMap<usize,Weak<RefCell<Held>>>>=RefCell::new(HashMap::new());}
// Strong custody survives a lost caller/partial; no re-adoption of the same
// unresolved Native owner. Only actual pointer-null disposal releases it.
thread_local!{static NATIVE_CONTACT_HELD:RefCell<HashMap<usize,Rc<RefCell<Held>>>>=RefCell::new(HashMap::new());}
pub(crate)struct ContactRequestCustody{held:Rc<RefCell<Held>>}
impl ContactRequestCustody{
 // Private original Rust startup consumer only. Main must supply a real
 // recognized held Native device-proof owner, not public originals or config.
 // Always adopts the partial BEFORE Source/input/proof validation. No Drop
 // auto-close/retry: the caller must retain error+Self and close it explicitly.
 pub(crate)unsafe fn adopt_verified_device_request(source:Rc<FixedStartupSourceEvidence>,input:&ContactOriginalInput<'_>,native:*mut c_void)->Result<Self,(SourceError,Self)>{
  let held=Rc::new(RefCell::new(Held{source,native,ambiguous_native:std::ptr::null_mut(),thread:thread::current().id(),expected:[[0;32];12],operation:0,snapshot:None,last_raw:ContactRequestSnapshot::default(),deadline:Instant::now(),wall_floor:0,ns_floor:0,policy:None,key_mask:0,children:0,pair_mask:0,first:None,close_selected:false,close_result:None}));
  let out=Self{held};
  let result=(||{
   let mut h=out.held.try_borrow_mut().map_err(|_|SourceError::Unknown)?;
   if native.is_null(){return Err(SourceError::Bounds)}
   let adopted=NATIVE_CONTACT_HELD.with(|registry|{
    let mut registry=registry.borrow_mut();
    if registry.contains_key(&(native as usize)){return 0}
    if registry.len()>=128{return 2}
    registry.insert(native as usize,Rc::clone(&out.held));1
   });
   if adopted==0{h.native=std::ptr::null_mut();return Err(SourceError::Pair)} // never close another owner
   if adopted==2{return Err(SourceError::Bounds)} // same new partial still owns its cleanup
   let started=Instant::now();let(ms,ns)=clock()?;source_current(&h.source)?;
   h.expected=contact_custody_input_digests(&h.source,input).map_err(|_|SourceError::Pair)?;
   h.operation=crate::source_evidence::contact_purpose::contact_custody_operation(input);
   let mut raw=ContactRequestSnapshot::default();let rc=unsafe{ynx_contact_device_request_query_v1(native,&mut raw)};h.last_raw=raw.clone();
   if rc!=0{return Err(SourceError::Foreign(rc))}
   let n=raw.actor_size as usize;
   if raw.version!=1||raw.size as usize!=std::mem::size_of::<ContactRequestSnapshot>()||raw.operation!=h.operation||!contact_request_operation_valid(raw.operation)||n==0||n>256||raw.actor[..n].iter().any(|b|!(33..=126).contains(b))||raw.actor[n..].iter().any(|b|*b!=0)||raw.digests!=h.expected||raw.generation==0||raw.not_before_ms<0||raw.expires_ms<=raw.not_before_ms||raw.expires_ms.checked_sub(raw.not_before_ms).is_none_or(|d|d>30000)||ms<raw.not_before_ms||ms>=raw.expires_ms||raw.monotonic_deadline_ns<=ns||raw.monotonic_deadline_ns-ns>30_000_000_000{return Err(SourceError::Pair)}
   let remaining=std::time::Duration::from_nanos(raw.monotonic_deadline_ns-ns);
   // Sample before foreign work; remaining added here cannot renew native
   // deadline because every current checks the original absolute ns too.
   h.deadline=started.checked_add(remaining).ok_or(SourceError::Bounds)?.min(input.deadline);
   h.wall_floor=ms;h.ns_floor=ns;h.snapshot=Some(raw);h.current()
  })();
  match result{Ok(())=>{CONTACT_REQUESTS.with(|r|{r.borrow_mut().insert(Rc::as_ptr(&out.held)as usize,Rc::downgrade(&out.held));});Ok(out)},Err(e)=>{out.held.borrow_mut().fail(e);Err((e,out))}}
 }
 pub(crate)fn observe(&mut self,source:&Rc<FixedStartupSourceEvidence>,input:&ContactOriginalInput<'_>)->Result<ContactAuthenticatedBinding,SourceError>{
  let mut h=self.held.try_borrow_mut().map_err(|_|SourceError::Unknown)?;
  let result=(||{
   if !Rc::ptr_eq(source,&h.source)||contact_custody_input_digests(source,input).map_err(|_|SourceError::Pair)?!=h.expected||crate::source_evidence::contact_purpose::contact_custody_operation(input)!=h.operation{return Err(SourceError::Pair)}
   h.current()?;let s=h.snapshot.as_ref().ok_or(SourceError::Closed)?;
   let result=ContactAuthenticatedBinding{actor:std::str::from_utf8(&s.actor[..s.actor_size as usize]).map_err(|_|SourceError::Pair)?.into(),generation:s.generation,floor:s.floor,not_before_ms:s.not_before_ms,expires_ms:s.expires_ms,monotonic_deadline:h.deadline};
   h.window()?;Ok(result)
  })();result.map_err(|e|h.fail(e))
 }
 fn reserve(&mut self,source:&Rc<FixedStartupSourceEvidence>,input:&ContactOriginalInput<'_>,kind:u32,bit:u32,digest:[u8;32])->Result<(),SourceError>{
  self.observe(source,input)?;let mut h=self.held.try_borrow_mut().map_err(|_|SourceError::Unknown)?;
  // Local guards never replace the REAL Native durable reserve. Mark before
  // call and keep first/unknown if write status or post-current is uncertain.
  if digest.iter().all(|b|*b==0){return Err(h.fail(SourceError::Bounds))}
  if kind==1{if h.policy.is_some(){return Err(SourceError::Pair)}h.policy=Some(digest);}
  else{if bit>7||h.policy.is_none()||h.key_mask!=(1u16.checked_shl(bit).unwrap_or(0).wrapping_sub(1)as u8){return Err(SourceError::Pair)}h.key_mask|=1u8<<bit;}
  let rc=unsafe{ynx_contact_device_request_reserve_v1(h.native,kind,bit,digest.as_ptr())};
  if rc!=0{return Err(h.fail(SourceError::Foreign(rc)))}h.current()
 }
 pub(crate)fn reserve_contact(&mut self,source:&Rc<FixedStartupSourceEvidence>,input:&ContactOriginalInput<'_>,digest:[u8;32])->Result<(),SourceError>{self.reserve(source,input,1,255,digest)}
 pub(crate)fn reserve_contact_key(&mut self,source:&Rc<FixedStartupSourceEvidence>,input:&ContactOriginalInput<'_>,bit:u8,digest:[u8;32])->Result<(),SourceError>{self.reserve(source,input,2,bit as u32,digest)}
 pub(crate)fn opaque(&self)->*mut c_void{Rc::as_ptr(&self.held)as *mut c_void}
 pub(crate)fn original_contact_snapshot(&mut self)->Result<ContactRequestSnapshot,SourceError>{
  let mut h=self.held.try_borrow_mut().map_err(|_|SourceError::Unknown)?;
  h.current()?;
  h.snapshot.clone().ok_or(SourceError::Closed)
 }
 pub(crate)fn contact_physical_closed(&self)->bool{
  self.held.try_borrow().is_ok_and(|h|h.thread==thread::current().id()&&h.close_selected&&h.close_result.is_some()&&h.children==0&&h.native.is_null()&&h.ambiguous_native.is_null())
 }
 pub(crate)fn close(&mut self)->Result<(),SourceError>{
  let mut h=self.held.try_borrow_mut().map_err(|_|SourceError::Unknown)?;
  if h.thread!=thread::current().id(){return Err(SourceError::Thread)}
  if let Some(result)=h.close_result{return result}
  if h.children!=0{return Err(SourceError::Unknown)} // Join fence, no disposal selected.
  h.close_selected=true;CONTACT_REQUESTS.with(|r|{r.borrow_mut().remove(&(Rc::as_ptr(&self.held)as usize));});
  let original=h.native;let native=original as usize;
  let result=if original.is_null(){Ok(())}else{
   let rc=unsafe{ynx_contact_device_request_close_v1(&mut h.native)};
   if !h.native.is_null()&&h.native!=original{
    // Preserve both physical identities on an ABI violation. Never adopt the
    // replacement as authority and never issue a second close for either.
    let returned=h.native;h.native=original;h.ambiguous_native=returned;
    NATIVE_CONTACT_HELD.with(|r|{r.borrow_mut().entry(returned as usize).or_insert_with(||Rc::clone(&self.held));});
    Err(if rc!=0{SourceError::Foreign(rc)}else{SourceError::Unknown})
   }else if rc!=0{Err(SourceError::Foreign(rc))}else if !h.native.is_null(){Err(SourceError::Unknown)}else{Ok(())}
  };
  if h.native.is_null()&&h.ambiguous_native.is_null()&&native!=0{NATIVE_CONTACT_HELD.with(|r|{let mut r=r.borrow_mut();if r.get(&native).is_some_and(|held|Rc::ptr_eq(held,&self.held)){r.remove(&native);}});}
  h.close_result=Some(result);if let Err(e)=result{h.fail(e);}result
 }
}

#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_contact_request_custody_query_v1(owner:*mut c_void,role:u32,expected_source:*const u8,out:*mut ContactCustodyQuery)->i32{
 if owner.is_null()||expected_source.is_null()||out.is_null()||!(1..=2).contains(&role){return 1}
 let result=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||{
  let expected: [u8;32]=unsafe{std::ptr::read_unaligned(expected_source.cast())};
  let held=CONTACT_REQUESTS.with(|r|r.borrow().get(&(owner as usize)).and_then(Weak::upgrade)).ok_or(SourceError::Closed)?;
  let mut h=held.try_borrow_mut().map_err(|_|SourceError::Unknown)?;h.current()?;
  if expected!=h.expected[3]{return Err(SourceError::Pair)}
  let(custodian,classic,pq)=h.source.custody_public_binding(role as u8).map_err(|_|SourceError::Pair)?;
  let sealed_selection_digest=crate::source_evidence::contact_purpose::contact_native_custody_digest(&h.source,role as u8).map_err(|_|SourceError::Pair)?;
  if custodian.is_empty()||custodian.len()>512{return Err(SourceError::Pair)}
  let mut label=[0;512];label[..custodian.len()].copy_from_slice(custodian);
  let result=ContactCustodyQuery{version:1,size:std::mem::size_of::<ContactCustodyQuery>()as u32,request:h.snapshot.clone().ok_or(SourceError::Closed)?,role,custodian_size:custodian.len()as u32,custodian:label,classic,pq:*pq,reserved:[0;7],sealed_selection_digest};
  // Check AFTER role/current callbacks and BEFORE publishing any output.
  h.current()?;h.window()?;unsafe{out.write(result)};Ok::<_,SourceError>(())
 }));if matches!(result,Ok(Ok(()))){0}else{1}
}
const _:()={assert!(std::mem::size_of::<ContactRequestSnapshot>()==696);assert!(std::mem::size_of::<ContactCustodyQuery>()==3888);};

// PUBLIC fixture controls are registered by the independent Cargo integration target.
// See public-controls/contact-custody/Cargo.toml; never mint fixture Root/KeyGuard here.

#[cfg(all(feature="abi5-final-native-link",feature="source-collector-bridge",feature="source-server-collector"))]
#[path="contact_pair.rs"]mod pair;
#[cfg(all(feature="abi5-final-native-link",feature="source-collector-bridge",feature="source-server-collector"))]
pub(crate)use pair::ContactCustodyPair;
