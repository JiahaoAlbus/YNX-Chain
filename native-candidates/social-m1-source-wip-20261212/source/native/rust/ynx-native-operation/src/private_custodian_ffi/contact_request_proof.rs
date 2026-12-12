//! Fixed ongoing Contact device proof with the ACTUAL recovered selected pair.
//! No raw signing API, first-registration guard, DTO-to-grant or retry exists.
//! Every output/partial stays in this owning attempt before late C refusal.
use super::*;
use crate::contact_request_codec::{ContactRequestSnapshot,encode_contact_request};
use std::{ffi::c_void,marker::PhantomData,rc::Rc};
unsafe extern "C"{
 fn veil_private_product_contact_proof_acquire_v1(original:*mut c_void,snapshot:*const ContactRequestSnapshot,out:*mut *mut c_void)->i32;
 fn veil_private_product_contact_proof_signing_query_v1(owner:*mut c_void,snapshot:*mut ContactRequestSnapshot,classic:*mut u8,pq:*mut u8)->i32;
 fn veil_private_product_contact_proof_key_enter_v1(owner:*mut c_void,bit:u32)->i32;
 fn veil_private_product_contact_proof_signature_v1(owner:*mut c_void,bit:u32,bytes:*const u8,n:usize,status:i32)->i32;
 fn veil_private_product_contact_proof_finish_v1(owner:*mut c_void)->i32;
 fn ynx_contact_device_request_query_v1(owner:*mut c_void,snapshot:*mut ContactRequestSnapshot)->i32;
 fn ynx_contact_device_request_close_v1(owner:*mut *mut c_void)->i32;
}
#[derive(Debug)]pub(crate)enum ContactProofCause{
 NativeStore(i32),Controller(i32),Custody(CustodyError),Classic(crate::private_own_key::OwnKeyError),Primitive(i32),Length(usize),Binding,
}
// Only this owning attempt can create an invocation. The controller can borrow
// its actual selected pair synchronously, but cannot choose another frame/bit.
// Crucially NO protected store/current callback runs while that loan is held.
pub(crate)struct ContactKeyInvocation<'a>{
 frame:&'a[u8],classic:&'a[u8;33],pq:&'a[u8;2592],bit:u32,selected:bool,
 output:Option<(Vec<u8>,i32)>,cause:Option<ContactProofCause>,
}
impl ContactKeyInvocation<'_>{
 pub(crate)fn sign_with(&mut self,loan:&mut recovery::RecoveryLoan<'_>)->Result<(),()>{
  if self.selected{return Err(())}self.selected=true;
  let result=(||->Result<(),ContactProofCause>{
   loan.0.current_local().map_err(ContactProofCause::Custody)?;
   // Select the ACTUAL physical owner, never infer FD2 from byte length or
   // accept a legacy readback as fallback for an incomplete initial owner.
   #[cfg(feature="predevice-initial-prekeys-v1")]
   let initial=if loan.0.initial_predevice.is_some()||loan.0.initial_material.is_some(){
    if loan.0.predevice.is_some(){return Err(ContactProofCause::Custody(CustodyError::Phase))}
    let raw=loan.0.initial_registration_proposal_data().map_err(ContactProofCause::Custody)?;
    Some(loan.0.match_stored_registration_proposal(raw).map_err(ContactProofCause::Custody)?)
   }else{None};
   #[cfg(feature="predevice-initial-prekeys-v1")]let legacy=initial.is_none();
   #[cfg(not(feature="predevice-initial-prekeys-v1"))]let legacy=true;
   if legacy&&!loan.0.local_pair_readback_complete().map_err(ContactProofCause::Custody)?{return Err(ContactProofCause::Custody(CustodyError::Phase))}
   self.sign_selected_custody(loan.0.custody.as_mut().ok_or(ContactProofCause::Custody(CustodyError::Phase))?)?;
   // Keep any produced primitive output in this original invocation before
   // checking the SAME complete authenticated FD2 proposal/bundle/pair again.
   #[cfg(feature="predevice-initial-prekeys-v1")]
   if let Some(before)=initial{
    let raw=loan.0.initial_registration_proposal_data().map_err(ContactProofCause::Custody)?;
    let after=loan.0.match_stored_registration_proposal(raw).map_err(ContactProofCause::Custody)?;
    if before.raw()!=after.raw()||before.classic()!=after.classic()||before.pq()!=after.pq(){return Err(ContactProofCause::Binding)}
   }
   loan.0.current_local().map_err(ContactProofCause::Custody)
  })();self.retain_result(result)
 }
 #[cfg(feature="predevice-cold-v1")]
 pub(crate)fn sign_with_cold(&mut self,cold:&mut ColdRecovery)->Result<(),()>{
  if self.selected{return Err(())}self.selected=true;
  let result=cold.sign_contact_invocation(self);
  self.retain_result(result)
 }
 fn retain_result(&mut self,result:Result<(),ContactProofCause>)->Result<(),()>{
  match result{Ok(())=>Ok(()),Err(cause)=>{if self.cause.is_none(){self.cause=Some(cause)}Err(())}}
 }
 // Fixed codec/purpose/bit only: both existing warm and independent cold
 // callers enter this same physical pair primitive. Partial output is owned
 // before every late failure and may not be retried or discarded.
 pub(in crate::private_custodian_ffi)fn sign_selected_custody(&mut self,custody:&mut NativeOwnKeyCustody)->Result<(),ContactProofCause>{
   custody.live().map_err(ContactProofCause::Custody)?;
   if custody.pq.is_null()||custody.platform.is_null(){return Err(ContactProofCause::Custody(CustodyError::Phase))}
   let pair_classic:[u8;33]=custody.classic.as_ref().ok_or(ContactProofCause::Custody(CustodyError::Phase))?.public_identity().serialize().as_ref().try_into().map_err(|_|ContactProofCause::Binding)?;
   let mut pair_pq=[0;2592];let code=unsafe{veil_own_public(custody.pq,pair_pq.as_mut_ptr())};
   if code!=0{return Err(ContactProofCause::Primitive(code))}
   custody.live().map_err(ContactProofCause::Custody)?;
   if pair_classic!=custody.binding.classic||pair_pq!=custody.pq_public||&pair_classic!=self.classic||&pair_pq!=self.pq{return Err(ContactProofCause::Binding)}
   if self.bit>1{return Err(ContactProofCause::Binding)}
   if self.bit==0{
    let key=custody.classic.as_ref().ok_or(ContactProofCause::Custody(CustodyError::Phase))?;
    match key.sign_pair_transcript(self.frame){
     Ok(bytes)=>self.output=Some((bytes.into_vec(),0)),
     Err(e)=>{self.output=Some((Vec::new(),-1));custody.unknown=true;return Err(ContactProofCause::Classic(e))},
    }
   }else{
    let mut bytes=vec![0;4627];let mut written=0;
    let code=unsafe{veil_own_sign_public_proof(custody.pq,self.frame.as_ptr(),self.frame.len(),bytes.as_mut_ptr(),&mut written)};
    if written<=bytes.len(){bytes.truncate(written)}
    let status=if code!=0{code}else if written!=4627{-2}else{0};
    self.output=Some((bytes,status));
    if code!=0{custody.unknown=true;return Err(ContactProofCause::Primitive(code))}
    if written!=4627{custody.unknown=true;return Err(ContactProofCause::Length(written))}
   }
   custody.live().map_err(ContactProofCause::Custody)?;Ok(())
 }
}
pub(crate)struct ContactDeviceProofAttempt{
 raw:*mut c_void,ambiguous_returned:*mut c_void,selected:bool,close_selected:bool,first:Option<ContactProofCause>,snapshot:Option<ContactRequestSnapshot>,
 classic:Vec<u8>,pq:Vec<u8>,local:PhantomData<Rc<()>>,
}
pub(crate)struct ContactProofAcquisition{pub(crate)attempt:Option<ContactDeviceProofAttempt>,pub(crate)status:i32}
// Called ONLY by the normal native original owner on its same controller worker.
// The returned partial MUST be installed before status/late-current handling.
pub(crate)fn acquire(original:*mut c_void,snapshot:&ContactRequestSnapshot)->ContactProofAcquisition{
 let mut raw=std::ptr::null_mut();let code=unsafe{veil_private_product_contact_proof_acquire_v1(original,snapshot,&mut raw)};
 let status=if code==0&&raw.is_null(){8}else{code};
 let attempt=if raw.is_null(){None}else{Some(ContactDeviceProofAttempt{raw,ambiguous_returned:std::ptr::null_mut(),selected:false,close_selected:false,first:if status!=0{Some(ContactProofCause::NativeStore(status))}else{None},snapshot:None,classic:Vec::new(),pq:Vec::new(),local:PhantomData})};
 ContactProofAcquisition{attempt,status}
}
impl ContactDeviceProofAttempt{
 fn fail(&mut self,cause:ContactProofCause)->i32{if self.first.is_none(){self.first=Some(cause)}8}
 pub(crate)fn first_cause(&self)->Option<&ContactProofCause>{self.first.as_ref()}
 pub(crate)fn drained(&self)->bool{self.raw.is_null()&&self.ambiguous_returned.is_null()}
 fn signing_original(&mut self)->Result<(ContactRequestSnapshot,[u8;33],[u8;2592]),i32>{
  if self.first.is_some()||self.raw.is_null(){return Err(8)}
  let mut snapshot=ContactRequestSnapshot::default();let mut classic=[0;33];let mut pq=[0;2592];
  let code=unsafe{veil_private_product_contact_proof_signing_query_v1(self.raw,&mut snapshot,classic.as_mut_ptr(),pq.as_mut_ptr())};
  if code!=0{return Err(self.fail(ContactProofCause::NativeStore(code)))}
  if self.snapshot.as_ref().is_some_and(|s|s!=&snapshot){return Err(self.fail(ContactProofCause::Binding))}
  self.snapshot=Some(snapshot.clone());Ok((snapshot,classic,pq))
 }
 pub(crate)fn sign_once(&mut self,mut with_key:impl FnMut(&mut ContactKeyInvocation<'_>)->Result<(),i32>)->Result<(),i32>{
  // Duplicate refusal comes before any native callback or mutation of success.
  if self.selected{return Err(9)}self.selected=true;
  let(snapshot,expected_classic,expected_pq)=self.signing_original()?;
  let frame=encode_contact_request(&snapshot).map_err(|_|self.fail(ContactProofCause::Binding))?;
  for bit in 0..2u32{
   let(_,current_classic,current_pq)=self.signing_original()?;
   if current_classic!=expected_classic||current_pq!=expected_pq{return Err(self.fail(ContactProofCause::Binding))}
   // Storage may borrow the SAME controller. Complete its actual protected
   // WRITE4/end/close/READ3 before borrowing the device keys, never under a loan.
   let entered=unsafe{veil_private_product_contact_proof_key_enter_v1(self.raw,bit)};
   if entered!=0{return Err(self.fail(ContactProofCause::NativeStore(entered)))}
   self.signing_original()?;
   let mut invocation=ContactKeyInvocation{frame:&frame,classic:&expected_classic,pq:&expected_pq,bit,selected:false,output:None,cause:None};
   let dispatched=with_key(&mut invocation);
   // The callback has returned: its controller/RecoveryLoan borrow MUST be gone
   // before C current or signature persistence re-enters the protected store.
   let mut failed=false;
   if let Some(cause)=invocation.cause.take(){self.fail(cause);failed=true}
   if let Err(code)=dispatched{self.fail(ContactProofCause::Controller(code));failed=true}
   if !invocation.selected||invocation.output.is_none(){self.fail(ContactProofCause::Binding);failed=true}
   let(mut bytes,mut primitive_status)=invocation.output.take().unwrap_or_else(||(Vec::new(),-3));
   if failed&&primitive_status==0{primitive_status=-3}
   let held=if bit==0{&mut self.classic}else{&mut self.pq};std::mem::swap(held,&mut bytes);
   let held=if bit==0{&self.classic}else{&self.pq};
   let saved=unsafe{veil_private_product_contact_proof_signature_v1(self.raw,bit,held.as_ptr(),held.len(),primitive_status)};
   if saved!=0||primitive_status!=0{if saved!=0{self.fail(ContactProofCause::NativeStore(saved));}return Err(8)}
   self.signing_original()?;
  }
  let code=unsafe{veil_private_product_contact_proof_finish_v1(self.raw)};
  if code!=0{return Err(self.fail(ContactProofCause::NativeStore(code)))}
  let mut observed=ContactRequestSnapshot::default();let code=unsafe{ynx_contact_device_request_query_v1(self.raw,&mut observed)};
  if code!=0{return Err(self.fail(ContactProofCause::NativeStore(code)))}
  if observed!=snapshot||self.classic.len()!=64||self.pq.len()!=4627{return Err(self.fail(ContactProofCause::Binding))}
  Ok(())
 }
 // Same owning borrow; no serializable pointer crosses HTTP. Normal transport
 // sends only fixed snapshot + actual public signatures. A server must create
 // its OWN independently verified current owner, not accept this process address.
 pub(crate)fn with_current_proof<R>(&mut self,run:impl FnOnce(&ContactRequestSnapshot,&[u8],&[u8])->R)->Result<R,(i32,Option<R>)>{
  if self.first.is_some()||self.raw.is_null()||self.classic.len()!=64||self.pq.len()!=4627{return Err((8,None))}
  let mut snapshot=ContactRequestSnapshot::default();let code=unsafe{ynx_contact_device_request_query_v1(self.raw,&mut snapshot)};
  if code!=0{return Err((self.fail(ContactProofCause::NativeStore(code)),None))}
  if self.snapshot.as_ref()!=Some(&snapshot){return Err((self.fail(ContactProofCause::Binding),None))}
  let result=run(&snapshot,&self.classic,&self.pq);
  let mut after=ContactRequestSnapshot::default();let code=unsafe{ynx_contact_device_request_query_v1(self.raw,&mut after)};
  if code!=0{return Err((self.fail(ContactProofCause::NativeStore(code)),Some(result)))}
  if after!=snapshot{return Err((self.fail(ContactProofCause::Binding),Some(result)))}Ok(result)
 }
 pub(crate)fn close(&mut self)->Result<(),i32>{
  if self.drained(){return if self.first.is_some(){Err(8)}else{Ok(())}}
  if self.close_selected{return Err(8)}self.close_selected=true;
  let original=self.raw;let code=unsafe{ynx_contact_device_request_close_v1(&mut self.raw)};
  if !self.raw.is_null()&&self.raw!=original{
   // Both original and returned physical identities remain outstanding.
   self.ambiguous_returned=self.raw;self.raw=original;return Err(self.fail(ContactProofCause::NativeStore(code)))
  }
  if code!=0{return Err(self.fail(ContactProofCause::NativeStore(code)))}
  if !self.raw.is_null(){return Err(self.fail(ContactProofCause::NativeStore(0)))}
  if self.first.is_some(){Err(8)}else{Ok(())}
 }
}
impl Drop for ContactDeviceProofAttempt{fn drop(&mut self){if !self.drained(){std::process::abort()}}}
