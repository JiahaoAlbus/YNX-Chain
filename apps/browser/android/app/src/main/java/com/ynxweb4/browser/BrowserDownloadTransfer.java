package com.ynxweb4.browser;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.InterruptedIOException;
import java.net.CookieHandler;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;
import javax.net.ssl.HttpsURLConnection;

/** Streaming GET transport; has no Android profile, history, permission or UI dependency. */
public final class BrowserDownloadTransfer {
  public interface OutputFactory { OutputStream open() throws IOException; }
  public interface Progress { void update(long bytes, long total); }
  // Package-private injection is only for offline deterministic I/O failures; production uses normal TLS.
  interface Connections { HttpURLConnection open(URL url) throws IOException; }
  private final Connections connections;
  public BrowserDownloadTransfer() {
    this(url -> {
      java.net.URLConnection value = url.openConnection();
      if (!(value instanceof HttpsURLConnection)) throw new IOException("HTTPS transport required");
      return (HttpsURLConnection) value;
    });
  }
  BrowserDownloadTransfer(Connections connections) { this.connections = connections; }

  public static final class Request {
    public final String url, userAgent, cookie;
    public Request(String url, String userAgent, String cookie) {
      this.url = BrowserDownloadPolicy.requireHttps(url);
      this.userAgent = BrowserDownloadPolicy.header(userAgent);
      this.cookie = BrowserDownloadPolicy.header(cookie);
    }
  }

  public static final class Result {
    public final long bytes;
    public final String finalUrl, mime;
    Result(long bytes, String finalUrl, String mime) {
      this.bytes = bytes; this.finalUrl = finalUrl; this.mime = mime;
    }
  }

  public static final class Control {
    private boolean cancelled, committed;
    private HttpURLConnection connection;
    private Closeable input, output;
    /** Nonblocking main-thread cancellation. Call closeResources only on an I/O thread. */
    public synchronized boolean cancel() {
      if (committed || cancelled) return false;
      cancelled = true; return true;
    }
    public synchronized boolean isCancelled() { return cancelled; }
    synchronized void check() throws InterruptedIOException {
      if (cancelled || Thread.currentThread().isInterrupted()) throw new InterruptedIOException("Cancelled");
    }
    synchronized void connection(HttpURLConnection value) throws InterruptedIOException { check(); connection = value; }
    synchronized void streams(Closeable in, Closeable out) throws InterruptedIOException { check(); input = in; output = out; }
    synchronized void committed() throws InterruptedIOException { check(); committed = true; }
    public void closeResources() {
      HttpURLConnection c; Closeable in, out;
      synchronized (this) { c = connection; in = input; out = output; connection = null; input = null; output = null; }
      if (c != null) c.disconnect();
      close(in); close(out);
    }
    private static void close(Closeable value) { if (value != null) try { value.close(); } catch (IOException ignored) {} }
  }

  public Result execute(Request request, OutputFactory destination, Control control, Progress progress) throws IOException {
    String current = request.url;
    boolean cookiesAllowed = true;
    Set<String> seen = new HashSet<>();
    try {
      for (int redirects = 0; ; redirects++) {
        control.check();
        // Never change a process-wide cookie handler to make a download work. Such a handler could
        // inject credentials beyond our explicit origin rules, so decline this transport instead.
        if (CookieHandler.getDefault() != null) throw new IOException("Shared HTTP cookie handler is unsupported");
        if (!seen.add(current)) throw new IOException("Redirect loop");
        HttpURLConnection connection = connections.open(new URL(current));
        control.connection(connection);
        connection.setConnectTimeout(15000); connection.setReadTimeout(15000);
        connection.setInstanceFollowRedirects(false); connection.setUseCaches(false);
        connection.setRequestMethod("GET");
        connection.setRequestProperty("Accept-Encoding", "identity");
        connection.setRequestProperty("Cache-Control", "no-store");
        if (!request.userAgent.isEmpty()) connection.setRequestProperty("User-Agent", request.userAgent);
        if (cookiesAllowed && !request.cookie.isEmpty()) connection.setRequestProperty("Cookie", request.cookie);
        int status = connection.getResponseCode();
        control.check();
        if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
          if (redirects >= BrowserDownloadPolicy.MAX_REDIRECTS) throw new IOException("Too many redirects");
          String next;
          try { next = BrowserDownloadPolicy.redirect(current, connection.getHeaderField("Location")); }
          catch (IllegalArgumentException e) { throw new IOException("Unsafe redirect", e); }
          cookiesAllowed &= BrowserDownloadPolicy.sameOrigin(current, next);
          connection.disconnect(); current = next; continue;
        }
        if (status != 200) throw new IOException("HTTP status " + status);
        String encoding = connection.getHeaderField("Content-Encoding");
        if (encoding != null && !encoding.trim().equalsIgnoreCase("identity"))
          throw new IOException("Unexpected response encoding");
        long total = contentLength(connection.getHeaderField("Content-Length"));
        long bytes = 0;
        try (InputStream in = connection.getInputStream(); OutputStream out = destination.open()) {
          if (out == null) throw new IOException("Document provider did not open an output stream");
          control.streams(in, out);
          byte[] buffer = new byte[32768];
          int count;
          while ((count = in.read(buffer)) != -1) {
            control.check();
            if (count == 0) continue;
            if (bytes > Long.MAX_VALUE - count) throw new IOException("Download is too large");
            out.write(buffer, 0, count); bytes += count;
            if (total >= 0 && bytes > total) throw new IOException("Response exceeds declared length");
            progress.update(bytes, total);
          }
          if (total >= 0 && bytes != total) throw new IOException("Incomplete response body");
          control.check(); out.flush();
        }
        // Successful output close is part of completion. A failing provider close is never recorded.
        String mime = BrowserDownloadPolicy.mime(connection.getContentType());
        control.committed();
        return new Result(bytes, current, mime);
      }
    } finally { control.closeResources(); }
  }

  private static long contentLength(String value) throws IOException {
    if (value == null) return -1;
    try { long result = Long.parseLong(value.trim()); if (result < 0) throw new NumberFormatException(); return result; }
    catch (NumberFormatException e) { throw new IOException("Invalid content length", e); }
  }
}
