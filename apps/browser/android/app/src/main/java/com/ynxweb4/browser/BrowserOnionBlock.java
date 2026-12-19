package com.ynxweb4.browser;

import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/** Applies to main documents and subresources before WebView requests them. */
final class BrowserOnionBlock {
  private BrowserOnionBlock() {}
  static void installServiceWorkerPolicy() {
    android.webkit.ServiceWorkerController.getInstance().setServiceWorkerClient(new android.webkit.ServiceWorkerClient() {
      @Override public WebResourceResponse shouldInterceptRequest(android.webkit.WebResourceRequest request) {
        return intercept(request.getUrl().toString());
      }
    });
  }
  static WebResourceResponse intercept(String address) {
    if (!BrowserNavigationPolicy.containsOnionTarget(address)) return null;
    byte[] body = "Tor/Nym are unavailable in this Android build. Onion requests are blocked locally.".getBytes(StandardCharsets.UTF_8);
    return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", Collections.emptyMap(), new ByteArrayInputStream(body));
  }
}
