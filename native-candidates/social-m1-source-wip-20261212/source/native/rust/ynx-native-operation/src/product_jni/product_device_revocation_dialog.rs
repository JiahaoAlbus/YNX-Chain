//! Actual Android r2 Dialog/receipt identity holder owned by Native.
//! Not a Source/target-directory factory, user-decision boolean, signer or JNI
//! pointer API. The normal coordinator must AND its independently held Source,
//! target/directory/history and Auth qualification with this physical UI fence.
use jni::{Env,JavaVM,objects::{Global,JObject,JString,JValue}};
use sha2::{Digest,Sha256};
use std::{thread::ThreadId,time::{Instant,SystemTime,UNIX_EPOCH}};
use std::sync::atomic::{AtomicU64,Ordering};
#[path="device_revocation_dialog_window.rs"]mod window;
static SERIAL:AtomicU64=AtomicU64::new(1);

#[derive(Debug)]pub(super)enum Failure { Refused(i32),Java(jni::errors::Error) }
impl From<jni::errors::Error>for Failure { fn from(e:jni::errors::Error)->Self { Self::Java(e) } }
impl Failure { pub(super)fn code(&self)->i32 { match self { Self::Refused(code)=>*code,Self::Java(_)=>32 } } }
// Keep the original failure object even when its raw value is zero. The
// public status channel uses zero for success, so a present raw zero must be
// reported as UNKNOWN rather than accidentally acknowledging a decision.
fn failure_status(failure:&Failure)->i32 { let raw=failure.code();if raw==0{16}else{raw} }
fn remember_first(first:&mut Option<Failure>,failure:Failure)->i32 {
    if first.is_none(){*first=Some(failure)}
    first.as_ref().map(failure_status).unwrap_or(16)
}
fn receipt_preflight(first:&Option<Failure>,receipt_present:bool)->Option<i32> {
    if let Some(failure)=first.as_ref(){Some(failure_status(failure))}else if receipt_present{Some(9)}else{None}
}
fn wall()->Result<i64,Failure> {
    let v=SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_|Failure::Refused(7))?.as_millis();
    i64::try_from(v).map_err(|_|Failure::Refused(2))
}
fn require(value:bool)->Result<(),Failure> { if value { Ok(()) } else { Err(Failure::Refused(7)) } }
fn ascii(env:&mut Env<'_>,object:JObject<'_>,max:i32)->Result<String,Failure> {
    require(!object.is_null())?;
    let n=env.call_method(&object,jni::jni_str!("length"),jni::jni_sig!("()I"),&[])?.i()?;
    require(n>0 && n<=max)?;
    let string=JString::cast_local(env,object)?;let text:String=env.get_string(&string)?.into();
    require(text.bytes().all(|b|(33..=126).contains(&b)))?;Ok(text)
}

