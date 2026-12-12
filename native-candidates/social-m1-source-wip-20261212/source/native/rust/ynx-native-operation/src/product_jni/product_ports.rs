//! Same original controller product observation/routing. Never an auth factory.
#![allow(unsafe_code)]
use super::*;
use jni::objects::JByteArray;
#[cfg(feature="abi5-final-native-link")]use jni::objects::JLongArray;
const MAX_VIEW:usize=16384;
const STALE:i32=80;
#[derive(Default)]struct Views{epoch:i64,previous:Option<Vec<u8>>,next:i64,listeners:[Option<i64>;16]}
thread_local!{static VIEWS:RefCell<Views>=RefCell::new(Views::default());}
#[derive(serde::Serialize)]#[serde(untagged)]enum AuthorizedProjection{Missing(&'static str),#[cfg(feature="abi5-final-native-link")]Session(crate::staging::platform::PersistentMessageProjection)}
#[derive(serde::Serialize)]struct ReadModel<T>{version:u32,owner_status:i32,closed:bool,inventory:T,authorized_projection:AuthorizedProjection,#[serde(skip_serializing_if="Option::is_none")]accepted_device:Option<crate::message_evidence::AcceptedDeviceProjection>}
fn current()->Result<(i64,Vec<u8>),i32>{
 thread_check(false)?;
 let bytes=LOCAL.with(|cell|{
  let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;let owner=local.as_mut().ok_or(NOT_OPEN)?;
  // A device observation is available only under actual independent current.
  // It does not substitute for the message-purpose/protected session owner.
  let mut accepted_device=None;let mut authorized_projection=AuthorizedProjection::Missing("not-supplied");
  #[cfg(feature="abi5-final-native-link")]
  if !owner.closed&&!matches!(owner_status(owner),16|PANIC_RETAINED){
   if let Some(session)=owner.message_session.as_ref(){
    match session.public_projection(){Ok(p)=>authorized_projection=AuthorizedProjection::Session(p),Err(error)=>{let code=device_owner_error(&error);if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}return Err(code)}}
   }
   if let Some(device)=owner.accepted_device.as_ref(){
    match device.public_projection(){Ok(p)=>accepted_device=Some(p),Err(error)=>{let code=device_owner_error(&error);if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}return Err(code)}}
   }
  }
  let inventory=owner.controller.product_inventory_view().map_err(controller_error)?;
  serde_json::to_vec(&ReadModel{version:1,owner_status:owner_status(owner),closed:owner.closed,inventory,authorized_projection,accepted_device}).map_err(|_|20)
 })?;
 if bytes.len()>MAX_VIEW{return Err(20)}
 VIEWS.with(|cell|{let mut views=cell.try_borrow_mut().map_err(|_|BUSY)?;
  if views.previous.as_ref()!=Some(&bytes){views.epoch=views.epoch.checked_add(1).ok_or(20)?;views.previous=Some(bytes.clone());}
  Ok((views.epoch,bytes))
 })
}
fn subscribe()->Result<i64,i32>{
 current()?;
 VIEWS.with(|cell|{let mut v=cell.try_borrow_mut().map_err(|_|BUSY)?;let slot=v.listeners.iter().position(Option::is_none).ok_or(20)?;v.next=v.next.checked_add(1).ok_or(20)?;let id=v.next;v.listeners[slot]=Some(id);Ok(id)})
}
fn poll(token:i64,after:i64)->Result<i64,i32>{
 let(epoch,_)=current()?;
 VIEWS.with(|cell|{let v=cell.try_borrow().map_err(|_|BUSY)?;if token<=0||!v.listeners.contains(&Some(token)){return Err(27)}if after<0||after>epoch{return Err(STALE)}Ok(if epoch>after{epoch}else{0})})
}
fn unsubscribe(token:i64)->Result<(),i32>{
 thread_check(false)?;
 VIEWS.with(|cell|{let mut v=cell.try_borrow_mut().map_err(|_|BUSY)?;let i=v.listeners.iter().position(|s|*s==Some(token)).filter(|_|token>0).ok_or(27)?;v.listeners[i]=None;Ok(())})
}
fn signed(f:impl FnOnce()->Result<i64,i32>)->i64{let mut out=0;let code=boundary(||match f(){Ok(v)=>{out=v;0},Err(e)=>e});if code==0{out}else{-(code as i64)}}
unsafe fn read(env_raw:*mut jni::sys::JNIEnv,out_raw:jni::sys::jbyteArray)->Result<i64,i32>{
 let(epoch,bytes)=current()?;
 if env_raw.is_null()||out_raw.is_null(){return Err(32)}
 let mut env=unsafe{jni::EnvUnowned::from_raw(env_raw)};
 let result=env.with_env_no_catch(|env|->jni::errors::Result<Result<i64,i32>>{
  if env.exception_check(){return Ok(Err(32))}
  let out=unsafe{JByteArray::from_raw(env,out_raw)};
  if env.get_array_length(&out)?!=MAX_VIEW as i32{return Ok(Err(32))}
  // Epoch prefixes the JSON as an 8-byte big-endian integer; atomically one
  // captured model, no second query to pair an epoch with another snapshot.
  if bytes.len()+8>MAX_VIEW{return Ok(Err(20))}
  let now_epoch=match current(){Ok((value,_))=>value,Err(code)=>return Ok(Err(code))};if now_epoch!=epoch{return Ok(Err(STALE))}
  let mut encoded=Vec::<i8>::new();encoded.try_reserve_exact(bytes.len()+8).map_err(|_|jni::errors::Error::NullPtr("product projection allocation"))?;
  encoded.extend(epoch.to_be_bytes().iter().map(|v|*v as i8));encoded.extend(bytes.iter().map(|v|*v as i8));
  env.set_byte_array_region(&out,0,&encoded)?;Ok(Ok(encoded.len()as i64))
 }).into_outcome();
 match result{jni::Outcome::Ok(v)=>v,jni::Outcome::Err(_)=>Err(32),jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
}
unsafe fn execute(env:*mut jni::sys::JNIEnv,epoch:i64,action:i32,selector:i64,input:jni::sys::jbyteArray)->Result<i64,i32>{
 if current()?.0!=epoch{return Err(STALE)}
 let class=std::ptr::null_mut();
 let code=match action{
  1=>{#[cfg(feature="abi5-final-native-link")]if !input.is_null(){return unsafe{begin_persistent_message_jni(env,input,MessagePrepareMode::Text)}}let result=Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeAcquireMessageOperation(env,class);return if result>0{Ok(result)}else{Err((-result)as i32)}},
  2=>Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativePrepareSend(env,class,selector,input),
  3=>Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeAdvanceMessage(env,class,selector),
  4=>Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativePrepareReceive(env,class,selector,input),
  _=>return Err(32),
 };
 // Native messages keep all original validation/route/device/source gates.
 // Caller epoch/selector never constructs a capability or claims delivery.
 if code==0||code==30{Ok(code as i64)}else{Err(code)}
}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeProductPortsAbiVersion(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass)->i32{boundary(||1)}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeReadProductSnapshot(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,out:jni::sys::jbyteArray)->i64{signed(||unsafe{read(e,out)})}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeSubscribeProductInvalidation(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass)->i64{signed(subscribe)}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativePollProductInvalidation(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,token:i64,after:i64)->i64{signed(||poll(token,after))}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeUnsubscribeProductInvalidation(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,token:i64)->i32{boundary(||unsubscribe(token).map(|_|0).unwrap_or_else(|e|e))}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeExecuteProduct(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,epoch:i64,action:i32,selector:i64,input:jni::sys::jbyteArray)->i64{signed(||unsafe{execute(e,epoch,action,selector,input)})}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeReceiveOpaqueEvent(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,epoch:i64,selector:i64,input:jni::sys::jbyteArray)->i64{signed(||unsafe{execute(e,epoch,4,selector,input)})}
#[cfg(test)]mod product_ports_controls{
 use super::*;
 #[test]fn product_ports_controls_same_owner_view_subscription_and_root_refusal(){std::thread::spawn(||{
  assert!(matches!(current(),Err(21)));assert!(LOCAL.with(|c|c.borrow().is_none()));
  assert_eq!(open(),1);let(epoch,bytes)=current().unwrap();assert!(epoch>0);
  let view:serde_json::Value=serde_json::from_slice(&bytes).unwrap();assert_eq!(view["inventory"]["engine_present"],false);assert_eq!(view["inventory"]["open_attempted"],true);
  let token=subscribe().unwrap();assert_eq!(poll(token,epoch),Ok(0));
  assert_eq!(unsafe{execute(std::ptr::null_mut(),epoch-1,1,0,std::ptr::null_mut())},Err(STALE));
  assert_eq!(unsafe{execute(std::ptr::null_mut(),epoch,1,0,std::ptr::null_mut())},Err(1));
  LOCAL.with(|cell|cell.borrow_mut().as_mut().unwrap().controller.block_new_operations());
  let newer=poll(token,epoch).unwrap();assert!(newer>epoch);assert_eq!(poll(token,newer),Ok(0));
  for _ in 1..16{subscribe().unwrap();}assert_eq!(subscribe(),Err(20));
  unsubscribe(token).unwrap();assert_eq!(poll(token,newer),Err(27));assert!(subscribe().unwrap()>token);
  assert_eq!(close(),24);assert_eq!(release_no_effect_for_exit(),36);assert!(current().is_err());
 }).join().unwrap();}
}

