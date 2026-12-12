//! Read-only cold C5 physical factory. Local authenticated DATA, never Source
//! approval or an instruction to reinstall active Core / republish consumed OTK.
use super::*;
use predevice_port::initial_prekeys::ColdInitialReader;

pub(crate)struct ColdInitialRecovery{
 input:LocalGenesisInput,ids:[u8;32],reader:ColdInitialReader,
 custody:Option<NativeOwnKeyCustody>,material:initial_prekey_material::ColdMaterial,
 thread:ThreadId,opened:bool,captured:bool,attempted:bool,authenticated:bool,
 first:Option<CustodyError>,closed:bool,
}
impl ColdInitialRecovery{
 pub(crate)fn retain(input:LocalGenesisInput,ids:[u8;32])->Result<Self,(CustodyError,LocalGenesisInput)>{
  if ids[..16].iter().all(|b|*b==0)||ids[16..].iter().all(|b|*b==0){return Err((CustodyError::Bounds,input))}
  Ok(Self{input,ids,reader:ColdInitialReader::unopened(),custody:None,material:initial_prekey_material::ColdMaterial::retain(),thread:std::thread::current().id(),opened:false,captured:false,attempted:false,authenticated:false,first:None,closed:false})
 }
 fn fail(&mut self,error:CustodyError)->CustodyError{if self.first.is_none(){self.first=Some(error)}CustodyError::Unknown}
 pub(crate)fn current(&self)->Result<(),CustodyError>{
  if self.thread!=std::thread::current().id(){return Err(CustodyError::Thread)}
  if self.first.is_some()||self.closed||(self.attempted&&!self.authenticated){return Err(CustodyError::Unknown)}
  // The retained unopened inventory is allowed to enter open exactly once;
  // the actual reader's current requires an already-open nonnull C store.
  if self.opened{self.reader.current()?}self.material.current()?;
  if let Some(c)=self.custody.as_ref(){c.live()?}Ok(())
 }
 /// Historical same-owner readonly fact only. The previous process's first
 /// cause remains unknown; this cannot restore, retry, or establish readiness.
 pub(crate)fn reserved_fact(&self)->Result<Option<[i64;5]>,CustodyError>{
  if self.thread!=std::thread::current().id(){return Err(CustodyError::Thread)}
  if !self.opened||self.closed||self.first.is_none(){return Err(CustodyError::Unknown)}
  Ok(self.reader.reserved_fact()?.map(|r|[i64::from(r.lookup_first),i64::from(r.ec),i64::from(r.signed),i64::from(r.kyber),r.timestamp_ms as i64]))
 }
 /// Caller retains this entire owner in its normal inventory BEFORE this call.
 pub(crate)fn open_capture_once(&mut self,path:&std::ffi::CStr)->Result<(),CustodyError>{
  self.current()?;if self.opened{return Err(CustodyError::Phase)}self.opened=true;
  let result=(||{
   self.reader.open_once(path)?;
   let op=self.ids[..16].try_into().map_err(|_|CustodyError::Bounds)?;
   let inc=self.ids[16..].try_into().map_err(|_|CustodyError::Bounds)?;
   self.reader.capture_once(&self.input,op,inc)?;self.captured=true;self.current()
  })();
  match result{Ok(())=>Ok(()),Err(e)=>Err(self.fail(e))}
 }
 /// Actual same-platform pair restore and three AEAD unseals. No generation,
 /// no Java secret arrays, no caller-provided authenticated marker.
 pub(crate)unsafe fn authenticate_once(&mut self,env:*mut jni::sys::JNIEnv,context:jni::sys::jobject)->Result<(),CustodyError>{
  self.current()?;
  if !self.captured||self.attempted||env.is_null()||context.is_null(){return Err(CustodyError::Phase)}
  self.attempted=true;
  let result=(||{
   let snapshot=self.reader.ciphertexts()?;
   let projection=reload_projection::UnverifiedProjection::decode(&snapshot.pair,&self.input)?;
   self.custody=Some(NativeOwnKeyCustody::reserve_existing_reload(projection.binding));
   let c=self.custody.as_mut().ok_or(CustodyError::Phase)?;
   c.retain_original_cold_registration_plan(self.ids)?;
   c.load_unverified_pair(&snapshot.pair,projection.pq_public)?;
   unsafe{c.initialize(env,context,LocalProtectionMode::RestoreLocalLookup,0)}?;
   c.reload_both()?;self.reader.current()?;
   self.material.authenticate(c,snapshot)?;self.reader.current()?;
   let records=self.material.transfer_once()?;
   c.restore_original_registration_candidate(snapshot,records)?;
   self.reader.current()?;c.live()?;Ok(())
  })();
  match result{Ok(())=>{self.authenticated=true;self.current()},Err(e)=>Err(self.fail(e))}
 }
 pub(crate)fn proposal(&self)->Result<&[u8],CustodyError>{
  self.current()?;if !self.authenticated{return Err(CustodyError::Phase)}
  let value=self.custody.as_ref().ok_or(CustodyError::Phase)?.original_registration_candidate()?.bytes();
  self.current()?;Ok(value)
 }
 pub(in crate::private_custodian_ffi)fn registered_data(&self)->Result<initial_registration_binding::StoredRegistrationProposalData,CustodyError>{
  self.current()?;if !self.authenticated{return Err(CustodyError::Phase)}
  let raw=self.proposal()?;let snapshot=self.reader.ciphertexts()?;
  let data=initial_registration_binding::StoredRegistrationProposalData::from_authenticated_custody(raw,&self.ids,self.custody.as_ref().ok_or(CustodyError::Phase)?,&snapshot.bundle)?;
  self.current()?;Ok(data)
 }
 // Only this already-authenticated read-only C5 owner lends its original
 pub(in crate::private_custodian_ffi)fn original_core_storage_data(&self)->Result<(u64,Vec<u8>),CustodyError>{
  let before=self.registered_data()?;
  let custody=self.custody.as_ref().ok_or(CustodyError::Phase)?;
  let data=custody.original_core_storage_association_data()?;
  if data.0!=self.input.generation||data.1!=self.input.association{return Err(CustodyError::Pair)}
  let after=self.registered_data()?;
  if after.raw()!=before.raw()||after.classic()!=before.classic()||after.pq()!=before.pq(){return Err(CustodyError::Pair)}
  self.current()?;Ok(data)
 }
 // The readonly storage accessor above never exposes or mutably lends keys.
 // keys. This does not reload, unseal again, generate, publish or grant trust.
 pub(in crate::private_custodian_ffi)fn registration_custody(&mut self)->Result<&mut NativeOwnKeyCustody,CustodyError>{
  self.current()?;if !self.authenticated{return Err(CustodyError::Phase)}
  self.custody.as_mut().ok_or(CustodyError::Phase)
 }
 pub(in crate::private_custodian_ffi)fn retain_business_unknown(&mut self){if let Some(c)=self.custody.as_mut(){c.unknown=true}}
 pub(in crate::private_custodian_ffi)fn initialization_ciphertext_set(&self,budget:usize)->Result<Zeroizing<Vec<u8>>,CustodyError>{
  self.current()?;let data=self.registered_data()?;let s=self.reader.ciphertexts()?;
  let parts=initial_prekey_set_wire::Parts{generation:self.input.generation,operation_ids:self.ids,prekey_ids:[s.ids.ec,s.ids.signed,s.ids.kyber],timestamp_ms:s.ids.timestamp_ms,classic:data.classic(),pq:data.pq(),fields:[&s.pair,&s.ec,&s.signed,&s.kyber,&s.bundle]};
  let raw=initial_prekey_set_wire::encode(&parts,budget).map_err(|_|CustodyError::Pair)?;
  self.current()?;Ok(Zeroizing::new(raw))
 }
 /// Restart uses ONLY this already authenticated read-only C5 owner. Never
 /// opens/unseals/generates a replacement or republishes consumed prekeys.
 #[cfg(feature="abi5-final-native-link")]
 pub(crate)fn initial_public_bundle_data(&self,device:&crate::staging::platform::AcceptedDeviceOwner)->Result<initial_public_data::InitialPublicBundleData,CustodyError>{
  self.current()?;if !self.authenticated{return Err(CustodyError::Phase)}
  let proposal=self.proposal()?;let snapshot=self.reader.ciphertexts()?;
  let data=initial_public_data::copy_bound_public(proposal,&snapshot.bundle,device)?;
  self.current()?;
  if self.proposal()?!=proposal||self.reader.ciphertexts()?.bundle.as_slice()!=data.bytes(){return Err(CustodyError::Pair)}
  let p=registered_initial_proposal::Proposal::parse(proposal).map_err(|_|CustodyError::Pair)?;
  device.initial_public_pair_matches(p.classic,p.pq).map_err(initial_public_data::accepted_error)?;
  self.current()?;Ok(data)
 }
 /// Error/partial custody is deliberately NOT silently discarded. Only a
 /// completely authenticated lookup has this known release path.
 pub(crate)fn close_authenticated(&mut self)->Result<(),CustodyError>{
  self.current()?;if !self.authenticated{return Err(CustodyError::Phase)}
  self.custody.as_mut().ok_or(CustodyError::Phase)?.close_existing_authenticated_lookup()?;
  self.reader.close_readonly()?;self.closed=true;Ok(())
 }
}
