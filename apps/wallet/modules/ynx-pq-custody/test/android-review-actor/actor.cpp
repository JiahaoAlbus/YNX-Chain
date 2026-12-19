#include "AndroidReviewBind.h"
#include <cstdio>
#include <string>
#include <thread>
using ynx::mobilepq::review::Child;

namespace {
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
        !ynx::mobilepq::review::bindAndroid(env)) return 2;
    bool ok = true;
    for (bool borrowed : {false, true}) {
        std::thread worker([&] { if (!check(vm, borrowed)) ok = false; });
        worker.join();
    }
    // A native attachment leaked past worker shutdown would block destruction.
    return vm->DestroyJavaVM() == JNI_OK && ok ? 0 : 1;
}