// Additive output transport over the SAME consumed pending. No input can open
// an engine/session or manufacture delivery, route, currentness or permission.
const MAX_OUTPUT: usize = crate::product_message::HEADER + crate::product_message::MAX_CIPHER;
fn output_epoch(expected:i64,actual:i64)->Result<(),i32>{if expected<=0||actual<=0||expected!=actual{Err(STALE)}else{Ok(())}}
fn output_capacity(capacity: usize, length: usize) -> Result<(), i32> {
 if length < crate::product_message::HEADER || length > MAX_OUTPUT || capacity < length || capacity > MAX_OUTPUT { Err(32) } else { Ok(()) }
}
fn copy_output(epoch: i64, selector: i64) -> Result<zeroize::Zeroizing<Vec<u8>>, i32> {
 output_epoch(epoch,current()?.0)?;
 let bytes=LOCAL.with(|cell|{
  let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;
  let owner=local.as_mut().ok_or(NOT_OPEN)?;
  let status=owner_status(owner); if status != 0 { return Err(status) }
  match owner.controller.copy_message_output(selector) {
   Ok(bytes)=>Ok(bytes), Err(error)=>{
    let code=controller_error(error);
    if code==16||code==PANIC_RETAINED { owner.status=code;owner.exit=ExitEligibility::Missing; }
    Err(code)
   }
  }
 })?;
 output_epoch(epoch,current()?.0)?;
 Ok(bytes)
}
unsafe fn copy_output_jni(raw_env:*mut jni::sys::JNIEnv,epoch:i64,selector:i64,raw_out:jni::sys::jbyteArray)->Result<i64,i32>{
 if raw_env.is_null()||raw_out.is_null(){return Err(32)}
 let mut unowned=unsafe{jni::EnvUnowned::from_raw(raw_env)};
 let result=unowned.with_env_no_catch(|env|->jni::errors::Result<Result<i64,i32>>{
  if env.exception_check(){return Ok(Err(32))}
  let out=unsafe{JByteArray::from_raw(env,raw_out)};
  let capacity=env.get_array_length(&out)?;
  if capacity<0||capacity as usize>MAX_OUTPUT{return Ok(Err(32))}
  let bytes=match copy_output(epoch,selector){Ok(bytes)=>bytes,Err(code)=>return Ok(Err(code))};
  if let Err(code)=output_capacity(capacity as usize,bytes.len()){return Ok(Err(code))}
  let mut signed=zeroize::Zeroizing::new(Vec::<i8>::new());
  signed.try_reserve_exact(bytes.len()).map_err(|_|jni::errors::Error::NullPtr("message output allocation"))?;
  signed.extend(bytes.iter().map(|b|*b as i8));
  // Final same-original read validation before the only Java output effect.
  // A second retained read does not re-encrypt or consume another receipt.
  let final_bytes=match copy_output(epoch,selector){Ok(bytes)=>bytes,Err(code)=>return Ok(Err(code))};
  if final_bytes.as_slice()!=bytes.as_slice(){return Ok(Err(19))}
  env.set_byte_array_region(&out,0,&signed)?;
  if env.exception_check(){return Ok(Err(32))}
  Ok(Ok(bytes.len() as i64))
 }).into_outcome();
 match result{jni::Outcome::Ok(v)=>v,jni::Outcome::Err(_)=>Err(32),jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
}
fn retire_output(epoch:i64,selector:i64)->Result<(),i32>{
 output_epoch(epoch,current()?.0)?;
 LOCAL.with(|cell|{
  let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;
  let owner=local.as_mut().ok_or(NOT_OPEN)?;
  let status=owner_status(owner);if status!=0{return Err(status)}
  match owner.controller.retire_message_output(selector){Ok(())=>{#[cfg(feature="abi5-final-native-link")]owner.controller.close_persistent_operation().map_err(|error|{let code=controller_error(error);if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}code})?;Ok(())},Err(error)=>{
   let code=controller_error(error);if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}Err(code)
  }}
 })
}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeCopyMessageOutput(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,epoch:i64,selector:i64,out:jni::sys::jbyteArray)->i64{signed(||unsafe{copy_output_jni(e,epoch,selector,out)})}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeRetireMessageOutput(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,epoch:i64,selector:i64)->i32{boundary(||retire_output(epoch,selector).map(|_|0).unwrap_or_else(|code|code))}