pub(super)struct DialogOwner {
    thread:ThreadId,vm:JavaVM,
    activity:Global<JObject<'static>>,review:Global<JObject<'static>>,dialog:Global<JObject<'static>>,
    source:Global<JObject<'static>>,view:Global<JObject<'static>>,expiry:Global<JObject<'static>>,
    receipt:Option<Global<JObject<'static>>>,binding:Option<Global<JObject<'static>>>,
    target:String,operation:String,digest:String,body:Box<[u8]>,window:window::Window,
    serial:u64,decision_original:Option<Box<[u8]>>,
    decision_verified:bool,first:Option<Failure>,local:std::marker::PhantomData<std::rc::Rc<()>>,
}
pub(super)struct OriginalView<'a> {
    pub(super)source:&'a JObject<'static>,pub(super)view:&'a JObject<'static>,pub(super)expiry:&'a JObject<'static>,
    pub(super)target:&'a str,pub(super)operation:&'a str,pub(super)body_sha256:&'a str,pub(super)remaining_millis:i64,
}
// Unsigned Native audit DATA. Bytes alone are never a user confirmation or a
// signing grant: the same live holder/actual receipt must still pass below.
// Not a new F06 wire, signature transcript, key, algorithm or SDK capability.
#[derive(serde::Serialize)]#[serde(rename_all="camelCase")]
struct DecisionTrace<'a> {
    version:u32,purpose:&'static str,holder_original:String,operation:&'a str,
    target_device:&'a str,#[serde(rename="bodySHA256")]body_sha256:&'a str,
}
impl DialogOwner {
    // Internal normal Native coordinator only. These six objects must already
    // be its genuine stable originals. Holding Java objects is NOT admission.
    pub(super)fn retain(env:&mut Env<'_>,activity:&JObject<'_>,review:&JObject<'_>,dialog:&JObject<'_>,source:&JObject<'_>,view:&JObject<'_>,expiry:&JObject<'_>,native_body:&crate::device_revocation_wire::UnadmittedBody)->Result<Self,Failure> {
        require(super::LOCAL_EXECUTING.with(|v|v.get()))?;
        require(!env.exception_check())?;
        for object in [activity,review,dialog,source,view,expiry] { require(!object.is_null())?; }
        require(env.is_instance_of(activity,jni::jni_str!("android/app/Activity"))?)?;
        require(env.is_instance_of(dialog,jni::jni_str!("android/app/AlertDialog"))?)?;
        require(env.is_instance_of(review,jni::jni_str!("com/ynx/social/matrix/VeilDeviceRevocationConfirmation$HeldReview"))?)?;
        let(issued,expires)=native_body.window();
        let window=window::Window::capture(issued,expires,wall()?,Instant::now()).map_err(Failure::Refused)?;
        let digest=Sha256::digest(native_body.raw()).iter().map(|v|format!("{v:02x}")).collect();
        let serial=SERIAL.fetch_update(Ordering::Relaxed,Ordering::Relaxed,|v|v.checked_add(1)).map_err(|_|Failure::Refused(20))?;
        Ok(Self{thread:std::thread::current().id(),vm:env.get_java_vm()?,activity:env.new_global_ref(activity)?,review:env.new_global_ref(review)?,dialog:env.new_global_ref(dialog)?,source:env.new_global_ref(source)?,view:env.new_global_ref(view)?,expiry:env.new_global_ref(expiry)?,receipt:None,binding:None,target:native_body.target_device().into(),operation:native_body.operation().into(),digest,body:native_body.raw().into(),window,serial,decision_original:None,decision_verified:false,first:None,local:std::marker::PhantomData})
    }
    fn thread(&self)->Result<(),Failure> { if self.thread==std::thread::current().id() {Ok(())}else{Err(Failure::Refused(22))} }
    fn same_pair(&self,env:&mut Env<'_>,review:&JObject<'_>,dialog:&JObject<'_>)->Result<(),Failure> {
        self.thread()?;require(!env.exception_check())?;
        require(env.is_same_object(review,self.review.as_obj())? && env.is_same_object(dialog,self.dialog.as_obj())?)
    }
    pub(super)fn live_remaining(&self,env:&mut Env<'_>,review:&JObject<'_>,dialog:&JObject<'_>)->Result<i64,Failure> {
        self.same_pair(env,review,dialog)?;
        require(!env.call_method(self.activity.as_obj(),jni::jni_str!("isFinishing"),jni::jni_sig!("()Z"),&[])?.z()?)?;
        require(!env.call_method(self.activity.as_obj(),jni::jni_str!("isDestroyed"),jni::jni_sig!("()Z"),&[])?.z()?)?;
        self.window.remaining(wall()?,Instant::now()).map_err(Failure::Refused)
    }
    pub(super)fn current_view(&self,env:&mut Env<'_>,review:&JObject<'_>,dialog:&JObject<'_>)->Result<OriginalView<'_>,Failure> {
        let remaining_millis=self.live_remaining(env,review,dialog)?;
        Ok(OriginalView{source:self.source.as_obj(),view:self.view.as_obj(),expiry:self.expiry.as_obj(),target:&self.target,operation:&self.operation,body_sha256:&self.digest,remaining_millis})
    }
    pub(super)fn current_java<'local>(&self,env:&mut Env<'local>,review:&JObject<'_>,dialog:&JObject<'_>)->Result<JObject<'local>,Failure> {
        let original=self.current_view(env,review,dialog)?;
        let target=env.new_string(original.target)?;let operation=env.new_string(original.operation)?;let digest=env.new_string(original.body_sha256)?;
        let value=env.new_object(jni::jni_str!("com/ynx/social/matrix/VeilDeviceRevocationConfirmation$Current"),jni::jni_sig!("(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/Object;J)V"),&[
            JValue::Object(original.source),JValue::Object(original.view),JValue::Object(&target),JValue::Object(&operation),JValue::Object(&digest),JValue::Object(original.expiry),JValue::Long(original.remaining_millis),
        ])?;
        // A late expiry after actual Java construction returns refusal; creating
        // this DATA object never accepts a receipt or creates key authority.
        self.live_remaining(env,review,dialog)?;Ok(value)
    }
    fn inspect_receipt(&self,env:&mut Env<'_>,receipt:&JObject<'_>)->Result<Global<JObject<'static>>,Failure> {
        // Descriptors read from actual frozen r2 compiled classes with javap.
        require(env.is_instance_of(receipt,jni::jni_str!("com/ynx/social/matrix/VeilDeviceRevocationConfirmation$DialogReceipt"))?)?;
        let review=env.call_method(receipt,jni::jni_str!("getReview"),jni::jni_sig!("()Lcom/ynx/social/matrix/VeilDeviceRevocationConfirmation$HeldReview;"),&[])?.l()?;
        let dialog=env.call_method(receipt,jni::jni_str!("getDialog"),jni::jni_sig!("()Landroid/app/AlertDialog;"),&[])?.l()?;
        self.same_pair(env,&review,&dialog)?;
        let binding=env.call_method(receipt,jni::jni_str!("getBinding"),jni::jni_sig!("()Lcom/ynx/social/matrix/VeilDeviceRevocationConfirmation$Binding;"),&[])?.l()?;
        require(!binding.is_null())?;
        let current=env.call_method(&binding,jni::jni_str!("getOriginal"),jni::jni_sig!("()Lcom/ynx/social/matrix/VeilDeviceRevocationConfirmation$Current;"),&[])?.l()?;
        require(!current.is_null())?;
        let source=env.call_method(&current,jni::jni_str!("getSourceOriginal"),jni::jni_sig!("()Ljava/lang/Object;"),&[])?.l()?;
        let view=env.call_method(&current,jni::jni_str!("getViewOriginal"),jni::jni_sig!("()Ljava/lang/Object;"),&[])?.l()?;
        let expiry=env.call_method(&current,jni::jni_str!("getExpiryOriginal"),jni::jni_sig!("()Ljava/lang/Object;"),&[])?.l()?;
        require(env.is_same_object(&source,self.source.as_obj())? && env.is_same_object(&view,self.view.as_obj())? && env.is_same_object(&expiry,self.expiry.as_obj())?)?;
        let target=env.call_method(&current,jni::jni_str!("getTargetDevice"),jni::jni_sig!("()Ljava/lang/String;"),&[])?.l()?;
        let operation=env.call_method(&current,jni::jni_str!("getOperation"),jni::jni_sig!("()Ljava/lang/String;"),&[])?.l()?;
        let digest=env.call_method(&current,jni::jni_str!("getBodySHA256"),jni::jni_sig!("()Ljava/lang/String;"),&[])?.l()?;
        require(ascii(env,target,128)?==self.target && ascii(env,operation,64)?==self.operation && ascii(env,digest,64)?==self.digest)?;
        // Deliberately ignore Current.remainingMillis: the Native original
        // window, not a cached Java number, decides whether signing is live.
        Ok(env.new_global_ref(&binding)?)
    }
    fn remember(&mut self,failure:Failure)->i32 { remember_first(&mut self.first,failure) }
    pub(super)fn accept_positive_receipt(&mut self,env:&mut Env<'_>,review:&JObject<'_>,dialog:&JObject<'_>,receipt:&JObject<'_>)->i32 {
        // A rejected foreign worker cannot poison the original owner's cause.
        if self.thread!=std::thread::current().id() { return 22; }
        // Preserve the original first failure before reporting a duplicate;
        // neither branch calls the UI or mutates any original result.
        if let Some(code)=receipt_preflight(&self.first,self.receipt.is_some()) { return code; }
        let result=(||->Result<(),Failure>{
            self.live_remaining(env,review,dialog)?;
            require(!receipt.is_null() && env.is_instance_of(receipt,jni::jni_str!("com/ynx/social/matrix/VeilDeviceRevocationConfirmation$DialogReceipt"))?)?;
            // Retain the candidate before any late getter/current failure. It
            // cannot authorize a key until EVERY independent check succeeds.
            self.receipt=Some(env.new_global_ref(receipt)?);
            let binding=self.inspect_receipt(env,receipt)?;self.binding=Some(binding);
            require(env.call_method(dialog,jni::jni_str!("isShowing"),jni::jni_sig!("()Z"),&[])?.z()?)?;
            let trace=DecisionTrace{version:1,purpose:"YNX/SOCIAL/NATIVE-DEVICE-REVOCATION-DECISION/V1",holder_original:self.serial.to_string(),operation:&self.operation,target_device:&self.target,body_sha256:&self.digest};
            self.decision_original=Some(serde_json::to_vec(&trace).map_err(|_|Failure::Refused(16))?.into_boxed_slice());
            self.live_remaining(env,review,dialog)?;self.decision_verified=true;Ok(())
        })();match result { Ok(())=>0,Err(failure)=>self.remember(failure) }
    }
    pub(super)fn signing_identity_current(&self,env:&mut Env<'_>,review:&JObject<'_>,dialog:&JObject<'_>,body:&[u8])->Result<(),Failure> {
        require(self.first.is_none() && self.decision_verified && body==self.body.as_ref())?;
        self.live_remaining(env,review,dialog)?;
        require(env.call_method(dialog,jni::jni_str!("isShowing"),jni::jni_sig!("()Z"),&[])?.z()?)?;
        window::finish_live_read(env,
            |env|self.retained_identity_current(env,review,dialog,self.receipt.as_ref().map(|v|v.as_obj())),
            |env|self.live_remaining(env,review,dialog).map(|_|()))
    }
    pub(super)fn signing_decision_original<'a>(&'a self,env:&mut Env<'_>,review:&JObject<'_>,dialog:&JObject<'_>,body:&[u8])->Result<&'a[u8],Failure> {
        self.signing_identity_current(env,review,dialog,body)?;
        self.decision_original.as_deref().ok_or(Failure::Refused(4))
    }
    // The strong C context callbacks have no JNIEnv parameter. Use only the
    // SAME already-attached original worker and its actual VM; never attach a
    // replacement thread, retain a scoped JNIEnv or leak local references.
    pub(super)fn signing_decision_from_original_worker(&self,body:&[u8])->Result<&[u8],Failure> {
        self.thread()?;
        self.vm.with_local_frame(64,|env|self.signing_identity_current(env,self.review.as_obj(),self.dialog.as_obj(),body))?;
        self.decision_original.as_deref().ok_or(Failure::Refused(4))
    }
    // Called by the original Native coordinator after receipt acceptance, not
    // by a Java or public pointer API. The actual SourceSlot owns the typed
    // Native context and every Auth partial. These checks do not substitute for
    // the capture's still-required independent same-decision association.
    pub(super)fn prepare_review_from_original_worker(holder:&std::rc::Rc<std::cell::RefCell<Self>>,source_id:i64,body:&[u8])->Result<(),Failure> {
        holder.try_borrow().map_err(|_|Failure::Refused(16))?.signing_decision_from_original_worker(body)?;
        super::product_source::f06_review::prepare_original_review(source_id,body,std::rc::Rc::clone(holder)).map_err(Failure::Refused)?;
        let late={let held=holder.try_borrow().map_err(|_|Failure::Refused(16))?;held.signing_decision_from_original_worker(body).map(|_|())};
        if let Err(failure)=late {
            let code=holder.try_borrow_mut().map_err(|_|Failure::Refused(16))?.remember(failure);
            let _=super::product_source::f06_review::retain_late_decision_failure(source_id,code);
            return Err(Failure::Refused(code));
        }
        Ok(())
    }
    pub(super)fn readonly_identity_from_original_worker(&self)->Result<(),Failure> {
        self.thread()?;
        self.vm.with_local_frame(64,|env|self.retained_identity_current(env,self.review.as_obj(),self.dialog.as_obj(),self.receipt.as_ref().map(|v|v.as_obj())))
    }
    pub(super)fn first_cause(&self)->Option<&Failure> { self.first.as_ref() }
    // UI/JVM identity fence ONLY. Does not mean ORIGINAL_OBSERVED, grant a key,
    // test Source/Root, query a journal, revive signing, or clear first failure.
    // Original-result query remains usable after dialog dismissal/expiry.
    pub(super)fn retained_identity_current(&self,env:&mut Env<'_>,review:&JObject<'_>,dialog:&JObject<'_>,receipt:Option<&JObject<'_>>)->Result<(),Failure> {
        self.same_pair(env,review,dialog)?;
        match(self.receipt.as_ref(),receipt) {
            (None,None)=>Ok(()),
            (Some(original),Some(receipt))=>{
                require(env.is_same_object(receipt,original.as_obj())?)?;
                if let Some(original)=self.binding.as_ref() {
                    let binding=self.inspect_receipt(env,receipt)?;
                    require(env.is_same_object(binding.as_obj(),original.as_obj())?)?;
                }
                // An already-rejected candidate may have no valid binding.
                // Its exact VM identity still permits the coordinator to read
                // the independent original disposition; this is not success.
                Ok(())
            }
            _=>Err(Failure::Refused(7)),
        }
    }
}

#[cfg(test)]mod first_cause_controls {
    use super::*;
    #[test]fn original_failure_precedes_duplicate_and_later_failures(){
        let mut first=None;
        assert_eq!(receipt_preflight(&first,false),None);
        assert_eq!(remember_first(&mut first,Failure::Refused(7)),7);
        assert_eq!(remember_first(&mut first,Failure::Refused(16)),7);
        assert_eq!(receipt_preflight(&first,true),Some(7));
        assert_eq!(first.as_ref().map(Failure::code),Some(7));
        assert_eq!(receipt_preflight(&None,true),Some(9));
    }
    #[test]fn present_raw_zero_is_retained_but_never_reported_as_success(){
        let mut first=None;
        assert_eq!(remember_first(&mut first,Failure::Refused(0)),16);
        assert_eq!(first.as_ref().map(Failure::code),Some(0));
        assert_eq!(receipt_preflight(&first,true),Some(16));
    }
}
