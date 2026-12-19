package com.ynx.wallet.pq;

// Test-only, in a temporary JVM. Never confirms anything. Exercise the production
// JNI object's exact method descriptors and Kotlin Thread identity requirements
// without Android, an account, a prompt, an approval key or a receipt.
final class NativeSelectedApproval {
    private final Thread actor = Thread.currentThread();
    private boolean sameActorInCurrent;
    private boolean closeAttempt;
    private final boolean throwDuringApprove;

    private NativeSelectedApproval(boolean fail) { throwDuringApprove = fail; }

    static NativeSelectedApproval create(String prompt, String pin, String binding, int level, int timeout) {
        if ("unavailable".equals(prompt)) return null;
        return new NativeSelectedApproval("throw".equals(prompt));
    }

    int approve() {
        if (Thread.currentThread() != actor) return 9901;
        if (throwDuringApprove) throw new IllegalStateException("public rejection");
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