// Software transport presence only; never root/session/device authorization.
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeMessageOutputAbiVersion(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass)->i32{boundary(||1)}

// Additive bounded original PUBLIC registration delivery. Never authority.
fn install_enrollment_records(records:crate::message_enrollment::OriginalEnrollmentRecords)->Result<(),i32>{
 thread_check(false)?;
 LOCAL.with(|cell|{
  let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;
  let owner=local.as_mut().ok_or(NOT_OPEN)?;
  let status=owner_status(owner);if status==16||status==PANIC_RETAINED{return Err(status)}
  if owner.closed{return Err(CLOSED_NO_EFFECT)}
  if owner.enrollment_records.is_some()||owner.genesis.is_some()||owner.active_local_stage.is_some(){return Err(30)}
  let view=owner.controller.product_inventory_view().map_err(controller_error)?;
  let inventory=serde_json::to_value(&view).map_err(|_|20)?;
  // Refuse all pre-existing custody, not merely active message selectors.
  if view.engine_present||view.admission_closed||!inventory.get("entries").and_then(serde_json::Value::as_array).is_some_and(Vec::is_empty){return Err(30)}
  owner.enrollment_records=Some(records);Ok(())
 })
}
unsafe fn install_enrollment_jni(raw_env:*mut jni::sys::JNIEnv,raw_input:jni::sys::jbyteArray)->Result<(),i32>{
 thread_check(false)?;
 if raw_env.is_null()||raw_input.is_null(){return Err(32)}
 let mut unowned=unsafe{jni::EnvUnowned::from_raw(raw_env)};
 let result=unowned.with_env_no_catch(|env|->jni::errors::Result<Result<(),i32>>{
  if env.exception_check(){return Ok(Err(32))}
  let input=unsafe{JByteArray::from_raw(env,raw_input)};
  let size=env.get_array_length(&input)?;if !(1..=393216).contains(&size){return Ok(Err(32))}
  let raw=zeroize::Zeroizing::new(env.convert_byte_array(&input)?);
  if env.exception_check(){return Ok(Err(32))}
  let records=match crate::message_enrollment::OriginalEnrollmentRecords::parse(&raw){Ok(r)=>r,Err(_)=>return Ok(Err(32))};
  Ok(install_enrollment_records(records))
 }).into_outcome();
 match result{jni::Outcome::Ok(v)=>v,jni::Outcome::Err(_)=>Err(32),jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeInstallMessageEnrollmentRecords(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,input:jni::sys::jbyteArray)->i32{boundary(||unsafe{install_enrollment_jni(e,input)}.map(|_|0).unwrap_or_else(|e|e))}

#[cfg(feature="abi5-final-native-link")]
fn device_owner_error(e:&crate::staging::platform::SourceOwnerError)->i32{use crate::staging::platform::SourceOwnerError as E;match e{E::Required=>4,E::Unknown=>16,E::Thread=>WRONG_THREAD,E::Association=>19,E::Capacity=>20,E::AbiInvariant=>PANIC_RETAINED,E::Foreign(_)=>16}}
#[cfg(feature="abi5-final-native-link")]
fn restore_device_records(records:crate::message_evidence::OriginalDeviceRecords)->Result<(),i32>{
 thread_check(false)?;
 LOCAL.with(|cell|{
  let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;let owner=local.as_mut().ok_or(NOT_OPEN)?;
  let code=owner_status(owner);if code==16||code==PANIC_RETAINED{return Err(code)}if owner.closed{return Err(CLOSED_NO_EFFECT)}
  if owner.accepted_device.is_some()||owner.message_session.is_some()||owner.active_local_stage.is_some(){return Err(30)}
  let selector=owner.genesis.as_ref().ok_or(43)?;
  let acquired={let mut native=owner.controller.local_recovery_loan(selector).map_err(controller_error)?;native.restore_accepted_device(records)};
  match acquired{
   Ok(device)=>{owner.accepted_device=Some(device);owner.exit=ExitEligibility::Missing;Ok(())},
   Err((error,retained))=>{let code=device_owner_error(&error);if let Some(device)=retained{owner.accepted_device=Some(device);owner.status=16;owner.exit=ExitEligibility::Missing;return Err(16)}if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}Err(code)}
  }
 })
}
#[cfg(feature="abi5-final-native-link")]
unsafe fn restore_device_jni(e:*mut jni::sys::JNIEnv,input:jni::sys::jbyteArray)->Result<(),i32>{
 thread_check(false)?;if e.is_null()||input.is_null(){return Err(32)}
 let mut unowned=unsafe{jni::EnvUnowned::from_raw(e)};
 let result=unowned.with_env_no_catch(|env|->jni::errors::Result<Result<(),i32>>{
  if env.exception_check(){return Ok(Err(32))}let array=unsafe{JByteArray::from_raw(env,input)};
  if !(1..=393216).contains(&env.get_array_length(&array)?){return Ok(Err(32))}
  let bytes=zeroize::Zeroizing::new(env.convert_byte_array(&array)?);if env.exception_check(){return Ok(Err(32))}
  let records=match crate::message_evidence::OriginalDeviceRecords::parse(&bytes){Ok(r)=>r,Err(_)=>return Ok(Err(32))};
  Ok(restore_device_records(records))
 }).into_outcome();match result{jni::Outcome::Ok(v)=>v,jni::Outcome::Err(_)=>Err(32),jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
}
#[cfg(feature="abi5-final-native-link")]
fn device_current()->Result<(),i32>{
 thread_check(false)?;
 LOCAL.with(|cell|{
  let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;let owner=local.as_mut().ok_or(NOT_OPEN)?;
  let code=owner_status(owner);if code==16||code==PANIC_RETAINED{return Err(code)}if owner.closed{return Err(CLOSED_NO_EFFECT)}
  // The constructor moves the actual accepted device into a session. Check
  // precisely that current holder, never retry another holder after denial.
  let result=match(owner.accepted_device.as_ref(),owner.message_session.as_ref()){
   (Some(device),None)=>device.current(),
   (None,Some(session))=>session.current(),
   (None,None)=>return Err(4),
   (Some(_),Some(_))=>{owner.status=PANIC_RETAINED;owner.exit=ExitEligibility::Missing;return Err(PANIC_RETAINED)}
  };
  match result{
   Ok(())=>{if owner.status==1{owner.status=0;owner.exit=ExitEligibility::Missing;}Ok(())},
   Err(error)=>{let code=device_owner_error(&error);if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}Err(code)}
  }
 })
}
#[cfg(feature="abi5-final-native-link")]
fn release_device()->Result<(),i32>{
 thread_check(false)?;LOCAL.with(|cell|{let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;let owner=local.as_mut().ok_or(NOT_OPEN)?;
  let Some(device)=owner.accepted_device.as_mut()else{return Ok(())};
  match device.release(){Ok(())=>{owner.accepted_device.take();Ok(())},Err(error)=>{owner.status=16;owner.exit=ExitEligibility::Missing;Err(device_owner_error(&error))}}
 })
}
#[cfg(feature="abi5-final-native-link")]
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeAcquireAcceptedDevice(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,input:jni::sys::jbyteArray)->i32{boundary(||unsafe{restore_device_jni(e,input)}.map(|_|0).unwrap_or_else(|c|c))}
#[cfg(feature="abi5-final-native-link")]
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeRestoreAcceptedDevice(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,input:jni::sys::jbyteArray)->i32{boundary(||unsafe{restore_device_jni(e,input)}.map(|_|0).unwrap_or_else(|c|c))}
#[cfg(feature="abi5-final-native-link")]
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeAcceptedDeviceCurrent(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass)->i32{boundary(||device_current().map(|_|0).unwrap_or_else(|c|c))}
#[cfg(feature="abi5-final-native-link")]
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeReleaseAcceptedDevice(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass)->i32{boundary(||release_device().map(|_|0).unwrap_or_else(|c|c))}

#[cfg(feature="abi5-final-native-link")]
fn open_persistent_message(input:crate::message_evidence::MessageOpenInput)->Result<(),i32>{
 thread_check(false)?;LOCAL.with(|cell|{let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;let owner=local.as_mut().ok_or(NOT_OPEN)?;
 let code=owner_status(owner);if code==16||code==PANIC_RETAINED{return Err(code)}if owner.closed{return Err(CLOSED_NO_EFFECT)}if owner.closed_qualification.is_some()||owner.closed_session_causes.is_some(){return Err(16)}if owner.message_session.is_some()||owner.active_local_stage.is_some(){return Err(30)}
 if owner.accepted_device.is_none(){return Err(4)}
 if owner.enrollment_records.is_none(){
  let originals=(||->Result<crate::message_enrollment::OriginalEnrollmentRecords,i32>{
   // This normal warm entry retains its genuine existing owner. No cold/warm
   // error fallback, public tuple replacement or enrollment JSON is accepted.
   let selector=owner.genesis.as_ref().ok_or(4)?;
   let native=owner.controller.local_recovery_loan(selector).map_err(controller_error)?;
   let before={let pair=native.public_pair().map_err(|error|match error{crate::private_custodian_ffi::CustodyError::Phase=>4,crate::private_custodian_ffi::CustodyError::Thread=>WRONG_THREAD,_=>16})?;(pair.classic,pair.pq,*pair.operation,pair.generation)};
   crate::message_custody_ffi::selected_original_message_enrollment_records(||{
    let pair=native.public_pair().map_err(|_|8)?;
    if pair.classic!=before.0||pair.pq!=before.1||*pair.operation!=before.2||pair.generation!=before.3{return Err(7)}Ok(())
   }).map_err(|code|if code==1{4}else{16})
  })();
  match originals{
   Ok(records)=>owner.enrollment_records=Some(records),
   Err(code)=>{if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}return Err(code)}
  }
 }
 let enrollment=owner.enrollment_records.as_ref().ok_or(4)?;let device=owner.accepted_device.take().ok_or(4)?;
 match crate::staging::platform::MessageSessionOwner::acquire(device,&input,enrollment){
  Ok(session)=>{
   // Physical custody is installed in LOCAL before projection/current can
   // panic or fail. A non-null handle alone is never admission.
   owner.message_session=Some(session);owner.exit=ExitEligibility::Missing;
   let result=owner.message_session.as_ref().ok_or(PANIC_RETAINED)?.qualify_after_adoption();
   if let Err(error)=result{let code=device_owner_error(&error);owner.status=if code==PANIC_RETAINED{code}else{16};return Err(owner.status)}
   if owner.status==1{owner.status=0;}Ok(())
  },
  Err(failure)=>{let code=device_owner_error(&failure.error);owner.accepted_device=failure.device;owner.message_session=failure.session;
   if owner.message_session.is_some()||code==16||code==PANIC_RETAINED{owner.status=if code==PANIC_RETAINED{code}else{16};owner.exit=ExitEligibility::Missing;return Err(owner.status)}Err(code)}
 }
 })
}
#[cfg(feature="abi5-final-native-link")]
unsafe fn open_persistent_message_jni(e:*mut jni::sys::JNIEnv,input:jni::sys::jbyteArray)->Result<(),i32>{
 thread_check(false)?;if e.is_null()||input.is_null(){return Err(32)}let mut unowned=unsafe{jni::EnvUnowned::from_raw(e)};
 let result=unowned.with_env_no_catch(|env|->jni::errors::Result<Result<(),i32>>{if env.exception_check(){return Ok(Err(32))}let array=unsafe{JByteArray::from_raw(env,input)};if !(1..=393216).contains(&env.get_array_length(&array)?){return Ok(Err(32))}let bytes=zeroize::Zeroizing::new(env.convert_byte_array(&array)?);if env.exception_check(){return Ok(Err(32))}let input=match crate::message_evidence::MessageOpenInput::parse(&bytes){Ok(v)=>v,Err(_)=>return Ok(Err(32))};Ok(open_persistent_message(input))}).into_outcome();match result{jni::Outcome::Ok(v)=>v,jni::Outcome::Err(_)=>Err(32),jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
}
#[cfg(feature="abi5-final-native-link")]
fn persistent_message_current()->Result<(),i32>{thread_check(false)?;LOCAL.with(|cell|{let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;let owner=local.as_mut().ok_or(NOT_OPEN)?;let code=owner_status(owner);if code==16||code==PANIC_RETAINED{return Err(code)}if owner.closed{return Err(CLOSED_NO_EFFECT)}let session=owner.message_session.as_ref().ok_or(4)?;match session.current(){Ok(())=>Ok(()),Err(error)=>{let code=device_owner_error(&error);if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}Err(code)}}})}
#[cfg(feature="abi5-final-native-link")]
fn close_persistent_message()->Result<(),i32>{thread_check(false)?;LOCAL.with(|cell|{let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;let owner=local.as_mut().ok_or(NOT_OPEN)?;if let Err(error)=owner.controller.close_persistent_operation(){let code=controller_error(error);if code==16||code==PANIC_RETAINED{if owner.status!=PANIC_RETAINED{owner.status=code}owner.exit=ExitEligibility::Missing;return Err(owner.status)}return Err(code)}let Some(session)=owner.message_session.as_mut()else{return Ok(())};
 // Cache a failed or interrupted qualification before dropping its physical
 // session. The cache remains scoped to this original LOCAL owner.
 let qualification=session.qualification_observation().map_err(device_owner_error_ref)?;
 if owner.closed_qualification.is_some(){return Err(16)}
 match session.release(){Ok(())=>{let causes=session.first_and_cleanup().map_err(device_owner_error_ref)?;if causes.0.is_some()||causes.1.is_some(){owner.closed_session_causes=Some(causes)}if qualification.0&&(!qualification.1||qualification.2.is_some()){owner.closed_qualification=Some(qualification)}owner.message_session.take();Ok(())},Err(error)=>{let code=device_owner_error(&error);if owner.status!=PANIC_RETAINED{owner.status=16}owner.exit=ExitEligibility::Missing;Err(if owner.status==PANIC_RETAINED{PANIC_RETAINED}else{code})}}})}
