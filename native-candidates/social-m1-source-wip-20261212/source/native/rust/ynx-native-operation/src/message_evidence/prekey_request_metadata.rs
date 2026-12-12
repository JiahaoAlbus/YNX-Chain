//! Match the closed ongoing-prekey possession frame to SAME accepted originals.
//! No Root/Source constructor or authority is returned by this DATA boundary.
#![allow(unsafe_code)]
use super::*;
use crate::source_evidence::prekey_request::{device_proof::decode_frame,PrekeyOperation};
use std::{ffi::c_void,time::Instant};
#[repr(C)]#[derive(Clone,Copy)]struct Span{data:*const u8,size:usize}
#[repr(C)]struct Input{version:u32,final_raw:Span,current:Span,terminal:Span,checkpoint:Span,predecessors:*const Span,predecessor_count:usize}
#[repr(C)]struct Binding{root:[u8;32],registration:[u8;32],classic:[u8;33],pq:[u8;2592]}
#[repr(C)]#[derive(Clone,Copy,Default)]struct Projection{version:u32,operation:u32,issued_ms:i64,expires_ms:i64,nonce:[u8;32],frame_sha256:[u8;32]}
unsafe fn part<'a>(_owner:&'a Input,b:Span)->Result<&'a[u8],Error>{
 if b.data.is_null()||b.size==0||b.size>65536{return Err(Error::Bounds)}
 Ok(unsafe{std::slice::from_raw_parts(b.data,b.size)})
}
fn overlap(a:usize,n:usize,b:usize,m:usize)->bool{n!=0&&m!=0&&(a.checked_add(n).is_none()||b.checked_add(m).is_none()||a<b.saturating_add(m)&&b<a.saturating_add(n))}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_prekey_device_frame_match_v1(input:*const c_void,binding:*const c_void,source:*const u8,frame:*const u8,n:usize,out:*mut c_void)->i32{
 unsafe{match_frame(input,binding,source,frame,n,out,false)}
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_prekey_read_frame_match_v1(input:*const c_void,binding:*const c_void,source:*const u8,frame:*const u8,n:usize,out:*mut c_void)->i32{
 unsafe{match_frame(input,binding,source,frame,n,out,true)}
}
// DATA-only storage key for the already matched claim frame. This does not
// accept a peer grant or make a Source current. The caller must first match
// this exact frame against the actual Source/device and maintain its custody.
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_prekey_claim_logical_key_v1(frame:*const u8,n:usize,out:*mut u8)->i32{
 if frame.is_null()||out.is_null()||n==0||n>16384||overlap(frame as usize,n,out as usize,32){return 2}
 let result=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||->Result<[u8;32],Error>{
  let r=decode_frame(unsafe{std::slice::from_raw_parts(frame,n)},Instant::now())?;
  if r.projection.operation!=PrekeyOperation::ClaimPeerBundle{return Err(Error::Binding)}
  let mut h=Sha256::new();h.update(b"YNX/SOCIAL/INITIAL-PREKEY-CLAIM-LOGICAL-ONCE/V1\0");h.update(r.projection.logical.as_bytes());Ok(h.finalize().into())
 }));
 match result{Ok(Ok(key))=>{unsafe{std::ptr::copy_nonoverlapping(key.as_ptr(),out,32)};0},Ok(Err(_))=>7,Err(_)=>8}
}
#[cfg(test)]mod claim_logical_key_controls{
 use super::*;
 use crate::source_evidence::prekey_request::device_proof::{DeviceProjection,DeviceRequest,frame};
 use std::time::Duration;
 fn request()->DeviceRequest{
  let mut classic=[1u8;33];classic[0]=5;
  DeviceRequest{projection:DeviceProjection{operation:PrekeyOperation::ClaimPeerBundle,actor:"PUBLIC-actor".into(),device:"PUBLIC-local".into(),classic:B64.encode(classic),pq:B64.encode([2u8;2592]),peer:"PUBLIC-peer".into(),peer_device:"PUBLIC-remote".into(),route:"PUBLIC-route".into(),logical:"12345678-1234-4123-8123-123456789abc".into(),bundle_digest:[0;32]},originals:[[3;32];10],generation:1,floor:0,issued_ms:1,expires_ms:1001,deadline:Instant::now()+Duration::from_secs(1)}
 }
 fn key(bytes:&[u8])->Result<[u8;32],i32>{let mut out=[0;32];let status=unsafe{ynx_prekey_claim_logical_key_v1(bytes.as_ptr(),bytes.len(),out.as_mut_ptr())};if status==0{Ok(out)}else{Err(status)}}
 #[test]fn same_logical_different_nonce_and_target_keep_same_index(){let a=request();let mut b=a.clone();b.originals[6]=[9;32];b.projection.peer="PUBLIC-other".into();assert_eq!(key(&frame(&a).unwrap()),key(&frame(&b).unwrap()));b.projection.logical="12345678-1234-4123-8123-123456789abd".into();assert_ne!(key(&frame(&a).unwrap()),key(&frame(&b).unwrap()));}
 #[test]fn malformed_frame_and_overlap_never_write_output(){let raw=frame(&request()).unwrap();for n in [0,1,raw.len()-1]{assert!(key(&raw[..n]).is_err());}let mut raw=raw;let p=raw.as_mut_ptr();assert_ne!(unsafe{ynx_prekey_claim_logical_key_v1(p,raw.len(),p)},0);}
}
unsafe fn match_frame(input:*const c_void,binding:*const c_void,source:*const u8,frame:*const u8,n:usize,out:*mut c_void,read:bool)->i32{
 if input.is_null()||binding.is_null()||source.is_null()||frame.is_null()||out.is_null()||n==0||n>16384||(input as usize)%std::mem::align_of::<Input>()!=0||(out as usize)%std::mem::align_of::<Projection>()!=0{return 2}
 let result=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||->Result<Projection,Error>{
  let i=unsafe{&*input.cast::<Input>()};let b=unsafe{&*binding.cast::<Binding>()};
  if i.version!=1||i.predecessor_count>255||(i.predecessor_count!=0&&(i.predecessors.is_null()||(i.predecessors as usize)%std::mem::align_of::<Span>()!=0)){return Err(Error::Bounds)}
  let ps=if i.predecessor_count==0{&[][..]}else{unsafe{std::slice::from_raw_parts(i.predecessors,i.predecessor_count)}};
  let sink=(out as usize,std::mem::size_of::<Projection>());
  for(a,n)in[(input as usize,std::mem::size_of::<Input>()),(binding as usize,std::mem::size_of::<Binding>()),(source as usize,32),(frame as usize,n),(i.predecessors as usize,std::mem::size_of_val(ps))]{if overlap(sink.0,sink.1,a,n){return Err(Error::Bounds)}}
  let mut total=0usize;for p in [i.final_raw,i.current,i.terminal,i.checkpoint].iter().chain(ps.iter()){total=total.checked_add(p.size).ok_or(Error::Bounds)?;if total>393216||overlap(sink.0,sink.1,p.data as usize,p.size){return Err(Error::Bounds)}}
  let frame=unsafe{std::slice::from_raw_parts(frame,n)};
  // Local Instant is never accepted from the wire or promoted to authority.
  // The actual C owner keeps its original CLOCK_MONOTONIC deadline separately.
  let mut predecessor=Vec::new();for p in ps{predecessor.push(unsafe{part(i,*p)}?)}
  let wire=OriginalDeviceRecords::canonical_transport(unsafe{part(i,i.final_raw)}?,unsafe{part(i,i.current)}?,&predecessor,unsafe{part(i,i.terminal)}?,unsafe{part(i,i.checkpoint)}?)?;
  let records=OriginalDeviceRecords::parse(&wire)?;let p=records.public_projection()?;
  let source=unsafe{&*source.cast::<[u8;32]>()};
  if read{
   let r=crate::source_evidence::prekey_request::device_read_proof::ReadRequest::decode(frame,Instant::now()).map_err(|_|Error::Binding)?;let r=&r.body;
   if r.account_root!=b.root||r.account_registration!=b.registration||&r.source_reference!=source||r.actor!=p.account||r.device!=p.device||r.issued_ms<p.issued||r.expires_ms>p.expires||r.device_originals!=<[u8;32]>::from(Sha256::digest(&wire)){return Err(Error::Binding)}
   let paired=records.with_native_core_binding(|root,registration,classic,pq|root==&b.root&&registration==&b.registration&&classic==&b.classic&&pq==&b.pq&&B64.encode(classic)==r.classic&&B64.encode(pq)==r.pq)?;if !paired{return Err(Error::Binding)}
   return Ok(Projection{version:1,operation:3,issued_ms:r.issued_ms,expires_ms:r.expires_ms,nonce:r.nonce,frame_sha256:Sha256::digest(frame).into()})
  }
  let r=decode_frame(frame,Instant::now()).map_err(|_|Error::Binding)?;
  if r.originals[0]!=b.root||r.originals[1]!=b.registration||&r.originals[3]!=source||r.projection.actor!=p.account||r.projection.device!=p.device||r.issued_ms<p.issued||r.expires_ms>p.expires{return Err(Error::Binding)}
  let sequence=p.current_sequence.parse::<u64>().map_err(|_|Error::Bounds)?;
  if sequence!=r.generation||p.current_sequence!=sequence.to_string(){return Err(Error::Binding)}
  let paired=records.with_native_core_binding(|root,registration,classic,pq|root==&b.root&&registration==&b.registration&&classic==&b.classic&&pq==&b.pq&&B64.encode(classic)==r.projection.classic&&B64.encode(pq)==r.projection.pq)?;
  if !paired{return Err(Error::Binding)}
  let body=crate::source_evidence::observe_device_original_body(unsafe{part(i,i.checkpoint)}?,"first-device-independent-checkpoint-anchor")?;
  let checkpoint:EngineCheckpointBody=canonical(&body)?;let floor=checkpoint.floor.parse::<u64>().map_err(|_|Error::Bounds)?;
  if checkpoint.version!=1||checkpoint.purpose!="SOCIAL_FIRST_DEVICE_INDEPENDENT_CHECKPOINT_V1"||checkpoint.floor!=floor.to_string()||floor!=r.floor{return Err(Error::Binding)}
  use sha2::{Digest,Sha256};
  if r.originals[2]!=<[u8;32]>::from(Sha256::digest(&wire)){return Err(Error::Binding)}
  Ok(Projection{version:1,operation:match r.projection.operation{PrekeyOperation::PublishOwnBundle=>1,PrekeyOperation::ClaimPeerBundle=>2},issued_ms:r.issued_ms,expires_ms:r.expires_ms,nonce:r.originals[6],frame_sha256:Sha256::digest(frame).into()})
 }));
 match result{Ok(Ok(p))=>{unsafe{std::ptr::write(out.cast::<Projection>(),p)};0},Ok(Err(_))=>7,Err(_)=>8}
}

