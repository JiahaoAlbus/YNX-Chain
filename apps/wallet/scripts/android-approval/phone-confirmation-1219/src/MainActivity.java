package com.ynxweb4.wallet.confirmationcheck;

import android.app.Activity;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.security.ConfirmationAlreadyPresentingException;
import android.security.ConfirmationCallback;
import android.security.ConfirmationNotAvailableException;
import android.security.ConfirmationPrompt;
import android.view.MotionEvent;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import static com.ynxweb4.wallet.confirmationcheck.ScreenCheck.Result;

public final class MainActivity extends Activity {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ScreenCheck check = new ScreenCheck();
    private final Runnable expiry = () -> interrupt(Result.EXPIRED);
    private ConfirmationPrompt pending;
    private boolean resumed, attempted;
    private TextView availability, title, message;
    private Button start, refresh;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        buildPage();
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        update();
    }

    @Override protected void onPause() {
        resumed = false;
        interrupt(Result.PAUSED);
        super.onPause();
    }

    private boolean foreground() {
        return resumed && !isFinishing() && !isDestroyed();
    }

    private boolean update() {
        boolean supported = false;
        String text;
        try {
            supported = ConfirmationPrompt.isSupported(this);
            text = supported ? "系统报告支持受保护确认" : "当前系统未提供受保护确认";
        } catch (RuntimeException e) {
            text = "暂时无法读取系统支持情况";
        }
        availability.setText(text);
        availability.setTextColor(supported ? 0xff8de9cb : 0xffffd29f);
        boolean ready = foreground() && !check.pending();
        start.setEnabled(ready && supported);
        refresh.setEnabled(ready);
        if (!attempted) {
            if (supported) status("尚未开始", "请点按下方按钮核对提示。原文不符请取消。");
            else status("无法开始测试", "请稍后重新检查支持情况。普通指纹弹窗或锁屏无法替代受保护确认。");
        }
        return start.isEnabled();
    }

    private void status(String header, String detail) {
        title.setText(header);
        message.setText(detail);
    }

    private void interrupt(Result reason) {
        if (!check.retire()) return;
        handler.removeCallbacks(expiry);
        status(reason.title, reason.message + " 等待系统关闭原提示。");
        try { pending.cancelPrompt(); }
        catch (RuntimeException ignored) {
            // Do not accept a late result or assume that cancellation completed.
        }
    }

    private void finish(ConfirmationPrompt source, byte[] raw, Result failure) {
        if (source != pending || !check.pending()) return;
        handler.removeCallbacks(expiry);
        Result result = check.finish(SystemClock.elapsedRealtime(), foreground(), raw, failure);
        pending = null;
        if (result != null) status(result.title, result.message);
        else status("已停止测试", "原提示已结束，未采用任何迟到结果。");
        if (foreground()) update();
    }

    private void testFromTap() {
        if (!foreground() || !hasWindowFocus() || check.pending() || !update()) return;
        try {
            attempted = true;
            byte[] context = check.begin(SystemClock.elapsedRealtime());
            start.setEnabled(false);
            refresh.setEnabled(false);
            status("等待系统提示", "请核对提示原文。可以取消，或按系统说明完成测试。");
            final ConfirmationPrompt source = new ConfirmationPrompt.Builder(this)
                .setPromptText(ScreenCheck.TEXT).setExtraData(context).build();
            pending = source;
            if (!handler.postDelayed(expiry, ScreenCheck.LIMIT_MS)) {
                finish(source, null, Result.ERROR);
                return;
            }
            source.presentPrompt(getMainExecutor(), new ConfirmationCallback() {
                @Override public void onConfirmed(byte[] raw) { finish(source, raw, null); }
                @Override public void onDismissed() { finish(source, null, Result.DISMISSED); }
                @Override public void onCanceled() { finish(source, null, Result.CANCELED); }
                @Override public void onError(Throwable error) { finish(source, null, Result.ERROR); }
            });
        } catch (ConfirmationAlreadyPresentingException busy) {
            finish(pending, null, Result.BUSY);
        } catch (ConfirmationNotAvailableException unavailable) {
            finish(pending, null, Result.UNAVAILABLE);
        } catch (RuntimeException error) {
            if (check.pending()) finish(pending, null, Result.ERROR);
            else status(Result.ERROR.title, Result.ERROR.message);
        }
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private LinearLayout card(LinearLayout parent, int color) {
        LinearLayout section = new LinearLayout(this);
        section.setOrientation(LinearLayout.VERTICAL);
        section.setPadding(dp(18), dp(14), dp(18), dp(15));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(18));
        section.setBackground(shape);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2);
        p.topMargin = dp(14);
        parent.addView(section, p);
        return section;
    }

    private TextView line(LinearLayout parent, String content, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(content);
        view.setTextSize(size);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        view.setPadding(0, dp(4), 0, dp(4));
        view.setLineSpacing(0, 1.12f);
        parent.addView(view);
        return view;
    }

    private Button button(LinearLayout parent, String text, int bg, int fg) {
        Button v = new Button(this);
        v.setText(text);
        v.setTextSize(17);
        v.setTextColor(fg);
        v.setBackgroundTintList(new android.content.res.ColorStateList(
            new int[][]{new int[]{-android.R.attr.state_enabled},new int[0]},
            new int[]{0xff7c8599,bg}));
        v.setFilterTouchesWhenObscured(true);
        v.setOnTouchListener((button, event) -> Build.VERSION.SDK_INT >= 29 &&
            (event.getFlags() & MotionEvent.FLAG_WINDOW_IS_PARTIALLY_OBSCURED) != 0);
        v.setMinHeight(dp(56));
        parent.addView(v, -1, -2);
        return v;
    }

    private void buildPage() {
        final int ink = 0xff1a2340, muted = 0xff495a72;
        ScrollView scroll = new ScrollView(this);
        scroll.setSaveEnabled(false);
        scroll.setBackgroundColor(0xfff1f4f9);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            scroll.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return insets;
            });
        }
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(20), dp(18), dp(20), dp(26));
        scroll.addView(page);
        line(page, "YNX Wallet    /    离线工具", 14, 0xff3052aa, true);
        line(page, "受保护确认屏检查", 25, ink, true);
        line(page, "只检查系统弹层。不会读取账户、创建密钥或发起交易。", 15, muted, false);
        LinearLayout top = card(page, ink);
        availability = line(top, "", 16, 0xffffffff, true);
        line(top, "测试时只应看到以下原文", 14, 0xffc5d3ed, false);
        line(top, ScreenCheck.TEXT, 19, 0xffffffff, true);
        LinearLayout lower = card(page, 0xffffffff);
        title = line(lower, "", 18, ink, true);
        title.setAccessibilityLiveRegion(TextView.ACCESSIBILITY_LIVE_REGION_POLITE);
        message = line(lower, "", 15, muted, false);
        line(page, "", 4, muted, false);
        start = button(page, "打开系统确认屏", 0xff294ba7, 0xffffffff);
        start.setEnabled(false);
        start.setOnClickListener(v -> testFromTap());
        refresh = button(page, "仅重新检查支持情况", 0xffdce5fc, ink);
        refresh.setOnClickListener(v -> update());
        line(page, "结果仅在本页显示。离开页面或超时会中止测试。系统回调不能证明硬件签名或钱包授权。", 14, muted, false);
        setContentView(scroll);
    }
}
