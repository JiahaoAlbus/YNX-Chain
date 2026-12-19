package com.ynxweb4.wallet.devicecheck;

/** Fresh-request prerequisites only. A positive observation is never authorization. */
final class Readiness {
    enum State {
        YES("初筛满足"), NO("条件未满足"), UNKNOWN("需复查");
        final String label;
        State(String label) { this.label = label; }
    }
    enum Strong {
        ENROLLED(State.YES, "已录入且可用"), SETUP(State.NO, "需录入强生物识别"),
        MISSING(State.NO, "没有符合要求的硬件"), UNKNOWN(State.UNKNOWN, "暂时无法判断");
        final State state;
        final String detail;
        Strong(State state, String detail) { this.state = state; this.detail = detail; }
    }

    final int api;
    final State lock, confirmation, strongBox;
    final Strong strong;

    Readiness(int api, State lock, Strong strong, State confirmation, State strongBox) {
        this.api = api;
        this.lock = lock;
        this.strong = strong;
        this.confirmation = confirmation;
        this.strongBox = strongBox;
    }

    State level(int level) {
        if (level != 2 && level != 3) throw new IllegalArgumentException();
        if (api < 30 || lock == State.NO || strong.state == State.NO || confirmation == State.NO ||
            (level == 3 && (api < 31 || strongBox == State.NO))) return State.NO;
        if (lock == State.UNKNOWN || strong.state == State.UNKNOWN || confirmation == State.UNKNOWN ||
            (level == 3 && strongBox == State.UNKNOWN)) return State.UNKNOWN;
        return State.YES;
    }

    String next() {
        if (api < 30) return "首次申请需要 Android 11 或更高版本。请升级系统后再检查。";
        if (confirmation == State.NO)
            return "系统当前不提供受保护确认。两级登记都需要这项能力，指纹无法代替。请核对系统支持情况。";
        if (strong == Strong.MISSING)
            return "系统未检测到符合要求的强生物识别硬件。请使用支持该能力的设备。";
        if (lock == State.NO) return "请在系统设置中启用安全锁屏，然后回到此页检查。";
        if (strong == Strong.SETUP) return "请在系统设置中录入符合要求的强生物识别，例如受支持的指纹。";
        if (level(2) == State.UNKNOWN) return "部分系统能力暂时无法确认。请稍后重新检查。";
        if (level(3) == State.UNKNOWN) return "二级初筛满足。三级还需确认 StrongBox 是否可用，请稍后重新检查。";
        if (level(3) == State.NO) return "二级初筛满足。若钱包要求三级，设备还需 Android 12 及以上和 StrongBox。";
        return "两级初筛均满足。请在钱包中核对签发方要求，实际结果以硬件证明和独立审核为准。";
    }
}
