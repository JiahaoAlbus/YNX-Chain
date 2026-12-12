package com.ynxweb4.cloud;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

public final class ReceiptBoundedInputCheck {
  public static void main(String[] args) throws Exception {
    byte[] bytes = new byte[8192]; Arrays.fill(bytes, (byte)'a');
    if (ReceiptBoundedInput.read(new ByteArrayInputStream(bytes)).length() != 8192) throw new AssertionError("limit");
    reject(new ByteArrayInputStream(new byte[8193]));
    reject(new ByteArrayInputStream(new byte[]{(byte)0xc0,(byte)0x80}));
    reject(new InputStream(){ public int read(){return 0;} public int read(byte[] b,int off,int len){return 0;} });
    byte[] text = "PUBLIC 中文".getBytes(StandardCharsets.UTF_8);
    if (!ReceiptBoundedInput.read(new ByteArrayInputStream(text)).equals("PUBLIC 中文")) throw new AssertionError("UTF-8");
  }
  private static void reject(InputStream in) throws Exception { try { ReceiptBoundedInput.read(in); throw new AssertionError("accepted"); } catch (IOException expected) {} }
}
