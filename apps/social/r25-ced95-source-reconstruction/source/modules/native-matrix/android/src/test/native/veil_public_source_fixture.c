#include <jni.h>
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_abiVersion(JNIEnv *e,jclass unused) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"abiVersion","()I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_acquireOriginal(JNIEnv *e,jclass unused, jlongArray a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"acquireOriginal","([J)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_current(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"current","(J)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jobjectArray JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_identity(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"identity","(J)[Ljava/lang/String;");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jobjectArray result=(jobjectArray)(*e)->CallStaticObjectMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jobjectArray JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_routes(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"routes","(J)[Ljava/lang/String;");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jobjectArray result=(jobjectArray)(*e)->CallStaticObjectMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jobjectArray JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_contacts(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"contacts","(J)[Ljava/lang/String;");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jobjectArray result=(jobjectArray)(*e)->CallStaticObjectMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jobjectArray JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_contactActions(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"contactActions","(J)[Ljava/lang/String;");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jobjectArray result=(jobjectArray)(*e)->CallStaticObjectMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jobjectArray JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_blockedContacts(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"blockedContacts","(J)[Ljava/lang/String;");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jobjectArray result=(jobjectArray)(*e)->CallStaticObjectMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jobjectArray JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_invitations(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"invitations","(J)[Ljava/lang/String;");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jobjectArray result=(jobjectArray)(*e)->CallStaticObjectMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jobjectArray JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_courierIdentity(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"courierIdentity","(J)[Ljava/lang/String;");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jobjectArray result=(jobjectArray)(*e)->CallStaticObjectMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jcharArray JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_courierToken(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"courierToken","(J)[C");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jcharArray result=(jcharArray)(*e)->CallStaticObjectMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jlong JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_retainedWork(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"retainedWork","(J)J");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jlong result=(jlong)(*e)->CallStaticLongMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_close(JNIEnv *e,jclass unused, jlong a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"close","(J)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_beginRecords(JNIEnv *e,jclass unused, jlong a0, jint a1, jlongArray a2) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"beginRecords","(JI[J)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1, a2);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_currentRecords(JNIEnv *e,jclass unused, jlong a0, jlong a1) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"currentRecords","(JJ)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jlong JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_readRecord(JNIEnv *e,jclass unused, jlong a0, jlong a1, jint a2, jstring a3, jbyteArray a4) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"readRecord","(JJILjava/lang/String;[B)J");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jlong result=(jlong)(*e)->CallStaticLongMethod(e,c,m, a0, a1, a2, a3, a4);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_writeRecord(JNIEnv *e,jclass unused, jlong a0, jlong a1, jint a2, jstring a3, jbyteArray a4) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"writeRecord","(JJILjava/lang/String;[B)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1, a2, a3, a4);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_removeRecord(JNIEnv *e,jclass unused, jlong a0, jlong a1, jint a2, jstring a3) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"removeRecord","(JJILjava/lang/String;)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1, a2, a3);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jobjectArray JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_recordIds(JNIEnv *e,jclass unused, jlong a0, jlong a1, jint a2) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"recordIds","(JJI)[Ljava/lang/String;");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jobjectArray result=(jobjectArray)(*e)->CallStaticObjectMethod(e,c,m, a0, a1, a2);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_finishRecords(JNIEnv *e,jclass unused, jlong a0, jlong a1, jboolean a2) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"finishRecords","(JJZ)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1, a2);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_prepareMessage(JNIEnv *e,jclass unused, jlong a0, jstring a1, jstring a2, jbyteArray a3, jbyteArray a4, jbyteArray a5, jlongArray a6) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"prepareMessage","(JLjava/lang/String;Ljava/lang/String;[B[B[B[J)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1, a2, a3, a4, a5, a6);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_prepareIncoming(JNIEnv *e,jclass unused, jlong a0, jstring a1, jstring a2, jstring a3, jbyteArray a4, jlongArray a5) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"prepareIncoming","(JLjava/lang/String;Ljava/lang/String;Ljava/lang/String;[B[J)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1, a2, a3, a4, a5);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_prepareContact(JNIEnv *e,jclass unused, jlong a0, jbyteArray a1, jbyteArray a2, jlongArray a3) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"prepareContact","(J[B[B[J)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1, a2, a3);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_originalCurrent(JNIEnv *e,jclass unused, jlong a0, jlong a1) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"originalCurrent","(JJ)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jstring JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_originalReference(JNIEnv *e,jclass unused, jlong a0, jlong a1) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"originalReference","(JJ)Ljava/lang/String;");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jstring result=(jstring)(*e)->CallStaticObjectMethod(e,c,m, a0, a1);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jlong JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_sessionRecords(JNIEnv *e,jclass unused, jlong a0, jlong a1, jbyteArray a2) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"sessionRecords","(JJ[B)J");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jlong result=(jlong)(*e)->CallStaticLongMethod(e,c,m, a0, a1, a2);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_completion(JNIEnv *e,jclass unused, jlong a0, jlong a1) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"completion","(JJ)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_requireCommittedOutput(JNIEnv *e,jclass unused, jlong a0, jlong a1, jbyteArray a2, jint a3, jint a4, jbyteArray a5) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"requireCommittedOutput","(JJ[BII[B)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1, a2, a3, a4, a5);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_executeContact(JNIEnv *e,jclass unused, jlong a0, jlong a1) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"executeContact","(JJ)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_closeOriginal(JNIEnv *e,jclass unused, jlong a0, jlong a1) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"closeOriginal","(JJ)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0, a1);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeProductPortsAbiVersion(JNIEnv *e,jclass unused) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"productAbiVersion","()I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeAcquireAcceptedDevice(JNIEnv *e,jclass unused, jbyteArray a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"acquireDevice","([B)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeRestoreAcceptedDevice(JNIEnv *e,jclass unused, jbyteArray a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"acquireDevice","([B)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m, a0);
 (*e)->DeleteLocalRef(e,c);
 return result;
}
JNIEXPORT jint JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeAcceptedDeviceCurrent(JNIEnv *e,jclass unused) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c){return 0;}
 jmethodID m=(*e)->GetStaticMethodID(e,c,"deviceCurrent","()I");
 if(!m){(*e)->DeleteLocalRef(e,c);return 0;}
 jint result=(jint)(*e)->CallStaticIntMethod(e,c,m);
 (*e)->DeleteLocalRef(e,c);
 return result;
}

JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_observeTerminal(JNIEnv *e,jclass unused, jlong a0, jstring a1, jint a2) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c)return -32;
 jmethodID m=(*e)->GetStaticMethodID(e,c,"observeTerminal","(JLjava/lang/String;I)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return -32;}
 jint result=(*e)->CallStaticIntMethod(e,c,m,a0,a1,a2);
 (*e)->DeleteLocalRef(e,c);return result;
}

JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_recordsOutcome(JNIEnv *e,jclass unused, jlong a0, jlong a1) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c)return -32;
 jmethodID m=(*e)->GetStaticMethodID(e,c,"recordsOutcome","(JJ)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return -32;}
 jint result=(*e)->CallStaticIntMethod(e,c,m,a0,a1);
 (*e)->DeleteLocalRef(e,c);return result;
}

JNIEXPORT jlong JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeReadProductSnapshot(JNIEnv *e,jclass unused,jbyteArray a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c)return -32; jmethodID m=(*e)->GetStaticMethodID(e,c,"nativeReadSnapshot","([B)J");
 if(!m){(*e)->DeleteLocalRef(e,c);return -32;}
 jlong result=(*e)->CallStaticLongMethod(e,c,m,a0);
 (*e)->DeleteLocalRef(e,c);return result;
}

JNIEXPORT jint JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeOpenMessageSession(JNIEnv *e,jclass unused,jbyteArray a0) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c)return -32; jmethodID m=(*e)->GetStaticMethodID(e,c,"nativeOpenSession","([B)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return -32;}
 jint result=(*e)->CallStaticIntMethod(e,c,m,a0);
 (*e)->DeleteLocalRef(e,c);return result;
}

JNIEXPORT jint JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeMessageSessionCurrent(JNIEnv *e,jclass unused) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c)return -32; jmethodID m=(*e)->GetStaticMethodID(e,c,"nativeSessionCurrent","()I");
 if(!m){(*e)->DeleteLocalRef(e,c);return -32;}
 jint result=(*e)->CallStaticIntMethod(e,c,m);
 (*e)->DeleteLocalRef(e,c);return result;
}

JNIEXPORT jint JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeMessageOutputAbiVersion(JNIEnv *e,jclass unused) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c)return -32; jmethodID m=(*e)->GetStaticMethodID(e,c,"nativeOutputAbi","()I");
 if(!m){(*e)->DeleteLocalRef(e,c);return -32;}
 jint result=(*e)->CallStaticIntMethod(e,c,m);
 (*e)->DeleteLocalRef(e,c);return result;
}

JNIEXPORT jlong JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeExecuteProduct(JNIEnv *e,jclass unused,jlong a0,jint a1,jlong a2,jbyteArray a3) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c)return -32; jmethodID m=(*e)->GetStaticMethodID(e,c,"nativeExecute","(JIJ[B)J");
 if(!m){(*e)->DeleteLocalRef(e,c);return -32;}
 jlong result=(*e)->CallStaticLongMethod(e,c,m,a0,a1,a2,a3);
 (*e)->DeleteLocalRef(e,c);return result;
}

JNIEXPORT jlong JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeCopyMessageOutput(JNIEnv *e,jclass unused,jlong a0,jlong a1,jbyteArray a2) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c)return -32; jmethodID m=(*e)->GetStaticMethodID(e,c,"nativeCopyOutput","(JJ[B)J");
 if(!m){(*e)->DeleteLocalRef(e,c);return -32;}
 jlong result=(*e)->CallStaticLongMethod(e,c,m,a0,a1,a2);
 (*e)->DeleteLocalRef(e,c);return result;
}

