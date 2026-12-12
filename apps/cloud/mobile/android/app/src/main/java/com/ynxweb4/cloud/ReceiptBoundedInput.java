package com.ynxweb4.cloud;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;

/** Reads an untrusted selected receipt without consulting provider-reported size. */
final class ReceiptBoundedInput {
  static String read(InputStream in) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] chunk = new byte[1024];
    for (;;) {
      int n = in.read(chunk, 0, Math.min(chunk.length, 8193 - out.size()));
      if (n < 0) break;
      if (n == 0 || n > 8192 - out.size()) throw new IOException("Receipt unavailable");
      out.write(chunk, 0, n);
    }
    return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(out.toByteArray())).toString();
  }
}
