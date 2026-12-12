//! Genuine same-controller Source acquisition. C owns qualified root/store
//! validation. No caller-provided Root/projection or peer-session prerequisite.
#![allow(unsafe_code)]
use super::*;
use jni::objects::JLongArray;
use std::ffi::c_void;
#[cfg(feature="predevice-initial-prekeys-v1")]
#[path="product_initial_public_bundle.rs"]mod initial_public_bundle;

#[repr(C)]#[derive(Clone,Copy,Default)]
struct SourceInventory{
 version:u32,size:u32,registered:u32,same_thread:u32,active:u32,unknown:u32,
 transaction_children:u64,first_cause:i32,root_retained:u32,context_retained:u32,drained:u32,
}
const _:[();48]=[();std::mem::size_of::<SourceInventory>()];
const _:[();24]=[();std::mem::offset_of!(SourceInventory,transaction_children)];
const _:[();32]=[();std::mem::offset_of!(SourceInventory,first_cause)];
const _:[();44]=[();std::mem::offset_of!(SourceInventory,drained)];
impl SourceInventory{
 fn checked(self,closing:bool)->Result<Self,i32>{
  if self.version!=1||self.size!=48||[self.registered,self.same_thread,self.active,self.unknown,self.root_retained,self.context_retained,self.drained].into_iter().any(|v|v>1){return Err(32)}
  if !closing&&(self.registered!=1||self.same_thread!=1||self.drained!=0){return Err(32)}
  if self.drained==1&&(self.registered!=0||self.active!=0||self.transaction_children!=0||self.root_retained!=0||self.context_retained!=0){return Err(32)}
  Ok(self)
 }
}

