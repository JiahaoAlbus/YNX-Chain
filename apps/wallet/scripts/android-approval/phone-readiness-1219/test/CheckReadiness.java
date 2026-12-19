package com.ynxweb4.wallet.devicecheck;

import static com.ynxweb4.wallet.devicecheck.Readiness.State;
import static com.ynxweb4.wallet.devicecheck.Readiness.Strong;

public final class CheckReadiness {
    public static void main(String[] args) {
        int cases = 0;
        for (int api : new int[]{28,29,30,31,36,37})
        for (State lock : State.values())
        for (Strong strong : Strong.values())
        for (State prompt : State.values())
        for (State box : State.values())
        for (int level : new int[]{2,3}) {
            Readiness r = new Readiness(api, lock, strong, prompt, box);
            // Same acceptance predicate as requireNewRequestDevice and supportsRequest.
            boolean matches = api >= 30 && lock == State.YES && strong == Strong.ENROLLED &&
                prompt == State.YES && (level == 2 || (api >= 31 && box == State.YES));
            boolean possible = api >= 30 && lock != State.NO && (strong == Strong.ENROLLED || strong == Strong.UNKNOWN) &&
                prompt != State.NO && (level == 2 || (api >= 31 && box != State.NO));
            State expected = matches ? State.YES : possible ? State.UNKNOWN : State.NO;
            if (r.level(level) != expected || r.next().length() == 0)
                throw new AssertionError(api + "/" + level + "/" + lock + "/" + strong + "/" + prompt + "/" + box);
            cases++;
        }
        System.out.println("PASS readiness cases=" + cases);
    }
}
