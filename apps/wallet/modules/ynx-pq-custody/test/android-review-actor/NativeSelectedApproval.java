package com.ynx.wallet.pq;

// Test-only, in a temporary JVM. Never confirms anything. Exercise the production
// JNI object's exact method descriptors and Kotlin Thread identity requirements
// without Android, an account, a prompt, an approval key or a receipt.
final class NativeSelectedApproval {
    private final Thread actor = Thread.currentThread();
    private boolean sameActorInCurrent;
    private boolean closeAttempt;
    private final boolean throwDuringApprove;

    private final boolean stopDuringApprove;
    private native boolean nativeSelectionStopped();
    private native void revokeWhileWaiting();

    private NativeSelectedApproval(String prompt) {
        throwDuringApprove = "throw".equals(prompt);
        stopDuringApprove = "pending".equals(prompt);
    }

    static NativeSelectedApproval create(String prompt, String pin, String binding, int level, int timeout) {
        if ("unavailable".equals(prompt)) return null;
        return new NativeSelectedApproval(prompt);
    }

    int approve() {
        if (Thread.currentThread() != actor) return 9901;
        if (throwDuringApprove) throw new IllegalStateException("public rejection");
        if (nativeSelectionStopped()) return 9901;
        if (stopDuringApprove) {
            revokeWhileWaiting();
            if (!nativeSelectionStopped()) return 9901;
        }
        return 9903; // dismissed
    }

    boolean current() {
        sameActorInCurrent = Thread.currentThread() == actor;
        return false; // no approval
    }

    boolean close() {
        if (Thread.currentThread() != actor) return false;
        if (!closeAttempt) {
            closeAttempt = true;
            return false; // first close still lacks its independent dismissal ACK
        }
        return true;
    }
}
