#include "AndroidReviewBind.h"
#include "PendingSelection.h"
#include "NativeAccountPicker.h"
#include <cstdio>
#include <string>
#include <thread>
using ynx::mobilepq::review::Child;

namespace ynx::mobilepq::picker {
// This test only drives the review after selection. No account UI is available.
int32_t platformShow(uint64_t, const std::vector<std::string>&) noexcept { return unavailable; }
void platformDismiss(uint64_t) noexcept {}
}
extern "C" JNIEXPORT jboolean JNICALL
Java_com_ynx_wallet_pq_NativeSelectedApproval_nativeSelectionStopped(JNIEnv*, jobject);

namespace {
using ynx::mobilepq::picker::PendingSelection;
using ynx::mobilepq::picker::PendingSelectionScope;

void JNICALL revokeWhileWaiting(JNIEnv*, jobject) {
    auto request = PendingSelectionScope::bound();
    if (request) std::thread([request] { request->stop(); }).join();
}

bool bindPoll(JNIEnv* env) {
    jclass type = env->FindClass("com/ynx/wallet/pq/NativeSelectedApproval");
    if (!type) return false;
    JNINativeMethod methods[] = {
        {const_cast<char*>("nativeSelectionStopped"), const_cast<char*>("()Z"),
         reinterpret_cast<void*>(Java_com_ynx_wallet_pq_NativeSelectedApproval_nativeSelectionStopped)},
        {const_cast<char*>("revokeWhileWaiting"), const_cast<char*>("()V"),
         reinterpret_cast<void*>(revokeWhileWaiting)}
    };
    const auto status = env->RegisterNatives(type, methods, 2);
    env->DeleteLocalRef(type);
    return status == JNI_OK;
}

bool sameActor(JavaVM* vm, const Child& child) {
    JNIEnv* env = nullptr;
    const auto status = vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6);
    if (status == JNI_EDETACHED && vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return false;
    if (!env) return false;
    jclass type = env->GetObjectClass(child.held);
    const auto field = env->GetFieldID(type, "sameActorInCurrent", "Z");
    const bool seen = field && env->GetBooleanField(child.held, field) == JNI_TRUE;
    env->DeleteLocalRef(type);
    if (status == JNI_EDETACHED) vm->DetachCurrentThread();
    return seen;
}

bool check(JavaVM* vm, bool borrowed) {
    JNIEnv *before = nullptr, *after = nullptr;
    if (borrowed && vm->AttachCurrentThread(&before, nullptr) != JNI_OK) return false;
    if (vm->GetEnv(reinterpret_cast<void**>(&after), JNI_VERSION_1_6) !=
        (borrowed ? JNI_OK : JNI_EDETACHED)) return false;

    const auto initialState = borrowed ? JNI_OK : JNI_EDETACHED;
    // Exercise early rejection and two outstanding children on one worker.
    const std::string digest(64, '0');
    // A cancelled pending request never starts first review. Stopping during
    // the synchronous call keeps the original child until its real close ACK.
    Child revoked, skipped;
    {
        auto request = std::make_shared<PendingSelection>();
        PendingSelectionScope scope(request);
        if (revoked.confirm("pending", digest, digest, 2, 1000) != 9903 ||
            !request->stopped() || !revoked.held || revoked.current() ||
            skipped.confirm("dismissed", digest, digest, 2, 1000) != 9903 ||
            skipped.held || !skipped.close()) return false;
    }
    const auto outstanding = revoked.held;
    if (PendingSelectionScope::bound() || revoked.close() || outstanding != revoked.held ||
        !revoked.close() || revoked.held ||
        vm->GetEnv(reinterpret_cast<void**>(&after), JNI_VERSION_1_6) != initialState) return false;
    std::printf("%s: revoke during review, deny new review, retain child until ACK\n",
                borrowed ? "borrowed" : "native");
    Child unavailable, dismissed, failed;
    if (unavailable.confirm("unavailable", digest, digest, 2, 1000) != 9902 ||
        unavailable.held || !unavailable.close() ||
        vm->GetEnv(reinterpret_cast<void**>(&after), JNI_VERSION_1_6) != initialState) return false;
    if (dismissed.confirm("dismissed", digest, digest, 2, 1000) != 9903 ||
        failed.confirm("throw", digest, digest, 2, 1000) != 9902) return false;
    bool ok = true;
    for (auto* child : {&failed, &dismissed}) {
        const auto original = child->held;
        if (!original) return false;
        bool denied = false;
        std::thread other([&] {
            JNIEnv* outsider = nullptr;
            if (vm->AttachCurrentThread(&outsider, nullptr) != JNI_OK) return;
            Child separate;
            denied = !child->current() && !child->close() &&
                     separate.confirm("other", digest, digest, 2, 1000) == 9903 &&
                     !child->current() && !sameActor(vm, *child) &&
                     !child->close() && child->held == original &&
                     !separate.close() && separate.close() && !separate.held;
            if (vm->DetachCurrentThread() != JNI_OK) denied = false;
        });
        other.join();
        if (!denied || child->current()) return false;
        const bool same = sameActor(vm, *child);
        const bool retained = !child->close() && child->held == original;
        const bool closed = child->close() && !child->held && child->close();
        std::printf("%s: current actor=%d, unacknowledged retained=%d, close on ACK=%d\n",
            borrowed ? "borrowed" : "native", same, retained, closed);
        ok = ok && same && retained && closed;
    }
    if (vm->GetEnv(reinterpret_cast<void**>(&after), JNI_VERSION_1_6) != initialState) return false;
    if (borrowed) {
        if (before != after || vm->DetachCurrentThread() != JNI_OK) return false;
    }
    return ok;
}
}

int main(int argc, char** argv) {
    if (argc != 2) return 2;
    const std::string path = std::string("-Djava.class.path=") + argv[1];
    JavaVMOption options[] = {{path.c_str(), nullptr}, {"-Xcheck:jni", nullptr},
                              {"-Xmx48m", nullptr}, {"-Xms8m", nullptr}};
    JavaVMInitArgs args{JNI_VERSION_1_6, 4, options, JNI_FALSE};
    JavaVM* vm = nullptr;
    JNIEnv* env = nullptr;
    if (JNI_CreateJavaVM(&vm, &env, &args) != JNI_OK ||
        !ynx::mobilepq::review::bindAndroid(env) || !bindPoll(env)) return 2;
    bool ok = true;
    for (bool borrowed : {false, true}) {
        std::thread worker([&] { if (!check(vm, borrowed)) ok = false; });
        worker.join();
    }
    // A native attachment leaked past worker shutdown would block destruction.
    return vm->DestroyJavaVM() == JNI_OK && ok ? 0 : 1;
}