unsafe extern "C"{
 fn veil_private_product_source_acquire_v1(root:*const c_void,original:*const c_void,binding:*const c_void,out:*mut *mut c_void)->i32;
 fn veil_private_product_source_current_v1(source:*mut c_void)->i32;
 fn veil_private_product_source_first_cause_v1(source:*mut c_void)->i32;
 fn veil_private_product_source_close_observe_v1(source:*mut *mut c_void,out:*mut SourceInventory)->i32;
 fn veil_private_product_source_inventory_v1(source:*mut c_void,out:*mut SourceInventory)->i32;
}
#[path="product_records.rs"]mod records;
#[path="product_metadata.rs"]mod metadata;
#[path="product_originals.rs"]mod originals;
#[path="product_originals_jni.rs"]mod originals_jni;
#[path="product_prekey_producer.rs"]pub(super)mod prekey_producer;
#[path="product_prekey_read_producer.rs"]pub(super)mod prekey_read_producer;
#[path="product_prekey_request_capture.rs"]mod request_capture;
#[path="product_directory_read.rs"]mod directory_read;
#[path="product_f06_review.rs"]pub(super) mod f06_review;
#[path="product_directory_read_jni.rs"]mod directory_read_jni;
const DUPLICATE:i32=9;
pub(super)type SourceSlot=std::rc::Rc<RefCell<SourceOwner>>;
pub(super)struct SourceOwner{raw:*mut c_void,id:i64,first:i32,records:Option<records::RecordOwner>,record_history:Vec<records::RecordOwner>,next_record_id:i64,inventory:Option<SourceInventory>,close_selected:bool,uncertain:bool,account:Option<String>,courier:Option<metadata::CourierSession>,courier_install:Option<metadata::CourierInstall>,originals:Option<originals::OriginalOwner>,next_original_id:i64,prekey_proofs:Vec<crate::private_custodian_ffi::prekey_request_proof::PrekeyDeviceProofAttempt>,prekey_read_proofs:Vec<crate::private_custodian_ffi::prekey_request_proof::read::ReadProofAttempt>,prekey_reads:Vec<prekey_read_producer::capture::Capture>,prekey_requests:Vec<request_capture::CaptureAttempt>,prekey_claim_histories:Vec<request_capture::ClaimHistory>,directory_read:Option<directory_read::DirectoryReadOwner>,f06_review:Option<f06_review::ReviewOwner>}
impl SourceOwner{
 fn pending()->Self{Self{raw:std::ptr::null_mut(),id:0,first:0,records:None,record_history:Vec::new(),next_record_id:0,inventory:None,close_selected:false,uncertain:false,account:None,courier:None,courier_install:None,originals:None,next_original_id:0,prekey_proofs:Vec::new(),prekey_read_proofs:Vec::new(),prekey_reads:Vec::new(),prekey_requests:Vec::new(),prekey_claim_histories:Vec::new(),directory_read:None,f06_review:None}}
 fn recognize(&self,id:i64)->Result<(),i32>{if id<=0||self.id!=id{return Err(27)}Ok(())}
 fn observe(&mut self,code:i32)->i32{if code!=0&&self.first==0{self.first=code}if self.first!=0{self.first}else{code}}
 fn current(&mut self)->Result<(),i32>{
  if self.first!=0{return Err(self.first)}if self.raw.is_null(){return Err(4)}
  let status=unsafe{veil_private_product_source_current_v1(self.raw)};
  if status!=0{return Err(self.observe(status))}Ok(())
 }
 fn inventory(&mut self)->Result<SourceInventory,i32>{
  if self.raw.is_null(){return self.inventory.ok_or(if self.first!=0{self.first}else{4})}
  let mut facts=SourceInventory::default();
  let status=unsafe{veil_private_product_source_inventory_v1(self.raw,&mut facts)};
  if status!=0{self.uncertain=true;return Err(self.observe(status))}
  let facts=facts.checked(false).map_err(|e|{self.uncertain=true;self.observe(e)})?;
  self.uncertain|=facts.unknown!=0;self.inventory=Some(facts);
  if facts.first_cause!=0{self.observe(facts.first_cause);}
  Ok(facts)
 }
 fn retained_work(&mut self)->Result<i64,i32>{
  let facts=self.inventory()?;
  let originals=match self.originals.as_ref(){Some(owner)=>owner.retained_work()?,None=>0};
  let prekeys=u64::try_from(self.prekey_proofs.iter().filter(|p|!p.drained()).count()+self.prekey_read_proofs.iter().filter(|p|!p.drained()).count()+self.prekey_claim_histories.iter().filter(|p|!p.drained()).count()).map_err(|_|20)?;
  let rust_children=originals.checked_add(u64::from(self.records.as_ref().is_some_and(|r|!r.drained()))).and_then(|n|n.checked_add(prekeys)).and_then(|n|n.checked_add(u64::from(self.directory_read.as_ref().is_some_and(|r|!r.drained())))).and_then(|n|n.checked_add(u64::from(self.f06_review.as_ref().is_some_and(|r|!r.drained())))).ok_or(20)?;
  retained_inventory_count(facts,rust_children,self.uncertain)
 }
 fn close(&mut self)->Result<(),i32>{
  if self.close_selected{return if self.cleanly_drained(){Ok(())}else{Err(if self.first!=0{self.first}else{16})}}
  // Drain the exact F06 review before releasing its Source and actorHold.
  let f06_error=if let Some(review)=self.f06_review.as_mut(){let result=review.close();if !review.drained(){return Err(result.err().unwrap_or(BUSY))}result.err()}else{None};
  if let Some(code)=f06_error{self.observe(code);}
  // Drain this SAME protected read child before considering Source closure.
  // A consumed child may report its original failure; adopt its actual lifetime
  // independently and never reacquire a replacement read/nonce to clean up.
  let read_error=if let Some(read)=self.directory_read.as_mut(){let result=read.close();if !read.drained(){return Err(result.err().unwrap_or(BUSY))}result.err()}else{None};
  if let Some(code)=read_error{self.observe(code);}
  let mut history_error=0;for history in &mut self.prekey_claim_histories{if let Err(code)=history.close(){if history_error==0{history_error=code}}}
  if history_error!=0{self.observe(history_error);}
  if self.prekey_claim_histories.iter().any(|h|!h.drained()){return Err(if history_error!=0{history_error}else{BUSY})}
  // Drain SAME partial proof owners before the parent Source; never reacquire
  // a Source or silently discard outputs/first cause to make cleanup succeed.
  let mut proof_error=0;for proof in &mut self.prekey_proofs{if let Err(code)=proof.close(){if proof_error==0{proof_error=code}}}
  for proof in &mut self.prekey_read_proofs{if let Err(code)=proof.close(){if proof_error==0{proof_error=code}}}
  if proof_error!=0{self.uncertain=true;self.observe(proof_error);}
  if self.prekey_proofs.iter().any(|p|!p.drained())||self.prekey_read_proofs.iter().any(|p|!p.drained()){return Err(if proof_error!=0{proof_error}else{BUSY})}
  if self.records.as_ref().is_some_and(|r|!r.drained())||self.originals.as_ref().is_some_and(|o|!o.drained()){return Err(BUSY)}
  let facts=self.inventory()?;
  if facts.active!=0||facts.transaction_children!=0{return Err(BUSY)}
  if self.raw.is_null(){return if self.cleanly_drained(){Ok(())}else{Err(if self.first!=0{self.first}else{16})}}
  // Mark once BEFORE C. Never repeat close to turn NULL+UNKNOWN into OK.
  self.close_selected=true;let original=self.raw;let mut facts=SourceInventory::default();
  let status=unsafe{veil_private_product_source_close_observe_v1(&mut self.raw,&mut facts)};
  if !self.raw.is_null()&&self.raw!=original{std::process::abort()}
  match facts.checked(true){Ok(facts)=>{self.uncertain|=facts.unknown!=0;self.inventory=Some(facts);if facts.first_cause!=0{self.observe(facts.first_cause);}},Err(code)=>{self.uncertain=true;return Err(self.observe(code));}}
  if status!=0{return Err(self.observe(status))}
  if !self.cleanly_drained(){self.uncertain=true;return Err(self.observe(PANIC_RETAINED))}
  // Cleanup success is not business success and does not clear first cause.
  Ok(())
 }
 fn cleanly_drained(&self)->bool{self.raw.is_null()&&!self.uncertain&&self.prekey_proofs.iter().all(|p|p.drained())&&self.prekey_read_proofs.iter().all(|p|p.drained())&&self.prekey_claim_histories.iter().all(|p|p.drained())&&self.records.as_ref().is_none_or(|r|r.drained())&&self.originals.as_ref().is_none_or(|o|o.drained())&&self.directory_read.as_ref().is_none_or(|r|r.drained())&&self.f06_review.as_ref().is_none_or(|r|r.drained())&&self.inventory.is_some_and(|i|i.drained==1&&i.unknown==0&&i.registered==0&&i.active==0&&i.transaction_children==0&&i.root_retained==0&&i.context_retained==0)}

}
fn retained_inventory_count(facts:SourceInventory,rust_children:u64,uncertain:bool)->Result<i64,i32>{
 // C and Rust may report the same owning children. Never double-count those,
 // but never lose Rust-retained partials which C has not yet reported.
 let count=facts.transaction_children.max(rust_children)
  .checked_add(u64::from(facts.active!=0)).and_then(|n|n.checked_add(u64::from(facts.unknown!=0||uncertain))).ok_or(20)?;
 if count>4096{return Err(20)}Ok(count as i64)
}
impl Drop for SourceOwner{fn drop(&mut self){if !self.raw.is_null()||self.prekey_proofs.iter().any(|p|!p.drained())||self.prekey_read_proofs.iter().any(|p|!p.drained())||self.prekey_claim_histories.iter().any(|p|!p.drained())||self.originals.as_ref().is_some_and(|o|!o.drained())||self.directory_read.as_ref().is_some_and(|r|!r.drained())||self.f06_review.as_ref().is_some_and(|r|!r.drained()){std::process::abort()}}}
struct Active;
impl Drop for Active{fn drop(&mut self){LOCAL_EXECUTING.with(|v|v.set(false));}}
fn enter()->Result<Active,i32>{thread_check(false)?;LOCAL_EXECUTING.with(|v|v.set(true));Ok(Active)}
fn device_error(error:crate::staging::platform::SourceOwnerError)->i32{
 use crate::staging::platform::SourceOwnerError as E;
 match error{E::Required=>4,E::Unknown=>16,E::Thread=>WRONG_THREAD,E::Association=>19,E::Capacity=>20,E::AbiInvariant=>PANIC_RETAINED,E::Foreign(_)=>16}
}
fn acquire()->Result<(i64,i32),i32>{
 let _active=enter()?;
 LOCAL.with(|cell|{
  let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;let owner=local.as_mut().ok_or(NOT_OPEN)?;
  let status=owner_status(owner);if status!=0{return Err(status)}
  // Refuse duplicates BEFORE any native callback or state change. An existing
  // successful/uncertain source belongs to its original caller, not this call.
  if owner.source_owner.is_some(){return Err(DUPLICATE)}
  if owner.accepted_device.is_none()&&owner.message_session.is_none(){return Err(4)}
  owner.source_owner=Some(std::rc::Rc::new(RefCell::new(SourceOwner::pending())));
  let LocalOwner{accepted_device,message_session,source_owner,..}=owner;
  let mut held=source_owner.as_ref().expect("installed private Source slot").try_borrow_mut().map_err(|_|BUSY)?;
  let slot=&mut *held;
  // The actual C output points DIRECTLY into the installed owning slot. C
  // publishes a partial before late callbacks; no fallible Java publication or
  // temporary output owner can drop the original reference on a refusal.
  let call=|root,original,binding|unsafe{veil_private_product_source_acquire_v1(root,original,binding,&mut slot.raw)};
  let result=if let Some(device)=accepted_device.as_ref(){device.with_product_source_originals(call)}
   else{message_session.as_ref().ok_or(4)?.with_product_source_originals(call)};
  let status=match result{Ok(code)=>code,Err(error)=>device_error(error)};
  if slot.raw.is_null(){drop(held);*source_owner=None;return Err(if status==0{PANIC_RETAINED}else{status})}
  let address=slot.raw as usize;
  if address>i64::MAX as usize{slot.observe(20);return Err(20)}
  slot.id=address as i64;
  if status!=0{slot.uncertain|=status==16||status==PANIC_RETAINED;slot.observe(status);return Ok((slot.id,status))}
  // Ownership is installed before this independently fallible current fence.
  let status=slot.current().err().unwrap_or(0);
  if status!=0{return Ok((slot.id,status))}
  let account=if let Some(device)=accepted_device.as_ref(){device.product_account_label()}
   else{message_session.as_ref().ok_or(4)?.product_account_label()};
  match account{Ok(account)=>slot.account=Some(account),Err(error)=>{let code=device_error(error);slot.observe(code);return Ok((slot.id,code))}}
  let status=slot.current().err().unwrap_or(0);Ok((slot.id,status))
 })
}
fn with_source<T>(id:i64,cleanup:bool,call:impl FnOnce(&mut SourceOwner)->Result<T,i32>)->Result<T,i32>{
 let _active=enter()?;
 let source=LOCAL.with(|cell|{let local=cell.try_borrow().map_err(|_|BUSY)?;let owner=local.as_ref().ok_or(NOT_OPEN)?;
  if !cleanup{let code=owner_status(owner);if code!=0{return Err(code)}}
  Ok(std::rc::Rc::clone(owner.source_owner.as_ref().ok_or(4)?))
 })?;
 // Keep the SAME Source slot in LOCAL, but release its controller borrow
 // before C/Java callbacks borrow the physical key owner for a fresh policy.
 let mut source=source.try_borrow_mut().map_err(|_|BUSY)?;source.recognize(id)?;call(&mut source)
}
unsafe fn acquire_jni(env_raw:*mut jni::sys::JNIEnv,out_raw:jni::sys::jlongArray)->Result<(),i32>{
 if env_raw.is_null()||out_raw.is_null(){return Err(32)}
 let mut unowned=unsafe{jni::EnvUnowned::from_raw(env_raw)};
 match unowned.with_env_no_catch(|env|->jni::errors::Result<Result<(),i32>>{
  if env.exception_check(){return Ok(Err(32))}
  let out=unsafe{JLongArray::from_raw(env,out_raw)};
  if env.get_array_length(&out)?!=1{return Ok(Err(32))}
  let mut existing=[0i64;1];env.get_long_array_region(&out,0,&mut existing)?;
  if existing[0]!=0{return Ok(Err(32))}
  let(id,status)=match acquire(){Ok(v)=>v,Err(code)=>return Ok(Err(code))};
  // If Java throws, the genuine returned C owner remains in LOCAL unchanged.
  env.set_long_array_region(&out,0,&[id])?;
  Ok(if status==0{Ok(())}else{Err(status)})
 }).into_outcome(){jni::Outcome::Ok(v)=>v,jni::Outcome::Err(_)=>Err(32),jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
}
/// Interface-shape DATA only. Version 2 neither acquires a Source nor grants
/// account/device/session/record rights; every operation retains its own gates.
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_abiVersion(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass)->i32{boundary(||2)}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_acquireOriginal(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,out:jni::sys::jlongArray)->i32{
 boundary(||unsafe{acquire_jni(e,out)}.map(|_|0).unwrap_or_else(|code|code))
}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_current(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,id:i64)->i32{
 boundary(||with_source(id,false,|source|source.current()).map(|_|0).unwrap_or_else(|code|code))
}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_identity(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,id:i64)->jni::sys::jobjectArray{
 let mut array=std::ptr::null_mut();
 let code=boundary(||{
  if e.is_null(){return 32}
  with_source(id,false,|source|{
   source.current()?;
   let account=source.account.as_ref().ok_or(4)?;
   // Initial labels are the actual signed stable account identifier. This
   // creates neither an identity algorithm nor an invented profile name.
   let labels=[account.clone(),account.clone(),account.clone()];
   array=unsafe{records::java_strings(e,&labels)}?;
   source.current()?;Ok(())
  }).map(|_|0).unwrap_or_else(|e|e)
 });
 if code==0{array}else{unsafe{records::throw_refusal(e,code)};std::ptr::null_mut()}
}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_retainedWork(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,id:i64)->i64{
 let mut count=0i64;
 let code=boundary(||match with_source(id,true,|source|source.retained_work()){Ok(value)=>{count=value;0},Err(code)=>code});
 if code==0{count}else{-i64::from(if code>0{code}else{32})}
}
// Same private ABI2 family; adding this does not advertise whole-Source2.
// Output is inventory ONLY, never business/identity/crypto authorization.
unsafe fn cleanup_inventory_jni(raw:*mut jni::sys::JNIEnv,id:i64,out:jni::sys::jlongArray)->Result<(),i32>{
 if raw.is_null()||out.is_null(){return Err(32)}
 let mut unowned=unsafe{jni::EnvUnowned::from_raw(raw)};
 match unowned.with_env_no_catch(|env|->jni::errors::Result<Result<(),i32>>{
  if env.exception_check(){return Ok(Err(32))}
  let out=unsafe{JLongArray::from_raw(env,out)};
  if env.get_array_length(&out)?!=11{return Ok(Err(32))}
  let mut previous=[0i64;11];env.get_long_array_region(&out,0,&mut previous)?;
  if previous.iter().any(|v|*v!=0){return Ok(Err(32))}
  let values=match with_source(id,true,|owner|{
   let facts=owner.inventory()?;
   let children=i64::try_from(facts.transaction_children).map_err(|_|20)?;
   Ok([i64::from(facts.registered),i64::from(facts.same_thread),i64::from(facts.active),i64::from(facts.unknown),children,i64::from(facts.first_cause),i64::from(facts.root_retained),i64::from(facts.context_retained),i64::from(facts.drained),i64::from(owner.records.as_ref().is_some_and(|r|!r.drained())),i64::from(owner.uncertain)])
  }){Ok(values)=>values,Err(code)=>return Ok(Err(code))};
  // Original C report is already retained if Java publication throws.
  env.set_long_array_region(&out,0,&values)?;Ok(Ok(()))
 }).into_outcome(){jni::Outcome::Ok(v)=>v,jni::Outcome::Err(_)=>Err(32),jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_cleanupInventory(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,id:i64,out:jni::sys::jlongArray)->i32{
 boundary(||unsafe{cleanup_inventory_jni(e,id,out)}.map(|_|0).unwrap_or_else(|e|e))
}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_close(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,id:i64)->i32{
 boundary(||{
  let result=with_source(id,true,|source|source.close());
  if result.is_ok(){LOCAL.with(|cell|{if let Ok(mut local)=cell.try_borrow_mut(){if let Some(owner)=local.as_mut(){owner.source_owner=None;}}});}
  result.map(|_|0).unwrap_or_else(|code|code)
 })
}

#[cfg(test)]mod tests{
 use super::*;
 #[test]fn cached_account_label_alone_never_creates_a_source_or_permission(){
  let mut owner=SourceOwner::pending();owner.account=Some("PUBLIC-NOT-ADMITTED".into());
  assert_eq!(owner.current(),Err(4));assert!(owner.raw.is_null());
  assert!(owner.records.is_none());
 }
 fn closed_inventory(unknown:u32)->SourceInventory{SourceInventory{version:1,size:48,registered:0,same_thread:1,active:0,unknown,transaction_children:0,first_cause:if unknown==1{7}else{0},root_retained:0,context_retained:0,drained:1}}
 #[test]fn source_inventory_registered_empty_is_not_drained_or_authority(){
  let value=SourceInventory{version:1,size:48,registered:1,same_thread:1,root_retained:1,context_retained:1,..SourceInventory::default()};
  assert!(value.checked(false).is_ok());assert_eq!(value.drained,0);
  assert!(SourceInventory{drained:1,..value}.checked(true).is_err());
  let mut owner=SourceOwner::pending();owner.inventory=Some(value);assert_eq!(owner.current(),Err(4));
 }
 #[test]fn rust_retained_originals_are_not_hidden_by_empty_c_inventory(){
  let facts=closed_inventory(0);
  assert_eq!(retained_inventory_count(facts,3,false),Ok(3));
  assert_eq!(retained_inventory_count(SourceInventory{transaction_children:7,..facts},3,false),Ok(7));
  assert_eq!(retained_inventory_count(SourceInventory{active:1,..facts},4096,false),Err(20));
  assert_eq!(retained_inventory_count(facts,u64::MAX,false),Err(20));
  assert_eq!(retained_inventory_count(facts,0,true),Ok(1));
 }
 #[test]fn source_inventory_never_truncates_children_to_a_clean_zero(){
  let mut owner=SourceOwner::pending();owner.inventory=Some(SourceInventory{version:1,size:48,registered:1,same_thread:1,transaction_children:1u64<<32,..SourceInventory::default()});
  assert_eq!(owner.retained_work(),Err(20));assert_eq!(owner.inventory.unwrap().transaction_children,1u64<<32);
 }
 #[test]fn source_null_unknown_drained_preserves_first_and_never_recloses(){
  let mut owner=SourceOwner::pending();owner.first=7;owner.uncertain=true;owner.close_selected=true;owner.inventory=Some(closed_inventory(1));
  for _ in 0..2{assert_eq!(owner.close(),Err(7));assert_eq!(owner.first,7);assert_eq!(owner.retained_work(),Ok(1));}
  assert!(owner.raw.is_null());assert!(!owner.cleanly_drained());
 }
 #[test]fn clean_inventory_cleanup_keeps_original_denial_without_business_permission(){
  let mut owner=SourceOwner::pending();owner.first=5;owner.close_selected=true;owner.inventory=Some(closed_inventory(0));
  assert!(owner.cleanly_drained());assert_eq!(owner.retained_work(),Ok(0));assert_eq!(owner.close(),Ok(()));assert_eq!(owner.first,5);
  assert_eq!(owner.current(),Err(5));
 }
 // Production binds one worker for the lifetime of the APP PROCESS. Rust
 // libtest creates a new worker per test even with --test-threads=1. Exercise
 // each app lifecycle in an actual fresh process, never by resetting its
 // production owner-thread/UNKNOWN guards or fabricating a successful close.
 fn isolated_case(name:&str,run:impl FnOnce()){
  let path=module_path!();let group=path.split_once("::").map(|(_,rest)|rest).unwrap_or(path);
  let exact=format!("{group}::{name}");
  const MARKER:&str="YNX_PRIVATE_SOURCE_JNI_TEST_PROCESS";
  if std::env::var(MARKER).ok().as_deref()==Some(exact.as_str()){run();return}
  let output=std::process::Command::new(std::env::current_exe().unwrap())
   .args([exact.as_str(),"--exact","--test-threads=1","--nocapture"]).env(MARKER,&exact).output().unwrap();
  let stdout=String::from_utf8_lossy(&output.stdout);
  assert!(output.status.success()&&stdout.contains("running 1 test")&&stdout.contains("1 passed;"),
   "exact fresh app process {exact}: {}\n{}\n{}",output.status,stdout,String::from_utf8_lossy(&output.stderr));
 }

 #[test]fn source_jni_acquisition_requires_actual_accepted_owner_not_status_or_projection(){isolated_case("source_jni_acquisition_requires_actual_accepted_owner_not_status_or_projection",||{std::thread::spawn(||{
  assert_eq!(acquire(),Err(NOT_OPEN));assert_eq!(open(),1);
  assert_eq!(acquire(),Err(1));LOCAL.with(|cell|cell.borrow_mut().as_mut().unwrap().status=0);
  assert_eq!(acquire(),Err(4));assert!(LOCAL.with(|cell|cell.borrow().as_ref().unwrap().source_owner.is_none()));
  assert!(!LOCAL_EXECUTING.with(|v|v.get()));
 }).join().unwrap();});}
 #[test]fn source_jni_invalid_java_output_does_not_begin_or_replace_an_owner(){std::thread::spawn(||{
  assert_eq!(unsafe{acquire_jni(std::ptr::null_mut(),std::ptr::null_mut())},Err(32));
  assert!(LOCAL.with(|cell|cell.borrow().is_none()));
 }).join().unwrap();}
 #[test]fn source_jni_duplicate_keeps_the_exact_existing_slot_and_first_cause(){isolated_case("source_jni_duplicate_keeps_the_exact_existing_slot_and_first_cause",||{std::thread::spawn(||{
  assert_eq!(open(),1);
  // Inventory-only refusal fixture; null native root never grants current.
  let held=std::rc::Rc::new(RefCell::new(SourceOwner{raw:std::ptr::null_mut(),id:7,first:16,records:None,record_history:Vec::new(),next_record_id:0,inventory:None,close_selected:false,uncertain:false,account:None,courier:None,courier_install:None,originals:None,next_original_id:0,prekey_proofs:Vec::new(),prekey_read_proofs:Vec::new(),prekey_reads:Vec::new(),prekey_requests:Vec::new(),prekey_claim_histories:Vec::new(),directory_read:None,f06_review:None}));
  LOCAL.with(|cell|{let mut local=cell.borrow_mut();let owner=local.as_mut().unwrap();owner.status=0;owner.source_owner=Some(held.clone());});
  assert_eq!(acquire(),Err(DUPLICATE));
  LOCAL.with(|cell|assert!(std::rc::Rc::ptr_eq(cell.borrow().as_ref().unwrap().source_owner.as_ref().unwrap(),&held)));
  assert_eq!(held.borrow().id,7);assert_eq!(held.borrow().first,16);assert!(held.borrow().raw.is_null());
 }).join().unwrap();});}
 #[test]fn source_jni_callback_can_borrow_its_controller_without_replacing_the_source(){isolated_case("source_jni_callback_can_borrow_its_controller_without_replacing_the_source",||{std::thread::spawn(||{
  assert_eq!(open(),1);
  let held=std::rc::Rc::new(RefCell::new(SourceOwner{raw:std::ptr::null_mut(),id:8,first:4,records:None,record_history:Vec::new(),next_record_id:0,inventory:None,close_selected:false,uncertain:false,account:None,courier:None,courier_install:None,originals:None,next_original_id:0,prekey_proofs:Vec::new(),prekey_read_proofs:Vec::new(),prekey_reads:Vec::new(),prekey_requests:Vec::new(),prekey_claim_histories:Vec::new(),directory_read:None,f06_review:None}));
  LOCAL.with(|cell|{let mut local=cell.borrow_mut();let owner=local.as_mut().unwrap();owner.status=0;owner.source_owner=Some(held.clone());});
  // Test only the callback/borrow boundary, not native source readiness.
  assert_eq!(with_source(8,false,|source|{
   assert!(LOCAL.with(|cell|cell.try_borrow_mut().is_ok()));
   assert_eq!(source.current(),Err(4));Ok(())
  }),Ok(()));
  assert_eq!(held.borrow().id,8);assert_eq!(held.borrow().first,4);
 }).join().unwrap();});}
}
