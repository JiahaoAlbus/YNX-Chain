package com.ynxweb4.wallet.devicecheck;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.hardware.biometrics.BiometricManager;
import android.os.Build;
import android.os.Bundle;
import android.security.ConfirmationPrompt;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.function.BooleanSupplier;

import static com.ynxweb4.wallet.devicecheck.Readiness.State;
import static com.ynxweb4.wallet.devicecheck.Readiness.Strong;

public final class MainActivity extends Activity {
    private static final int INK = 0xff132c40, MUTED = 0xff466073, WHITE = 0xffffffff;
    private static final int TEAL = 0xff006852, AMBER = 0xff914300;
    private LinearLayout page;
    private ScrollView scroll;

    private static State probe(BooleanSupplier query) {
        try { return query.getAsBoolean() ? State.YES : State.NO; }
        catch (RuntimeException e) { return State.UNKNOWN; }
    }

    private Strong strong() {
        // Below API 30 the framework cannot ask for BIOMETRIC_STRONG specifically.
        if (Build.VERSION.SDK_INT < 30) return Strong.UNKNOWN;
        try {
            int status = getSystemService(BiometricManager.class)
                .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
            switch (status) {
                case BiometricManager.BIOMETRIC_SUCCESS: return Strong.ENROLLED;
                case BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED: return Strong.SETUP;
                case BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE: return Strong.MISSING;
                default: return Strong.UNKNOWN;
            }
        } catch (RuntimeException e) { return Strong.UNKNOWN; }
    }

    private Readiness read() {
        int api = Build.VERSION.SDK_INT;
        return new Readiness(api, probe(() -> getSystemService(KeyguardManager.class).isDeviceSecure()),
            strong(), probe(() -> ConfirmationPrompt.isSupported(this)),
            probe(() -> api >= 31 && getPackageManager().hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)));
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        scroll = new ScrollView(this);
        scroll.setSaveEnabled(false);
        scroll.setBackgroundColor(0xfff1f5f7);
        scroll.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                v.setPadding(i.left, i.top, i.right, i.bottom);
            }
            return insets;
        });
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(18), dp(16), dp(18), dp(26));
        scroll.addView(page);
        setContentView(scroll);
    }

    @Override protected void onResume() {
        super.onResume();
        render(read());
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private LinearLayout card(int color) {
        LinearLayout section = new LinearLayout(this);
        section.setOrientation(LinearLayout.VERTICAL);
        section.setPadding(dp(17), dp(13), dp(17), dp(14));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(18));
        section.setBackground(shape);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2);
        p.topMargin = dp(12);
        page.addView(section, p);
        return section;
    }

    private void line(LinearLayout section, String content, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(content);
        view.setTextSize(size);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        view.setPadding(0, dp(3), 0, dp(3));
        view.setLineSpacing(0, 1.1f);
        section.addView(view);
    }

    private void check(LinearLayout box, String name, State state, String yes, String no) {
        String result = state == State.YES ? yes : state == State.NO ? no : "暂时无法判断";
        line(box, name + "  ·  " + result, 16, state == State.YES ? TEAL : AMBER, false);
    }

    private static String version(int api) {
        String[] known = { "9", "10", "11", "12", "12L", "13", "14", "15", "16" };
        return (api >= 28 && api <= 36 ? known[api - 28] + "  ·  " : "") + "API " + api;
    }

    private void render(Readiness r) {
        page.removeAllViews();
        line(page, "YNX Wallet    /    只读工具", 14, TEAL, true);
        line(page, "设备兼容性检查", 26, INK, true);
        line(page, "仅检查首次申请条件，不登记设备或发起授权。", 14, MUTED, false);

        LinearLayout summary = card(INK);
        for (int level = 2; level <= 3; level++) {
            State result = r.level(level);
            line(summary, (level == 2 ? "二级" : "三级") + "    " + result.label, 20,
                result == State.YES ? 0xff71e4bf : 0xffffce99, true);
        }
        line(summary, r.next(), 15, WHITE, false);

        LinearLayout details = card(WHITE);
        line(details, "系统检查", 17, INK, true);
        line(details, "Android " + version(r.api), 16, r.api >= 30 ? TEAL : AMBER, false);
        check(details, "安全锁屏", r.lock, "已设置", "未设置");
        line(details, "强生物识别  ·  " + (r.api < 30 ? "系统版本过低" : r.strong.detail), 16,
            r.strong.state == State.YES ? TEAL : AMBER, false);
        check(details, "受保护确认", r.confirmation, "当前可用", "当前不可用");
        check(details, "StrongBox", r.strongBox, "系统已声明支持", r.api < 31 ? "系统版本不足三级要求" : "系统未声明支持");

        Button refresh = new Button(this);
        refresh.setText("重新检查");
        refresh.setTextColor(WHITE);
        refresh.setTextSize(16);
        refresh.setBackgroundTintList(android.content.res.ColorStateList.valueOf(TEAL));
        refresh.setOnClickListener(v -> {
            render(read());
            scroll.scrollTo(0, 0);
            page.announceForAccessibility("已重新检查设备条件");
        });
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2);
        p.topMargin = dp(10);
        page.addView(refresh, p);
        line(page, "二级要求 Android 11 及以上、安全锁屏、已录入的强生物识别和受保护确认。三级还要求 Android 12 及以上和 StrongBox。", 14, MUTED, false);
        line(page, "此工具不联网，不保存结果，也不验证硬件密钥或签发资格。", 14, MUTED, false);
    }
}
