//! Cold product message session uses the existing selected message core and store.
use super::*;
use super::account_evidence::binding;
use super::accepted_device::{current_device,device_error};

fn open(input:crate::message_evidence::MessageOpenInput)->Result<(),i32>{
 thread_check(false)?;
 LOCAL.with(|cell|{
  let mut local=cell.try_borrow_mut().map_err(|_|BUSY)?;let owner=local.as_mut().ok_or(NOT_OPEN)?;
  let status=owner_status(owner);if status==16||status==PANIC_RETAINED{return Err(status)}if owner.closed{return Err(CLOSED_NO_EFFECT)}
  if owner.closed_qualification.is_some()||owner.closed_session_causes.is_some(){return Err(16)}if owner.message_session.is_some()||owner.active_local_stage.is_some(){return Err(30)}
  if owner.accepted_device.is_none(){return Err(4)}
  if owner.enrollment_records.is_none(){
   // Use only the existing same-selected startup's original signed records.
   // This bounded read-only clone creates no resource, key or admission.
   let originals={
    let cold=owner.controller.cold_mut().map_err(controller_error)?;
    cold.original_message_enrollment_records()
   };
   match originals{
    Ok(records)=>owner.enrollment_records=Some(records),
    Err(error)=>{
     use crate::private_custodian_ffi::CustodyError as E;
     let code=match error{E::Phase=>4,E::Thread=>WRONG_THREAD,E::Unknown=>16,E::Abi|E::Foreign(0)=>PANIC_RETAINED,_=>19};
     if code==16||code==PANIC_RETAINED{owner.status=code;owner.exit=ExitEligibility::Missing;}
     return Err(code)
    }
   }
  }
  // All originals are retained before the existing constructor takes the device.
  let enrollment=owner.enrollment_records.as_ref().ok_or(4)?;
  let device=owner.accepted_device.take().ok_or(4)?;
  match crate::staging::platform::MessageSessionOwner::acquire(device,&input,enrollment){
   Ok(session)=>{
    // Install the original physical owner before projection/current may fail
    // or unwind; qualification is the only route to a usable session.
    owner.message_session=Some(session);owner.exit=ExitEligibility::Missing;
    let result=owner.message_session.as_ref().ok_or(PANIC_RETAINED)?.qualify_after_adoption();
    if let Err(error)=result{let code=device_error(&error);owner.status=if code==PANIC_RETAINED{code}else{16};return Err(owner.status)}
    Ok(())
   },
   Err(failure)=>{
    let code=device_error(&failure.error);owner.accepted_device=failure.device;owner.message_session=failure.session;
    if owner.message_session.is_some()||code==16||code==PANIC_RETAINED{owner.status=if code==PANIC_RETAINED{code}else{16};owner.exit=ExitEligibility::Missing;return Err(owner.status)}
    Err(code)
   }
  }
 })
}
unsafe fn open_jni(raw:*mut jni::sys::JNIEnv,ctx:jni::sys::jobject,obj:jni::sys::jobject,input:jni::sys::jbyteArray)->i32{
 if let Err(code)=thread_check(false){return code}if raw.is_null()||ctx.is_null()||obj.is_null()||input.is_null(){return 43}
 let mut unowned=unsafe{jni::EnvUnowned::from_raw(raw)};
 let result=unowned.with_env_no_catch(|env|->jni::errors::Result<i32>{
  if env.exception_check(){return Ok(16)}
  let context=unsafe{JObject::from_raw(env,ctx)};let lease=unsafe{JObject::from_raw(env,obj)};
  if !binding(env,&lease,&context)?{return Ok(43)}
  let input=unsafe{JByteArray::from_raw(env,input)};
  if !(1..=393216).contains(&env.get_array_length(&input)?){return Ok(32)}
  let bytes=zeroize::Zeroizing::new(env.convert_byte_array(&input)?);
  let input=match crate::message_evidence::MessageOpenInput::parse(&bytes){Ok(value)=>value,Err(_)=>return Ok(32)};
  if !binding(env,&lease,&context)?{return Ok(43)}
  if let Err(code)=open(input){return Ok(code)}
  // The same actual session remains retained if a late lease check fails.
  if !binding(env,&lease,&context)?{return Ok(fail(16))}
  Ok(current_device())
 }).into_outcome();finish(result)
}
unsafe fn current_jni(raw:*mut jni::sys::JNIEnv,ctx:jni::sys::jobject,obj:jni::sys::jobject)->i32{
 if let Err(code)=thread_check(false){return code}if raw.is_null()||ctx.is_null()||obj.is_null(){return 43}
 let mut unowned=unsafe{jni::EnvUnowned::from_raw(raw)};
 let result=unowned.with_env_no_catch(|env|->jni::errors::Result<i32>{
  if env.exception_check(){return Ok(16)}
  let context=unsafe{JObject::from_raw(env,ctx)};let lease=unsafe{JObject::from_raw(env,obj)};
  if !binding(env,&lease,&context)?{return Ok(43)}
  // All Java/lease callbacks completed above. The final actual device/session
  // current fence is the only point that can admit initial controller readiness.
  Ok(current_device())
 }).into_outcome();finish(result)
}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_matrix_VeilNativeColdProductBridge_nativeOpenMessageSession(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,x:jni::sys::jobject,l:jni::sys::jobject,i:jni::sys::jbyteArray)->i32{boundary(||unsafe{open_jni(e,x,l,i)})}
#[unsafe(no_mangle)]pub extern "system" fn Java_com_ynx_social_matrix_VeilNativeColdProductBridge_nativeAcceptedDeviceCurrent(e:*mut jni::sys::JNIEnv,_c:jni::sys::jclass,x:jni::sys::jobject,l:jni::sys::jobject)->i32{boundary(||unsafe{current_jni(e,x,l)})}
#[cfg(test)]mod controls{use super::*;
 #[test]fn cold_message_without_original_actor_never_acquires_a_session(){
  super::super::account_evidence::absent_actor_case("cold_message_without_original_actor_never_acquires_a_session",||{
   assert_eq!(thread_check(false),Err(NOT_OPEN));
   assert_eq!(unsafe{open_jni(std::ptr::null_mut(),std::ptr::null_mut(),std::ptr::null_mut(),std::ptr::null_mut())},NOT_OPEN);
   assert_eq!(unsafe{current_jni(std::ptr::null_mut(),std::ptr::null_mut(),std::ptr::null_mut())},NOT_OPEN);
   LOCAL.with(|cell|assert!(cell.borrow().is_none()));
  });
 }
}
