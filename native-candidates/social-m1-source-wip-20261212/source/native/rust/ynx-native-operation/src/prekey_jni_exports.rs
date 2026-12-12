//! Normal Android JNI exports over the unchanged Main C implementations.
//! Rust cdylib export lists do not promote foreign C JNI definitions.
//! Borrowed JNI handles and all scalars pass through unchanged, exactly once.
//! No authority factory, retry, exception clearing, key or state conversion.
#![allow(unsafe_code, non_snake_case)]
use jni::sys::{jbyteArray, jclass, jint, jlong, jobjectArray, JNIEnv};

unsafe extern "system" {
    fn ynx_private_prekey_proof_jni_produce_v1(env: *mut JNIEnv, klass: jclass, source: jlong, request: jbyteArray, budget_ms: jlong) -> jobjectArray;
    fn ynx_private_prekey_proof_jni_current_v1(env: *mut JNIEnv, klass: jclass, source: jlong, request: jbyteArray) -> jint;
    fn ynx_private_prekey_proof_jni_retained_v1(env: *mut JNIEnv, klass: jclass, source: jlong, nonce: jbyteArray) -> jbyteArray;
    fn ynx_private_prekey_request_jni_prepare_authorize_v1(env: *mut JNIEnv, klass: jclass, source: jlong, body: jbyteArray, transport: jbyteArray, budget: jlong) -> jobjectArray;
    fn ynx_private_prekey_request_jni_retained_v1(env: *mut JNIEnv, klass: jclass, source: jlong, body: jbyteArray, transport: jbyteArray) -> jbyteArray;
    fn ynx_private_prekey_claim_history_jni_v1(env:*mut JNIEnv,klass:jclass,source:jlong,frame:jbyteArray)->jbyteArray;
    fn ynx_private_prekey_claim_history_close_jni_v1(env:*mut JNIEnv,klass:jclass,source:jlong,frame:jbyteArray,out:jni::sys::jlongArray)->jint;
    fn ynx_private_prekey_read_jni_prepare_v1(env:*mut JNIEnv,klass:jclass,source:jlong,body:jbyteArray,transport:jbyteArray,budget:jlong)->jbyteArray;
    fn ynx_private_prekey_read_jni_produce_v1(env:*mut JNIEnv,klass:jclass,source:jlong,nonce:jbyteArray)->jbyteArray;
    fn ynx_private_prekey_read_jni_current_v1(env:*mut JNIEnv,klass:jclass,source:jlong,frame:jbyteArray,nonce:jbyteArray)->jint;
    fn ynx_private_prekey_read_jni_retained_v1(env:*mut JNIEnv,klass:jclass,source:jlong,nonce:jbyteArray)->jbyteArray;

}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyProofJni_produce(env: *mut JNIEnv, klass: jclass, source: jlong, request: jbyteArray, budget_ms: jlong) -> jobjectArray {
    unsafe { ynx_private_prekey_proof_jni_produce_v1(env, klass, source, request, budget_ms) }
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyProofJni_current(env: *mut JNIEnv, klass: jclass, source: jlong, request: jbyteArray) -> jint {
    unsafe { ynx_private_prekey_proof_jni_current_v1(env, klass, source, request) }
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyProofJni_retained(env: *mut JNIEnv, klass: jclass, source: jlong, nonce: jbyteArray) -> jbyteArray {
    unsafe { ynx_private_prekey_proof_jni_retained_v1(env, klass, source, nonce) }
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyRequestJni_prepareAuthorize(env: *mut JNIEnv, klass: jclass, source: jlong, body: jbyteArray, transport: jbyteArray, budget: jlong) -> jobjectArray {
    unsafe { ynx_private_prekey_request_jni_prepare_authorize_v1(env, klass, source, body, transport, budget) }
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyRequestJni_retained(env: *mut JNIEnv, klass: jclass, source: jlong, body: jbyteArray, transport: jbyteArray) -> jbyteArray {
    unsafe { ynx_private_prekey_request_jni_retained_v1(env, klass, source, body, transport) }
}
#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyRequestJni_claimHistory(env:*mut JNIEnv,klass:jclass,source:jlong,frame:jbyteArray)->jbyteArray{unsafe{ynx_private_prekey_claim_history_jni_v1(env,klass,source,frame)}}
#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyRequestJni_closeClaimHistory(env:*mut JNIEnv,klass:jclass,source:jlong,frame:jbyteArray,out:jni::sys::jlongArray)->jint{unsafe{ynx_private_prekey_claim_history_close_jni_v1(env,klass,source,frame,out)}}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyRequestJni_prepareRead(env:*mut JNIEnv,klass:jclass,source:jlong,body:jbyteArray,transport:jbyteArray,budget:jlong)->jbyteArray{unsafe{ynx_private_prekey_read_jni_prepare_v1(env,klass,source,body,transport,budget)}}
#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyRequestJni_produceRead(env:*mut JNIEnv,klass:jclass,source:jlong,nonce:jbyteArray)->jbyteArray{unsafe{ynx_private_prekey_read_jni_produce_v1(env,klass,source,nonce)}}
#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyRequestJni_currentRead(env:*mut JNIEnv,klass:jclass,source:jlong,frame:jbyteArray,nonce:jbyteArray)->jint{unsafe{ynx_private_prekey_read_jni_current_v1(env,klass,source,frame,nonce)}}
#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_com_ynx_social_matrix_VeilNativePrekeyRequestJni_retainedRead(env:*mut JNIEnv,klass:jclass,source:jlong,nonce:jbyteArray)->jbyteArray{unsafe{ynx_private_prekey_read_jni_retained_v1(env,klass,source,nonce)}}
