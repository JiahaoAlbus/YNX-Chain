package com.ynxweb4.browser;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.CookieHandler;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import javax.net.ssl.SSLHandshakeException;

/** No Android runtime, Internet, DNS, custom CA or TLS bypass. Connections below are synthetic. */
public final class BrowserDownloadsTest {
  private static int passed;
  private interface Checked { void run() throws Exception; }
  private static void test(String name, Checked body) throws Exception {
    body.run(); passed++; System.out.println("PASS " + name);
  }
  private static void require(boolean result, String detail) { if (!result) throw new AssertionError(detail); }
  private static void fails(Class<? extends Throwable> type, Checked body) throws Exception {
    try { body.run(); } catch (Throwable error) {
      if (type.isInstance(error)) return;
      throw new AssertionError("Expected " + type.getSimpleName() + ", got " + error, error);
    }
    throw new AssertionError("Expected " + type.getSimpleName());
  }
  private static final String FIRST = "https://one.leak.test/file";
  private static final class Response extends HttpURLConnection {
    final Map<String, String> headers = new HashMap<>(), sent = new HashMap<>();
    int code = 200, disconnects;
    IOException responseError;
    InputStream input = new ByteArrayInputStream(new byte[]{1, 2, 3});
    Response(String url) throws Exception { super(new URL(url)); headers.put("Content-Length", "3"); }
    Response redirect(String location) { code = 302; headers.put("Location", location); return this; }
    @Override public void setRequestProperty(String key, String value) { sent.put(key, value); }
    @Override public int getResponseCode() throws IOException { if (responseError != null) throw responseError; return code; }
    @Override public String getHeaderField(String key) { return headers.get(key); }
    @Override public String getContentType() { return "application/octet-stream"; }
    @Override public InputStream getInputStream() { return input; }
    @Override public void disconnect() { disconnects++; }
    @Override public boolean usingProxy() { return false; }
    @Override public void connect() {}
  }
  private static final class Connections implements BrowserDownloadTransfer.Connections {
    final List<Response> values = new ArrayList<>(); int opens;
    Connections(Response... responses) { java.util.Collections.addAll(values, responses); }
    @Override public HttpURLConnection open(URL url) throws IOException {
      if (opens >= values.size()) throw new AssertionError("Unexpected connection " + url);
      Response next = values.get(opens++);
      require(next.getURL().toString().equals(url.toString()), "Unexpected target"); return next;
    }
  }
  private static class Output extends ByteArrayOutputStream {
    int closes; boolean failClose, failFlush;
    @Override public void flush() throws IOException { if (failFlush) throw new IOException("synthetic flush failure"); }
    @Override public void close() throws IOException { closes++; if (failClose) throw new IOException("synthetic document close failure"); }
  }
  private static BrowserDownloadTransfer.Result transfer(Connections connections, Output out,
      BrowserDownloadTransfer.Control control, BrowserDownloadTransfer.Progress progress) throws Exception {
    return new BrowserDownloadTransfer(connections).execute(
      new BrowserDownloadTransfer.Request(FIRST, "SyntheticAgent", "session=synthetic"), () -> out, control, progress);
  }
  private static BrowserDownloadTransfer.Result transfer(Connections connections, Output out,
      BrowserDownloadTransfer.Control control) throws Exception { return transfer(connections, out, control, (bytes, total) -> {}); }