// Public paired mathematics only. Recognition/current/durable-once stay in
// the C owner. An HTTP sender cannot turn this result into a custody handle.
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_prekey_device_possession_verify_v1(frame:*const u8,n:usize,classic:*const u8,pq:*const u8,a:*const u8,b:*const u8)->i32{
 unsafe{verify_possession(frame,n,classic,pq,a,b,false)}
}
#[unsafe(no_mangle)]pub(crate)unsafe extern "C" fn ynx_prekey_read_possession_verify_v1(frame:*const u8,n:usize,classic:*const u8,pq:*const u8,a:*const u8,b:*const u8)->i32{
 unsafe{verify_possession(frame,n,classic,pq,a,b,true)}
}
unsafe fn verify_possession(frame:*const u8,n:usize,classic:*const u8,pq:*const u8,a:*const u8,b:*const u8,read:bool)->i32{
 if frame.is_null()||n==0||n>16384||classic.is_null()||pq.is_null()||a.is_null()||b.is_null(){return 2}
 let checked=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||->Result<(),Error>{
  let frame=unsafe{std::slice::from_raw_parts(frame,n)};
  let c=unsafe{&*classic.cast::<[u8;33]>()};let q=unsafe{&*pq.cast::<[u8;2592]>()};
  let (expected_c,expected_q)=if read{let r=crate::source_evidence::prekey_request::device_read_proof::ReadRequest::decode(frame,Instant::now()).map_err(|_|Error::Binding)?;(r.body.classic,r.body.pq)}else{let r=decode_frame(frame,Instant::now()).map_err(|_|Error::Binding)?;(r.projection.classic,r.projection.pq)};
  if B64.encode(c)!=expected_c||B64.encode(q)!=expected_q{return Err(Error::Binding)}
  let key=libsignal_protocol::PublicKey::deserialize(c).map_err(|_|Error::Binding)?;
  if !key.verify_signature(frame,unsafe{std::slice::from_raw_parts(a,64)}){return Err(Error::Signature)}
  unsafe extern "C"{fn own_selected_verify(pk:*const u8,pn:usize,m:*const u8,n:usize,sig:*const u8,sn:usize)->i32;}
  if unsafe{own_selected_verify(q.as_ptr(),2592,frame.as_ptr(),frame.len(),b,4627)}!=1{return Err(Error::Signature)}Ok(())
 }));if matches!(checked,Ok(Ok(()))){0}else{7}
}