// Read-only facts from the SAME still-retained session; neither current nor
// release nor a JNI array conveys a capability or resolves business UNKNOWN.
#[cfg(feature="abi5-final-native-link")]
fn message_session_error_parts(error:crate::staging::platform::SourceOwnerError)->(i64,i64){
 use crate::staging::platform::SourceOwnerError as E;
 match error{E::Required=>(1,0),E::Unknown=>(2,0),E::Thread=>(3,0),E::Association=>(4,0),E::Capacity=>(5,0),E::AbiInvariant=>(6,0),E::Foreign(raw)=>(7,i64::from(raw))}
}
// Qualification diagnostic is a separate ABI; it does not alter close facts.
// Layout: version, facts_present, selected, qualified, first_present,
// first_kind, signed first_raw, original owner_status, session_retained.
// No current/close/effect; cached facts do not imply durable recovery.
#[cfg(feature="abi5-final-native-link")]
fn observe_persistent_message_qualification()->Result<([i64;9],i32),i32>{
 thread_check(false)?;LOCAL.with(|cell|{
  let local=cell.try_borrow().map_err(|_|BUSY)?;let owner=local.as_ref().ok_or(NOT_OPEN)?;
  let (selected,qualified,first,retained)=if let Some(session)=owner.message_session.as_ref(){
   let (s,q,f)=session.qualification_observation().map_err(device_owner_error_ref)?;(s,q,f,true)
  }else if let Some((s,q,f))=owner.closed_qualification{(s,q,f,false)}else{return Err(4)};
  let mut v=[0i64;9];v[1]=1;v[2]=i64::from(selected);v[3]=i64::from(qualified);v[8]=i64::from(retained);
  if let Some(error)=first{v[4]=1;(v[5],v[6])=message_session_error_parts(error)}
  let status=owner_status(owner);v[7]=i64::from(status);Ok((v,status))
 })
}
#[cfg(feature="abi5-final-native-link")]
unsafe fn observe_persistent_message_qualification_jni(raw:*mut jni::sys::JNIEnv,out_raw:jni::sys::jlongArray)->Result<i32,i32>{
 thread_check(false)?;if raw.is_null()||out_raw.is_null(){return Err(32)}let mut unowned=unsafe{jni::EnvUnowned::from_raw(raw)};
 match unowned.with_env_no_catch(|env|->jni::errors::Result<Result<i32,i32>>{
  if env.exception_check(){return Ok(Err(32))}let out=unsafe{JLongArray::from_raw(env,out_raw)};
  if env.get_array_length(&out)?!=9{return Ok(Err(32))}let mut old=[0i64;9];env.get_long_array_region(&out,0,&mut old)?;if old.iter().any(|x|*x!=0){return Ok(Err(32))}
  let (v,status)=match observe_persistent_message_qualification(){Ok(v)=>v,Err(e)=>return Ok(Err(e))};
  // Partial output must be adopted even on exception; version is committed last.
  env.set_long_array_region(&out,1,&v[1..])?;env.set_long_array_region(&out,0,&[1])?;Ok(Ok(status))
 }).into_outcome(){jni::Outcome::Ok(v)=>v,jni::Outcome::Err(_)=>Err(32),jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
}
#[cfg(feature="abi5-final-native-link")]
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeObserveMessageSessionQualification(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,out:jni::sys::jlongArray)->i32{boundary(||unsafe{observe_persistent_message_qualification_jni(e,out)}.unwrap_or_else(|e|e))}
#[cfg(feature="abi5-final-native-link")]
fn observe_persistent_message_close()->Result<([i64;28],i32),i32>{
 thread_check(false)?;LOCAL.with(|cell|{
  let local=cell.try_borrow().map_err(|_|BUSY)?;let owner=local.as_ref().ok_or(NOT_OPEN)?;
  let mut v=[0i64;28];v[1]=1;v[17]=i64::from(owner_status(owner));
  let Some(session)=owner.message_session.as_ref()else{
   let (first,cleanup)=owner.closed_session_causes.ok_or(4)?;v[9]=1;v[10]=1;
   if let Some(raw)=first{v[11]=1;v[12]=i64::from(raw)}if let Some(raw)=cleanup{v[13]=1;v[14]=i64::from(raw)}
   return Ok((v,owner_status(owner)))
  };
  let mut partial=false;
  match session.close_observation(){Ok(f)=>{v[2]=1;v[3]=i64::from(f.selected);v[4]=i64::from(f.active);v[5]=i64::from(f.reentered);v[6]=i64::from(f.completed_mask);v[7]=i64::from(f.ambiguous_mask);v[8]=i64::from(f.refs)},Err(e)=>{partial=true;(v[24],v[25])=message_session_error_parts(e)}}
  match(session.first_and_cleanup(),session.diagnostic_cache_only()){
   (Ok((first,cleanup)),Ok(cached))=>{v[9]=1;v[10]=i64::from(cached);if let Some(raw)=first{v[11]=1;v[12]=i64::from(raw)}if let Some(raw)=cleanup{v[13]=1;v[14]=i64::from(raw)}},
   (Err(e),_)|(_,Err(e))=>{partial=true;(v[26],v[27])=message_session_error_parts(e)}
  }
  if let Some(raw)=session.selected_close_status().map_err(device_owner_error_ref)?{v[15]=1;v[16]=i64::from(raw)}
  if let Some(error)=session.first_diagnostic_error().map_err(device_owner_error_ref)?{v[18]=1;(v[19],v[20])=message_session_error_parts(error)}
  if let Some(error)=session.first_device_close_error().map_err(device_owner_error_ref)?{v[21]=1;(v[22],v[23])=message_session_error_parts(error)}
  let status=if matches!(owner_status(owner),16|PANIC_RETAINED){owner_status(owner)}else if partial{16}else{0};Ok((v,status))
 })
}
#[cfg(feature="abi5-final-native-link")]
fn device_owner_error_ref(e:crate::staging::platform::SourceOwnerError)->i32{device_owner_error(&e)}
#[cfg(feature="abi5-final-native-link")]
unsafe fn observe_persistent_message_close_jni(raw:*mut jni::sys::JNIEnv,out_raw:jni::sys::jlongArray)->Result<i32,i32>{
 thread_check(false)?;if raw.is_null()||out_raw.is_null(){return Err(32)}let mut unowned=unsafe{jni::EnvUnowned::from_raw(raw)};
 match unowned.with_env_no_catch(|env|->jni::errors::Result<Result<i32,i32>>{
  if env.exception_check(){return Ok(Err(32))}let out=unsafe{JLongArray::from_raw(env,out_raw)};
  if env.get_array_length(&out)?!=28{return Ok(Err(32))}let mut old=[0i64;28];env.get_long_array_region(&out,0,&mut old)?;if old.iter().any(|x|*x!=0){return Ok(Err(32))}
  let (v,status)=match observe_persistent_message_close(){Ok(v)=>v,Err(e)=>return Ok(Err(e))};
  // Version is the final write. A JNI exception can leave a partial array;
  // caller must adopt it before processing status and never infer close.
  env.set_long_array_region(&out,1,&v[1..])?;env.set_long_array_region(&out,0,&[1])?;Ok(Ok(status))
 }).into_outcome(){jni::Outcome::Ok(v)=>v,jni::Outcome::Err(_)=>Err(32),jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
}
#[cfg(feature="abi5-final-native-link")]
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeObserveMessageSessionClose(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,out:jni::sys::jlongArray)->i32{boundary(||unsafe{observe_persistent_message_close_jni(e,out)}.unwrap_or_else(|e|e))}
#[cfg(feature="abi5-final-native-link")]
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeOpenMessageSession(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,input:jni::sys::jbyteArray)->i32{boundary(||unsafe{open_persistent_message_jni(e,input)}.map(|_|0).unwrap_or_else(|e|e))}
#[cfg(feature="abi5-final-native-link")]
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeMessageSessionCurrent(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass)->i32{boundary(||persistent_message_current().map(|_|0).unwrap_or_else(|e|e))}
#[cfg(feature="abi5-final-native-link")]
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeCloseMessageSession(_e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass)->i32{boundary(||close_persistent_message().map(|_|0).unwrap_or_else(|e|e))}

// One normal worker call binds the actual original YNXM before source acquire.
// UI framing/selector is untrusted; selected destination stays Native-owned.
#[cfg(feature="abi5-final-native-link")]#[derive(Clone,Copy)]enum MessagePrepareMode{Text,InitialSend(jni::sys::jbyteArray),InitialReceive}
#[cfg(feature="abi5-final-native-link")]unsafe fn begin_persistent_message_jni(e:*mut jni::sys::JNIEnv,input:jni::sys::jbyteArray,mode:MessagePrepareMode)->Result<i64,i32>{
 thread_check(false)?;if e.is_null()||input.is_null(){return Err(32)}let mut unowned=unsafe{jni::EnvUnowned::from_raw(e)};
 let result=unowned.with_env_no_catch(|env|->jni::errors::Result<Result<i64,i32>>{
  if env.exception_check(){return Ok(Err(32))}let array=unsafe{JByteArray::from_raw(env,input)};let size=env.get_array_length(&array)?;if size<crate::product_message::HEADER as i32||size as usize>crate::product_message::MAX_INPUT{return Ok(Err(32))}
  let raw=zeroize::Zeroizing::new(env.convert_byte_array(&array)?);if env.exception_check(){return Ok(Err(32))}let direction=match raw.get(5){Some(1)=>crate::product_message::Direction::Send,Some(2)=>crate::product_message::Direction::Receive,_=>return Ok(Err(32))};let input=match crate::product_message::MessageInput::decode(raw,direction){Ok(v)=>v,Err(_)=>return Ok(Err(32))};
  let bundle=match mode{
   MessagePrepareMode::Text=>{if input.initial_session(){return Ok(Err(32))}None},
   MessagePrepareMode::InitialReceive=>{if input.initial_receive_digest().is_none(){return Ok(Err(32))}None},
   MessagePrepareMode::InitialSend(raw)=>{if raw.is_null(){return Ok(Err(32))}let array=unsafe{JByteArray::from_raw(env,raw)};let size=env.get_array_length(&array)?;if !(1..=8192).contains(&size){return Ok(Err(32))}let bytes=env.convert_byte_array(&array)?;if env.exception_check(){return Ok(Err(32))}let decoded=match crate::staging::platform::decode_initial_prekey_bundle_data(&bytes){Ok(value)=>value,Err(_)=>return Ok(Err(32))};if !input.matches_initial_bundle(&decoded){return Ok(Err(32))}Some(decoded)}
  };
  Ok(LOCAL.with(|cell|{let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;let owner=local.as_mut().ok_or(NOT_OPEN)?;let code=owner_status(owner);if code!=0{return Err(code)}if owner.closed{return Err(CLOSED_NO_EFFECT)}let session=owner.message_session.as_ref().ok_or(4)?;
   let result=match bundle{None if matches!(mode,MessagePrepareMode::InitialReceive)=>owner.controller.begin_persistent_initial_receive(session,input),None=>owner.controller.begin_persistent_message(session,input),Some(bundle)=>owner.controller.begin_persistent_initial_session(session,input,bundle)};
   match result{Ok(selector)=>{owner.exit=ExitEligibility::Missing;Ok(selector.routing_id()as i64)},Err(error)=>{let code=controller_error(error);if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}Err(code)}}
  }))
 }).into_outcome();match result{jni::Outcome::Ok(v)=>v,jni::Outcome::Err(_)=>Err(32),jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
}
#[cfg(feature="abi5-final-native-link")]#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeBeginMessageOperation(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,input:jni::sys::jbyteArray)->i64{signed(||unsafe{begin_persistent_message_jni(e,input,MessagePrepareMode::Text)})}
// Same normal worker/epoch, original frame -> genuine prepared Source ->
// original snapshot/selector -> same retained job in ONE native invocation.
// No naked acquire or text-permission fallback for initialization.
#[cfg(feature="abi5-final-native-link")]#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeBeginInitialSessionProduct(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,epoch:i64,input:jni::sys::jbyteArray,bundle:jni::sys::jbyteArray)->i64{signed(||{if current()?.0!=epoch{return Err(STALE)}unsafe{begin_persistent_message_jni(e,input,MessagePrepareMode::InitialSend(bundle))}})}
#[cfg(feature="abi5-final-native-link")]#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeBeginInitialSessionReceiveProduct(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,epoch:i64,input:jni::sys::jbyteArray)->i64{signed(||{if current()?.0!=epoch{return Err(STALE)}unsafe{begin_persistent_message_jni(e,input,MessagePrepareMode::InitialReceive)}})}

// Public DATA construction only; native protected records are independently
// re-read from the authenticated snapshot before decryption or OPK effects.
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeInitialSessionReceiveFrame(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,logical:jni::sys::jbyteArray,wire:jni::sys::jbyteArray,bundle:jni::sys::jbyteArray)->jni::sys::jbyteArray{
 let mut output=std::ptr::null_mut();let status=boundary(||{
  if e.is_null()||logical.is_null()||wire.is_null()||bundle.is_null()||thread_check(false).is_err(){return 32}
  let mut unowned=unsafe{jni::EnvUnowned::from_raw(e)};
  let outcome=unowned.with_env_no_catch(|env|->jni::errors::Result<jni::sys::jbyteArray>{
   if env.exception_check(){return Ok(std::ptr::null_mut())}
   let id=unsafe{JByteArray::from_raw(env,logical)};let wire=unsafe{JByteArray::from_raw(env,wire)};let public=unsafe{JByteArray::from_raw(env,bundle)};
   if env.get_array_length(&id)?!=16||!(1..=crate::product_message::MAX_CIPHER as i32).contains(&env.get_array_length(&wire)?)||!(1..=8192).contains(&env.get_array_length(&public)?){return Ok(std::ptr::null_mut())}
   let id=env.convert_byte_array(&id)?;let wire=env.convert_byte_array(&wire)?;let public=env.convert_byte_array(&public)?;if env.exception_check(){return Ok(std::ptr::null_mut())}
   let public=match crate::staging::platform::decode_initial_prekey_bundle_data(&public){Ok(v)=>v,Err(_)=>return Ok(std::ptr::null_mut())};
   let wire=match libsignal_protocol::PreKeySignalMessage::try_from(wire.as_slice()){Ok(v)=>v,Err(_)=>return Ok(std::ptr::null_mut())};
   let frame=match crate::product_message::initial_session_receive_frame(id.try_into().expect("checked16"),&wire,&public){Ok(v)=>v,Err(_)=>return Ok(std::ptr::null_mut())};Ok(env.byte_array_from_slice(&frame)?.into_raw())
  }).into_outcome();match outcome{jni::Outcome::Ok(value)=>{output=value;0},jni::Outcome::Err(_)=>32,jni::Outcome::Panic(p)=>std::panic::resume_unwind(p)}
 });if status==0{output}else{std::ptr::null_mut()}
}

#[cfg(all(test,feature="abi5-final-native-link"))]mod r252_initial_product_controls{
 use super::*;
 #[test]fn r252_normal_initial_begin_stale_epoch_and_null_input_have_no_slot_effect(){
  std::thread::spawn(||{
   assert_eq!(open(),1);let(epoch,_)=current().unwrap();let env=std::ptr::null_mut();let class=std::ptr::null_mut();
   assert_eq!(Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeBeginInitialSessionProduct(env,class,epoch+1,std::ptr::null_mut(),std::ptr::null_mut()),-i64::from(STALE));
   assert_eq!(Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeBeginInitialSessionProduct(env,class,epoch,std::ptr::null_mut(),std::ptr::null_mut()),-32);
   LOCAL.with(|cell|{let local=cell.borrow();let owner=local.as_ref().unwrap();assert_eq!(owner.controller.inventory_for_r51_test(),(0,0));assert!(owner.message_session.is_none());});
  }).join().unwrap();
 }
}
#[cfg(all(test,feature="abi5-final-native-link"))]mod r253_initial_receive_product_controls{
 use super::*;
 #[test]fn r253_receive_normal_begin_stale_epoch_and_null_do_not_acquire_or_submit(){
  std::thread::spawn(||{assert_eq!(open(),1);let(epoch,_)=current().unwrap();let env=std::ptr::null_mut();let class=std::ptr::null_mut();
   assert_eq!(Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeBeginInitialSessionReceiveProduct(env,class,epoch+1,std::ptr::null_mut()),-i64::from(STALE));
   assert_eq!(Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeBeginInitialSessionReceiveProduct(env,class,epoch,std::ptr::null_mut()),-32);
   assert!(Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeInitialSessionReceiveFrame(env,class,std::ptr::null_mut(),std::ptr::null_mut(),std::ptr::null_mut()).is_null());
   LOCAL.with(|cell|{let local=cell.borrow();let owner=local.as_ref().unwrap();assert_eq!(owner.controller.inventory_for_r51_test(),(0,0));assert!(owner.message_session.is_none());});
  }).join().unwrap();
 }
}

