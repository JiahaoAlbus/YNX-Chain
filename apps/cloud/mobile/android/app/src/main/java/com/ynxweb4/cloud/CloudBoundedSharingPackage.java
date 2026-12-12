package com.ynxweb4.cloud;

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.*;
import com.facebook.react.uimanager.ViewManager;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.net.*;
import java.io.*;
import java.nio.*;
import java.nio.charset.*;

/** Read-only candidate. Bounds bytes in the native reader before bridging to JS. */
public final class CloudBoundedSharingPackage implements ReactPackage {
  @Override public List<NativeModule> createNativeModules(ReactApplicationContext c) { return Collections.singletonList(new BoundedSharing(c)); }
  @Override public List createViewManagers(ReactApplicationContext c) { return Collections.emptyList(); }
  @Override public NativeModule getModule(String name, ReactApplicationContext c) { return "YNXCloudBoundedSharing".equals(name) ? new BoundedSharing(c) : null; }
  static final class BoundedSharing extends ReactContextBaseJavaModule {
    private static final int JSON_LIMIT = 1048576, CONTENT_LIMIT = 8388608;
    private final ExecutorService executor = Executors.newFixedThreadPool(2);
    private final ConcurrentHashMap<String,HttpURLConnection> active = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String,AtomicBoolean> cancelled = new ConcurrentHashMap<>();
    private final AtomicBoolean receiptBusy = new AtomicBoolean(false);
    private boolean invalidated = false;
    private static boolean listQuery(String query) {
      if (query == null || query.length() > 4096 || !query.matches("[A-Za-z0-9_%=&+.*-]+")) return false;
      Set<String> seen = new HashSet<>();
      for (String pair : query.split("&", -1)) {
        int i = pair.indexOf('='); if (i <= 0 || pair.indexOf('=', i + 1) >= 0) return false;
        String key = pair.substring(0, i), value = pair.substring(i + 1);
        if (!Arrays.asList("limit", "view", "cursor", "parentId", "q", "snapshot").contains(key) || !seen.add(key) || value.matches(".*%(?![0-9A-Fa-f]{2}).*")) return false;
        if (key.equals("limit") && !value.equals("200")) return false;
      }
      return seen.contains("limit");
    }
    BoundedSharing(ReactApplicationContext c) { super(c); }
    @Override public String getName() { return "YNXCloudBoundedSharing"; }
    @ReactMethod public void readReceipt(String selectedUri, Promise promise) {
      if (selectedUri == null || !selectedUri.startsWith("content://") || !receiptBusy.compareAndSet(false, true)) { promise.reject("E_RECEIPT", "Receipt unavailable"); return; }
      synchronized (cancelled) { if (invalidated) { receiptBusy.set(false); promise.reject("E_RECEIPT", "Receipt unavailable"); return; } }
      try { executor.execute(() -> {
        try (InputStream in = getReactApplicationContext().getContentResolver().openInputStream(android.net.Uri.parse(selectedUri))) {
          if (in == null) throw new IOException("Receipt unavailable");
          String value = ReceiptBoundedInput.read(in);
          synchronized (cancelled) { if (invalidated) throw new IOException("Receipt unavailable"); }
          promise.resolve(value);
        } catch (Exception e) { promise.reject("E_RECEIPT", "Receipt unavailable"); }
        finally { receiptBusy.set(false); }
      }); } catch (RejectedExecutionException e) { receiptBusy.set(false); promise.reject("E_RECEIPT", "Receipt unavailable"); }
    }
    @ReactMethod public void get(String id, String address, String token, Promise promise) {
      if (id == null || !id.matches("[A-Za-z0-9_-]{1,80}") || token == null || token.isEmpty() || token.indexOf('\n') >= 0 || token.indexOf('\r') >= 0) { promise.reject("E_INPUT", "Invalid sharing request"); return; }
      AtomicBoolean stopped = new AtomicBoolean(false);
      synchronized (cancelled) { if (invalidated || cancelled.size() >= 2 || cancelled.putIfAbsent(id, stopped) != null) { promise.reject("E_INPUT", "Read capacity unavailable"); return; } }
      try { executor.execute(() -> {
        HttpURLConnection connection = null;
        try {
          if (stopped.get()) throw new IOException("Read cancelled");
          URL url = new URL(address);
          boolean content = url.getPath().matches(".*/api/v1/objects/[A-Za-z0-9_-]{1,160}/content") && url.getQuery() != null && url.getQuery().matches("version=[1-9][0-9]{0,15}");
          boolean session = url.getQuery() == null && url.getPath().matches(".*/api/v1/session");
          boolean quota = url.getQuery() == null && url.getPath().matches(".*/api/v1/quota");
          boolean operation = url.getQuery() == null && url.getPath().matches(".*/api/v1/((object|multipart|multipart-part|share-request|access-decision|grant-revoke)-operations/[A-Za-z0-9_-]{16,128}|multipart/upload_[0-9a-f]{24}/completion)");
          boolean list = url.getPath().matches(".*/api/v1/objects") && listQuery(url.getQuery());
          boolean json = session || quota || operation || list || (url.getQuery() == null && url.getPath().matches(".*/api/v1/objects/[A-Za-z0-9_-]{1,160}(/(grants|links|versions|access-requests))?"));
          if (!(url.getProtocol().equals("http") || url.getProtocol().equals("https")) || url.getUserInfo() != null || url.getRef() != null || !(content || json)) throw new IOException("Invalid read URL");
          connection = (HttpURLConnection) url.openConnection();
          if (active.putIfAbsent(id, connection) != null) throw new IOException("Duplicate sharing request");
          if (stopped.get()) throw new IOException("Read cancelled");
          connection.setInstanceFollowRedirects(false); connection.setUseCaches(false); connection.setConnectTimeout(15000); connection.setReadTimeout(15000); connection.setRequestMethod("GET"); connection.setRequestProperty("Authorization", "Bearer " + token); connection.setRequestProperty("Accept", "application/json"); connection.setRequestProperty("Cookie", "");
          int status = connection.getResponseCode(); String type = connection.getHeaderField("Content-Type");
          if ((status != 200 && !(json && status == 503) && !(list && status == 409) && !(quota && (status == 401 || status == 403))) || connection.getHeaderField("Content-Range") != null || (json && (type == null || !type.split(";", 2)[0].trim().equalsIgnoreCase("application/json")))) throw new IOException("Sharing response unavailable");
          InputStream stream = status == 200 ? connection.getInputStream() : connection.getErrorStream(); if (stream == null) throw new IOException("Sharing response unavailable");
          ByteArrayOutputStream bytes = new ByteArrayOutputStream(); byte[] chunk = new byte[8192];
          try (InputStream in = stream) { int n; while ((n = in.read(chunk)) != -1) { if (n > (content ? CONTENT_LIMIT : (session || operation || quota) ? 32768 : JSON_LIMIT) - bytes.size()) throw new IOException("Sharing response exceeds limit"); bytes.write(chunk, 0, n); } }
          byte[] data = bytes.toByteArray();
          String body = content ? android.util.Base64.encodeToString(data, android.util.Base64.NO_WRAP) : StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(data)).toString();
          WritableMap result = Arguments.createMap(); result.putInt("status", status); result.putString("body", body); result.putString("encoding", content ? "base64" : "utf8");
          WritableMap headers = Arguments.createMap(); if (content) for (String name : new String[]{"Content-Length", "X-Object-Version", "X-Object-Bytes", "X-Content-Sha256", "X-Content-Sha512", "X-Content-Sha3-512"}) headers.putString(name.toLowerCase(java.util.Locale.ROOT), connection.getHeaderField(name)); if (session) { String protocols = connection.getHeaderField("X-Cloud-Object-Protocols"); if (protocols != null) { if (protocols.length() > 4096) throw new IOException("Invalid protocol header"); headers.putString("x-cloud-object-protocols", protocols); } } result.putMap("headers", headers);
          promise.resolve(result);
        } catch (Exception e) { promise.reject("E_SHARING_READ", "Sharing response unavailable"); }
        finally { if (connection != null) { active.remove(id, connection); connection.disconnect(); } cancelled.remove(id, stopped); }
      }); } catch (RejectedExecutionException e) { cancelled.remove(id, stopped); promise.reject("E_SHARING_READ", "Sharing response unavailable"); }
    }
    @ReactMethod public void cancel(String id) { AtomicBoolean stopped = cancelled.get(id); if (stopped != null) stopped.set(true); HttpURLConnection c = active.get(id); if (c != null) c.disconnect(); }
    @Override public void invalidate() { synchronized (cancelled) { invalidated = true; for (AtomicBoolean stopped : cancelled.values()) stopped.set(true); } for (HttpURLConnection c : active.values()) c.disconnect(); executor.shutdown(); super.invalidate(); }
  }
}
