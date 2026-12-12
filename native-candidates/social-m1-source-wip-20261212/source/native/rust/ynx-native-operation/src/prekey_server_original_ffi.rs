//! Private original inventory for the independent server-prekey owner.
//! This is NOT a signing/accepted-device capability. Same selected startup is
//! retained before authentication; a nonNULL failed partial must be closed.
use super::*;
use std::{rc::Rc,time::{Duration,Instant},sync::atomic::{AtomicUsize,Ordering}};
use crate::source_evidence::prekey_request::server_transport::{ServerPrekeyOriginal,authority::{ServerAuthorityOriginal,ServerAuthorizationBinding,ServerDeviceObservation}};
use crate::source_evidence::prekey_request::PrekeyRequestOwner;
#[repr(C)]pub(crate)struct ServerOriginalInput{
 version:u32,size:u32,monotonic_deadline_ns:u64,
 request:NativeOriginalSpan,authority:NativeOriginalSpan,origin:NativeOriginalSpan,path:NativeOriginalSpan,
}
const _:()=assert!(std::mem::size_of::<ServerOriginalInput>()==80);
#[repr(C)]pub(crate)struct ServerBinding{
 version:u32,size:u32,actor:NativeOriginalSpan,device:NativeOriginalSpan,
 request_sha256:[u8;32],frame_sha256:[u8;32],source_reference:[u8;32],nonce:[u8;32],
 issued_ms:i64,expires_ms:i64,
}
const _:()=assert!(std::mem::size_of::<ServerBinding>()==184);
struct Original{
 startup:usize,source:Rc<FixedStartupSourceEvidence>,bytes:[Box<[u8]>;4],
 deadline_ns:u64,owner:Option<ServerAuthorityOriginal>,partial:Option<ServerPrekeyOriginal>,binding:Option<Box<ServerAuthorizationBinding>>,
 retains:u32,startup_roles:u8,parent_selected:bool,first:i32,
 issued_selected:bool,signed_parts:Option<[Box<[u8]>;3]>,issued_owner:Option<PrekeyRequestOwner>,response:Option<Box<[u8]>>,
 reservation_selected:bool,reserved_event:Option<Box<[u8]>>,reservation_intent:Option<Box<[u8]>>,
 physical_selected:bool,physical_held:bool,
 physical_records:Option<Box<crate::message_evidence::prekey_server_physical_records::PhysicalRecords>>,
 physical_roles:[Option<super::r5_source_policy::RoleView>;2],
 physical_credentials:Option<[Box<[u8]>;2]>,
 issuer_selected:bool,issuer_plan:Option<Box<crate::source_evidence::prekey_request::server_transport::authority::issuance::ServerIssuancePlan>>,
 journal_original:Option<Box<[u8]>>,
}
impl Original{
 fn fail(&mut self,s:i32)->i32{if self.first==OK{self.first=if s==OK{UNKNOWN}else{s}}self.first}
 fn parent(&self)->Result<(),i32>{STARTUP_EVIDENCE.with(|all|{
  let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let p=all.get_mut(&self.startup).ok_or(UNKNOWN)?;
  if !p.selected||!Rc::ptr_eq(&p.source,&self.source)||SELECTED_STARTUP.with(|s|s.get())!=Some(self.startup){return Err(MISMATCH)}
  selected_current(p)
 })}
 fn current(&mut self)->i32{
  if self.first!=OK{return self.first}
  let result=catch_unwind(AssertUnwindSafe(||{self.parent()?;let owner=self.owner.as_ref().ok_or(1)?;owner.current().map_err(evidence_status)?;if let Some(issued)=&self.issued_owner{owner.issued_response_current(issued).map_err(evidence_status)?;}self.parent()?;owner.local_current().map_err(evidence_status)?;if let Some(plan)=&self.issuer_plan{plan.local_current().map_err(evidence_status)?;}if self.reservation_intent.is_some(){owner.reservation_local_current(self.reserved_event.as_ref().ok_or(UNKNOWN)?).map_err(evidence_status)?;}if let Some(issued)=&self.issued_owner{owner.issued_response_local_current(issued).map_err(evidence_status)?;}Ok(())}));
  match result{Ok(Ok(()))=>OK,Ok(Err(s))=>self.fail(s),Err(_)=>self.fail(UNKNOWN)}
 }
 fn output_disjoint(&self,out:(usize,usize))->bool{
  if self.journal_original.as_ref().is_some_and(|raw|!region(raw.as_ptr(),raw.len()).is_some_and(|p|disjoint(p,out))){return false}
  if let Some(plan)=&self.issuer_plan{if !region((&**plan as *const crate::source_evidence::prekey_request::server_transport::authority::issuance::ServerIssuancePlan).cast(),std::mem::size_of_val(&**plan)).is_some_and(|p|disjoint(p,out))||plan.retained_public_buffers().iter().filter(|raw|!raw.is_empty()).any(|raw|!region(raw.as_ptr(),raw.len()).is_some_and(|p|disjoint(p,out))){return false}}
  if !region((&*self.source as *const FixedStartupSourceEvidence).cast(),std::mem::size_of_val(&*self.source)).is_some_and(|p|disjoint(p,out))||self.physical_credentials.iter().flatten().any(|raw|!region(raw.as_ptr(),raw.len()).is_some_and(|p|disjoint(p,out))){return false}
  if self.physical_roles.iter().flatten().any(|role|role.fields.iter().chain(std::iter::once(&role.enrollment)).any(|raw|!region(raw.as_ptr(),raw.len()).is_some_and(|p|disjoint(p,out)))){return false}
  if let Some(records)=&self.physical_records{
   if !region((&**records as *const crate::message_evidence::prekey_server_physical_records::PhysicalRecords).cast(),std::mem::size_of_val(&**records)).is_some_and(|p|disjoint(p,out)){return false}
   if records.records.iter().flat_map(|r|[r.body.as_ref(),r.frame.as_ref(),r.parts.as_ref()]).chain([records.final_original.as_ref(),records.checkpoint_original.as_ref()]).any(|raw|!region(raw.as_ptr(),raw.len()).is_some_and(|p|disjoint(p,out))){return false}
  }
  region((self as *const Self).cast(),std::mem::size_of::<Self>()).is_some_and(|p|disjoint(p,out))&&self.bytes.iter().chain(self.signed_parts.iter().flat_map(|parts|parts.iter())).chain(self.response.iter()).chain(self.reserved_event.iter()).chain(self.reservation_intent.iter()).all(|b|region(b.as_ptr(),b.len()).is_some_and(|p|disjoint(p,out)))&&self.binding.as_ref().is_none_or(|b|region((&**b as *const ServerAuthorizationBinding).cast(),std::mem::size_of::<ServerAuthorizationBinding>()).is_some_and(|p|disjoint(p,out))&&[b.actor.as_bytes(),b.device.as_bytes()].iter().all(|raw|region(raw.as_ptr(),raw.len()).is_some_and(|p|disjoint(p,out))))
 }
}
// Opaque odd tokens are monotonic within this one loaded image, shared by
// query/write parents and prekey startup loans. Never transfer across images,
// processes or threads. They recognize held custody, never Source permission.
// Generic startup Box pointers are aligned.
static NEXT_PREKEY_OWNER_TOKEN:AtomicUsize=AtomicUsize::new(1);
const _:()=assert!(std::mem::align_of::<ServerStartupBorrow>()>=2);
fn next_prekey_owner_token_from(next:&AtomicUsize)->Result<usize,i32>{
 match next.fetch_update(Ordering::Relaxed,Ordering::Relaxed,|v|v.checked_add(2)){
  Ok(v) if v!=0&&v&1==1=>Ok(v),_=>Err(BOUND)
 }
}
fn next_prekey_owner_token()->Result<usize,i32>{next_prekey_owner_token_from(&NEXT_PREKEY_OWNER_TOKEN)}
#[cfg(test)]mod prekey_token_controls{
 use super::*;
 #[test]fn old_alias_stays_absent_after_many_physical_owners_close(){
  let next=AtomicUsize::new(1);let mut active=std::collections::BTreeMap::new();let old=next_prekey_owner_token_from(&next).unwrap();active.insert(old,Box::new(1u32));active.remove(&old);
  for n in 0..70000u32{let id=next_prekey_owner_token_from(&next).unwrap();assert_ne!(id,old);assert_eq!(id&1,1);active.insert(id,Box::new(n));assert!(!active.contains_key(&old));active.remove(&id);}
 }
 #[test]fn concurrent_ids_and_exhaustion_are_fail_closed(){
  let next=std::sync::Arc::new(AtomicUsize::new(1));let mut threads=Vec::new();for _ in 0..4{let next=next.clone();threads.push(std::thread::spawn(move||(0..20000).map(|_|next_prekey_owner_token_from(&next).unwrap()).collect::<Vec<_>>()));}
  let mut ids=std::collections::BTreeSet::new();for t in threads{for id in t.join().unwrap(){assert!(ids.insert(id));}}assert_eq!(ids.len(),80000);
  let near=AtomicUsize::new(usize::MAX-2);assert_eq!(next_prekey_owner_token_from(&near),Ok(usize::MAX-2));assert_eq!(next_prekey_owner_token_from(&near),Err(BOUND));assert_eq!(near.load(Ordering::Relaxed),usize::MAX);
 }
}
thread_local!{static ORIGINALS:RefCell<BTreeMap<usize,Box<Original>>>=const{RefCell::new(BTreeMap::new())};}
#[path="prekey_server_original_ffi/device_observation.rs"]mod device_observation;
#[path="prekey_server_original_ffi/server_response.rs"]mod server_response;
#[path="prekey_server_original_ffi/physical_records.rs"]mod physical_records;
#[path="prekey_server_original_ffi/issuer_data.rs"]mod issuer_data;
#[path="prekey_server_original_ffi/member_data.rs"]mod member_data;
#[path="prekey_server_original_ffi/query_original.rs"]pub(super)mod query_original;
#[path="prekey_server_original_ffi/query_physical.rs"]mod query_physical;
#[cfg(all(feature="source-server-collector",feature="abi5-final-native-link",feature="source-collector-bridge"))]
#[path="prekey_server_original_ffi/issuer_keys.rs"]pub(super)mod issuer_keys;
fn guard(run:impl FnOnce()->Result<i32,i32>)->i32{match catch_unwind(AssertUnwindSafe(run)){Ok(Ok(s))=>s,Ok(Err(s))=>s,Err(_)=>UNKNOWN}}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_server_original_acquire_v1(raw:*const ServerOriginalInput,out:*mut *mut c_void)->i32{
 if raw.is_null()||out.is_null()||(raw as usize)%std::mem::align_of::<ServerOriginalInput>()!=0||(out as usize)%std::mem::align_of::<*mut c_void>()!=0{return BOUND}
 let Some(output)=region(out.cast(),std::mem::size_of::<*mut c_void>())else{return BOUND};
 let Some(input)=region(raw.cast(),std::mem::size_of::<ServerOriginalInput>())else{return BOUND};
 if !disjoint(output,input)||unsafe{!(*out).is_null()}{return BOUND}
 guard(||{
  let r=unsafe{&*raw};if r.version!=1||r.size!=80{return Err(BOUND)}
  let mut total=0;let mut b=Vec::new();
  for(s,cap)in[(&r.request,655360),(&r.authority,128),(&r.origin,128),(&r.path,128)]{
   let p=region(s.data,s.size).ok_or(BOUND)?;if !disjoint(input,p){return Err(BOUND)}
   b.push(Box::<[u8]>::from(core_origin_span(s,output,cap,&mut total)?));
  }
  let bytes:[Box<[u8]>;4]=b.try_into().map_err(|_|BOUND)?;
  let authority=std::str::from_utf8(&bytes[1]).map_err(|_|BOUND)?;
  let origin=std::str::from_utf8(&bytes[2]).map_err(|_|BOUND)?;
  let path=std::str::from_utf8(&bytes[3]).map_err(|_|BOUND)?;
  if origin!="https://social.ynxweb4.com"||!matches!((authority,path),("social.ynxweb4.com","/v4/prekeys/authorize")|("social-qa.ynxweb4.com:18443","/m1qa/v4/prekeys/authorize")|("127.0.0.1:18443","/m1qa/v4/prekeys/authorize")){return Err(MISMATCH)}
  let start=Instant::now();let mut now=0;let s=unsafe{ynx_source_monotonic_now_v1(&mut now)};if s!=OK{return Err(s)}
  let remaining=r.monotonic_deadline_ns.checked_sub(now).filter(|n|*n>0&&*n<=30_000_000_000).ok_or(5)?;
  let deadline=start.checked_add(Duration::from_nanos(remaining)).ok_or(BOUND)?;
  let startup=SELECTED_STARTUP.with(|s|s.get()).ok_or(1)?;
  ORIGINALS.with(|all|{
   let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;if all.len()>=32{return Err(BOUND)}
   let token=next_prekey_owner_token()?;if all.contains_key(&token){return Err(UNKNOWN)}
   let source=STARTUP_EVIDENCE.with(|parents|{let mut parents=parents.try_borrow_mut().map_err(|_|UNKNOWN)?;let p=parents.get_mut(&startup).ok_or(1)?;
    if !p.selected||p.sdk_held||p.core_borrows!=0{return Err(MISMATCH)}selected_current(p)?;p.core_borrows+=1;Ok(Rc::clone(&p.source))
   })?;
   let q=Box::new(Original{startup,source,bytes,deadline_ns:r.monotonic_deadline_ns,owner:None,partial:None,binding:None,retains:1,startup_roles:0,parent_selected:false,first:OK,issued_selected:false,signed_parts:None,issued_owner:None,response:None,reservation_selected:false,reserved_event:None,reservation_intent:None,physical_selected:false,physical_held:false,physical_records:None,physical_roles:[None,None],physical_credentials:None,issuer_selected:false,issuer_plan:None,journal_original:None});
   all.insert(token,q);unsafe{*out=token as *mut c_void};
   let q=all.get_mut(&token).ok_or(UNKNOWN)?;
   let authority=std::str::from_utf8(&q.bytes[1]).map_err(|_|BOUND)?;let origin=std::str::from_utf8(&q.bytes[2]).map_err(|_|BOUND)?;let path=std::str::from_utf8(&q.bytes[3]).map_err(|_|BOUND)?;
   let opened=match catch_unwind(AssertUnwindSafe(||ServerAuthorityOriginal::capture(&q.bytes[0],authority,origin,path,deadline,Rc::clone(&q.source)))){Ok(v)=>v,Err(_)=>return Ok(q.fail(UNKNOWN))};
   match opened{Ok(owner)=>{q.owner=Some(owner);Ok(q.current())},Err((e,partial))=>{q.partial=partial;Ok(q.fail(evidence_status(e)))}}
  })
 })
}
fn action(handle:*mut c_void,kind:u8)->i32{guard(||ORIGINALS.with(|all|{
 let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&(handle as usize)).ok_or(1)?;
 match kind{
  0=>Ok(q.current()),
  1=>{let s=q.current();if s!=OK{return Ok(s)}if q.parent_selected||q.retains!=1{return Err(MISMATCH)}q.parent_selected=true;q.retains=2;Ok(OK)},
  // Native parent releases only its extra retain. It cannot consume the
  // worker's initial custody or dispose an UNKNOWN original behind its back.
  2=>{if q.retains<=1||q.startup_roles!=0||q.physical_held{return Err(MISMATCH)}q.retains-=1;Ok(OK)},
  _=>Err(BOUND),
 }
}))}
#[unsafe(no_mangle)]pub(crate)extern "C" fn ynx_sdk_prekey_server_original_current_v1(h:*mut c_void)->i32{action(h,0)}
#[unsafe(no_mangle)]pub(crate)extern "C" fn ynx_sdk_prekey_server_original_retain_v1(h:*mut c_void)->i32{action(h,1)}
#[unsafe(no_mangle)]pub(crate)extern "C" fn ynx_sdk_prekey_server_original_release_v1(h:*mut c_void)->i32{action(h,2)}
#[unsafe(no_mangle)]pub(crate)extern "C" fn ynx_sdk_prekey_server_original_output_disjoint_v1(h:*mut c_void,out:*const u8,n:usize)->i32{
 if n==0||n>4096{return BOUND}let Some(output)=region(out,n)else{return BOUND};
 guard(||ORIGINALS.with(|all|{let all=all.try_borrow().map_err(|_|UNKNOWN)?;let q=all.get(&(h as usize)).ok_or(1)?;if q.output_disjoint(output){Ok(OK)}else{Err(BOUND)}}))
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_server_original_operation_v1(h:*mut c_void,out:*mut u32)->i32{
 if out.is_null()||(out as usize)%std::mem::align_of::<u32>()!=0{return BOUND}let Some(output)=region(out.cast(),4)else{return BOUND};
 guard(||ORIGINALS.with(|all|{let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&(h as usize)).ok_or(1)?;
  if !q.output_disjoint(output){return Err(BOUND)}let s=q.current();if s!=OK{return Ok(s)}let operation=match catch_unwind(AssertUnwindSafe(||q.owner.as_ref().ok_or(1)?.operation().map_err(evidence_status))){Ok(Ok(v))=>v,Ok(Err(s))=>return Ok(q.fail(s)),Err(_)=>return Ok(q.fail(UNKNOWN))};
  let s=q.current();if s!=OK{return Ok(s)}unsafe{*out=operation};Ok(OK)
 }))
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_server_original_binding_v1(h:*mut c_void,out:*mut ServerBinding)->i32{
 if out.is_null()||(out as usize)%std::mem::align_of::<ServerBinding>()!=0{return BOUND}let Some(output)=region(out.cast(),std::mem::size_of::<ServerBinding>())else{return BOUND};
 guard(||ORIGINALS.with(|all|{let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&(h as usize)).ok_or(1)?;
  if !q.output_disjoint(output){return Err(BOUND)}let s=q.current();if s!=OK{return Ok(s)}
  let binding=match catch_unwind(AssertUnwindSafe(||q.owner.as_ref().ok_or(1)?.binding().map_err(evidence_status))){Ok(Ok(v))=>v,Ok(Err(s))=>return Ok(q.fail(s)),Err(_)=>return Ok(q.fail(UNKNOWN))};
  if q.binding.as_ref().is_some_and(|old|**old!=binding){return Ok(q.fail(MISMATCH))}
  if q.binding.is_none(){q.binding=Some(Box::new(binding));}
  let s=q.current();if s!=OK{return Ok(s)}let b=q.binding.as_ref().ok_or(UNKNOWN)?;
  unsafe{out.write(ServerBinding{version:1,size:184,actor:NativeOriginalSpan{data:b.actor.as_ptr(),size:b.actor.len()},device:NativeOriginalSpan{data:b.device.as_ptr(),size:b.device.len()},request_sha256:b.request_sha256,frame_sha256:b.frame_sha256,source_reference:b.source_reference,nonce:b.nonce,issued_ms:b.issued_ms,expires_ms:b.expires_ms})};Ok(OK)
 }))
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_server_original_match_v1(h:*mut c_void,operation:u32,manifest:*const u8,release:*const u8,account_root:*const u8,deadline:*mut u64)->i32{
 if deadline.is_null()||(deadline as usize)%std::mem::align_of::<u64>()!=0{return BOUND}
 let Some(output)=region(deadline.cast(),8)else{return BOUND};
 let mut hashes=[[0;32];3];for(p,d)in[(manifest,&mut hashes[0])]{if p.is_null(){return BOUND}let Some(r)=region(p,32)else{return BOUND};if !disjoint(r,output){return BOUND}d.copy_from_slice(unsafe{std::slice::from_raw_parts(p,32)});}
 for(i,p)in[(1,release),(2,account_root)]{if p.is_null(){return BOUND}let Some(r)=region(p,32)else{return BOUND};if !disjoint(r,output){return BOUND}hashes[i].copy_from_slice(unsafe{std::slice::from_raw_parts(p,32)});}
 guard(||ORIGINALS.with(|all|{let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&(h as usize)).ok_or(1)?;
  if !q.output_disjoint(output){return Err(BOUND)}let s=q.current();if s!=OK{return Ok(s)}
  match catch_unwind(AssertUnwindSafe(||q.owner.as_ref().ok_or(1)?.match_resource_profile(operation,&hashes[0],&hashes[1],&hashes[2]).map_err(evidence_status))){Ok(v)=>v?,Err(_)=>return Ok(q.fail(UNKNOWN))};
  let s=q.current();if s!=OK{return Ok(s)}unsafe{*deadline=q.deadline_ns};Ok(OK)
 }))
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_server_registered_match_v1(h:*mut c_void,role:u32,row:NativeOriginalSpan)->i32{
 if !(1..=2).contains(&role){return BOUND}
 guard(||{
  let raw=public_span(row.data,row.size)?;if raw.len()>28+15*(4+65536){return Err(BOUND)}
  ORIGINALS.with(|all|{let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&(h as usize)).ok_or(1)?;let s=q.current();if s!=OK{return Ok(s)}
   STARTUP_EVIDENCE.with(|parents|{let mut parents=parents.try_borrow_mut().map_err(|_|UNKNOWN)?;let p=parents.get_mut(&q.startup).ok_or(UNKNOWN)?;
    if !Rc::ptr_eq(&p.source,&q.source){return Err(MISMATCH)}selected_current(p)?;
    let registered=p.server_registered[(role-1)as usize].as_ref().ok_or(1)?;
    if registered.row.as_ref()!=raw{return Err(MISMATCH)}server_registered_row(raw,role,registered.kinds)?;selected_current(p)
   })?;
   Ok(q.current())
  })
 })
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_server_original_close_v1(out:*mut *mut c_void)->i32{
 if out.is_null()||(out as usize)%std::mem::align_of::<*mut c_void>()!=0{return BOUND}
 let Some(output)=region(out.cast(),std::mem::size_of::<*mut c_void>())else{return BOUND};let token=unsafe{*out}as usize;if token==0{return OK}
 guard(||ORIGINALS.with(|all|{let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&token).ok_or(1)?;
  if !q.output_disjoint(output){return Err(BOUND)}if q.retains!=1||q.startup_roles!=0||q.physical_held{return Err(MISMATCH)}
  if let Some(owner)=&q.issued_owner{match catch_unwind(AssertUnwindSafe(||owner.close().map_err(evidence_status))){Ok(Ok(()))=>{},Ok(Err(s))=>{q.fail(s);},Err(_)=>{q.fail(UNKNOWN);}}}
  STARTUP_EVIDENCE.with(|parents|{let mut parents=parents.try_borrow_mut().map_err(|_|UNKNOWN)?;let p=parents.get_mut(&q.startup).ok_or(UNKNOWN)?;
   if !Rc::ptr_eq(&p.source,&q.source)||p.core_borrows==0{return Err(UNKNOWN)}p.core_borrows-=1;Ok(())
  })?;
  let result=q.first;all.remove(&token);unsafe{*out=std::ptr::null_mut()};Ok(result)
 }))
}
// Purpose-specific paired child loan, not the generic exclusive startup API.
// Only this SAME retained original can lend both roles while its one original
// core borrow is held. Normal generic borrowing remains entirely unchanged.
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_sdk_prekey_server_startup_borrow_v1(h:*mut c_void,role:u32,out:*mut *mut c_void)->i32{
 if !(1..=2).contains(&role)||out.is_null()||(out as usize)%std::mem::align_of::<*mut c_void>()!=0{return BOUND}
 let Some(output)=region(out.cast(),std::mem::size_of::<*mut c_void>())else{return BOUND};if unsafe{!(*out).is_null()}{return BOUND}
 guard(||ORIGINALS.with(|all|{let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&(h as usize)).ok_or(1)?;
  if !q.output_disjoint(output){return Err(BOUND)}let s=q.current();if s!=OK{return Ok(s)}
  let bit=1u8<<(role-1);if q.retains<2||q.startup_roles&bit!=0{return Err(MISMATCH)}
  STARTUP_EVIDENCE.with(|parents|{let mut parents=parents.try_borrow_mut().map_err(|_|UNKNOWN)?;let p=parents.get_mut(&q.startup).ok_or(UNKNOWN)?;
   if !p.selected||!Rc::ptr_eq(&p.source,&q.source)||p.core_borrows!=1||p.sdk_held!=(q.startup_roles!=0){return Err(MISMATCH)}
   selected_current(p)?;if p.pairs.iter().any(Option::is_none){return Err(1)}
   SERVER_STARTUP_BORROWS.with(|children|{let mut children=children.try_borrow_mut().map_err(|_|UNKNOWN)?;
    if children.len()>=2||children.values().any(|c|c.startup!=q.startup||c.prekey_original!=Some(h as usize)){return Err(MISMATCH)}
    let token=next_prekey_owner_token()?;if children.contains_key(&token){return Err(UNKNOWN)}
    let child=Box::new(ServerStartupBorrow{startup:q.startup,role,first:OK,unknown:false,prekey_original:Some(h as usize)});
    children.insert(token,child);q.startup_roles|=bit;p.sdk_held=true;unsafe{*out=token as *mut c_void};
    if let Err(s)=selected_current(p){let child=children.get_mut(&token).ok_or(UNKNOWN)?;child.first=s;child.unknown=true;return Ok(q.fail(s))}Ok(OK)
   })
  })
 }))
}
pub(super)fn startup_parent_current(parent:usize,startup:usize,role:u32)->i32{guard(||{if let Some(s)=query_original::startup_parent_current(parent,startup,role)?{return Ok(s)}ORIGINALS.with(|all|{
 let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&parent).ok_or(1)?;
 if !(1..=2).contains(&role)||q.startup!=startup||q.retains<2||q.startup_roles&(1u8<<(role-1))==0{return Err(MISMATCH)}Ok(q.current())
})})}
// Called only by the genuine generic child destructor after same-startup
// identity validation. No current call or borrowed-map reentry during cleanup.
pub(super)fn release_startup_child(parent:usize,startup:usize,role:u32)->Result<bool,i32>{if let Some(last)=query_original::release_startup_child(parent,startup,role)?{return Ok(last)}ORIGINALS.with(|all|{
 let mut all=all.try_borrow_mut().map_err(|_|UNKNOWN)?;let q=all.get_mut(&parent).ok_or(UNKNOWN)?;
 if !(1..=2).contains(&role)||q.startup!=startup||q.retains<2||q.startup_roles&(1u8<<(role-1))==0||q.physical_held{return Err(MISMATCH)}
 q.startup_roles&=!(1u8<<(role-1));Ok(q.startup_roles==0)
})}
