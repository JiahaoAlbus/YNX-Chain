package com.ynx.social.matrix;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import org.junit.Test;
import static org.junit.Assert.*;

/** PUBLIC request-shape checks only. No cold lease is constructed and no Native
 * pair, auth, Source, account or device state is injected or mocked. */
public final class VeilColdSourceCurrentRequestTest {
    private static byte[][] request() {
        byte[] hash = new byte[64]; Arrays.fill(hash, (byte)'a');
        return new byte[][] { "qa.social/public-scope".getBytes(StandardCharsets.UTF_8), hash,
            hash.clone(), new byte[] {1}, new byte[] {2}, new byte[32] };
    }
    private static void validate(byte[][] values) throws Throwable {
        Method method = VeilOwnKeyColdRecoveryLease.class.getDeclaredMethod("validateColdSourceRequest",
            byte[].class, byte[].class, byte[].class, byte[].class, byte[].class, byte[].class);
        method.setAccessible(true);
        try { method.invoke(null, values[0], values[1], values[2], values[3], values[4], values[5]); }
        catch (InvocationTargetException failure) { throw failure.getCause(); }
    }
    private static void rejects(byte[][] values, String expected) throws Throwable {
        try { validate(values); fail("Expected public shape refusal"); }
        catch (GeneralSecurityException failure) { assertEquals(expected, failure.getMessage()); }
    }
    @Test public void validPublicShapeDoesNotMutateAnyInput() throws Throwable {
        byte[][] input=request(), before=new byte[input.length][];
        for(int i=0;i<input.length;i++) before[i]=input[i].clone();
        validate(input); for(int i=0;i<input.length;i++) assertArrayEquals(before[i],input[i]);
    }
    @Test public void maximumDefinedBoundsAreAcceptedAsDataOnly() throws Throwable {
        byte[][] input=request(); input[0]=new byte[4096]; Arrays.fill(input[0],(byte)'s');
        input[3]=new byte[65536];input[4]=new byte[65536];validate(input);
    }
    @Test public void emptyScopeRejected() throws Throwable { byte[][] x=request();x[0]=new byte[0];rejects(x,"COLD_SOURCE_REQUEST_SHAPE"); }
    @Test public void oversizedScopeRejected() throws Throwable { byte[][] x=request();x[0]=new byte[4097];rejects(x,"COLD_SOURCE_REQUEST_SHAPE"); }
    @Test public void malformedUtf8Rejected() throws Throwable { byte[][] x=request();x[0]=new byte[]{(byte)0xc3,0x28};rejects(x,"COLD_SOURCE_SCOPE_UTF8"); }
    @Test public void uppercaseHeadRejected() throws Throwable { byte[][] x=request();x[1][0]=(byte)'A';rejects(x,"COLD_SOURCE_HASH_SHAPE"); }
    @Test public void nonhexCatalogRejected() throws Throwable { byte[][] x=request();x[2][0]=(byte)'g';rejects(x,"COLD_SOURCE_HASH_SHAPE"); }
    @Test public void shortHeadRejected() throws Throwable { byte[][] x=request();x[1]=new byte[63];rejects(x,"COLD_SOURCE_HASH_SHAPE"); }
    @Test public void emptyIssuerRejected() throws Throwable { byte[][] x=request();x[3]=new byte[0];rejects(x,"COLD_SOURCE_REQUEST_SHAPE"); }
    @Test public void oversizedTargetRejected() throws Throwable { byte[][] x=request();x[4]=new byte[65537];rejects(x,"COLD_SOURCE_REQUEST_SHAPE"); }
    @Test public void wrongNonceLengthRejectedWithoutWipingCaller() throws Throwable {
        byte[][] x=request();x[5]=new byte[31];Arrays.fill(x[5],(byte)9);
        rejects(x,"COLD_SOURCE_REQUEST_SHAPE");for(byte b:x[5])assertEquals(9,b);
    }
    @Test public void nonceCannotAliasScope() throws Throwable {
        byte[][] x=request();x[0]=new byte[32];Arrays.fill(x[0],(byte)'s');x[5]=x[0];
        rejects(x,"COLD_SOURCE_OUTPUT_ALIASES_INPUT");for(byte b:x[0])assertEquals('s',b);
    }
    @Test public void nonceCannotAliasPreparedIssuer() throws Throwable {
        byte[][] x=request();x[3]=new byte[32];Arrays.fill(x[3],(byte)7);x[5]=x[3];
        rejects(x,"COLD_SOURCE_OUTPUT_ALIASES_INPUT");for(byte b:x[3])assertEquals(7,b);
    }
}
