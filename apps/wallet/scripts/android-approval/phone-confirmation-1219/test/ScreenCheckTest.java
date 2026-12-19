package com.ynxweb4.wallet.confirmationcheck;

import static com.ynxweb4.wallet.confirmationcheck.ScreenCheck.Result;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

// Public, synthetic payload equality checks only. No Android API or callback runs.
public final class ScreenCheckTest {
    private static int count;
    private static void check(boolean condition) {
        if (!condition) throw new AssertionError(count);
        count++;
    }

    private static byte[] payload(byte[] extra, boolean reversed) {
        byte[] text = ScreenCheck.TEXT.getBytes(StandardCharsets.UTF_8);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(0xa2);
        for (int i=0; i<2; i++) {
            boolean display = (i==0) != reversed;
            byte[] field = (display ? "prompt" : "extra").getBytes(StandardCharsets.US_ASCII);
            out.write(0x60 + field.length);
            out.write(field, 0, field.length);
            out.write(display ? 0x78 : 0x58);
            byte[] data = display ? text : extra;
            out.write(data.length);
            out.write(data, 0, data.length);
        }
        return out.toByteArray();
    }

    public static void main(String[] args) {
        ScreenCheck session = new ScreenCheck();
        check(!session.pending() && session.finish(1, true, null, null)==null);
        byte[] first = session.begin(1);
        check(first.length==64 && session.pending());
        try { session.begin(2); throw new AssertionError(); } catch (IllegalStateException expected) {}
        check(session.finish(2,true,payload(first,false),null)==Result.MATCH);
        check(!session.pending() && session.finish(3,true,payload(first,false),null)==null);
        byte[] second = session.begin(4);
        check(!Arrays.equals(first,second));
        check(session.finish(5,true,payload(first,false),null)==Result.MISMATCH);
        check(session.finish(6,true,payload(second,false),null)==null);
        byte[] reverse = session.begin(7);
        check(session.finish(8,true,payload(reverse,true),null)==Result.MATCH);
        byte[] retired = session.begin(9);
        check(session.retire() && !session.retire() && session.pending());
        check(session.finish(10,true,payload(retired,false),null)==null && !session.pending());
        byte[] hidden = session.begin(11);
        check(session.finish(12,false,payload(hidden,false),null)==null);
        for (long now : new long[]{13,30014,90000}) {
            byte[] late = session.begin(14);
            check(session.finish(now,true,payload(late,false),null)==Result.EXPIRED);
        }
        for (Result failure : new Result[]{Result.DISMISSED,Result.CANCELED,Result.UNAVAILABLE,Result.BUSY,Result.ERROR}) {
            session.begin(0);
            check(session.finish(1,true,null,failure)==failure && !session.pending());
        }
        session.begin(0);
        check(session.finish(2,true,null,null)==Result.MISMATCH);
        int size = payload(first,false).length;
        for (int i=0; i<size; i++) {
            byte[] raw = payload(session.begin(0),false);
            raw[i] ^= 1;
            check(session.finish(1,true,raw,null)==Result.MISMATCH);
            byte[] truncated = Arrays.copyOf(payload(session.begin(0),true),i);
            check(session.finish(1,true,truncated,null)==Result.MISMATCH);
        }
        byte[] trailing = Arrays.copyOf(payload(session.begin(1),true),size+1);
        check(session.finish(2,true,trailing,null)==Result.MISMATCH);
        System.out.println("PASS " + count + " public payload and screen lifecycle checks only");
    }
}