  public static void main(String[] args) throws Exception {
    test("safe suggested names and RFC5987 UTF8", () -> {
      require(BrowserDownloadPolicy.filename(FIRST, "attachment; filename=../../escape.txt").equals("escape.txt"), "path escaped");
      require(BrowserDownloadPolicy.filename(FIRST, "attachment; filename=\"C:\\x\\file.txt\"").equals("file.txt"), "windows path escaped");
      require(BrowserDownloadPolicy.filename(FIRST, "attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95%2B.txt").equals("测试+.txt"), "UTF8 filename");
      require(BrowserDownloadPolicy.filename(FIRST, "attachment; filename=.. ").equals("download"), "empty filename");
      String safe = BrowserDownloadPolicy.filename(FIRST, "attachment; filename=\"ab\r\n\u202E.txt\"");
      require(!safe.contains("\r") && !safe.contains("\n") && !safe.contains("\u202E"), "control/bidi filename");
      String longName = String.join("", java.util.Collections.nCopies(150, "测"));
      require(BrowserDownloadPolicy.filename(FIRST, "filename=" + longName).getBytes(StandardCharsets.UTF_8).length <= 180, "name too long");
    });
    test("request rejects HTTP credentials and header injection", () -> {
      fails(IllegalArgumentException.class, () -> new BrowserDownloadTransfer.Request("http://one.leak.test/", "", ""));
      fails(IllegalArgumentException.class, () -> new BrowserDownloadTransfer.Request("https://user:pass@one.leak.test/", "", ""));
      fails(IllegalArgumentException.class, () -> new BrowserDownloadTransfer.Request(FIRST, "ok\r\nCookie: bad", ""));
      fails(IllegalArgumentException.class, () -> new BrowserDownloadTransfer.Request(FIRST, "", "s=ok\n"));
    });
    test("successful complete close is immutable", () -> {
      Response response = new Response(FIRST); Connections connections = new Connections(response);
      Output output = new Output(); BrowserDownloadTransfer.Control control = new BrowserDownloadTransfer.Control();
      BrowserDownloadTransfer.Result result = transfer(connections, output, control);
      require(result.bytes == 3 && output.closes >= 1 && output.size() == 3, "not fully saved");
      require(!control.cancel(), "cancel rewrote committed result");
      require(response.getInstanceFollowRedirects() == false && !response.getUseCaches(), "automatic redirect/cache");
      require("identity".equals(response.sent.get("Accept-Encoding")), "encoding not bound");
    });
    test("same origin redirect retains original cookie", () -> {
      Response first = new Response(FIRST).redirect("/next"); Response next = new Response("https://one.leak.test/next");
      transfer(new Connections(first, next), new Output(), new BrowserDownloadTransfer.Control());
      require("session=synthetic".equals(next.sent.get("Cookie")), "same origin cookie lost");
    });
    test("cross origin never receives cookies even after return", () -> {
      Response first = new Response(FIRST).redirect("https://two.leak.test/next");
      Response second = new Response("https://two.leak.test/next").redirect("https://one.leak.test/final");
      Response last = new Response("https://one.leak.test/final");
      transfer(new Connections(first, second, last), new Output(), new BrowserDownloadTransfer.Control());
      require(!second.sent.containsKey("Cookie") && !last.sent.containsKey("Cookie"), "credential crossed origin");
      require(!second.sent.containsKey("Authorization") && !second.sent.containsKey("Referer"), "extra sensitive headers");
    });
    test("HTTPS port change is cross origin", () -> {
      Response first = new Response(FIRST).redirect("https://one.leak.test:444/next");
      Response next = new Response("https://one.leak.test:444/next");
      transfer(new Connections(first, next), new Output(), new BrowserDownloadTransfer.Control());
      require(!next.sent.containsKey("Cookie"), "cookie crossed port");
    });
    test("downgrade and credential redirects open no destination", () -> {
      for (String location : new String[]{"http://one.leak.test/x", "https://u:p@two.leak.test/x", "file:///tmp/x", "https://two.leak.test/%0dX"}) {
        Connections connections = new Connections(new Response(FIRST).redirect(location));
        fails(IOException.class, () -> transfer(connections, new Output(), new BrowserDownloadTransfer.Control()));
        require(connections.opens == 1, "unsafe target connected");
      }
    });
    test("redirect loop is bounded without output", () -> {
      Connections connections = new Connections(new Response(FIRST).redirect(FIRST));
      Output out = new Output(); fails(IOException.class, () -> transfer(connections, out, new BrowserDownloadTransfer.Control()));
      require(connections.opens == 1 && out.closes == 0, "loop connected or destination opened");
    });
    test("redirect count is bounded", () -> {
      List<Response> values = new ArrayList<>(); values.add(new Response(FIRST).redirect("/r1"));
      for (int i = 1; i <= 5; i++) values.add(new Response("https://one.leak.test/r" + i).redirect("/r" + (i + 1)));
      Connections connections = new Connections(values.toArray(new Response[0]));
      fails(IOException.class, () -> transfer(connections, new Output(), new BrowserDownloadTransfer.Control()));
      require(connections.opens == 6, "unexpected redirect bound");
    });
    test("HTTP error and partial status never open document", () -> {
      for (int status : new int[]{401, 403, 404, 500, 206}) {
        Response response = new Response(FIRST); response.code = status; Output out = new Output();
        fails(IOException.class, () -> transfer(new Connections(response), out, new BrowserDownloadTransfer.Control()));
        require(out.closes == 0 && out.size() == 0, "error body saved");
      }
    });
    test("TLS error propagates with no fallback or document", () -> {
      Response response = new Response(FIRST); response.responseError = new SSLHandshakeException("synthetic system trust rejection");
      Connections connections = new Connections(response); Output out = new Output();
      fails(SSLHandshakeException.class, () -> transfer(connections, out, new BrowserDownloadTransfer.Control()));
      require(connections.opens == 1 && out.closes == 0, "TLS failure retried");
    });
    test("truncated declared response never commits", () -> {
      Response response = new Response(FIRST); response.headers.put("Content-Length", "4"); Output out = new Output();
      BrowserDownloadTransfer.Control control = new BrowserDownloadTransfer.Control();
      fails(IOException.class, () -> transfer(new Connections(response), out, control));
      require(out.size() == 3 && out.closes >= 1 && control.cancel(), "truncation committed");
    });
    test("overlong declared body never commits", () -> {
      Response response = new Response(FIRST); response.headers.put("Content-Length", "2");
      fails(IOException.class, () -> transfer(new Connections(response), new Output(), new BrowserDownloadTransfer.Control()));
    });
    test("output close and flush failures never commit", () -> {
      for (boolean failClose : new boolean[]{false, true}) {
        Output out = new Output(); out.failClose = failClose; out.failFlush = !failClose;
        BrowserDownloadTransfer.Control control = new BrowserDownloadTransfer.Control();
        fails(IOException.class, () -> transfer(new Connections(new Response(FIRST)), out, control));
        require(control.cancel(), "document failure committed");
      }
    });
    test("read failure closes partial output and never commits", () -> {
      Response response = new Response(FIRST);
      response.input = new InputStream() { @Override public int read() throws IOException { throw new IOException("synthetic network loss"); } };
      Output out = new Output(); BrowserDownloadTransfer.Control control = new BrowserDownloadTransfer.Control();
      fails(IOException.class, () -> transfer(new Connections(response), out, control));
      require(out.closes >= 1 && control.cancel(), "read failure committed");
    });
    test("pre-cancel opens neither network nor document", () -> {
      Connections connections = new Connections(); BrowserDownloadTransfer.Control control = new BrowserDownloadTransfer.Control();
      require(control.cancel() && !control.cancel(), "cancellation was not idempotent");
      fails(InterruptedIOException.class, () -> transfer(connections, new Output(), control));
      require(connections.opens == 0, "cancelled request connected");
    });
    test("in-flight cancel never commits", () -> {
      BrowserDownloadTransfer.Control control = new BrowserDownloadTransfer.Control(); Output out = new Output();
      fails(InterruptedIOException.class, () -> transfer(new Connections(new Response(FIRST)), out, control, (bytes, total) -> control.cancel()));
      require(out.closes >= 1 && control.isCancelled(), "cancel result wrong");
    });
    test("cancel during final close never commits", () -> {
      BrowserDownloadTransfer.Control control = new BrowserDownloadTransfer.Control();
      Output out = new Output() { @Override public void close() throws IOException { super.close(); control.cancel(); } };
      fails(InterruptedIOException.class, () -> transfer(new Connections(new Response(FIRST)), out, control));
    });
    test("unknown length is valid only at clean EOF", () -> {
      Response response = new Response(FIRST); response.headers.remove("Content-Length");
      require(transfer(new Connections(response), new Output(), new BrowserDownloadTransfer.Control()).bytes == 3, "unknown length EOF");
    });
    test("malformed length and response compression reject", () -> {
      for (String value : new String[]{"-1", "3,4", "NaN"}) {
        Response response = new Response(FIRST); response.headers.put("Content-Length", value);
        fails(IOException.class, () -> transfer(new Connections(response), new Output(), new BrowserDownloadTransfer.Control()));
      }
      Response response = new Response(FIRST); response.headers.put("Content-Encoding", "gzip");
      fails(IOException.class, () -> transfer(new Connections(response), new Output(), new BrowserDownloadTransfer.Control()));
    });
    test("ambient CookieHandler refuses before network and restores test JVM state", () -> {
      CookieHandler before = CookieHandler.getDefault();
      try {
        CookieHandler.setDefault(new java.net.CookieManager()); Connections connections = new Connections();
        fails(IOException.class, () -> transfer(connections, new Output(), new BrowserDownloadTransfer.Control()));
        require(connections.opens == 0, "ambient cookie state reached network");
      } finally { CookieHandler.setDefault(before); }
    });
    System.out.println("RESULT " + passed + " passed; offline synthetic transport only; Android SAF/TLS/profile acceptance NOT_RUN");
  }
}
