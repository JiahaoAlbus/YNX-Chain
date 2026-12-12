#include <dlfcn.h>
#include <jni.h>

/* Load the reviewed library once, retaining it for the life of the process.
 * Never call a signing API or probe an operation. Symbol presence is only a
 * loader check, not authentication or evidence of a transaction. */
JNIEXPORT jboolean JNICALL
Java_com_ynxweb4_wallet_LabTransport_hasRuntime(JNIEnv *env, jobject self) {
    (void)env;
    (void)self;
    void *handle = dlopen("libynx_artifact_release.so", RTLD_LOCAL | RTLD_NOW);
    return handle && dlsym(handle, "YNXTransactionBatchReadOriginalV2") &&
           dlsym(handle, "YNXAuthSourceStatementVerifyV2") ? JNI_TRUE : JNI_FALSE;
}
