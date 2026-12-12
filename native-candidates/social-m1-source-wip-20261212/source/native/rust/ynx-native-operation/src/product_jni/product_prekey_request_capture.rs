//! Same genuine Source -> closed device request -> ACTUAL paired producer.
//! Public originals only; this never selects Bootstrap, constructs a Root,
//! grants a device, supplies a peer key, or issues a server authorization.
#![allow(unsafe_code)]
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine as _};
use rand::TryRngCore as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{ffi::c_void, panic::{catch_unwind, AssertUnwindSafe}, time::{Duration, Instant}};
use crate::message_evidence::{EngineCheckpointBody, OriginalDeviceRecords};
use crate::source_evidence::prekey_request::{PrekeyOperation, device_proof::{DeviceProjection, DeviceRequest, frame}};
const PUBLIC_CAP: usize = 1048576;
const HTTP_CAP: usize = 655360;
const BOUND: i32 = 20;
const MISMATCH: i32 = 19;
const UNKNOWN: i32 = 16;
use crate::product_jni::prekey_originals::{Span,Binding,SourceOriginals,veil_private_product_prekey_request_originals_v1};
unsafe extern "C" {
 fn ynx_private_product_prekey_monotonic_ns_v1(out: *mut u64)->i32;
 fn veil_private_product_prekey_claim_history_open_v1(source:*mut c_void,frame:*const u8,n:usize,out:*mut *mut c_void)->i32;
 fn veil_private_product_prekey_claim_history_copy_v1(owner:*mut c_void,out:*mut u8,capacity:usize,written:*mut usize)->i32;
 fn veil_private_product_prekey_claim_history_first_v1(owner:*mut c_void,present:*mut u32,first:*mut i32)->i32;
 fn veil_private_product_prekey_claim_history_close_v1(owner:*mut *mut c_void)->i32;
}
#[derive(Clone)]struct DeviceCopy { singles: [Vec<u8>;4], predecessors: Vec<Vec<u8>>, binding: Binding, source_reference: [u8;32] }
#[derive(Clone)]struct StartupCopy { root: Vec<u8>, registration: Vec<u8>, source_hashes: [[u8;32];3] }
#[derive(Clone)]pub(super)struct CapturedRequest {
 request: DeviceRequest, frame: Vec<u8>, root: Vec<u8>, registration: Vec<u8>,
 device: Vec<u8>, body: Vec<u8>, transport: Vec<u8>, deadline_ns: u64,
}
/// Owned by the SAME Source. Duplicate operation/logical checks precede all
/// mutation, nonce generation, C entry, key dispatch and success-state changes.
/// All fields are public DATA, not borrowed resources or a custody capability.
pub(super)struct CaptureAttempt {
 operation: PrekeyOperation, logical: String, body_hash: [u8;32], transport_hash: [u8;32],
 nonce: [u8;32], device: Option<DeviceCopy>, startup: Option<StartupCopy>,
 captured: Option<CapturedRequest>, public_packet: Option<Vec<u8>>, first: i32,
}
// Physical historical READ3 custody; its Source outlives this object. The
// bytes are query DATA, never a new permission or a reason to replay a claim.
pub(super)struct ClaimHistory{raw:*mut c_void,ambiguous_returned:*mut c_void,frame:Vec<u8>,packet:Vec<u8>,first:i32,first_present:bool,close_selected:bool}
impl ClaimHistory{
 pub(super)fn drained(&self)->bool{self.raw.is_null()&&self.ambiguous_returned.is_null()}
 fn retain_native_first(&mut self){
  if self.raw.is_null(){return}let(mut present,mut raw)=(0u32,0i32);
  let status=unsafe{veil_private_product_prekey_claim_history_first_v1(self.raw,&mut present,&mut raw)};
  if status==0&&present==1&&!self.first_present{self.first=raw;self.first_present=true}
  else if (status!=0||present>1)&&!self.first_present{self.first=if status!=0{status}else{UNKNOWN};self.first_present=true}
 }
 pub(super)fn close(&mut self)->Result<(),i32>{
  if self.drained(){return if self.first_present{Err(if self.first!=0{self.first}else{UNKNOWN})}else{Ok(())}}
  if self.close_selected{return Err(if self.first_present&&self.first!=0{self.first}else{UNKNOWN})}self.close_selected=true;
  let original=self.raw;let status=unsafe{veil_private_product_prekey_claim_history_close_v1(&mut self.raw)};
  if !self.raw.is_null()&&self.raw!=original{self.ambiguous_returned=self.raw;self.raw=original;if !self.first_present{self.first=status;self.first_present=true}return Err(if self.first!=0{self.first}else{UNKNOWN})}
  self.retain_native_first();if status!=0&&!self.first_present{self.first=status;self.first_present=true}
  if !self.raw.is_null()&&!self.first_present{self.first=status;self.first_present=true}
  if self.first_present{Err(if self.first!=0{self.first}else{UNKNOWN})}else{Ok(())}
 }
}
// One physical read per exact original frame. The returned packet is a frozen
// original observation, including first cause even when it is nonzero.
fn claim_history(source_id:i64,frame:&[u8])->Result<Vec<u8>,i32>{
 if frame.is_empty()||frame.len()>16384{return Err(BOUND)}
 with_source(source_id,true,|source|{
  if let Some(index)=source.prekey_claim_histories.iter().position(|h|h.frame==frame){
   // Cached observation never reacquires READ3. Recheck the same Source on
   // both sides of selecting its original bytes and retain any late refusal.
   let before=source.current().err();
   let mut bytes=source.prekey_claim_histories[index].packet.clone();
   let after=source.current().err();
   let existing=&mut source.prekey_claim_histories[index];
   if !existing.first_present {if let Some(first)=before.or(after){existing.first=first;existing.first_present=true;
    if existing.packet.len()>=16{existing.packet[8..12].copy_from_slice(&1u32.to_be_bytes());existing.packet[12..16].copy_from_slice(&first.to_be_bytes());bytes[8..12].copy_from_slice(&1u32.to_be_bytes());bytes[12..16].copy_from_slice(&first.to_be_bytes())}
   }}
   return if bytes.is_empty(){Err(if existing.first_present&&existing.first!=0{existing.first}else{UNKNOWN})}else{Ok(bytes)}
  }
  if source.prekey_claim_histories.len()>=32{return Err(BOUND)}
  source.prekey_claim_histories.try_reserve(1).map_err(|_|BOUND)?;
  let original=public_copy(frame,16384)?;
  let mut raw=std::ptr::null_mut();let status=unsafe{veil_private_product_prekey_claim_history_open_v1(source.raw,frame.as_ptr(),frame.len(),&mut raw)};
  if raw.is_null(){return Err(if status!=0{status}else{UNKNOWN})}
  // Install partial custody before inspecting the open result or copying data.
  source.prekey_claim_histories.push(ClaimHistory{raw,ambiguous_returned:std::ptr::null_mut(),frame:original,packet:Vec::new(),first:source.first,first_present:source.first!=0,close_selected:false});
  let h=source.prekey_claim_histories.last_mut().ok_or(UNKNOWN)?;
  h.retain_native_first();if status!=0&&!h.first_present{h.first=status;h.first_present=true}
  let mut data=vec![0u8;65536];let mut written=0usize;
  let copied=unsafe{veil_private_product_prekey_claim_history_copy_v1(h.raw,data.as_mut_ptr(),data.len(),&mut written)};
  if written>data.len(){if !h.first_present{h.first=UNKNOWN;h.first_present=true}return Err(if h.first!=0{h.first}else{UNKNOWN})}
  data.truncate(written);if copied!=0&&!h.first_present{h.first=copied;h.first_present=true}
  let mut packet=b"YNXPKH2\0".to_vec();packet.extend(u32::from(h.first_present).to_be_bytes());packet.extend(h.first.to_be_bytes());packet.extend((data.len()as u32).to_be_bytes());packet.extend(data);
  h.packet=packet.clone();Ok(packet)
 })
}
// Close only the originally selected historical child. A nonzero status can
// accompany physical closure; the facts remain observable on a later call.
fn close_claim_history(source_id:i64,frame:&[u8])->Result<(i32,[i64;5]),i32>{
 if frame.is_empty()||frame.len()>16384{return Err(BOUND)}
 with_source(source_id,true,|source|{
  let history=source.prekey_claim_histories.iter_mut().find(|h|h.frame==frame).ok_or(4)?;
  let status=match history.close(){Ok(())=>0,Err(code)=>code};
  let drained=history.drained();let first=history.first;
  let facts=[1,i64::from(history.first_present),i64::from(first),i64::from(drained),i64::from(!drained&&history.close_selected)];
  if status!=0{source.observe(status);}Ok((status,facts))
 })
}
#[derive(Serialize, Deserialize)]#[serde(deny_unknown_fields)]
struct PublishBody { operation: String, bundle: String, #[serde(rename="bundleSHA256")]bundle_sha256: String }
#[derive(Serialize, Deserialize)]#[serde(deny_unknown_fields, rename_all="camelCase")]
struct ClaimBody { peer: String, peer_device: String, route: String, logical: String }
#[derive(Serialize, Deserialize)]#[serde(deny_unknown_fields)]
struct Transport { method: String, authority: String, origin: String, path: String }
#[derive(Deserialize)]#[serde(deny_unknown_fields, rename_all="camelCase")]
struct Observation {
 version: u32, kind: String, account: String, device: String, root_digest: String,
 registration_digest: String, final_digest: String, current_digest: String,
 current_sequence: String, revocation_checkpoint_digest: String,
 #[serde(rename="observedIssuedMS")]issued: i64, #[serde(rename="observedExpiresMS")]expires: i64,
}
struct Target { operation: PrekeyOperation, logical: String, peer: String, peer_device: String, route: String, bundle: Option<Vec<u8>>, bundle_digest: [u8;32] }
fn digest(bytes: &[u8])->[u8;32] { Sha256::digest(bytes).into() }
fn public_copy(bytes: &[u8], cap: usize)->Result<Vec<u8>,i32> {
 if bytes.is_empty() || bytes.len()>cap { return Err(BOUND) }
 let mut out=Vec::new();out.try_reserve_exact(bytes.len()).map_err(|_|BOUND)?;out.extend_from_slice(bytes);Ok(out)
}
fn canonical<T: Serialize + for<'de> Deserialize<'de>>(raw: &[u8], cap: usize)->Result<T,i32> {
 if raw.is_empty() || raw.len()>cap { return Err(BOUND) }
 let value:T=serde_json::from_slice(raw).map_err(|_|MISMATCH)?;
 if serde_json::to_vec(&value).map_err(|_|MISMATCH)?.as_slice()!=raw { return Err(MISMATCH) }Ok(value)
}
fn hex32(text: &str)->Result<[u8;32],i32> {
 if text.len()!=64 || !text.bytes().all(|c|c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) { return Err(MISMATCH) }
 let mut out=[0;32];for(i,v)in out.iter_mut().enumerate(){*v=u8::from_str_radix(&text[i*2..i*2+2],16).map_err(|_|MISMATCH)?;}Ok(out)
}
fn sequence(text: &str, nonzero: bool)->Result<u64,i32> {
 let out=text.parse::<u64>().map_err(|_|MISMATCH)?;
 if out.to_string()!=text || (nonzero && out==0) { return Err(MISMATCH) }Ok(out)
}
fn target(body: &[u8], transport: &[u8])->Result<Target,i32> {
 let t:Transport=canonical(transport,8192)?;
 if t.method!="POST" || t.origin!="https://social.ynxweb4.com" { return Err(MISMATCH) }
 let prefix=match t.authority.as_str(){"social.ynxweb4.com"=>"/v4/prekeys/","social-qa.ynxweb4.com:18443"|"127.0.0.1:18443"=>"/m1qa/v4/prekeys/",_=>return Err(MISMATCH)};
 if t.path==format!("{prefix}publish") {
  let p:PublishBody=canonical(body,16384)?;let bytes=B64.decode(&p.bundle).map_err(|_|MISMATCH)?;
  if bytes.is_empty() || bytes.len()>16384 || B64.encode(&bytes)!=p.bundle || digest(&bytes)!=hex32(&p.bundle_sha256)? { return Err(MISMATCH) }
  Ok(Target{operation:PrekeyOperation::PublishOwnBundle,logical:p.operation,peer:String::new(),peer_device:String::new(),route:String::new(),bundle_digest:digest(&bytes),bundle:Some(bytes)})
 }else if t.path==format!("{prefix}claim") {
  let p:ClaimBody=canonical(body,16384)?;
  Ok(Target{operation:PrekeyOperation::ClaimPeerBundle,logical:p.logical,peer:p.peer,peer_device:p.peer_device,route:p.route,bundle:None,bundle_digest:[0;32]})
 }else{Err(MISMATCH)}
}
struct CopyContext { output: Option<DeviceCopy> }
unsafe extern "C" fn copy_device(context: *mut c_void, input: *const SourceOriginals)->i32 {
 match catch_unwind(AssertUnwindSafe(||->Result<(),i32>{
  if context.is_null() || input.is_null() || (input as usize)%std::mem::align_of::<SourceOriginals>()!=0 { return Err(BOUND) }
  let context=unsafe{&mut *context.cast::<CopyContext>()};if context.output.is_some(){return Err(DUPLICATE)}
  let i=unsafe{&*input};if i.version!=1 || i.size as usize!=std::mem::size_of::<SourceOriginals>() || i.device.version!=1 || i.device.predecessor_count>255 { return Err(BOUND) }
  let predecessors=if i.device.predecessor_count==0{&[][..]}else{
   if i.device.predecessors.is_null() || (i.device.predecessors as usize)%std::mem::align_of::<Span>()!=0 { return Err(BOUND) }
   unsafe{std::slice::from_raw_parts(i.device.predecessors,i.device.predecessor_count)}
  };
  let mut total=0usize;
  let mut copy=|s:Span|->Result<Vec<u8>,i32>{if s.data.is_null() || s.size==0 || s.size>65536{return Err(BOUND)}total=total.checked_add(s.size).ok_or(BOUND)?;if total>393216{return Err(BOUND)}public_copy(unsafe{std::slice::from_raw_parts(s.data,s.size)},65536)};
  let singles=[copy(i.device.final_raw)?,copy(i.device.current)?,copy(i.device.terminal)?,copy(i.device.checkpoint)?];
  let mut history=Vec::new();history.try_reserve_exact(predecessors.len()).map_err(|_|BOUND)?;for span in predecessors{history.push(copy(*span)?)}
  // Install BEFORE the C post-current. A late refusal never destroys this copy.
  context.output=Some(DeviceCopy{singles,predecessors:history,binding:i.binding.clone(),source_reference:i.source_reference});Ok(())
 })){Ok(Ok(()))=>0,Ok(Err(code))=>code,Err(_)=>UNKNOWN}
}
fn deadlines(budget: u64)->Result<(Instant,u64,i64),i32> {
 if !(1..=30000).contains(&budget){return Err(BOUND)}let started=Instant::now();let mut ns=0;
 let status=unsafe{ynx_private_product_prekey_monotonic_ns_v1(&mut ns)};if status!=0{return Err(status)}
 let delta=budget.checked_mul(1000000).ok_or(BOUND)?;
 Ok((started.checked_add(Duration::from_nanos(delta)).ok_or(BOUND)?,ns.checked_add(delta).ok_or(BOUND)?,crate::source_evidence::now_ms().map_err(|_|MISMATCH)?))
}
fn capture(source_id:i64, body:&[u8], transport:&[u8], budget:u64, requested:&Target, expected_own:Option<&[u8]>, deadline:Instant,deadline_ns:u64,issued:i64)->Result<CapturedRequest,(i32,Option<CapturedRequest>)>{
 let mut result=None;
 let call=with_source(source_id,false,|source|{
  if source.prekey_requests.iter().any(|r|r.operation==requested.operation && r.logical==requested.logical){return Err(DUPLICATE)}
  if source.prekey_requests.len()>=32{return Err(BOUND)}
  source.prekey_requests.push(CaptureAttempt{operation:requested.operation,logical:requested.logical.clone(),body_hash:digest(body),transport_hash:digest(transport),nonce:[0;32],device:None,startup:None,captured:None,public_packet:None,first:0});
  let index=source.prekey_requests.len()-1;
  let build=(||->Result<CapturedRequest,i32>{
   source.current()?;
   if Instant::now()>=deadline{return Err(MISMATCH)}
   rand::rngs::OsRng.try_fill_bytes(&mut source.prekey_requests[index].nonce).map_err(|_|UNKNOWN)?;
   if source.prekey_requests[index].nonce==[0;32]{return Err(UNKNOWN)}
   let mut copied=CopyContext{output:None};let status=unsafe{veil_private_product_prekey_request_originals_v1(source.raw,copy_device,(&mut copied as *mut CopyContext).cast())};
   source.prekey_requests[index].device=copied.output;
   if status!=0{return Err(source.observe(status))}
   let startup=crate::message_custody_ffi::with_selected_prekey_startup_originals(|public|->Result<StartupCopy,i32>{
    Ok(StartupCopy{root:public_copy(public.account_root,16384)?,registration:public_copy(public.account_registration,16384)?,source_hashes:[digest(public.source_manifest),digest(public.source_issuer),digest(public.source_anchor)]})
   });
   let (copied,late)=match startup{Ok(value)=>(Some(value),None),Err((code,value))=>(value,Some(code))};
   if let Some(copied)=copied{source.prekey_requests[index].startup=Some(copied?)}
   if let Some(code)=late{return Err(source.observe(code))}
   source.current()?;
   let attempt=&source.prekey_requests[index];let d=attempt.device.as_ref().ok_or(UNKNOWN)?;let a=attempt.startup.as_ref().ok_or(UNKNOWN)?;
   if digest(&a.root)!=d.binding.root || digest(&a.registration)!=d.binding.registration || d.source_reference==[0;32]{return Err(MISMATCH)}
   let predecessors:Vec<&[u8]>=d.predecessors.iter().map(Vec::as_slice).collect();
   let device=OriginalDeviceRecords::canonical_transport(&d.singles[0],&d.singles[1],&predecessors,&d.singles[2],&d.singles[3]).map_err(|_|MISMATCH)?;
   if device.len()>393216{return Err(BOUND)}let records=OriginalDeviceRecords::parse(&device).map_err(|_|MISMATCH)?;
   if !records.with_native_core_binding(|root,registration,classic,pq|root==&d.binding.root&&registration==&d.binding.registration&&classic==&d.binding.classic&&pq==&d.binding.pq).map_err(|_|MISMATCH)?{return Err(MISMATCH)}
   let public=serde_json::to_vec(&records.public_projection().map_err(|_|MISMATCH)?).map_err(|_|MISMATCH)?;
   let p:Observation=serde_json::from_slice(&public).map_err(|_|MISMATCH)?;
   if p.version!=1 || p.kind!="accepted-device-observation" || hex32(&p.root_digest)?!=d.binding.root || hex32(&p.registration_digest)?!=d.binding.registration || hex32(&p.final_digest)?!=digest(&d.singles[0]) || hex32(&p.current_digest)?!=digest(&d.singles[1]) || hex32(&p.revocation_checkpoint_digest)?==[0;32] {return Err(MISMATCH)}
   let checkpoint=crate::source_evidence::observe_device_original_body(&d.singles[3],"first-device-independent-checkpoint-anchor").map_err(|_|MISMATCH)?;
   let checkpoint:EngineCheckpointBody=canonical(&checkpoint,65536)?;
   if checkpoint.version!=1 || checkpoint.purpose!="SOCIAL_FIRST_DEVICE_INDEPENDENT_CHECKPOINT_V1"{return Err(MISMATCH)}
   if requested.operation==PrekeyOperation::PublishOwnBundle && (expected_own.is_none() || requested.bundle.as_deref()!=expected_own){return Err(MISMATCH)}
   let expires=issued.checked_add(i64::try_from(budget).map_err(|_|BOUND)?).ok_or(BOUND)?.min(p.expires);
   if issued<p.issued || expires<=issued || Instant::now()>=deadline {return Err(MISMATCH)}
   let mut hashes=[[0;32];10];hashes[0]=d.binding.root;hashes[1]=d.binding.registration;hashes[2]=digest(&device);hashes[3]=d.source_reference;hashes[4]=digest(body);hashes[5]=digest(transport);hashes[6]=attempt.nonce;hashes[7..10].copy_from_slice(&a.source_hashes);
   let request=DeviceRequest{projection:DeviceProjection{operation:requested.operation,actor:p.account,device:p.device,classic:B64.encode(d.binding.classic),pq:B64.encode(d.binding.pq),peer:requested.peer.clone(),peer_device:requested.peer_device.clone(),route:requested.route.clone(),logical:requested.logical.clone(),bundle_digest:requested.bundle_digest},originals:hashes,generation:sequence(&p.current_sequence,true)?,floor:sequence(&checkpoint.floor,false)?,issued_ms:issued,expires_ms:expires,deadline};
   let exact=frame(&request).map_err(|_|MISMATCH)?;
   Ok(CapturedRequest{request,frame:exact,root:a.root.clone(),registration:a.registration.clone(),device,body:public_copy(body,16384)?,transport:public_copy(transport,8192)?,deadline_ns})
  })();
  match build{Ok(captured)=>{source.prekey_requests[index].captured=Some(captured.clone());result=Some(captured);let late=source.current();if let Err(code)=late{source.prekey_requests[index].first=code;return Err(code)}Ok(())},Err(code)=>{source.prekey_requests[index].first=code;Err(code)}}
 });match call{Ok(())=>result.ok_or((UNKNOWN,None)),Err(code)=>Err((code,result))}
}
#[derive(Serialize)]#[serde(rename_all="camelCase")]
struct Authorize { version:u32,device_proof:String,account_root:String,account_registration:String,device_originals:String,request_body:String,transport_original:String }
fn packet(captured:&CapturedRequest,a:&[u8],b:&[u8])->Result<Vec<u8>,i32>{
 if a.len()!=64 || b.len()!=4627{return Err(MISMATCH)}
 let mut proof=b"YNXPKP1\0".to_vec();proof.extend((captured.frame.len()as u32).to_be_bytes());proof.extend_from_slice(&captured.frame);proof.extend_from_slice(a);proof.extend_from_slice(b);
 let json=serde_json::to_vec(&Authorize{version:1,device_proof:B64.encode(proof),account_root:B64.encode(&captured.root),account_registration:B64.encode(&captured.registration),device_originals:B64.encode(&captured.device),request_body:B64.encode(&captured.body),transport_original:B64.encode(&captured.transport)}).map_err(|_|MISMATCH)?;
 if json.len()>HTTP_CAP{return Err(BOUND)}
 let mut out=b"YNXPKA1\0".to_vec();out.extend((captured.frame.len()as u32).to_be_bytes());out.extend_from_slice(&captured.frame);out.extend((json.len()as u32).to_be_bytes());out.extend(json);out.extend(captured.request.originals[6]);if out.len()>PUBLIC_CAP{return Err(BOUND)}Ok(out)
}
fn retain_result(source_id:i64, captured:&CapturedRequest, result:Option<Vec<u8>>, code:i32)->Result<(),i32>{
 with_source(source_id,true,|source|{let original=source.prekey_requests.iter_mut().find(|r|r.nonce==captured.request.originals[6]&&r.operation==captured.request.projection.operation&&r.logical==captured.request.projection.logical).ok_or(UNKNOWN)?;
  if original.public_packet.is_some(){return Err(DUPLICATE)}if let Some(result)=result{original.public_packet=Some(result)}if code!=0&&original.first==0{original.first=code}Ok(())})
}
fn produce(source_id:i64,body:&[u8],transport:&[u8],budget:u64)->Result<Vec<u8>,i32>{
 let requested=target(body,transport)?;
 // Refuse the already selected logical BEFORE even the public own-bundle borrow.
 with_source(source_id,false,|source|{if source.prekey_requests.iter().any(|r|r.operation==requested.operation&&r.logical==requested.logical){return Err(DUPLICATE)}if source.prekey_requests.len()>=32{return Err(BOUND)}Ok(())})?;
 let (deadline,deadline_ns,issued)=deadlines(budget)?;
 // Existing normal inventory chooses held versus cold ONCE. No silent fallback.
 let own=if requested.operation==PrekeyOperation::PublishOwnBundle{Some(super::initial_public_bundle::copy_same_source(source_id)?)}else{None};
 let captured=capture(source_id,body,transport,budget,&requested,own.as_deref(),deadline,deadline_ns,issued).map_err(|(code,_)|code)?;
 let produced=super::prekey_producer::produce(source_id,captured.request.clone(),captured.deadline_ns,|actual,a,b|{
  if frame(actual).map_err(|_|MISMATCH)?!=captured.frame{return Err(MISMATCH)}packet(&captured,a,b)
 });
 let (output,mut status)=match produced{Ok(result)=>match result{Ok(bytes)=>(Some(bytes),0),Err(code)=>(None,code)},Err((code,result))=>(result.and_then(Result::ok),code)};
 // Retain the SAME public result before interpreting any late/cleanup status.
 retain_result(source_id,&captured,output.clone(),status)?;
 if status==0{if let Some(own)=own.as_deref(){match super::initial_public_bundle::copy_same_source(source_id){Ok(current)if current==own=>{},Ok(_)=>status=MISMATCH,Err(code)=>status=code}}}
 if status==0{if let Err(code)=crate::product_jni::initial_prekey_public_current(source_id,&captured.frame,&captured.request.originals[6]){status=code}}
 if status!=0{with_source(source_id,true,|source|{if let Some(r)=source.prekey_requests.iter_mut().find(|r|r.nonce==captured.request.originals[6]){if r.first==0{r.first=status}}Ok(())})?;return Err(status)}
 output.ok_or(UNKNOWN)
}
fn range(p:*const u8,n:usize)->Option<(usize,usize)>{let a=p as usize;if a==0{return None}Some((a,a.checked_add(n)?))}
fn apart(a:(usize,usize),b:(usize,usize))->bool{a.1<=b.0||b.1<=a.0}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_private_product_prekey_claim_history_v1(source:i64,frame:*const u8,n:usize,out:*mut u8,capacity:usize,written:*mut usize)->i32{
 if source<=0||n==0||n>16384||capacity!=65556||written.is_null()||(written as usize)%std::mem::align_of::<usize>()!=0{return BOUND}
 let(Some(f),Some(o),Some(w))=(range(frame,n),range(out,capacity),range(written.cast(),std::mem::size_of::<usize>()))else{return BOUND};
 if !apart(f,o)||!apart(f,w)||!apart(o,w){return BOUND}unsafe{written.write(0)};
 match catch_unwind(AssertUnwindSafe(||->Result<(),i32>{
  let frame=unsafe{std::slice::from_raw_parts(frame,n)};let bytes=claim_history(source,frame)?;
  if bytes.len()>capacity{return Err(BOUND)}unsafe{std::ptr::copy_nonoverlapping(bytes.as_ptr(),out,bytes.len());written.write(bytes.len())};Ok(())
 })){Ok(Ok(()))=>0,Ok(Err(code))=>code,Err(_)=>UNKNOWN}
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_private_product_prekey_claim_history_close_v1(source:i64,frame:*const u8,n:usize,facts:*mut i64)->i32{
 if source<=0||n==0||n>16384||facts.is_null()||(facts as usize)%std::mem::align_of::<i64>()!=0{return BOUND}
 let(Some(f),Some(o))=(range(frame,n),range(facts.cast(),5*std::mem::size_of::<i64>()))else{return BOUND};if !apart(f,o){return BOUND}
 match catch_unwind(AssertUnwindSafe(||->Result<i32,i32>{
  let frame=unsafe{std::slice::from_raw_parts(frame,n)};let(status,values)=close_claim_history(source,frame)?;
  unsafe{std::ptr::copy_nonoverlapping(values.as_ptr(),facts,values.len())};Ok(status)
 })){Ok(Ok(code))=>code,Ok(Err(code))=>code,Err(_)=>UNKNOWN}
}
fn sinks(body:*const u8,bn:usize,transport:*const u8,tn:usize,out:*mut u8,cap:usize,written:*mut usize)->bool{
 if bn==0||bn>16384||tn==0||tn>8192||cap!=PUBLIC_CAP||written.is_null()||(written as usize)%std::mem::align_of::<usize>()!=0{return false}
 let(Some(b),Some(t),Some(o),Some(w))=(range(body,bn),range(transport,tn),range(out,cap),range(written.cast(),std::mem::size_of::<usize>()))else{return false};apart(b,o)&&apart(b,w)&&apart(t,o)&&apart(t,w)&&apart(o,w)
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_private_product_prekey_request_produce_v1(source:i64,body:*const u8,bn:usize,transport:*const u8,tn:usize,budget:u64,out:*mut u8,cap:usize,written:*mut usize)->i32{
 if source<=0||!sinks(body,bn,transport,tn,out,cap,written){return BOUND}unsafe{written.write(0)};
 match catch_unwind(AssertUnwindSafe(||->Result<(),i32>{
  let body=public_copy(unsafe{std::slice::from_raw_parts(body,bn)},16384)?;let transport=public_copy(unsafe{std::slice::from_raw_parts(transport,tn)},8192)?;
  let bytes=produce(source,&body,&transport,budget)?;if bytes.len()>cap{return Err(BOUND)}
  // No Java/network callback. Publish length only after all owner/current fences.
  unsafe{std::ptr::copy_nonoverlapping(bytes.as_ptr(),out,bytes.len());written.write(bytes.len())};Ok(())
 })){Ok(Ok(()))=>0,Ok(Err(code))=>code,Err(_)=>{crate::product_jni::initial_prekey_mark_unknown(source);UNKNOWN}}
}
// Read-only result reconciliation for THIS exact effect request. No Source
// current, new nonce, signature, authorization HTTP, key dispatch or retry.
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_private_product_prekey_request_retained_v1(source:i64,body:*const u8,bn:usize,transport:*const u8,tn:usize,out:*mut u8,cap:usize,written:*mut usize)->i32{
 if source<=0||!sinks(body,bn,transport,tn,out,cap,written){return BOUND}unsafe{written.write(0)};
 match catch_unwind(AssertUnwindSafe(||->Result<(),i32>{
  let body=unsafe{std::slice::from_raw_parts(body,bn)};let transport=unsafe{std::slice::from_raw_parts(transport,tn)};let requested=target(body,transport)?;
  let bytes=with_source(source,true,|held|{let r=held.prekey_requests.iter().find(|r|r.operation==requested.operation&&r.logical==requested.logical&&r.body_hash==digest(body)&&r.transport_hash==digest(transport)).ok_or(4)?;
   let first=if r.first!=0{r.first}else{held.first};let state=if r.public_packet.is_some(){if first==0{1u32}else{2}}else{3};let mut bytes=b"YNXPKQ1\0".to_vec();bytes.extend(state.to_be_bytes());bytes.extend(first.to_be_bytes());bytes.extend(r.nonce);let packet=r.public_packet.as_deref().unwrap_or(&[]);bytes.extend((packet.len()as u32).to_be_bytes());bytes.extend(packet);Ok(bytes)})?;
  if bytes.len()>cap{return Err(BOUND)}unsafe{std::ptr::copy_nonoverlapping(bytes.as_ptr(),out,bytes.len());written.write(bytes.len())};Ok(())
 })){Ok(Ok(()))=>0,Ok(Err(code))=>code,Err(_)=>UNKNOWN}
}

#[cfg(test)]mod request_capture_controls {
 use super::*;
 fn claim()->Vec<u8>{br#"{"peer":"qa-peer","peerDevice":"qa-device","route":"qa-route","logical":"12345678-1234-4123-8123-123456789abc"}"#.to_vec()}
 fn transport(path:&str)->Vec<u8>{serde_json::to_vec(&Transport{method:"POST".into(),authority:"social-qa.ynxweb4.com:18443".into(),origin:"https://social.ynxweb4.com".into(),path:path.into()}).unwrap()}
 #[test]fn claim_targets_only_no_fabricated_peer_bundle(){let q=target(&claim(),&transport("/m1qa/v4/prekeys/claim")).unwrap();assert_eq!(q.operation,PrekeyOperation::ClaimPeerBundle);assert!(q.bundle.is_none());assert_eq!(q.bundle_digest,[0;32]);assert_eq!(q.peer,"qa-peer");}
 #[test]fn final_effect_transport_not_authorize(){assert!(target(&claim(),&transport("/m1qa/v4/prekeys/authorize")).is_err());}
 #[test]fn transport_query_and_unknown_authority_refused(){assert!(target(&claim(),&transport("/m1qa/v4/prekeys/claim?x=1")).is_err());let mut t:Transport=serde_json::from_slice(&transport("/m1qa/v4/prekeys/claim")).unwrap();t.authority="attacker.invalid".into();assert!(target(&claim(),&serde_json::to_vec(&t).unwrap()).is_err());}
 #[test]fn transport_method_origin_and_path_are_closed(){for (method,origin,path)in[("GET","https://social.ynxweb4.com","/m1qa/v4/prekeys/claim"),("POST","https://other.invalid","/m1qa/v4/prekeys/claim"),("POST","https://social.ynxweb4.com","/v4/prekeys/claim")]{let t=Transport{method:method.into(),origin:origin.into(),authority:"social-qa.ynxweb4.com:18443".into(),path:path.into()};assert!(target(&claim(),&serde_json::to_vec(&t).unwrap()).is_err());}}
 #[test]fn body_unknown_fields_order_and_suffix_refused(){let t=transport("/m1qa/v4/prekeys/claim");for raw in [br#"{"peer":"a","peerDevice":"d","route":"r","logical":"x","approved":true}"#.as_slice(),br#"{"peerDevice":"d","peer":"a","route":"r","logical":"x"}"#.as_slice()]{assert!(target(raw,&t).is_err())}let mut raw=claim();raw.push(b' ');assert!(target(&raw,&t).is_err());}
 #[test]fn public_bundle_digest_and_canonical_base64_must_match(){let bytes=b"PUBLIC-CODEC-DATA-NOT-AN-AUTHORIZED-BUNDLE";let mut p=PublishBody{operation:format!("fd2-{}",B64.encode([7;32])),bundle:B64.encode(bytes),bundle_sha256:Sha256::digest(bytes).iter().map(|byte|format!("{byte:02x}")).collect::<String>()};let t=transport("/m1qa/v4/prekeys/publish");assert_eq!(target(&serde_json::to_vec(&p).unwrap(),&t).unwrap().bundle.as_deref(),Some(bytes.as_slice()));p.bundle_sha256="00".repeat(32);assert!(target(&serde_json::to_vec(&p).unwrap(),&t).is_err());p.bundle.push('=');assert!(target(&serde_json::to_vec(&p).unwrap(),&t).is_err());}
 #[test]fn sequence_zero_floor_is_not_zero_generation(){assert_eq!(sequence("0",false).unwrap(),0);assert!(sequence("0",true).is_err());assert_eq!(sequence("7",true).unwrap(),7);assert!(sequence("07",true).is_err());assert!(sequence("-1",false).is_err());}
 #[test]fn hash_text_is_exact_lowercase_32(){assert_eq!(hex32(&"ab".repeat(32)).unwrap(),[0xab;32]);for text in ["AB".repeat(32),"aa".repeat(31),"gg".repeat(32)]{assert!(hex32(&text).is_err())}}
 #[test]fn foreign_output_overlap_is_refused_before_copy(){let mut b=[0u8;16];let mut n=0usize;let p=b.as_mut_ptr();assert!(!sinks(p,1,p,1,p,PUBLIC_CAP,&mut n));assert!(!sinks(p,0,p,1,p,PUBLIC_CAP,&mut n));assert!(!sinks(p,1,p,1,p,32768,&mut n));}
}
