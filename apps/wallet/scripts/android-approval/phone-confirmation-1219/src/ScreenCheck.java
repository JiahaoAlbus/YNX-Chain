package com.ynxweb4.wallet.confirmationcheck;

import com.ynx.wallet.pq.OriginalConfirmationPayload;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;

/** The only possible result is a screen diagnostic. No receipt leaves this process. */
final class ScreenCheck {
    static final String TEXT = "YNX 确认屏测试。仅检查屏幕，不授权、不签名、不付款。";
    static final int LIMIT_MS = 30_000;
    private static final byte[] DOMAIN = "YNX-UI-CHECK-NO-AUTHORIZATION-v1".getBytes(StandardCharsets.US_ASCII);

    enum Result {
        MATCH("提示内容已核对", "系统返回了本次测试的原文和随机数据。此结果不证明密钥、硬件签名或登记资格。"),
        MISMATCH("未能核对内容", "系统回调与本次提示或钱包需要的数据格式不符。"),
        DISMISSED("已取消测试", "你关闭了系统提示。没有确认内容可供核对。"),
        CANCELED("系统中止了测试", "确认流程已关闭。需要时可重新点按测试。"),
        EXPIRED("测试已超时", "已停止接收本次结果，请在 30 秒内完成检查。"),
        PAUSED("测试已中断", "离开页面后原测试失效，返回页面不会自动弹出提示。"),
        BUSY("系统确认正在使用", "请等其他系统提示关闭后再点按测试。"),
        UNAVAILABLE("系统确认不可用", "此设备或当前系统环境未提供受保护确认。普通指纹弹窗无法替代。"),
        ERROR("系统未完成测试", "没有可核对的结果，请稍后重新检查。");

        final String title, message;
        Result(String title, String message) { this.title = title; this.message = message; }
    }

    private byte[] expected;
    private long startedAt;
    private boolean retiring;

    boolean pending() { return expected != null; }

    // Called on the main thread from the dedicated user gesture only.
    byte[] begin(long now) {
        if (pending()) throw new IllegalStateException();
        byte[] data = new byte[64];
        new SecureRandom().nextBytes(data);
        System.arraycopy(DOMAIN, 0, data, 0, 32);
        startedAt = now;
        expected = data.clone();
        return data;
    }

    // Requesting cancellation never counts as a completed system callback.
    boolean retire() {
        if (!pending() || retiring) return false;
        retiring = true;
        Arrays.fill(expected, (byte)0);
        return true;
    }

    Result finish(long now, boolean foreground, byte[] raw, Result failure) {
        if (!pending()) return null;
        try {
            if (retiring || !foreground) return null;
            if (now < startedAt || now - startedAt >= LIMIT_MS) return Result.EXPIRED;
            if (failure != null) return failure == Result.MATCH ? Result.ERROR : failure;
            return raw != null && OriginalConfirmationPayload.INSTANCE.matches(raw, TEXT, expected)
                ? Result.MATCH : Result.MISMATCH;
        } finally {
            Arrays.fill(expected, (byte)0);
            expected = null;
            retiring = false;
        }
    }
}
