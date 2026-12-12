//! Exact existing Go publication DATA and YNXPKB1/YNXFDP02 originals. Parsing
//! does NOT grant protected membership or prove current namespace/head/claim.
//! The physical owner must read the SAME admitted journal and independently
//! qualify peer/device/Root/current and both protected member/once domains.
use super::*;
use super::device_observation::DirectorySelectors;
use base64::engine::general_purpose::STANDARD;
#[derive(Serialize,Deserialize)]#[serde(deny_unknown_fields)]
struct Pair{classic:String,pq:String}
#[derive(Serialize,Deserialize)]#[serde(deny_unknown_fields)]
struct Registration{#[serde(rename="directoryCheckpoint",skip_serializing_if="Option::is_none")]checkpoint:Option<Envelope>,version:u32,issuer:Envelope,anchor:Envelope}
#[derive(Serialize,Deserialize)]#[serde(deny_unknown_fields,rename_all="PascalCase")]
struct RegistryBinding{issuer:String,actor:String,account:String,device:String,identity:String,key:String,source:String,store:String,restore:String,schema:String,inode:String,operation:String,intent:String,generation:u64,base_revision:u64,next_revision:u64,base_digest:String,candidate_digest:String}
#[derive(Serialize,Deserialize)]#[serde(deny_unknown_fields,rename_all="PascalCase")]
struct RegistryRecord{binding:RegistryBinding,kind:String,revoked_through:u64,proof:Option<String>}
#[derive(Serialize,Deserialize)]#[serde(deny_unknown_fields,rename_all="PascalCase")]
struct SourceEvidence{registration:Registration,history:Envelope,scope:Scope,catalog:Vec<RegistryRecord>}
impl SourceEvidence{fn shape(&self)->Result<(),Error>{
 let r=&self.registration;
 if r.version!=1||r.issuer.body.is_empty()||r.anchor.body.is_empty()||self.history.role!="current-history"||self.history.body.is_empty()||![&self.scope.source,&self.scope.store,&self.scope.schema,&self.scope.inode,&self.scope.restore].iter().all(|s|token(s,512))||self.scope.source_generation==0||self.scope.native_restore_incarnation==0||self.catalog.len()>16{return Err(Error::Binding)}
 let mut total=0usize;for body in [&r.issuer.body,&r.anchor.body,&self.history.body].into_iter().chain(r.checkpoint.iter().map(|e|&e.body)){total=total.checked_add(body.len()).filter(|n|*n<=65536).ok_or(Error::Bounds)?;}
 for entry in &self.catalog{if let Some(encoded)=&entry.proof{let raw=STANDARD.decode(encoded).map_err(|_|Error::Canonical)?;if STANDARD.encode(&raw)!=*encoded{return Err(Error::Canonical)}total=total.checked_add(raw.len()).filter(|n|*n<=65536).ok_or(Error::Bounds)?;}}
 if serde_json::to_vec(self).map_err(|_|Error::Canonical)?.len()>98304{return Err(Error::Bounds)}Ok(())
}}
#[derive(Serialize,Deserialize)]#[serde(deny_unknown_fields)]
struct InitialPublic{#[serde(rename="Bundle",skip_serializing_if="Option::is_none")]bundle:Option<String>,#[serde(rename="Claim",default,skip_serializing_if="Option::is_none")]claim:Option<serde_json::Value>}
#[derive(Serialize,Deserialize)]#[serde(deny_unknown_fields)]
struct PublicationEvent{
 #[serde(rename="InitialPublic")]initial_public:Option<InitialPublic>,
 #[serde(rename="GenesisBinding",default,skip_serializing_if="Option::is_none")]genesis:Option<serde_json::Value>,
 #[serde(rename="AccountOperation",default,skip_serializing_if="Option::is_none")]account_operation:Option<serde_json::Value>,
 #[serde(rename="RecordedMS")]recorded:i64,#[serde(rename="SourceEvidence")]source_evidence:Option<SourceEvidence>,
 #[serde(rename="Sequence")]sequence:u64,#[serde(rename="Previous")]previous:[u8;32],
 #[serde(rename="Kind")]kind:String,#[serde(rename="Record")]record:DirectorySelectors,
 #[serde(rename="IssuerMessage")]issuer_message:Option<String>,#[serde(rename="TargetMessage")]target_message:Option<String>,
 #[serde(rename="IssuerSignature")]issuer_signature:Pair,#[serde(rename="TargetSignature")]target_signature:Pair,
}
pub(crate)struct PublicationOriginalData{
 pub(crate)line:Box<[u8]>,pub(crate)record:Box<[u8]>,pub(crate)proposal:Box<[u8]>,pub(crate)bundle:Box<[u8]>,
 pub(crate)line_sha256:[u8;32],pub(crate)bundle_sha256:[u8;32],pub(crate)one_time_public:[u8;33],
 pub(crate)actor:String,pub(crate)device:String,pub(crate)operation:String,
 pub(crate)classic:[u8;33],pub(crate)pq:Box<[u8;2592]>,
 // Historical Go journal observations ONLY, NEVER native ordinal/floor/head.
 pub(crate)sequence:u64,pub(crate)previous:[u8;32],
}
struct Cursor<'a>{raw:&'a[u8],at:usize}
impl<'a>Cursor<'a>{
 fn take(&mut self,n:usize)->Result<&'a[u8],Error>{let end=self.at.checked_add(n).ok_or(Error::Bounds)?;let b=self.raw.get(self.at..end).ok_or(Error::Bounds)?;self.at=end;Ok(b)}
 fn number(&mut self)->Result<u32,Error>{Ok(u32::from_be_bytes(self.take(4)?.try_into().map_err(|_|Error::Bounds)?))}
 fn field(&mut self)->Result<&'a[u8],Error>{let n=u16::from_be_bytes(self.take(2)?.try_into().map_err(|_|Error::Bounds)?)as usize;if !(1..=4096).contains(&n){return Err(Error::Bounds)}self.take(n)}
}
fn classic(raw:&[u8])->Result<[u8;33],Error>{if raw.len()!=33||raw[0]!=5{return Err(Error::Binding)}raw.try_into().map_err(|_|Error::Bounds)}
// Match libsignal's process_prekey_bundle checks before a protected member is
// selected. This checks only these original public bytes: it does not establish
// a Source, registered DEVICE, revocation state, or a trusted identity.
fn verify_publication_bundle(raw:&[u8])->Result<(),Error>{
 let bundle=crate::staging::platform::decode_initial_prekey_bundle_data(raw).map_err(|_|Error::Binding)?;
 let identity=bundle.identity_key().map_err(|_|Error::Binding)?;
 let signed=bundle.signed_pre_key_public().map_err(|_|Error::Binding)?;
 let signed_signature=bundle.signed_pre_key_signature().map_err(|_|Error::Binding)?;
 let kyber=bundle.kyber_pre_key_public().map_err(|_|Error::Binding)?;
 let kyber_signature=bundle.kyber_pre_key_signature().map_err(|_|Error::Binding)?;
 if !identity.public_key().verify_signature(&signed.serialize(),signed_signature)
  || !identity.public_key().verify_signature(&kyber.serialize(),kyber_signature){return Err(Error::Signature)}
 Ok(())
}
impl PublicationOriginalData{
 pub(crate)fn parse_selected_line(line:&[u8],peer:&str,device:&str,must_stop:&mut bool)->Result<Self,Error>{
  if line.last()!=Some(&b'\n'){
   // The same catalog can also contain an accepted directory original used
   // by publish selection. A complete canonical record is not a publication;
   // unknown or malformed bytes remain fatal rather than being classified by
   // looking for untrusted identity text.
   let record:DirectorySelectors=canonical(line,524288)?;record.proposal_data()?;
   *must_stop=false;return Err(Error::Binding)
  }
  let e:PublicationEvent=canonical(&line[..line.len()-1],524287)?;
  let record=serde_json::to_string(&e.record).map_err(|_|Error::Canonical)?.replace('&',"\\u0026").replace('<',"\\u003c").replace('>',"\\u003e").replace('\u{2028}',"\\u2028").replace('\u{2029}',"\\u2029").into_bytes();
  Self::parse(line,&record,peer,device,must_stop)
 }
 pub(crate)fn parse(line:&[u8],registered_record:&[u8],peer:&str,peer_device:&str,must_stop:&mut bool)->Result<Self,Error>{
  if line.is_empty()||line.len()>524288||line.last()!=Some(&b'\n')||line[..line.len()-1].contains(&b'\n'){return Err(Error::Bounds)}
  let e:PublicationEvent=canonical(&line[..line.len()-1],524287)?;
  if e.kind!="initial-prekeys-published"||e.recorded<=0||e.sequence==0||e.source_evidence.is_none()||e.genesis.is_some()||e.account_operation.is_some()||e.issuer_message.as_ref().is_some_and(|b|!b.is_empty())||e.target_message.as_ref().is_some_and(|b|!b.is_empty())||!e.issuer_signature.classic.is_empty()||!e.issuer_signature.pq.is_empty()||!e.target_signature.classic.is_empty()||!e.target_signature.pq.is_empty(){return Err(Error::Binding)}
  e.source_evidence.as_ref().ok_or(Error::Binding)?.shape()?;
  e.record.same_original_record(registered_record)?;let proposal=e.record.proposal_data()?;
  if proposal.actor!=peer||proposal.device!=peer_device{*must_stop=false;return Err(Error::Binding)}
  // A subsequent failure belongs to this candidate, not another peer. This
  // is a failure marker only, never a successful selection or a grant.
  *must_stop=true;
  let published=e.initial_public.ok_or(Error::Binding)?;if published.claim.is_some(){return Err(Error::Binding)}let encoded=published.bundle.ok_or(Error::Binding)?;
  let raw=STANDARD.decode(&encoded).map_err(|_|Error::Canonical)?;
  if raw.len()>8192||STANDARD.encode(&raw)!=encoded||digest(&raw)!=proposal.bundle_digest{return Err(Error::Binding)}
  let mut r=Cursor{raw:&raw,at:0};if r.take(8)?!=b"YNXPKB1\0"||r.number()?!=proposal.registration||r.number()?!=proposal.signal_device||r.take(1)?!=[1]{return Err(Error::Binding)}
  r.number()?;let one_time_public=classic(r.field()?)?;r.number()?;classic(r.field()?)?;
  if r.field()?.len()!=64||classic(r.field()?)?!=proposal.classic{return Err(Error::Binding)}
  r.number()?;r.field()?;if r.field()?.len()!=64||r.at!=raw.len(){return Err(Error::Binding)}
  // Check the same canonical key formats and signatures used by the actual
  // session implementation; independent protected current still gates use.
  verify_publication_bundle(&raw)?;
  Ok(Self{line:line.to_vec().into_boxed_slice(),record:registered_record.to_vec().into_boxed_slice(),proposal:proposal.original,bundle_sha256:digest(&raw),bundle:raw.into_boxed_slice(),line_sha256:digest(line),one_time_public,actor:proposal.actor,device:proposal.device,operation:proposal.operation,classic:proposal.classic,pq:proposal.pq,sequence:e.sequence,previous:e.previous})
 }
 pub(crate)fn selection_data(&self)->super::issuance::SelectedMemberData{super::issuance::SelectedMemberData{actor:self.actor.clone(),device:self.device.clone(),classic:B64.encode(self.classic),pq:B64.encode(self.pq.as_ref()),bundle_digest:self.bundle_sha256}}
}
impl ServerAuthorityOriginal{
 // PURE mathematical selection data while C holds its read coordinator. No
 // Source/RPC/refresh callback and no member insertion, claim or key permit.
 // Physical owner must compare the exact original in BOTH protected domains.
 pub(crate)fn member_selection_data(&self,raw:&[u8],must_stop:&mut bool)->Result<super::issuance::SelectedMemberData,Error>{
  // A failed owner fence is never an unrelated row, even before this row's
  // actor/device can be identified. The partial fact is a stop decision,
  // not a claim that its identity was established.
  *must_stop=true;self.local_current()?;let p=&self.original.request.projection;
  let data=if p.operation==PrekeyOperation::PublishOwnBundle{
   let record:DirectorySelectors=canonical(raw,524288)?;let r=record.proposal_data()?;
   if r.actor!=p.actor||r.device!=p.device{*must_stop=false;return Err(Error::Binding)}
   if B64.encode(r.classic)!=p.classic||B64.encode(r.pq.as_ref())!=p.pq||r.bundle_digest!=p.bundle_digest{return Err(Error::Binding)}
   super::issuance::SelectedMemberData{actor:r.actor,device:r.device,classic:p.classic.clone(),pq:p.pq.clone(),bundle_digest:p.bundle_digest}
  }else{PublicationOriginalData::parse_selected_line(raw,&p.peer,&p.peer_device,must_stop)?.selection_data()};
  self.local_current()?;Ok(data)
 }
}

#[cfg(test)]mod publication_bundle_controls{
 use super::*;
 use libsignal_protocol::{DeviceId,IdentityKeyPair,KeyPair,PreKeyBundle,kem};
 use rand::TryRngCore;
 // Synthetic ephemeral keys are used only for this mathematical control. No
 // real participant, protected key, or operation is created or re-signed.
 fn signed_bundle()->(Vec<u8>,Vec<u8>,Vec<u8>){
  let mut rng=rand::rngs::OsRng.unwrap_err();
  let identity=IdentityKeyPair::generate(&mut rng);
  let one_time=KeyPair::generate(&mut rng);
  let signed=KeyPair::generate(&mut rng);
  let kyber=kem::KeyPair::generate(kem::KeyType::Kyber1024,&mut rng);
  let signed_sig=identity.private_key().calculate_signature(&signed.public_key.serialize(),&mut rng).unwrap().to_vec();
  let kyber_sig=identity.private_key().calculate_signature(&kyber.public_key.serialize(),&mut rng).unwrap().to_vec();
  let bundle=PreKeyBundle::new(11,DeviceId::try_from(2).unwrap(),Some((31.into(),one_time.public_key)),32.into(),signed.public_key,signed_sig.clone(),33.into(),kyber.public_key,kyber_sig.clone(),*identity.identity_key()).unwrap();
  (crate::staging::platform::encode_initial_prekey_bundle_data(&bundle).unwrap_or_else(|_|panic!("test bundle encoding")),signed_sig,kyber_sig)
 }
 fn replace(raw:&[u8],old:&[u8],new:&[u8])->Vec<u8>{
  assert_eq!(old.len(),new.len());let mut out=raw.to_vec();
  let at=raw.windows(old.len()).position(|window|window==old).unwrap();
  out[at..at+old.len()].copy_from_slice(new);out
 }
 #[test]fn signed_prekeys_require_both_original_valid_signatures(){
  let(raw,signed,kyber)=signed_bundle();assert!(verify_publication_bundle(&raw).is_ok());
  let mut bad=signed.clone();bad[0]^=1;
  assert!(matches!(verify_publication_bundle(&replace(&raw,&signed,&bad)),Err(Error::Signature)));
  let mut bad=kyber.clone();bad[0]^=1;
  assert!(matches!(verify_publication_bundle(&replace(&raw,&kyber,&bad)),Err(Error::Signature)));
  assert!(matches!(verify_publication_bundle(&replace(&raw,&signed,&kyber)),Err(Error::Signature)));
  let(_,other_signed,other_kyber)=signed_bundle();
  assert!(matches!(verify_publication_bundle(&replace(&raw,&signed,&other_signed)),Err(Error::Signature)));
  assert!(matches!(verify_publication_bundle(&replace(&raw,&kyber,&other_kyber)),Err(Error::Signature)));
  assert!(verify_publication_bundle(&raw[..raw.len()-1]).is_err());
  let mut extra=raw;extra.push(0);assert!(verify_publication_bundle(&extra).is_err());
 }
}