// R52: private C-to-Rust read over the sole existing normal controller. Not JNI,
// not an output installer and not a raw-pointer owner constructor.
#[cfg(feature="abi5-final-native-link")]
#[unsafe(no_mangle)]
pub extern "C" fn ynx_private_product_controller_require_output_v1(intent:*const std::ffi::c_void,logical:*const u8,direction:u32,kind:u32,body:*const u8,size:usize)->i32{
 boundary(||{
  let result=(||{
   let max=match(direction,kind){(1,2|3)=>crate::product_message::MAX_CIPHER,(2,1|4)=>crate::product_message::MAX_TEXT,_=>return Err(32)};
   if intent.is_null()||logical.is_null()||body.is_null()||size==0||size>max||
      (logical as usize)>usize::MAX-16||(body as usize)>usize::MAX-size{return Err(32)}
   thread_check(false)?;
   // Native caller retains all pointed-to originals for this synchronous call.
   let logical: [u8;16]=unsafe{std::slice::from_raw_parts(logical,16)}.try_into().map_err(|_|32)?;
   let mut expected=zeroize::Zeroizing::new(Vec::new());
   expected.try_reserve_exact(size).map_err(|_|20)?;
   expected.extend_from_slice(unsafe{std::slice::from_raw_parts(body,size)});
   LOCAL.with(|cell|{
    let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;
    let owner=local.as_mut().ok_or(NOT_OPEN)?;
    let status=owner_status(owner);if status!=0{return Err(status)}
    if owner.closed{return Err(CLOSED_NO_EFFECT)}
    match owner.controller.require_original_message_output(intent,&logical,direction,kind,&expected){
     Ok(())=>Ok(()),Err(error)=>{let code=controller_error(error);if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}Err(code)}
    }
   })
  })();
  result.map(|_|0).unwrap_or_else(|code|if code>0{code}else{32})
 })
}

