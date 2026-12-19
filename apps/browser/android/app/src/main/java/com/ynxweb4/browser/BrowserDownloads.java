package com.ynxweb4.browser;

import android.app.Activity;
import android.app.ProgressDialog;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.WebView;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Activity-owned SAF downloads. No DownloadManager, storage permission or history writes. */
public final class BrowserDownloads implements DownloadListener, AutoCloseable {
  public static final int CREATE_DOCUMENT_REQUEST = 0x5944;
  public interface Listener {
    void onStateChanged(String state, String filename, long bytes, long total, String detail);
    /** Standard only, after successful body validation, flush AND document stream close. */
    void onCompleted(CompletedDownload item);
  }
  public static final class CompletedDownload {
    public final String filename, url, mime, documentUri;
    public final long bytes, completedAt;
    public final boolean reopenableAfterRestart;
    private CompletedDownload(Task task, BrowserDownloadTransfer.Result result) {
      filename = task.savedFilename; url = task.request.url; mime = result.mime;
      documentUri = task.document.toString(); bytes = result.bytes; completedAt = System.currentTimeMillis();
      reopenableAfterRestart = task.persistedRead;
    }
  }
  private static final class Task {
    final BrowserDownloadTransfer.Request request;
    final BrowserDownloadTransfer.Control control = new BrowserDownloadTransfer.Control();
    final CancellationSignal providerCancellation = new CancellationSignal();
    final String filename, mime;
    String savedFilename = "已保存文档";
    boolean selecting = true;
    boolean mayPersistRead, persistedRead;
    Uri document;
    long lastProgress;
    Task(BrowserDownloadTransfer.Request request, String filename, String mime) {
      this.request = request; this.filename = filename; this.mime = mime;
    }
  }

  private final Activity owner;
  private final boolean privateMode;
  private final Listener listener;
  private final Handler main = new Handler(Looper.getMainLooper());
  private final ExecutorService io = Executors.newSingleThreadExecutor();
  private final ExecutorService cancellation = Executors.newSingleThreadExecutor();
  private Task pending;
  private boolean closed;
  private ProgressDialog progress;

  public BrowserDownloads(Activity owner, boolean privateMode, Listener listener) {
    requireMain();
    if (owner == null || listener == null) throw new IllegalArgumentException("Activity and listener required");
    this.owner = owner; this.privateMode = privateMode; this.listener = listener;
  }

  public void attach(WebView web) { requireMain(); if (closed) throw new IllegalStateException("Downloads closed"); web.setDownloadListener(this); }
  @Override public void onDownloadStart(String url, String userAgent, String disposition, String mime, long length) {
    request(url, userAgent, disposition, mime, length);
  }

  public void request(String url, String userAgent, String disposition, String mime, long length) {
    requireMain();
    if (closed) return;
    if (pending != null) { listener.onStateChanged("failed", "", 0, -1, "已有下载或保存位置选择正在进行，请先完成或取消。"); return; }
    try {
      String checked = BrowserDownloadPolicy.requireHttps(url);
      // Snapshot only the explicitly requested URL's cookies, on the WebView UI thread.
      BrowserDownloadTransfer.Request request = new BrowserDownloadTransfer.Request(
        checked, userAgent, CookieManager.getInstance().getCookie(checked));
      Task task = new Task(request, BrowserDownloadPolicy.filename(checked, disposition), BrowserDownloadPolicy.mime(mime));
      Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
      intent.addCategory(Intent.CATEGORY_OPENABLE); intent.setType(task.mime);
      intent.putExtra(Intent.EXTRA_TITLE, task.filename);
      intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
      if (!privateMode) intent.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
      pending = task;
      owner.startActivityForResult(intent, CREATE_DOCUMENT_REQUEST);
      listener.onStateChanged("selecting", task.filename, 0, length, "请选择保存位置");
    } catch (RuntimeException error) {
      pending = null;
      listener.onStateChanged("failed", "", 0, -1, "下载未启动：需要 HTTPS 地址和可用的系统保存位置。");
    }
  }