JNIEXPORT jint JNICALL Java_com_ynx_social_veil_VeilNativeProductControllerBridge_nativeRetireMessageOutput(JNIEnv *e,jclass unused,jlong a0,jlong a1) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c)return -32; jmethodID m=(*e)->GetStaticMethodID(e,c,"nativeRetireOutput","(JJ)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return -32;}
 jint result=(*e)->CallStaticIntMethod(e,c,m,a0,a1);
 (*e)->DeleteLocalRef(e,c);return result;
}

JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_cleanupInventory(JNIEnv *e,jclass unused,jlong source,jlongArray output) {
 (void)unused; jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c) return 32;
 jmethodID m=(*e)->GetStaticMethodID(e,c,"cleanupInventory","(J[J)I");
 if(!m) { (*e)->DeleteLocalRef(e,c); return 32; }
 jint result=(*e)->CallStaticIntMethod(e,c,m,source,output);
 (*e)->DeleteLocalRef(e,c); return result;
}

JNIEXPORT jint JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_installCourierRecord(JNIEnv *e,jclass unused,jlong source,jbyteArray original) {
 jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");
 if(!c)return -1;
 jmethodID m=(*e)->GetStaticMethodID(e,c,"installCourierRecord","(J[B)I");
 if(!m){(*e)->DeleteLocalRef(e,c);return -1;}
 jint r=(*e)->CallStaticIntMethod(e,c,m,source,original);
 (*e)->DeleteLocalRef(e,c);return r;
}

/* PUBLIC historical READ3 observation seam, local JVM Test tasks only. */
JNIEXPORT jbyteArray JNICALL Java_com_ynx_social_matrix_VeilNativeMatrixSourceJni_historicalRecord(JNIEnv *e,jclass unused,jlong source,jstring reference){
 (void)unused;jclass c=(*e)->FindClass(e,"com/ynx/social/matrix/VeilMatrixSourcePublicNative");if(!c)return NULL;
 jmethodID m=(*e)->GetStaticMethodID(e,c,"historicalRecord","(JLjava/lang/String;)[B");
 if(!m){(*e)->DeleteLocalRef(e,c);return NULL;}
 jbyteArray result=(*e)->CallStaticObjectMethod(e,c,m,source,reference);(*e)->DeleteLocalRef(e,c);return result;
}
