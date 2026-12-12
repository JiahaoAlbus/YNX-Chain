//! Contact-only held protected pair, distinct from Message/Directory owners.
//! Construction requires genuine held request + independent Contact-native
//! sealed mapping. Sign receives ONLY Main's unforgeable fixed KeyGuard.
use super::*;
use super::super::{InfrastructurePair,SourcePqRecord,SourceClassicRecord,Binding};
use crate::private_own_key::SerializedClassicOwnKey;
use zeroize::Zeroizing;
use std::{ffi::CStr,marker::PhantomData};
use std::mem::ManuallyDrop;
unsafe extern "C"{
 fn ynx_source_contact_sealed_open_raw(request:*mut c_void,role:u32,source:*const u8,input:*const super::super::MessageSealedRawInput,out:*mut *mut super::super::SealedLauncher)->i32;
}
pub(crate)struct ContactCustodyPair{pair:ManuallyDrop<InfrastructurePair>,request:Rc<RefCell<Held>>,first:Option<SourceError>,close_result:Option<Result<(),SourceError>>,child:bool,ambiguous_pq:*mut std::ffi::c_void,ambiguous_wrapping:*mut std::ffi::c_void,ambiguous_sealed:*mut std::ffi::c_void}
impl ContactCustodyPair{
 pub(crate)fn matches_contact_request(&self,request:&ContactRequestCustody,role:SourceRole)->bool{
  Rc::ptr_eq(&self.request,&request.held)&&self.pair.role==role&&self.pair.thread==thread::current().id()
 }
 fn resources_physically_closed(&self)->bool{self.pair.pq.is_null()&&self.pair.wrapping.is_null()&&self.pair.sealed.is_null()&&self.pair.classic.is_none()&&self.pair.role_guard.is_none()&&self.pair.attempt.is_none()&&self.ambiguous_pq.is_null()&&self.ambiguous_wrapping.is_null()&&self.ambiguous_sealed.is_null()}
 fn join_closed_child(&mut self)->Result<(),SourceError>{
  if self.child&&self.resources_physically_closed(){let mut h=self.request.try_borrow_mut().map_err(|_|SourceError::Unknown)?;h.children=h.children.checked_sub(1).ok_or(SourceError::Unknown)?;self.child=false;}Ok(())
 }
 pub(crate)fn contact_physical_closed(&self)->bool{
  self.pair.thread==thread::current().id()&&self.close_result.is_some()&&!self.child&&self.resources_physically_closed()
 }
 pub(crate)fn open(request:&mut ContactRequestCustody,role:SourceRole,alias:&CStr,generation:u64,q:&SourcePqRecord,c:&SourceClassicRecord,raw:&super::super::MessageSealedRawInput)->Result<Self,(SourceError,Self)>{
  let pair=InfrastructurePair{classic:None,pq:std::ptr::null_mut(),wrapping:std::ptr::null_mut(),sealed:std::ptr::null_mut(),role,custodian:Vec::new(),thread:thread::current().id(),used:false,unknown:false,local:PhantomData,expected:None,attempt:None,role_guard:None};
  let mut out=Self{pair:ManuallyDrop::new(pair),request:Rc::clone(&request.held),first:None,close_result:None,child:false,ambiguous_pq:std::ptr::null_mut(),ambiguous_wrapping:std::ptr::null_mut(),ambiguous_sealed:std::ptr::null_mut()};
  let result=(||{
   let role_id=match role{SourceRole::Issuer=>1,SourceRole::Anchor=>2};
   let(source,expected_source)={let mut h=out.request.try_borrow_mut().map_err(|_|SourceError::Unknown)?;h.current()?;
    if h.pair_mask&(1u8<<role_id)!=0{return Err(SourceError::Pair)}
    h.pair_mask|=1u8<<role_id;h.children=h.children.checked_add(1).ok_or(SourceError::Bounds)?;out.child=true;(Rc::clone(&h.source),h.expected[3])};
   if generation==0||alias.to_bytes().is_empty()||alias.to_bytes().len()>512{return Err(SourceError::Bounds)}
   let(custodian,classic,pq)=source.custody_public_binding(role_id).map_err(|_|SourceError::Pair)?;out.pair.custodian=custodian.to_vec();
   let rc=unsafe{ynx_source_contact_sealed_open_raw(request.opaque(),role_id as u32,expected_source.as_ptr(),raw,&mut out.pair.sealed)};
   // Native publishes same partial even on error. Never discard/reopen.
   if rc!=0{return Err(SourceError::Foreign(rc))}if out.pair.sealed.is_null(){return Err(SourceError::Unknown)}
   out.request.try_borrow_mut().map_err(|_|SourceError::Unknown)?.current()?;
   let rc=unsafe{super::super::ynx_source_sealed_role_wrapping_open(out.pair.sealed,&mut out.pair.wrapping)};
   if rc!=0{return Err(SourceError::Foreign(rc))}
   let mut association=b"YNX/SOCIAL/INFRASTRUCTURE/V1\0".to_vec();association.push(role_id);association.extend((custodian.len()as u32).to_be_bytes());association.extend(custodian);
   let binding=Binding{alias:alias.as_ptr(),generation,classic:classic.as_ptr(),association:association.as_ptr(),association_size:association.len()};
   let mut clear=Zeroizing::new(vec![0;256]);let mut written=0;
   let rc=unsafe{super::super::ynx_source_reload_records(out.pair.wrapping,&binding,pq.as_ptr(),q,c,clear.as_mut_ptr(),&mut written,&mut out.pair.pq)};
   if rc!=0{return Err(SourceError::Foreign(rc))}if written==0||written>256{return Err(SourceError::Bounds)}clear.truncate(written);
   let key=SerializedClassicOwnKey::take_native_bytes(clear).and_then(|v|v.reload()).map_err(|_|SourceError::Pair)?;
   if key.public_identity().serialize().as_ref()!=classic{return Err(SourceError::Pair)}out.pair.classic=Some(key);out.pair.expected=Some((classic,pq));out.current()
  })();match result{Ok(())=>Ok(out),Err(e)=>{out.remember(e);Err((e,out))}}
 }
 fn remember(&mut self,e:SourceError)->SourceError{if self.first.is_none(){self.first=Some(e)}self.pair.unknown=true;if let Ok(mut h)=self.request.try_borrow_mut(){h.fail(e);}self.first.unwrap_or(e)}
 pub(crate)fn current(&mut self)->Result<(),SourceError>{
  if let Some(e)=self.first{return Err(e)}if self.close_result.is_some(){return Err(SourceError::Closed)}
  let result=(||{
   self.request.try_borrow_mut().map_err(|_|SourceError::Unknown)?.current()?;
   self.pair.sealed_current()?;if self.pair.pq.is_null()||self.pair.wrapping.is_null()||self.pair.classic.is_none(){return Err(SourceError::Closed)}
   let rc=unsafe{super::super::ynx_source_wrapping_current(self.pair.wrapping)};if rc!=0{return Err(SourceError::Foreign(rc))}
   self.request.try_borrow_mut().map_err(|_|SourceError::Unknown)?.current()
  })();result.map_err(|e|self.remember(e))
 }
 pub(crate)fn sign_contact_guard(&mut self,guard:&mut crate::source_evidence::contact_purpose::producer::KeyGuard<'_,'_>)->(Vec<u8>,Result<(),SourceError>){
  if let Err(e)=self.current(){return(Vec::new(),Err(e))}
  let expected=match self.pair.expected.as_ref(){Some(v)=>v,None=>return(Vec::new(),Err(SourceError::Closed))};
  let(frame,pq)=match guard.claim(self.pair.role,&expected.0,&expected.1){Ok(v)=>v,Err(e)=>return(Vec::new(),Err(e))};
  // Guard construction is private to the real fixed producer. Retain this
  // additional closed frame fence; no raw message/purpose selector is exposed.
  if !contact_frame(frame){return(Vec::new(),Err(self.remember(SourceError::Pair)))}
  if let Err(e)=self.current(){return(Vec::new(),Err(e))}
  let(bytes,mut status)=if pq{
   let mut bytes=vec![0;4627];let mut written=0usize;let rc=unsafe{super::super::veil_own_sign_public_proof(self.pair.pq,frame.as_ptr(),frame.len(),bytes.as_mut_ptr(),&mut written)};
   if written<=bytes.len(){bytes.truncate(written)}
   let status=if rc!=0{Err(SourceError::Foreign(rc))}else if written!=4627{Err(SourceError::Unknown)}else{Ok(())};(bytes,status)
  }else{
   match self.pair.classic.as_ref().ok_or(SourceError::Closed).and_then(|k|k.sign_pair_transcript(frame).map_err(|_|SourceError::Pair)){
    Ok(bytes)=>{let status=if bytes.len()==64{Ok(())}else{Err(SourceError::Unknown)};(bytes.into_vec(),status)},Err(e)=>(Vec::new(),Err(e)),
   }
  };
  if let Err(e)=self.current(){if status.is_ok(){status=Err(e)}}if let Err(e)=status{self.remember(e);}(bytes,status)
 }
 pub(crate)fn close(&mut self)->Result<(),SourceError>{
  if self.pair.thread!=thread::current().id(){return Err(SourceError::Thread)}
  if let Some(result)=self.close_result{let _=self.join_closed_child();return result}
  // This Contact-owned chain is selected once. Each child must confirm its
  // own physical release before a parent is touched. Retained identities on
  // an ABI violation are opaque debt and must never be closed again.
  let result=(||{
   if self.pair.attempt.is_some(){return Err(SourceError::Unknown)}
   if !self.pair.pq.is_null(){
    let original=self.pair.pq;let rc=unsafe{super::super::veil_own_close(&mut self.pair.pq)};
    if !self.pair.pq.is_null()&&self.pair.pq!=original{self.ambiguous_pq=self.pair.pq.cast();self.pair.pq=original;return Err(if rc!=0{SourceError::Foreign(rc)}else{SourceError::Unknown})}
    // veil_own_close returns nonzero without nulling the original slot.
    if rc!=0{if self.pair.pq.is_null(){self.pair.pq=original}return Err(SourceError::Foreign(rc))}
    if !self.pair.pq.is_null(){return Err(SourceError::Unknown)}
   }
   if !self.pair.wrapping.is_null(){
    let original=self.pair.wrapping;let rc=unsafe{super::super::ynx_source_wrapping_close(&mut self.pair.wrapping)};
    if !self.pair.wrapping.is_null()&&self.pair.wrapping!=original{self.ambiguous_wrapping=self.pair.wrapping.cast();self.pair.wrapping=original;return Err(if rc!=0{SourceError::Foreign(rc)}else{SourceError::Unknown})}
    // The wrapping owner only nulls its slot on successful disposal.
    if rc!=0{if self.pair.wrapping.is_null(){self.pair.wrapping=original}return Err(SourceError::Foreign(rc))}
    if !self.pair.wrapping.is_null(){return Err(SourceError::Unknown)}
   }
   // Contact pair construction never installs an unrelated role guard.
   if self.pair.role_guard.is_some(){return Err(SourceError::Unknown)}
   self.pair.classic=None;
   if !self.pair.sealed.is_null(){
    let original=self.pair.sealed;let rc=unsafe{super::super::ynx_source_sealed_role_close(&mut self.pair.sealed)};
    if !self.pair.sealed.is_null()&&self.pair.sealed!=original{self.ambiguous_sealed=self.pair.sealed.cast();self.pair.sealed=original;return Err(if rc!=0{SourceError::Foreign(rc)}else{SourceError::Unknown})}
    // Sealed close explicitly reports its earlier UNKNOWN after nulling a
    // physically disposed owner; retain that error even when child is gone.
    if rc!=0{return Err(SourceError::Foreign(rc))}
    if !self.pair.sealed.is_null(){return Err(SourceError::Unknown)}
   }
   Ok(())
  })();
  // Joining an already physically closed child is retryable observation only;
  // it cannot call a foreign close again or replace the first close result.
  let result=match self.join_closed_child(){Ok(())=>result,Err(join)=>Err(result.err().unwrap_or(join))};
  if let Err(e)=result{self.remember(e);}
  self.close_result=Some(result);result
 }
}
impl Drop for ContactCustodyPair{fn drop(&mut self){
 // Never call an uncertain primitive close a second time from Drop. The
 // original caller must keep partial+cleanup debt; discarding a live owner is
 // failstop, not silent cleanup, key retry or success.
 if self.child||!self.pair.pq.is_null()||!self.pair.wrapping.is_null()||!self.pair.sealed.is_null()||self.pair.classic.is_some()||!self.ambiguous_pq.is_null()||!self.ambiguous_wrapping.is_null()||!self.ambiguous_sealed.is_null(){std::process::abort()}
 unsafe{ManuallyDrop::drop(&mut self.pair)};
}}
fn contact_frame(frame:&[u8])->bool{
 let prefix=b"YNX/SOCIAL/SOURCE-PROOF/V1\0";if !frame.starts_with(prefix)||frame.len()>65536{return false}
 let Some(n)=frame.get(prefix.len()).copied().map(usize::from)else{return false};let start=prefix.len()+1;let end=match start.checked_add(n){Some(v)=>v,None=>return false};
 let Some(role)=frame.get(start..end)else{return false};if role!=b"credential"&&role!=b"current-history"{return false}
 let Some(size)=frame.get(end..end+4).and_then(|v|v.try_into().ok()).map(u32::from_be_bytes)else{return false};size>0&&size<=32768&&frame.len()==end+4+size as usize
}
