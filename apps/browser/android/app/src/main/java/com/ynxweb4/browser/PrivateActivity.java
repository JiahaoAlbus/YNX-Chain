package com.ynxweb4.browser;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Application;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.UUID;

/** Separate-process private profile. Does not instantiate or read the Standard profile/store. */
public final class PrivateActivity extends Activity {
  // Remains closed until the installed Android candidate passes separate-process cookie,
  // storage, crash/relaunch and Standard-recovery isolation acceptance. API availability alone
  // is not that evidence. Direct activity launches obey the same gate as Main's entry.
  private static final boolean ISOLATION_ACCEPTED = false;
  private static boolean configurationAttempted, directoryConfigured;
  private static String privateSuffix;
  private static int liveActivities;
  private WebView web;
  private BrowserDownloads downloads;
  private EditText address;
  private TextView status;
  private boolean isolated, counted;

  public static boolean isSupported() { return ISOLATION_ACCEPTED && Build.VERSION.SDK_INT >= 28; }

  @Override protected void attachBaseContext(Context base) {
    // This must precede EVERY android.webkit call. Never initialize cookies or storage in an
    // unsupported/shared process, including the failure and teardown paths.
    if (isSupported() && (base.getPackageName() + ":private").equals(Application.getProcessName())) {
      synchronized (PrivateActivity.class) {
        if (!configurationAttempted) {
          configurationAttempted = true;
          privateSuffix = "private-" + UUID.randomUUID();
          try { WebView.setDataDirectorySuffix(privateSuffix); directoryConfigured = true; }
          catch (RuntimeException error) { directoryConfigured = false; }
        }
        isolated = directoryConfigured;
      }
    }
    super.attachBaseContext(base);
  }

  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    if (!isolated) {
      TextView unavailable = new TextView(this);
      unavailable.setPadding(24, 32, 24, 24);
      unavailable.setText("Private unavailable: a separate Android 9+ WebView process and data directory are required. Standard browsing remains available.");
      setContentView(unavailable); return;
    }
    synchronized (PrivateActivity.class) { liveActivities++; counted = true; }
    try { BrowserOnionBlock.installServiceWorkerPolicy(); buildUi(); web.loadUrl(BrowserNavigationPolicy.DEFAULT_HOME); }
    catch (RuntimeException error) {
      if (web != null) { web.destroy(); web = null; }
      TextView unavailable = new TextView(this);
      unavailable.setText("Private WebView unavailable. No page was opened in Standard.");
      setContentView(unavailable);
    }
  }

  private Button button(String label, View.OnClickListener listener) {
    Button value = new Button(this); value.setText(label); value.setAllCaps(false);
    value.setTextColor(Color.rgb(0, 60, 255)); value.setContentDescription(label);
    value.setOnClickListener(listener); return value;
  }

  private void buildUi() {
    LinearLayout root = new LinearLayout(this); root.setOrientation(LinearLayout.VERTICAL);
    root.setBackgroundColor(Color.rgb(20, 20, 24));
    status = new TextView(this); status.setTextColor(Color.WHITE); status.setPadding(24, 18, 24, 18);
    status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
    status.setText("PRIVATE · separate profile · no YNX history or recovery\nSites, Android and saved files may retain activity.");
    root.addView(status);
    LinearLayout nav = new LinearLayout(this); nav.setGravity(Gravity.CENTER_VERTICAL);
    nav.addView(button("←", v -> { if (web != null && web.canGoBack()) web.goBack(); }));
    nav.addView(button("↻", v -> { if (web != null) web.reload(); }));
    address = new EditText(this); address.setSingleLine(true); address.setTextColor(Color.WHITE);
    address.setHintTextColor(Color.LTGRAY); address.setHint("Private search or address");
    address.setOnEditorActionListener((v, action, event) -> { navigate(address.getText().toString()); return true; });
    nav.addView(address, new LinearLayout.LayoutParams(0, -2, 1));
    nav.addView(button("Routes", v -> new AlertDialog.Builder(this).setTitle("Privacy routes unavailable")
      .setMessage("Tor and Nym have not passed Android route and leak acceptance. They are unavailable. Private mode uses the device's normal network.")
      .setPositiveButton("Close", null).show()));
    nav.addView(button("Done", v -> finishAndRemoveTask())); root.addView(nav);
    web = new WebView(this);
    WebSettings settings = web.getSettings(); settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(false); settings.setDatabaseEnabled(false);
    settings.setSaveFormData(false); settings.setAllowFileAccess(false); settings.setAllowContentAccess(false);
    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    settings.setCacheMode(WebSettings.LOAD_NO_CACHE); settings.setGeolocationEnabled(false);
    settings.setMediaPlaybackRequiresUserGesture(true); settings.setSupportMultipleWindows(false);
    if (Build.VERSION.SDK_INT >= 26) settings.setSafeBrowsingEnabled(true);
    CookieManager.getInstance().setAcceptCookie(true);
    CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
    web.setWebViewClient(new WebViewClient() {
      @Override public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        return BrowserOnionBlock.intercept(request.getUrl().toString());
      }
      @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return rejectNavigation(request.getUrl().toString()); }
      @Override public boolean shouldOverrideUrlLoading(WebView view, String url) { return rejectNavigation(url); }
      @Override public void onPageStarted(WebView view, String url, Bitmap icon) { status.setText("PRIVATE · loading · no YNX history or recovery"); }
      @Override public void onPageFinished(WebView view, String url) {
        address.setText(url);
        status.setText(url.startsWith("https://") ? "PRIVATE · HTTPS system trust · no YNX history or recovery"
          : "PRIVATE · unencrypted transport · no YNX history or recovery");
      }
      @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
        handler.cancel(); status.setText("PRIVATE · certificate error · navigation stopped");
      }
      @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) status.setText("PRIVATE · page failed · no automatic retry");
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override public void onPermissionRequest(PermissionRequest request) {
        request.deny(); status.setText("PRIVATE · camera and microphone permissions unavailable");
      }
      @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
        callback.invoke(origin, false, false);
      }
    });
    downloads = new BrowserDownloads(this, true, new BrowserDownloads.Listener() {
      @Override public void onStateChanged(String state, String filename, long bytes, long total, String detail) {
        status.setText("PRIVATE · " + detail + (filename.isEmpty() ? "" : "\n" + filename));
      }
      @Override public void onCompleted(BrowserDownloads.CompletedDownload item) {
        // BrowserDownloads never invokes this in private mode. No profile/history store is present.
      }
    });
    downloads.attach(web);
    root.addView(web, new LinearLayout.LayoutParams(-1, 0, 1)); setContentView(root);
  }

  private boolean rejectNavigation(String url) {
    try { BrowserNavigationPolicy.requireWebUrl(url); return false; }
    catch (IllegalArgumentException error) { status.setText("PRIVATE · external schemes and Wallet are unavailable"); return true; }
  }

  private void navigate(String input) {
    try { if (web != null) web.loadUrl(BrowserNavigationPolicy.resolveInput(input, BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE)); }
    catch (IllegalArgumentException error) { status.setText("PRIVATE · unsupported address"); }
  }

  @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
    if (downloads != null && downloads.onActivityResult(requestCode, resultCode, data)) return;
    super.onActivityResult(requestCode, resultCode, data);
  }

  @Override public void onBackPressed() {
    if (web != null && web.canGoBack()) web.goBack(); else finishAndRemoveTask();
  }

  @Override protected void onDestroy() {
    if (downloads != null) downloads.close();
    if (web != null) {
      web.stopLoading(); web.clearHistory(); web.clearCache(true); web.clearFormData(); web.destroy(); web = null;
    }
    if (counted) {
      synchronized (PrivateActivity.class) {
        liveActivities--;
        if (liveActivities == 0) {
          // These APIs now address ONLY this process's previously established random suffix.
          // Cleanup is best effort; no claim of crash-safe erasure or filesystem anonymity.
          CookieManager.getInstance().removeAllCookies(null);
          CookieManager.getInstance().flush(); WebStorage.getInstance().deleteAllData();
        }
      }
    }
    super.onDestroy();
  }
}