#[cfg(all(test,feature="abi5-final-native-link"))]
mod original_output_ffi_controls{use super::*;
 #[test]fn invalid_c_arguments_never_acquire_a_controller_or_read_a_delivery(){
  let body=b"PUBLIC";let logical=[7u8;16];let intent=body.as_ptr().cast();
  assert_eq!(ynx_private_product_controller_require_output_v1(std::ptr::null(),logical.as_ptr(),1,2,body.as_ptr(),body.len()),32);
  assert_eq!(ynx_private_product_controller_require_output_v1(intent,logical.as_ptr(),1,1,body.as_ptr(),body.len()),32);
  assert_eq!(ynx_private_product_controller_require_output_v1(intent,logical.as_ptr(),1,2,body.as_ptr(),1048577),32);
 }
}

#[cfg(all(test,feature="abi5-final-native-link"))]mod normal_message_holder_controls{
 use super::*;
 fn isolated(name:&str,run:impl FnOnce()){
  const KEY:&str="YNX_SOCIAL_NORMAL_MESSAGE_HOLDER_CASE";
  if std::env::var(KEY).as_deref()==Ok(name){run();return}
  let out=std::process::Command::new(std::env::current_exe().expect("actual Rust test executable"))
   .arg(name).arg("--nocapture").arg("--test-threads=1").env(KEY,name).output().expect("isolated real test process");
  let text=String::from_utf8_lossy(&out.stdout);
  assert!(out.status.success()&&text.contains("1 passed; 0 failed;"),"actual single test required: {} {}",text,String::from_utf8_lossy(&out.stderr));
 }
 fn public_unadmitted_input()->crate::message_evidence::MessageOpenInput{
  crate::message_evidence::MessageOpenInput{
   issuer_credential:zeroize::Zeroizing::new(Vec::new()),anchor_credential:zeroize::Zeroizing::new(Vec::new()),
   purpose_authorization:zeroize::Zeroizing::new(Vec::new()),association_issuer:zeroize::Zeroizing::new(Vec::new()),association_anchor:zeroize::Zeroizing::new(Vec::new()),
  }
 }
 #[test]fn normal_message_current_missing_actor_never_opens_or_populates_records(){
  isolated("normal_message_current_missing_actor_never_opens_or_populates_records",||{
   assert_eq!(device_current(),Err(NOT_OPEN));assert_eq!(open_persistent_message(public_unadmitted_input()),Err(NOT_OPEN));
   LOCAL.with(|cell|assert!(cell.borrow().is_none()));
  });
 }
 #[test]fn normal_message_numeric_ready_is_not_device_session_or_enrollment_authority(){
  isolated("normal_message_numeric_ready_is_not_device_session_or_enrollment_authority",||{
   assert_eq!(open(),1);
   LOCAL.with(|cell|cell.borrow_mut().as_mut().unwrap().status=0); // Deliberately false UI status, no fabricated owner.
   assert_eq!(device_current(),Err(4));assert_eq!(open_persistent_message(public_unadmitted_input()),Err(4));
   LOCAL.with(|cell|{let mut local=cell.borrow_mut();let owner=local.as_mut().unwrap();assert!(owner.accepted_device.is_none()&&owner.message_session.is_none()&&owner.enrollment_records.is_none());assert_eq!(owner.status,0);owner.status=1;});
   assert_eq!(close(),CLOSED_NO_EFFECT);assert_eq!(release_no_effect_for_exit(),EXIT_RELEASED_NO_EFFECT);
  });
 }
}