  public boolean onActivityResult(int requestCode, int resultCode, Intent data) {
    requireMain();
    if (requestCode != CREATE_DOCUMENT_REQUEST) return false;
    Task task = pending;
    // A late result after activity/process recreation cannot create an unbound download.
    if (task == null || !task.selecting) return true;
    task.selecting = false;
    if (closed || task.control.isCancelled() || resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
      finish(task, "cancelled", 0, -1, "已取消选择保存位置", null); return true;
    }
    Uri document = data.getData();
    if (!"content".equals(document.getScheme()) || document.getAuthority() == null) {
      finish(task, "failed", 0, -1, "系统返回的保存位置不受支持", null); return true;
    }
    task.document = document;
    task.mayPersistRead = !privateMode && (data.getFlags() & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0
      && (data.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0;
    if (owner.isFinishing() || owner.isDestroyed()) {
      finish(task, "cancelled", 0, -1, "窗口已关闭，下载已取消", null); return true;
    }
    try {
      progress = new ProgressDialog(owner);
      progress.setTitle("下载：" + task.filename); progress.setMessage("正在下载…"); progress.setIndeterminate(true);
      progress.setCancelable(true); progress.setCanceledOnTouchOutside(false);
      progress.setButton(ProgressDialog.BUTTON_NEGATIVE, "取消下载", (dialog, which) -> cancelTask(task));
      progress.setOnCancelListener(dialog -> cancelTask(task)); progress.show();
    } catch (RuntimeException error) {
      finish(task, "failed", 0, -1, "无法打开下载界面，尚未传输", null); return true;
    }
    listener.onStateChanged("downloading", task.filename, 0, -1, "正在下载");
    io.execute(() -> run(task));
    return true;
  }

  private void run(Task task) {
    try {
      BrowserDownloadTransfer.Result result = new BrowserDownloadTransfer().execute(task.request, () -> {
        task.control.check();
        main.post(() -> state(task, "saving", 0, -1, "正在保存到所选位置"));
        // Explicit truncation avoids trailing bytes from document providers. This open and all
        // provider writes happen on I/O, and the provider gets an owned cancellation signal.
        ParcelFileDescriptor descriptor = owner.getContentResolver().openFileDescriptor(task.document, "wt", task.providerCancellation);
        if (descriptor == null) throw new java.io.IOException("Document provider did not open the file");
        return new ParcelFileDescriptor.AutoCloseOutputStream(descriptor);
      }, task.control, (bytes, total) -> {
        long now = System.nanoTime();
        if (now - task.lastProgress >= 200000000L) {
          task.lastProgress = now;
          main.post(() -> state(task, "downloading", bytes, total, "正在下载"));
        }
      });
      // The user may rename the file in DocumentsUI, and providers may disambiguate a collision.
      // Query ONLY the actual user-granted URI after successful close; a metadata failure never
      // rewrites saved-byte success or falsely asserts the server's suggested name was used.
      task.savedFilename = savedDisplayName(task);
      if (task.mayPersistRead) {
        try {
          owner.getContentResolver().takePersistableUriPermission(task.document, Intent.FLAG_GRANT_READ_URI_PERMISSION);
          task.persistedRead = true;
        } catch (RuntimeException error) { task.persistedRead = false; }
      }
      String detail = !privateMode && !task.persistedRead ? "文件已保存；重启后可能需要重新选择文件才能打开。" : "文件已保存";
      main.post(() -> finish(task, "completed", result.bytes, result.bytes, detail, result));
    } catch (Exception error) {
      boolean cancelled = task.control.isCancelled();
      main.post(() -> finish(task, cancelled ? "cancelled" : "failed", 0, -1,
        cancelled ? "已取消；所选文件可能保留部分内容。"
          : "下载失败；所选文件可能保留部分内容。", null));
    }
  }

  private void state(Task task, String state, long bytes, long total, String detail) {
    if (closed || pending != task || task.control.isCancelled()) return;
    if (progress != null) progress.setMessage(detail + "\n" + bytes + (total < 0 ? " 字节" : " / " + total + " 字节"));
    listener.onStateChanged(state, task.filename, bytes, total, detail);
  }

  private String savedDisplayName(Task task) {
    try (Cursor cursor = owner.getContentResolver().query(task.document,
        new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null, task.providerCancellation)) {
      if (cursor != null && cursor.moveToFirst()) {
        String name = cursor.getString(0);
        if (safeDisplayName(name)) return name;
      }
    } catch (RuntimeException error) { /* Bytes were already saved. Keep a truthful generic label. */ }
    return "已保存文档";
  }

  private static boolean safeDisplayName(String name) {
    if (name == null || name.isEmpty() || !name.equals(name.trim()) || name.equals(".") || name.equals("..")
        || name.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 255) return false;
    for (int i = 0; i < name.length();) {
      int cp = name.codePointAt(i); i += Character.charCount(cp);
      if (cp == '/' || cp == '\\' || Character.isISOControl(cp) || Character.getType(cp) == Character.FORMAT
          || cp >= 0xD800 && cp <= 0xDFFF) return false;
    }
    return true;
  }

  private void finish(Task task, String state, long bytes, long total, String detail, BrowserDownloadTransfer.Result result) {
    if (pending != task) return;
    pending = null;
    dismissProgress();
    if (closed) return;
    // The transfer committed before a racing cancel is immutable; never record failed/cancelled tasks.
    if (result != null && !privateMode) listener.onCompleted(new CompletedDownload(task, result));
    listener.onStateChanged(state, result == null ? task.filename : task.savedFilename, bytes, total, detail);
  }

  /** Snapshot the exact owned task: a late control cannot cancel a replacement download. */
  public Runnable cancellationAction() {
    requireMain();
    Task owned = pending;
    return owned == null || closed ? null : () -> cancelTask(owned);
  }

  public String activeFilename() { requireMain(); return pending == null ? "" : pending.filename; }

  private void cancelTask(Task expected) {
    requireMain();
    if (!closed && pending == expected) cancel();
  }

  public void cancel() {
    requireMain();
    if (closed) return;
    cancelOwned(true);
  }

  private void cancelOwned(boolean notify) {
    Task task = pending;
    if (task == null) return;
    if (!task.control.cancel()) {
      if (!task.control.isCancelled()) cancellation.execute(task.providerCancellation::cancel);
      return; // Saved-byte commitment is immutable; only optional metadata query is cancelled.
    }
    cancellation.execute(() -> { task.providerCancellation.cancel(); task.control.closeResources(); });
    if (notify) listener.onStateChanged("cancelled", task.filename, 0, -1,
      task.selecting ? "已取消选择保存位置" : "正在取消；所选文件可能保留部分内容。");
    // Keep the original picker binding until its result is consumed, and the I/O binding until
    // the original worker exits. A new request can never take a late result or old resources.
  }

  @Override public void close() {
    requireMain();
    if (closed) return;
    cancelOwned(false); closed = true;
    dismissProgress();
    io.shutdown(); cancellation.shutdown();
  }

  private void dismissProgress() {
    ProgressDialog value = progress; progress = null;
    if (value != null) try { value.dismiss(); }
    catch (IllegalArgumentException error) { /* Activity/window was already removed. No I/O is started. */ }
  }

  private static void requireMain() {
    if (Looper.myLooper() != Looper.getMainLooper()) throw new IllegalStateException("Downloads require the main thread");
  }
}
