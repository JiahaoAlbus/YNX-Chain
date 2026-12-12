//! New local recovery custody. No old genesis, command, acknowledgement or grant.
use super::*;
mod account;
#[cfg(feature="abi5-final-native-link")]
mod device_revocation_actor;
#[cfg(feature="predevice-initial-prekeys-v1")]mod original_storage_binding;
pub(crate)struct ColdRecovery{
 #[cfg(feature="predevice-initial-prekeys-v1")]initial:Option<ColdInitialRecovery>,
 pub(crate)lease:jni::refs::Global<jni::objects::JObject<'static>>,
 pub(crate)context:jni::refs::Global<jni::objects::JObject<'static>>,
 input:LocalGenesisInput,ids:[u8;32],reader:predevice_port::ExistingReader,
 thread:ThreadId,first:Option<i32>,opened:bool,cleaned:bool,discharged:bool,
 custody:Option<NativeOwnKeyCustody>,capture_attempted:bool,captured:bool,authentication_attempted:bool,authenticated:bool,
 source_request:Option<paired_proof::source_request::PendingSourceRequest>,source_accept_attempted:bool,source_response:Option<Box<[u8]>>,source_refresh_attempted:bool,source_refresh_response:Option<Box<[u8]>>,
 type4_attempts:paired_proof::paired_attempt::Type4Slots,
}
impl ColdRecovery{
 pub(crate)fn retain(alias:String,generation:i64,association:Vec<u8>,ids:[u8;32],lease:jni::refs::Global<jni::objects::JObject<'static>>,context:jni::refs::Global<jni::objects::JObject<'static>>)->Result<Self,CustodyError>{
  // window=1 satisfies legacy metadata type only; never passed to any protector,
  // generation or authorization method. This owner exposes none of those paths.
  let input=LocalGenesisInput::checked(alias,u64::try_from(generation).map_err(|_|CustodyError::Bounds)?,association,1).map_err(|(e,_)|e)?;
  Ok(Self{#[cfg(feature="predevice-initial-prekeys-v1")]initial:None,lease,context,input,ids,reader:predevice_port::ExistingReader::unopened(),thread:std::thread::current().id(),first:None,opened:false,cleaned:false,discharged:false,custody:None,capture_attempted:false,captured:false,authentication_attempted:false,authenticated:false,source_request:None,source_accept_attempted:false,source_response:None,source_refresh_attempted:false,source_refresh_response:None,type4_attempts:paired_proof::paired_attempt::Type4Slots::new()})
 }
 #[cfg(feature="predevice-initial-prekeys-v1")]
 pub(crate)fn retain_initial(alias:String,generation:i64,association:Vec<u8>,ids:[u8;32],lease:jni::refs::Global<jni::objects::JObject<'static>>,context:jni::refs::Global<jni::objects::JObject<'static>>)->Result<Self,CustodyError>{
  let input=LocalGenesisInput::checked(alias.clone(),u64::try_from(generation).map_err(|_|CustodyError::Bounds)?,association.clone(),1).map_err(|(e,_)|e)?;
  let cold=ColdInitialRecovery::retain(input,ids).map_err(|(e,_)|e)?;
  let mut owner=Self::retain(alias,generation,association,ids,lease,context)?;owner.initial=Some(cold);Ok(owner)
 }
 pub(crate)fn is_initial_prekeys(&self)->bool{#[cfg(feature="predevice-initial-prekeys-v1")]return self.initial.is_some();#[cfg(not(feature="predevice-initial-prekeys-v1"))]false}
 fn thread(&self)->Result<(),i32>{if self.thread!=std::thread::current().id(){Err(22)}else{Ok(())}}
 pub(crate)fn fail(&mut self,code:i32)->i32{if self.first.is_none(){self.first=Some(code)}self.first.unwrap_or(16)}
 pub(crate)fn status(&self)->i32{self.first.unwrap_or(if self.discharged{182}else if self.cleaned{183}else if self.reader.cold_stage().is_ok(){181}else{180})}
 #[cfg(feature="predevice-initial-prekeys-v1")]
 pub(crate)fn retained_initial_reservation_fact(&self)->Result<Option<[i64;5]>,CustodyError>{
  if self.thread!=std::thread::current().id(){return Err(CustodyError::Thread)}
  if !self.opened||self.cleaned||self.discharged||self.first.is_none(){return Err(CustodyError::Unknown)}
  self.initial.as_ref().ok_or(CustodyError::Phase)?.reserved_fact()
 }
 pub(crate)fn open(&mut self,path:&std::ffi::CStr)->i32{
  if let Err(e)=self.thread(){return e}if self.opened||self.cleaned||self.first.is_some(){return self.fail(16)}
  self.opened=true;
  #[cfg(feature="predevice-initial-prekeys-v1")]if let Some(cold)=self.initial.as_mut(){return if cold.open_capture_once(path).is_err(){self.fail(16)}else{self.captured=true;180}}
  if self.reader.open_once(path).is_err(){self.fail(16)}else{180}
 }
 fn ids(&self)->([u8;16],[u8;16]){let mut op=[0;16];let mut inc=[0;16];op.copy_from_slice(&self.ids[..16]);inc.copy_from_slice(&self.ids[16..]);(op,inc)}
 pub(crate)fn opened(&self)->bool{self.opened}
 pub(crate)fn advance(&mut self,discharge:bool)->i32{
  if let Err(e)=self.thread(){return e}
  if self.is_initial_prekeys(){return 16} // no V1 journal discharge/reset on C5
  if self.discharged{return self.status()}
  if !self.opened||self.cleaned||self.first.is_some(){return self.fail(16)}
  let(op,inc)=self.ids();
  #[cfg(test)]COLD_EFFECTS.with(|v|v.set(v.get()+1));
  if self.reader.prepare_cold(&self.input,op,inc).is_err(){return self.fail(16)}
  if discharge{#[cfg(test)]COLD_EFFECTS.with(|v|v.set(v.get()+1));if self.reader.discharge_cold().is_err(){return self.fail(16)}self.discharged=true;}
  self.status()
 }
 pub(crate)fn cleanup(&mut self)->i32{
  if let Err(e)=self.thread(){return e}
  // Initial-prekey and existing-key recovery share request children. The
  // authenticated store must outlive them on both branches.
  if self.source_request.as_ref().is_some_and(|p|!p.cold_cleanup_known()){return 16}
  #[cfg(feature="predevice-initial-prekeys-v1")]if let Some(cold)=self.initial.as_mut(){
   if cold.close_authenticated().is_err(){return self.fail(16)}self.authenticated=false;self.cleaned=true;return 183
  }
  if let Some(c)=self.custody.as_mut(){
   if !self.authenticated||c.close_existing_authenticated_lookup().is_err(){return self.fail(16)}
   self.custody=None;self.authenticated=false;
  }
  if self.discharged||self.cleaned{return if self.discharged{182}else{183}}
  match self.reader.cleanup(){
   Ok(predevice_port::ExistingCleanup::Released|predevice_port::ExistingCleanup::NoHandle)=>{self.cleaned=true;183},
   _=>self.fail(16)
  }
 }
 pub(crate)fn releasable(&self)->bool{self.source_request.as_ref().is_none_or(|p|p.cold_cleanup_known())&&self.custody.is_none()&&(self.cleaned||self.discharged)}
 // Existing ciphertext-only inspection, NOT journal180..184 or authentication.
 pub(crate)fn capture_existing(&mut self)->Result<(),CustodyError>{
  if self.thread!=std::thread::current().id(){return Err(CustodyError::Thread)}
  if !self.opened||self.cleaned||self.discharged||self.first.is_some()||self.authentication_attempted{return Err(CustodyError::Phase)}
  #[cfg(feature="predevice-initial-prekeys-v1")]if let Some(cold)=self.initial.as_ref(){cold.current()?;if !self.captured{return Err(CustodyError::Phase)}return Ok(())}
  if self.capture_attempted{return if self.captured{Ok(())}else{Err(CustodyError::Unknown)}}
  self.capture_attempted=true;let(op,inc)=self.ids();
  match self.reader.capture_original(&self.input,op,inc){Ok(_)=>{self.captured=true;Ok(())},Err(_)=>{self.fail(16);Err(CustodyError::Unknown)}}
 }
 pub(crate)fn captured_existing(&self)->bool{self.thread==std::thread::current().id()&&self.captured&&self.first.is_none()&&!self.cleaned&&!self.discharged}
 // Entire original actor is taken out of TLS by JNI before platform calls.
 // No legacy genesis/command or new key can satisfy this independent owner.
 pub(crate)unsafe fn authenticate_existing(&mut self,env:*mut jni::sys::JNIEnv,context:jni::sys::jobject)->Result<(),CustodyError>{
  if self.thread!=std::thread::current().id(){return Err(CustodyError::Thread)}
  if !self.captured_existing()||self.authentication_attempted||env.is_null()||context.is_null(){return Err(CustodyError::Phase)}
  self.authentication_attempted=true;
  #[cfg(feature="predevice-initial-prekeys-v1")]if let Some(cold)=self.initial.as_mut(){
   let result=unsafe{cold.authenticate_once(env,context)};if result.is_err(){self.fail(16);}else{self.authenticated=true;}return result
  }
  let result=(||{
   let(op,inc)=self.ids();
   let wire=self.reader.capture_original(&self.input,op,inc).map_err(|_|CustodyError::Unknown)?;
   let projection=reload_projection::UnverifiedProjection::decode(wire,&self.input)?;
   self.custody=Some(NativeOwnKeyCustody::reserve_existing_reload(projection.binding));
   let c=self.custody.as_mut().ok_or(CustodyError::Phase)?;
   c.load_unverified_pair(wire,projection.pq_public)?;
   unsafe{c.initialize(env,context,LocalProtectionMode::RestoreLocalLookup,0)}?;
   c.reload_both()?;
   self.authenticated=true;Ok(())
  })();
  if result.is_err(){self.fail(16);}result
 }
 pub(crate)fn authenticated_public_pair(&self)->Result<[u8;2657],CustodyError>{
  if self.is_initial_prekeys(){return Err(CustodyError::Phase)} // never downcast FD2 to V1
  if self.thread!=std::thread::current().id(){return Err(CustodyError::Thread)}
  if self.first.is_some()||!self.authenticated||self.cleaned||self.discharged{return Err(CustodyError::Phase)}
  let c=self.custody.as_ref().ok_or(CustodyError::Phase)?;c.live()?;
  if c.pq.is_null()||c.platform.is_null(){return Err(CustodyError::Phase)}
  let classic:[u8;33]=c.classic.as_ref().ok_or(CustodyError::Phase)?.public_identity().serialize().as_ref().try_into().map_err(|_|CustodyError::Pair)?;
  let mut pq=[0;2592];let code=unsafe{veil_own_public(c.pq,pq.as_mut_ptr())};
  if code!=0{return Err(CustodyError::Foreign(code))}
  if classic!=c.binding.classic||pq!=c.pq_public{return Err(CustodyError::Pair)}
  let mut out=[0;2657];out[..33].copy_from_slice(&classic);out[33..2625].copy_from_slice(&pq);out[2625..].copy_from_slice(&self.ids);Ok(out)
 }
 // Internal currentness only. C5 keeps its complete FD2 representation and
 // actual read-only custody; the strict legacy 2657 accessor stays unchanged.
 fn original_authenticated_custody_current(&self)->Result<(),CustodyError>{
  self.thread().map_err(|_|CustodyError::Thread)?;
  if self.first.is_some()||!self.authenticated||self.cleaned||self.discharged{return Err(CustodyError::Phase)}
  #[cfg(feature="predevice-initial-prekeys-v1")]if let Some(initial)=self.initial.as_ref(){return initial.current()}
  self.authenticated_public_pair().map(|_|())
 }
 pub(crate)fn begin_source_current(&mut self,selection:crate::source_evidence::SourceSelection,issuer:&[u8],target:&[u8])->Result<[u8;32],CustodyError>{
  #[cfg(feature="predevice-initial-prekeys-v1")]if self.initial.is_some(){
   self.thread().map_err(|_|CustodyError::Thread)?;
   if self.first.is_some()||!self.authenticated||self.cleaned||self.discharged||self.source_request.is_some(){return Err(CustodyError::Phase)}
   let data=self.initial.as_ref().ok_or(CustodyError::Phase)?.registered_data()?;
   self.source_request=Some(paired_proof::source_request::PendingSourceRequest::retain_authenticated_initial(selection,issuer,target,&data)?);
   return self.source_request.as_mut().ok_or(CustodyError::Phase)?.publish_original_nonce()
  }
  let pair=self.authenticated_public_pair()?;
  // Once means once even for identical inputs. Never substitute warm custody,
  // replace a failed entropy attempt, or manufacture a Source/device grant.
  if self.source_request.is_some(){return Err(CustodyError::Phase)}
  self.source_request=Some(paired_proof::source_request::PendingSourceRequest::retain_authenticated(selection,issuer,target,&pair[..33],&pair[33..2625],&self.ids)?);
  self.source_request.as_mut().ok_or(CustodyError::Phase)?.publish_original_nonce()
 }
 pub(crate)fn source_nonce(&self)->Result<[u8;32],CustodyError>{
  #[cfg(feature="predevice-initial-prekeys-v1")]if let Some(initial)=self.initial.as_ref(){
   self.thread().map_err(|_|CustodyError::Thread)?;
   if self.first.is_some()||!self.authenticated||self.cleaned||self.discharged{return Err(CustodyError::Phase)}
   let data=initial.registered_data()?;
   return self.source_request.as_ref().ok_or(CustodyError::Phase)?.nonce_for_registered_authenticated(&data)
  }
  let pair=self.authenticated_public_pair()?;self.source_request.as_ref().ok_or(CustodyError::Phase)?.nonce_for_authenticated(&pair)
 }
 pub(crate)fn accept_source_current(&mut self,raw:&[u8])->Result<(),crate::source_evidence::Error>{
  self.source_nonce().map_err(|_|crate::source_evidence::Error::Binding)?;
  if raw.is_empty()||raw.len()>393216{return Err(crate::source_evidence::Error::Bounds)}
  if !self.source_accept_attempted{
   self.source_accept_attempted=true;self.source_response=Some(raw.into());
   return self.source_request.as_mut().ok_or(crate::source_evidence::Error::Binding)?.accept_original_response(raw)
  }
  if self.source_refresh_attempted||!self.source_request.as_ref().ok_or(crate::source_evidence::Error::Binding)?.account_pending_upgrade_allowed().map_err(|_|crate::source_evidence::Error::Binding)?{return Err(crate::source_evidence::Error::Binding)}
  // One explicit same-original pending-prefix upgrade after actual account
  // capture/join, never a new nonce, retry of rejection or overwrite of raw1.
  self.source_refresh_attempted=true;self.source_refresh_response=Some(raw.into());
  self.source_request.as_mut().ok_or(crate::source_evidence::Error::Binding)?.accept_original_account_pending_upgrade(raw)
 }
 pub(crate)fn recheck_source_current(&self)->Result<(),crate::source_evidence::Error>{
  self.source_nonce().map_err(|_|crate::source_evidence::Error::Binding)?;
  self.source_request.as_ref().ok_or(crate::source_evidence::Error::Binding)?.recheck_original_evidence()
 }
 pub(crate)fn cancel_source_current(&mut self)->Result<(),CustodyError>{
  self.thread().map_err(|_|CustodyError::Thread)?;
  self.source_request.as_mut().ok_or(CustodyError::Phase)?.cancel_original();Ok(())
 }
 pub(crate)fn source_cancelled(&self)->bool{self.thread==std::thread::current().id()&&self.source_request.as_ref().is_some_and(|p|p.is_cancelled())}
 #[cfg(feature="predevice-initial-prekeys-v1")]
 pub(crate)fn authenticated_initial_proposal(&self)->Result<Vec<u8>,CustodyError>{
  if self.thread!=std::thread::current().id(){return Err(CustodyError::Thread)}
  if self.first.is_some()||!self.authenticated||self.cleaned||self.discharged{return Err(CustodyError::Phase)}
  let cold=self.initial.as_ref().ok_or(CustodyError::Phase)?;let value=cold.proposal()?.to_vec();cold.current()?;Ok(value)
 }
 #[cfg(all(feature="abi5-final-native-link",feature="predevice-initial-prekeys-v1"))]
 pub(crate)fn initial_public_bundle_data(&self,device:&crate::staging::platform::AcceptedDeviceOwner)->Result<initial_public_data::InitialPublicBundleData,CustodyError>{
  self.thread().map_err(|_|CustodyError::Thread)?;
  if self.first.is_some(){return Err(CustodyError::Unknown)}
  if !self.authenticated||self.cleaned||self.discharged{return Err(CustodyError::Phase)}
  self.initial.as_ref().ok_or(CustodyError::Phase)?.initial_public_bundle_data(device)
 }
}

#[cfg(test)]thread_local!{pub(crate)static COLD_EFFECTS:std::cell::Cell<usize>=const{std::cell::Cell::new(0)};}
#[cfg(test)]impl ColdRecovery{
 pub(crate)fn fixture_effect_count()->usize{COLD_EFFECTS.with(|v|v.get())}
 pub(crate)fn fixture_first(&self)->Option<i32>{self.first}
 pub(crate)fn fixture_reserved()->std::ffi::CString{
  use std::os::unix::fs::DirBuilderExt;
  let root=std::path::PathBuf::from(std::env::var_os("TMPDIR").unwrap()).join(format!("panic-public-{}",std::process::id()));
  std::fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
  let path=std::ffi::CString::new(root.join("pair.sqlite3").as_os_str().as_encoded_bytes()).unwrap();
  let input=LocalGenesisInput::checked("ynx.social.ownkey.v1.0123456789abcdef0123456789abcdef".into(),1,vec![7],30).unwrap_or_else(|_|panic!("public"));
  let mut owner=predevice_port::PreDeviceOwner::unopened([1;16],[2;16]);owner.reserve(&path,&input).unwrap();owner.close_known().unwrap();path
 }
}
