package com.ynxweb4.browser;

import android.app.*;
import android.content.*;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.*;
import android.net.http.SslError;
import android.os.*;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputType;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.*;
import android.widget.*;
import org.json.*;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.util.*;

/** Standard WebView owner. Wallet/account entry is independent and never required to browse. */
public final class MainActivity extends Activity {
    private static final String PREFS = "browser_state_v2", WALLET = "wallet_pending";
    private static final String SESSION_GET = "session_get_v1:";
    private static final String DOWNLOAD_EMPTY = "download_handoff_blank_v1:";
    private static final int BLUE = Color.rgb(0, 47, 167), FILE_CHOOSER = 901;
    private final List<Tab> tabs = new ArrayList<>();
    private final SecureRandom random = new SecureRandom();
    private FrameLayout webHost;
    private LinearLayout tabStrip, errorPane;
    private EditText address;
    private TextView status, errorText;
    private ProgressBar progress;
    private Button backButton, forwardButton, retryButton, engineButton;
    private BrowserSearchEngines searchEngines;
    private BrowserProfileStore profile;
    private BrowserDownloads downloads;
    private String downloadRecordWarning = "";
    private ConnectivityManager connectivity;
    private ConnectivityManager.NetworkCallback networkCallback;
    private String localeTag;
    private int active = -1;
    private boolean destroyed, restoring, networkAvailable = true, recoverySuppressed;
    private Tab fileTab;
    private long fileGeneration;
    private Object systemBackCallback;
    private ValueCallback<Uri[]> fileCallback;

    private static final class Tab {
        final String id;
        final boolean privacy = false;
        final BrowserSearchEngines.Selection search = new BrowserSearchEngines.Selection();
        String url, title, loadingUrl, error = "", persistenceIssue = "";
        String sessionUrl = BrowserNavigationPolicy.DEFAULT_HOME, sessionTitle = "新标签", completedUrl, completedTitle, committedUrl, finishedUrl;
        boolean downloadHandoff, emptyAfterDownload, restoringDocumentVisual, visualCallbackPosted;
        boolean loading, ready, disposed, recorded, requestKnownGet, sessionKnownGet, invalidSessionMarker;
        String pendingGetUrl;
        int progress;
        long generation;
        WebView web;
        Tab(String id, String url, String title) { this.id = id; this.url = url; this.title = title; }
    }

    @Override protected void attachBaseContext(Context base) {
        String saved = base.getSharedPreferences(PREFS, MODE_PRIVATE).getString("locale", "");
        String tag = LocaleCatalog.resolve(saved);
        Locale locale = Locale.forLanguageTag(tag);
        android.content.res.Configuration config = new android.content.res.Configuration(base.getResources().getConfiguration());
        config.setLocale(locale); config.setLayoutDirection(locale);
        super.attachBaseContext(base.createConfigurationContext(config));
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        localeTag = LocaleCatalog.resolve(getSharedPreferences(PREFS, MODE_PRIVATE).getString("locale", ""));
        SharedPreferences preferences = getSharedPreferences(PREFS, MODE_PRIVATE);
        profile = new BrowserProfileStore(new BrowserProfileStore.Preferences() {
            public String getString(String key, String fallback) { return preferences.getString(key, fallback); }
            public int getInt(String key, int fallback) { return preferences.getInt(key, fallback); }
            public boolean commit(Map<String, String> strings, Map<String, Integer> integers) {
                SharedPreferences.Editor editor = preferences.edit();
                for (Map.Entry<String, String> item : strings.entrySet()) editor.putString(item.getKey(), item.getValue());
                for (Map.Entry<String, Integer> item : integers.entrySet()) editor.putInt(item.getKey(), item.getValue());
                // Session URL and its no-autoload marker must become durable together.
                if (strings.containsKey("tabs")) for (Tab tab : tabs) {
                    if (tab.emptyAfterDownload) editor.putString(DOWNLOAD_EMPTY + tab.id, "blank");
                    else editor.remove(DOWNLOAD_EMPTY + tab.id);
                    if (!tab.invalidSessionMarker) editor.putBoolean(SESSION_GET + tab.id, tab.sessionKnownGet);
                }
                return editor.commit();
            }
        });
        searchEngines = new BrowserSearchEngines(profile);
        BrowserOnionBlock.installServiceWorkerPolicy();
        buildUi();
        setupDownloads();
        restoreTabs();
        registerNetwork();
        handleCallback(getIntent());
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private Button button(String label, View.OnClickListener click) {
        Button button = new Button(this); button.setText(label); button.setAllCaps(false);
        button.setTextColor(BLUE); button.setContentDescription(label); button.setOnClickListener(click);
        button.setMinWidth(dp(48)); button.setMinimumWidth(dp(48));
        return button;
    }
    private void buildUi() {
        getWindow().setStatusBarColor(Color.WHITE); getWindow().setNavigationBarColor(Color.WHITE);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        LinearLayout root = new LinearLayout(this); root.setOrientation(LinearLayout.VERTICAL); root.setBackgroundColor(Color.WHITE);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        TextView heading = new TextView(this); heading.setText("YNX Browser  ·  Standard"); heading.setTextSize(20);
        heading.setTextColor(BLUE); heading.setPadding(dp(16), dp(10), dp(16), dp(4)); root.addView(heading);
        HorizontalScrollView tabScroll = new HorizontalScrollView(this); tabScroll.setHorizontalScrollBarEnabled(false);
        tabStrip = new LinearLayout(this); tabStrip.setOrientation(LinearLayout.HORIZONTAL); tabScroll.addView(tabStrip);
        root.addView(tabScroll, new LinearLayout.LayoutParams(-1, -2));
        LinearLayout location = new LinearLayout(this); location.setGravity(Gravity.CENTER_VERTICAL); location.setPadding(dp(8), 0, dp(8), 0);
        address = new EditText(this); address.setSingleLine(true); address.setTextColor(Color.BLACK); address.setTextSize(15);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setImeOptions(EditorInfo.IME_ACTION_GO); address.setHint("网址或 DuckDuckGo 搜索"); address.setContentDescription("地址或搜索查询");
        address.setSelectAllOnFocus(true);
        address.setOnEditorActionListener((view, action, event) -> {
            if (action == EditorInfo.IME_ACTION_GO || action == EditorInfo.IME_ACTION_SEARCH || (event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER && event.getAction() == KeyEvent.ACTION_DOWN)) {
                navigate(address.getText().toString()); return true;
            }
            return false;
        });
        engineButton = button("引擎", view -> searchSettings());
        engineButton.setSingleLine(true); engineButton.setMaxWidth(dp(130));
        engineButton.setContentDescription("选择本次或默认搜索引擎");
        location.addView(engineButton);
        location.addView(address, new LinearLayout.LayoutParams(0, -2, 1));
        location.addView(button("前往", view -> navigate(address.getText().toString()))); root.addView(location);
        HorizontalScrollView navigationScroll = new HorizontalScrollView(this);
        LinearLayout navigation = new LinearLayout(this); navigation.setGravity(Gravity.CENTER_VERTICAL);
        backButton = button("‹", view -> goBack()); backButton.setContentDescription("后退"); navigation.addView(backButton);
        forwardButton = button("›", view -> goForward()); forwardButton.setContentDescription("前进"); navigation.addView(forwardButton);
        navigation.addView(button("重新载入", view -> reload()));
        navigation.addView(button("＋标签", view -> openTab(BrowserNavigationPolicy.DEFAULT_HOME)));
        navigation.addView(button("下载", view -> showDownloads()));
        navigation.addView(button("历史", view -> showLibrary(false)));
        navigation.addView(button("书签", view -> showLibrary(true)));
        navigation.addView(button("更多", view -> showTools()));
        navigationScroll.addView(navigation); root.addView(navigationScroll);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal); progress.setMax(100);
        root.addView(progress, new LinearLayout.LayoutParams(-1, dp(3)));
        status = new TextView(this); status.setTextColor(Color.DKGRAY); status.setPadding(dp(16), dp(5), dp(16), dp(5));
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE); root.addView(status);
        webHost = new FrameLayout(this);
        errorPane = new LinearLayout(this); errorPane.setOrientation(LinearLayout.VERTICAL); errorPane.setGravity(Gravity.CENTER);
        errorPane.setPadding(dp(24), dp(24), dp(24), dp(24)); errorPane.setBackgroundColor(Color.WHITE);
        errorText = new TextView(this); errorText.setTextColor(Color.DKGRAY); errorText.setTextSize(17); errorPane.addView(errorText);
        retryButton = button("重试当前网址", view -> reload()); errorPane.addView(retryButton);
        root.addView(webHost, new LinearLayout.LayoutParams(-1, 0, 1)); setContentView(root);
    }

    private void restoreTabs() {
        restoring = true;
        BrowserProfileStore.Session saved = profile.loadSession();
        for (BrowserProfileStore.TabRecord item : saved.tabs) {
            Tab tab = new Tab(item.id, item.url, item.title);
            tab.sessionUrl = item.url; tab.sessionTitle = item.title;
            try { tab.emptyAfterDownload = "blank".equals(getSharedPreferences(PREFS, MODE_PRIVATE).getString(DOWNLOAD_EMPTY + item.id, "")); }
            catch (ClassCastException malformedMarker) { tab.emptyAfterDownload = true; tab.persistenceIssue = "下载交接恢复标记异常；未自动请求网页。"; }
            if (tab.emptyAfterDownload) { tab.url = BrowserNavigationPolicy.DEFAULT_HOME; tab.title = "新标签"; tab.sessionUrl = tab.url; tab.sessionTitle = tab.title; }
            try { tab.sessionKnownGet = getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(SESSION_GET + item.id, false); }
            catch (ClassCastException malformedMarker) { tab.invalidSessionMarker = true; }
            if (!tab.emptyAfterDownload && !tab.sessionKnownGet)
                tab.error = "已保留此标签的网址。原请求方式未知，未自动重发；请返回原表单，或明确在地址栏提交网址。";
            tabs.add(tab);
        }
        if (tabs.isEmpty()) tabs.add(new Tab(UUID.randomUUID().toString(), BrowserNavigationPolicy.DEFAULT_HOME, "DuckDuckGo"));
        active = Math.max(0, Math.min(saved.activeIndex, tabs.size() - 1));
        activate(active);
        // Loading starts in the selected real WebView. Other recovered tabs load lazily on switch.
        restoring = false;
        if (!saved.issues.isEmpty()) Toast.makeText(this, "已保留原恢复资料；部分无效标签未载入。", Toast.LENGTH_LONG).show();
    }
    private WebView createWebView(Tab tab) {
        WebView web = new WebView(this); web.setBackgroundColor(Color.WHITE);
        WebSettings settings = web.getSettings(); settings.setJavaScriptEnabled(true); settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false); settings.setAllowContentAccess(true); settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true); settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportMultipleWindows(true); settings.setJavaScriptCanOpenWindowsAutomatically(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new Client(tab)); web.setWebChromeClient(new Chrome(tab));
        web.setDownloadListener((url, userAgent, disposition, mime, length) -> reviewDownload(tab, url, userAgent, disposition, mime));
        return web;
    }
    private boolean live(Tab tab, WebView view) { return !destroyed && !tab.disposed && tab.web == view && tabs.contains(tab); }
    private Tab current() { return active >= 0 && active < tabs.size() ? tabs.get(active) : null; }
    private void openTab(String url) {
        if (tabs.size() >= 32) { status.setText("已达 32 个标签上限。请关闭一个标签后再打开。"); return; }
        try { url = BrowserNavigationPolicy.requireWebUrl(url); } catch (IllegalArgumentException error) { status.setText("此网址不受支持。"); return; }
        Tab tab = new Tab(UUID.randomUUID().toString(), url, "新标签"); tabs.add(tab); activate(tabs.size() - 1);
    }
    private void activate(int index) {
        if (index < 0 || index >= tabs.size() || destroyed) return;
        Tab previous = current(); if (previous != null && previous.web != null) previous.web.onPause();
        active = index; Tab tab = current(); if (tab.web == null) tab.web = createWebView(tab); tab.web.onResume();
        address.clearFocus(); address.setText(tab.emptyAfterDownload ? "" : tab.url);
        if (!tab.emptyAfterDownload && tab.loadingUrl == null && !tab.ready && tab.error.isEmpty()) startNavigation(tab, tab.url);
        showCurrent(); renderTabs(); persist();
    }
    private void showCurrent() {
        Tab tab = current(); if (tab == null || destroyed) return;
        webHost.removeAllViews();
        retryButton.setText(tab.emptyAfterDownload ? "打开 DuckDuckGo 首页" : "重试当前网址");
        if (!tab.restoringDocumentVisual && (tab.emptyAfterDownload || !tab.error.isEmpty())) { errorText.setText(tab.emptyAfterDownload ? "下载链接已交给文件保存。\n当前没有已载入网页；可输入网址或搜索，未自动再次请求附件。" : tab.error + "\n\n" + tab.url); webHost.addView(errorPane, new FrameLayout.LayoutParams(-1, -1)); }
        else { webHost.addView(tab.web, new FrameLayout.LayoutParams(-1, -1)); tab.web.setVisibility(tab.restoringDocumentVisual || (tab.loading && !tab.ready) ? View.INVISIBLE : View.VISIBLE); }
        if (!address.hasFocus()) address.setText(tab.emptyAfterDownload ? "" : tab.url);
        updateSearchButton();
        updateStatus();
        confirmRetainedDocumentVisual(tab);
    }
    private void renderTabs() {
        tabStrip.removeAllViews();
        for (Tab tab : tabs) {
            LinearLayout row = new LinearLayout(this); row.setGravity(Gravity.CENTER_VERTICAL);
            Button select = button((tab == current() ? "● " : "") + displayTitle(tab), view -> { int index = tabs.indexOf(tab); if (index >= 0) activate(index); });
            select.setMaxWidth(dp(190)); select.setSingleLine(true); row.addView(select);
            Button close = button("×", view -> closeTab(tab)); close.setContentDescription("关闭标签 " + displayTitle(tab)); row.addView(close);
            tabStrip.addView(row);
        }
    }
    private String displayTitle(Tab tab) { String title = tab.title; return title == null || title.trim().isEmpty() ? "新标签" : title; }
    private void closeTab(Tab tab) {
        int index = tabs.indexOf(tab); if (index < 0) return;
        Tab selected = current(); tabs.remove(index); tab.disposed = true;
        if (tab.web != null) {
            tab.web.stopLoading(); tab.web.setWebViewClient(null); tab.web.setWebChromeClient(null);
            if (tab.web.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) tab.web.getParent()).removeView(tab.web); tab.web.destroy();
        }
        if (tabs.isEmpty()) { active = -1; openTab(BrowserNavigationPolicy.DEFAULT_HOME); }
        else if (selected != tab && tabs.contains(selected)) {
            active = tabs.indexOf(selected);
            renderTabs(); persist(); updateStatus();
        } else {
            activate(Math.max(0, Math.min(index, tabs.size() - 1)));
        }
    }
    private void navigate(String input) {
        Tab tab = current(); if (tab == null) return;
        try {
            BrowserNavigationPolicy.Target target = tab.search.resolve(input, profile.searchTemplate());
            address.clearFocus(); ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(address.getWindowToken(), 0);
            startNavigation(tab, target.url); showCurrent();
        } catch (IllegalArgumentException error) { status.setText(BrowserNavigationPolicy.containsOnionTarget(input) ? "Tor/Nym 在此 Android 版不可用；此地址未提交搜索或普通网络。" : "请输入 HTTP(S) 网址或搜索词；此协议不受支持。"); }
    }
    private void startNavigation(Tab tab, String target) {
        tab.downloadHandoff = false; tab.emptyAfterDownload = false; tab.restoringDocumentVisual = false; tab.visualCallbackPosted = false; tab.committedUrl = null; tab.finishedUrl = null;
        tab.generation++; recoverySuppressed = false; tab.web.stopLoading(); tab.url = target; tab.loadingUrl = target; tab.error = ""; tab.ready = false; tab.loading = true; tab.recorded = false; tab.progress = 0;
        tab.pendingGetUrl = target; tab.requestKnownGet = true;
        tab.title = hostTitle(target); tab.web.setVisibility(View.INVISIBLE); tab.web.loadUrl(target); persist(); renderTabs();
    }
    private void reload() {
        Tab tab = current();
        if (tab == null) return;
        if (tab.emptyAfterDownload) { startNavigation(tab, BrowserNavigationPolicy.DEFAULT_HOME); showCurrent(); return; }
        if (!tab.error.isEmpty()) {
            if (tab.requestKnownGet) { startNavigation(tab, tab.url); showCurrent(); }
            else status.setText("原请求方式未知，未按 GET 重试。请返回原表单，或明确在地址栏提交网址。");
            return;
        }
        // WebView retains the real request and invokes onFormResubmission for POST.
        tab.pendingGetUrl = tab.requestKnownGet ? tab.url : null;
        tab.web.reload();
    }
    private void goBack() { Tab tab = current(); if (tab != null && tab.web.canGoBack()) { tab.downloadHandoff = false; tab.emptyAfterDownload = false; tab.restoringDocumentVisual = false; tab.visualCallbackPosted = false; tab.error = ""; tab.ready = false; tab.loading = true; tab.web.setVisibility(View.INVISIBLE); tab.web.goBack(); showCurrent(); } }
    private void goForward() { Tab tab = current(); if (tab != null && tab.web.canGoForward()) { tab.downloadHandoff = false; tab.emptyAfterDownload = false; tab.restoringDocumentVisual = false; tab.visualCallbackPosted = false; tab.error = ""; tab.ready = false; tab.loading = true; tab.web.setVisibility(View.INVISIBLE); tab.web.goForward(); showCurrent(); } }
    @Override public void onBackPressed() { Tab tab = current(); if (tab != null && tab.web.canGoBack()) goBack(); else super.onBackPressed(); }
    private String hostTitle(String url) { String host = Uri.parse(url).getHost(); return host == null ? "网页" : host; }
    private void updateStatus() {
        Tab tab = current(); if (tab == null) return;
        String text = tab.restoringDocumentVisual ? "下载已交接 · 正在确认保留网页" : tab.emptyAfterDownload ? "下载已交接 · 空白标签，未自动重放" : !tab.error.isEmpty() ? "载入失败 · 可重试当前网址" : tab.loading ? "正在载入 · " + tab.progress + "%" : tab.ready ? (tab.url.startsWith("https://") ? "HTTPS · 系统证书校验" : "HTTP · 未加密") : "Standard";
        status.setText((networkAvailable ? "" : "网络未连通或未验证 · 未自动重试  |  ") + text + (tab.persistenceIssue.isEmpty() ? "" : "\n" + tab.persistenceIssue)
            + (downloadRecordWarning.isEmpty() ? "" : "\n" + downloadRecordWarning));
        progress.setProgress(tab.progress); progress.setVisibility(tab.loading ? View.VISIBLE : View.INVISIBLE);
        backButton.setEnabled(tab.web.canGoBack()); forwardButton.setEnabled(tab.web.canGoForward());
        if (Build.VERSION.SDK_INT >= 33) systemBackCallback = Api33Back.update(this, systemBackCallback, tab.web.canGoBack());
    }
    /** Keep API33 types out of the API28 Activity's field/method descriptors. */
    private static final class Api33Back {
        static Object update(MainActivity activity, Object existing, boolean canGoBack) {
            if (canGoBack && existing == null) {
                android.window.OnBackInvokedCallback callback = activity::goBack;
                activity.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
                return callback;
            }
            if (!canGoBack && existing != null) activity.getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback((android.window.OnBackInvokedCallback) existing);
            return canGoBack ? existing : null;
        }
    }
    private void persist() {
        if (restoring || recoverySuppressed || profile == null) return;
        List<BrowserProfileStore.TabRecord> records = new ArrayList<>();
        // A provisional navigation may become a download. Never persist that request as a
        // replayable document before the successful main-frame finish callback.
        for (Tab tab : tabs) records.add(new BrowserProfileStore.TabRecord(tab.id, tab.sessionUrl, tab.sessionTitle, false));
        if (!profile.saveSession(records, Math.max(0, active)) && status != null) status.setText("恢复资料未能保存；原资料仍保留。");
    }
    private void bookmark() {
        Tab tab = current(); if (tab == null || !tab.ready || !tab.error.isEmpty()) { status.setText("请等待当前网页成功载入后添加书签。"); return; }
        status.setText(profile.putBookmark(tab.url, displayTitle(tab), System.currentTimeMillis()) ? "已保存书签 · " + displayTitle(tab) : "书签未能保存。");
    }
    private void showLibrary(boolean bookmarks) {
        List<BrowserProfileStore.PageRecord> entries = bookmarks ? profile.bookmarks() : profile.history();
        String[] labels = new String[entries.size()];
        for (int i = 0; i < entries.size(); i++) { BrowserProfileStore.PageRecord item = entries.get(i); labels[i] = item.title + "\n" + item.url; }
        AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle(bookmarks ? "书签" : "历史记录").setNegativeButton("关闭", null);
        if (entries.isEmpty()) dialog.setMessage("暂无记录");
        else dialog.setItems(labels, (d, which) -> { Tab tab = current(); if (tab != null) { startNavigation(tab, entries.get(which).url); showCurrent(); } });
        if (bookmarks) dialog.setNeutralButton("收藏当前页", (d, which) -> bookmark());
        dialog.show();
    }
    private void showTools() {
        String[] items = {"搜索服务", "下载", PrivateActivity.isSupported() ? "无痕窗口" : "无痕 · Unavailable", "Tor · Unavailable", "Nym · Unavailable", "语言与数据", "YNX Wallet（可选）", "页面 AI（需独立授权）"};
        new AlertDialog.Builder(this).setTitle("Standard · 工具").setItems(items, (d, which) -> {
            switch (which) {
                case 0: searchSettings(); break; case 1: showDownloads(); break; case 2: launchPrivate(); break;
                case 3: case 4: new AlertDialog.Builder(this).setTitle(items[which]).setMessage("此 Android 安装尚未实现并验证该隐私路线，未启动代理。macOS 结果不能作为 Android 可用证明。普通浏览继续可用。").setPositiveButton("关闭", null).show(); break;
                case 5: settings(); break; case 6: startWallet(); break; case 7: pageAi(); break;
            }
        }).show();
    }
    private void updateSearchButton() {
        Tab tab = current();
        if (tab == null || engineButton == null) return;
        String name = searchEngines.nameForTemplate(tab.search.effective(profile.searchTemplate()));
        String shortName = name.codePointCount(0, name.length()) > 10 ? name.substring(0, name.offsetByCodePoints(0, 10)) + "…" : name;
        engineButton.setText((tab.search.isTemporary() ? "本次·" : "") + shortName);
        address.setHint("网址或 " + name + " 搜索");
    }
    private void searchSettings() {
        final Tab selected = current();
        List<BrowserSearchEngines.Engine> engines = searchEngines.available();
        List<String> choices = new ArrayList<>();
        String defaultTemplate = profile.searchTemplate();
        for (BrowserSearchEngines.Engine engine : engines)
            choices.add(engine.name + (engine.template.equals(defaultTemplate) ? " · 默认" : ""));
        choices.add("配置自定义搜索引擎…");
        if (selected != null && selected.search.isTemporary()) choices.add("清除本次选择，使用默认引擎");
        new AlertDialog.Builder(this).setTitle("搜索引擎 · 选择不会自动联网")
            .setItems(choices.toArray(new String[0]), (dialog, index) -> {
                if (index == engines.size()) { editCustomSearch(); return; }
                if (index > engines.size()) { if (selected != null && tabs.contains(selected)) selected.search.clear(); updateSearchButton(); return; }
                BrowserSearchEngines.Engine engine = engines.get(index);
                new AlertDialog.Builder(this).setTitle(engine.name)
                    .setMessage("本次使用只影响当前标签的下一次搜索。设为默认会保留到下次启动；不会自动打开页面。")
                    .setNegativeButton("取消", null)
                    .setNeutralButton("本次使用", (d, which) -> {
                        if (selected != null && tabs.contains(selected) && !selected.disposed) {
                            selected.search.once(engine); updateSearchButton();
                            status.setText("当前标签下一次搜索使用 " + engine.name);
                        }
                    })
                    .setPositiveButton("设为默认", (d, which) -> {
                        boolean saved = searchEngines.setDefault(engine);
                        if (saved && selected != null) selected.search.clear();
                        updateSearchButton();
                        status.setText(saved ? "默认搜索已保存为 " + engine.name + "；不会自动切换到其他引擎。" : "搜索设置未能保存，原偏好未更改。");
                    }).show();
            }).setNegativeButton("关闭", null).show();
    }
    private void editCustomSearch() {
        LinearLayout fields = new LinearLayout(this); fields.setOrientation(LinearLayout.VERTICAL); fields.setPadding(dp(20), dp(8), dp(20), 0);
        EditText name = new EditText(this); name.setSingleLine(true); name.setHint("名称"); name.setText(profile.customSearchName()); fields.addView(name);
        EditText template = new EditText(this); template.setSingleLine(true); template.setHint("https://…?q={query}");
        template.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        String saved = profile.customSearchTemplate(); template.setText(saved.isEmpty() ? profile.searchTemplate() : saved); fields.addView(template);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("自定义搜索引擎")
            .setMessage("仅 HTTPS；{query} 必须是一项完整查询值。保存后可选择本次使用或设为默认。")
            .setView(fields).setNegativeButton("取消", null).setPositiveButton("保存", null).create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            try {
                String checkedName = BrowserProfileStore.requireSearchName(name.getText().toString());
                String checked = BrowserNavigationPolicy.requireSearchTemplate(template.getText().toString());
                if (!profile.setCustomSearch(checkedName, checked)) { template.setError("未能保存，原偏好保持不变。"); return; }
                dialog.dismiss(); updateSearchButton(); searchSettings();
            } catch (IllegalArgumentException error) { template.setError("请输入名称及有效的 HTTPS 模板，使用一个完整 {query} 查询值；不支持 onion。"); }
        }));
        dialog.show();
    }
    private final class Client extends WebViewClient {
        final Tab tab; Client(Tab tab) { this.tab = tab; }
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return BrowserOnionBlock.intercept(request.getUrl().toString());
        }
        @Override public void onFormResubmission(WebView view, Message dontResend, Message resend) {
            if (!live(tab, view) || tab != current()) { dontResend.sendToTarget(); return; }
            final long expected = tab.generation;
            final String document = tab.url;
            new AlertDialog.Builder(MainActivity.this).setTitle("重新提交表单？")
                .setMessage("此操作可能重复提交订单、登录或其他表单。取消会保留当前页面。")
                .setNegativeButton("取消", (dialog, which) -> dontResend.sendToTarget())
                .setOnCancelListener(dialog -> dontResend.sendToTarget())
                .setPositiveButton("重新提交", (dialog, which) -> {
                    if (live(tab, view) && tab == current() && tab.generation == expected && sameUrl(document, tab.url)) resend.sendToTarget();
                    else dontResend.sendToTarget();
                }).show();
        }
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!live(tab, view)) return true;
            Uri uri = request.getUrl(); String scheme = uri.getScheme();
            if ("ynxbrowser".equals(scheme)) { if (request.isForMainFrame() && request.hasGesture()) handleCallback(new Intent(Intent.ACTION_VIEW, uri)); return true; }
            if ("ynx-wallet".equals(scheme) || "ynxwallet".equals(scheme)) { if (request.isForMainFrame() && request.hasGesture()) reviewSigning(uri); return true; }
            try { BrowserNavigationPolicy.requireWebUrl(uri.toString()); if (request.isForMainFrame()) { tab.pendingGetUrl = "GET".equals(request.getMethod()) ? uri.toString() : null; tab.downloadHandoff = false; tab.emptyAfterDownload = false; } return false; }
            catch (IllegalArgumentException error) { if (tab == current()) status.setText("已阻止不支持的协议；不会外跳其他浏览器。"); return true; }
        }
        @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
            if (!live(tab, view) || tab.downloadHandoff) return;
            try { BrowserNavigationPolicy.requireWebUrl(url); } catch (IllegalArgumentException error) { view.stopLoading(); fail(tab, "不支持的页面协议", url); return; }
            tab.requestKnownGet = sameUrl(url, tab.pendingGetUrl); tab.pendingGetUrl = null;
            tab.generation++; tab.restoringDocumentVisual = false; tab.visualCallbackPosted = false; tab.url = url; tab.loadingUrl = url; tab.loading = true; tab.ready = false; tab.error = ""; tab.recorded = false; tab.progress = 0; tab.title = hostTitle(url);
            tab.committedUrl = null; tab.finishedUrl = null;
            if (tab == current()) showCurrent(); renderTabs(); persist();
        }
        @Override public void onPageCommitVisible(WebView view, String url) { if (live(tab, view) && !tab.downloadHandoff && sameUrl(url, tab.loadingUrl) && tab.error.isEmpty()) { tab.committedUrl = url; tab.ready = true; rememberCompletedDocument(tab, view); if (tab == current()) showCurrent(); } }
        @Override public void onPageFinished(WebView view, String url) {
            if (!live(tab, view) || tab.downloadHandoff || !sameUrl(url, tab.loadingUrl) || !sameUrl(url, view.getUrl()) || !tab.error.isEmpty()) return;
            tab.url = url; tab.loading = false; tab.ready = true; tab.progress = 100;
            String title = view.getTitle(); if (title != null && !title.trim().isEmpty()) tab.title = title;
            tab.finishedUrl = url; rememberCompletedDocument(tab, view);
            if (!tab.recorded) {
                tab.recorded = profile.recordVisit(tab.url, displayTitle(tab), System.currentTimeMillis());
                tab.persistenceIssue = tab.recorded ? "" : "此页历史记录未能保存，原资料仍保留。";
            }
            if (tab == current()) showCurrent(); renderTabs(); persist();
        }
        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (live(tab, view) && !tab.downloadHandoff && request.isForMainFrame() && sameUrl(request.getUrl().toString(), tab.loadingUrl)) fail(tab, "网页未能载入（" + error.getErrorCode() + "）\n" + error.getDescription(), tab.url);
        }
        @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (live(tab, view) && !tab.downloadHandoff && request.isForMainFrame() && sameUrl(request.getUrl().toString(), tab.loadingUrl)) fail(tab, "网站返回 HTTP " + response.getStatusCode() + "；未切换搜索服务。", tab.url);
        }
        @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            if (live(tab, view) && !tab.downloadHandoff && sameUrl(error.getUrl(), tab.loadingUrl)) fail(tab, "TLS 证书校验失败，已停止导航。不会继续不受信任连接。", tab.url);
        }
        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (!live(tab, view)) return true;
            view.stopLoading(); if (view.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) view.getParent()).removeView(view); view.destroy();
            tab.web = createWebView(tab); tab.loadingUrl = tab.url; tab.error = "网页进程已停止。可手动重试，未自动重放请求。"; tab.loading = false; tab.ready = false;
            if (tab == current()) showCurrent(); return true;
        }
    }
    private void rememberCompletedDocument(Tab tab, WebView view) {
        if (tab.downloadHandoff || !tab.error.isEmpty() || !sameUrl(tab.url, tab.committedUrl) || !sameUrl(tab.url, tab.finishedUrl) || !sameUrl(tab.url, view.getUrl())) return;
        tab.completedUrl = tab.url; tab.completedTitle = displayTitle(tab);
        tab.sessionUrl = tab.completedUrl; tab.sessionTitle = tab.completedTitle; tab.sessionKnownGet = tab.requestKnownGet; tab.emptyAfterDownload = false;
        persist();
    }
    private boolean sameUrl(String a, String b) { if (a == null || b == null) return false; try { return BrowserNavigationPolicy.canonicalUrl(a).equals(BrowserNavigationPolicy.canonicalUrl(b)); } catch (IllegalArgumentException error) { return false; } }
    private void fail(Tab tab, String reason, String url) { tab.error = reason; tab.loading = false; tab.ready = false; tab.url = url; tab.web.stopLoading(); if (tab == current()) showCurrent(); persist(); }
    private final class Chrome extends WebChromeClient {
        final Tab tab; Chrome(Tab tab) { this.tab = tab; }
        @Override public void onProgressChanged(WebView view, int value) { if (live(tab, view) && !tab.downloadHandoff) { tab.progress = value; if (tab == current()) updateStatus(); } }
        @Override public void onReceivedTitle(WebView view, String title) {
            if (!live(tab, view) || !tab.ready || !tab.error.isEmpty() || !sameUrl(tab.url, view.getUrl()) || title == null || title.trim().isEmpty()) return;
            tab.title = title;
            if (tab.completedUrl != null && sameUrl(tab.completedUrl, tab.url) && sameUrl(tab.finishedUrl, tab.url) && sameUrl(tab.committedUrl, tab.url)) { tab.completedTitle = title; tab.sessionTitle = title; }
            if (tab.recorded && !profile.updateHistoryTitle(tab.url, title)) tab.persistenceIssue = "页面标题更新未能保存，原历史记录仍保留。";
            if (tab == current()) updateStatus(); renderTabs(); persist();
        }
        @Override public void onPermissionRequest(PermissionRequest request) {
            runOnUiThread(() -> {
                if (!live(tab, tab.web) || !tab.ready) { request.deny(); return; }
                String origin = request.getOrigin().toString(); String[] resources = request.getResources();
                long generation = tab.generation;
                String key = "permission:" + origin + "|" + String.join(",", resources);
                SharedPreferences preferences = getSharedPreferences(PREFS, MODE_PRIVATE);
                String remembered = preferences.getString(key, "ask");
                if ("deny".equals(remembered)) { request.deny(); return; }
                if ("allow".equals(remembered) && permissionStillCurrent(tab, generation, origin, resources)) { request.grant(resources); return; }
                new AlertDialog.Builder(MainActivity.this).setTitle(LocaleCatalog.get(localeTag, "permissions")).setMessage(origin + "\n" + String.join("\n", resources))
                    .setNegativeButton("拒绝", (d, w) -> { preferences.edit().putString(key, "deny").apply(); request.deny(); })
                    .setNeutralButton("允许一次", (d, w) -> { if (permissionStillCurrent(tab, generation, origin, resources)) request.grant(resources); else request.deny(); })
                    .setPositiveButton("记住允许", (d, w) -> { if (permissionStillCurrent(tab, generation, origin, resources)) { preferences.edit().putString(key, "allow").apply(); request.grant(resources); } else request.deny(); })
                    .setOnCancelListener(d -> request.deny()).show();
            });
        }
        @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            new AlertDialog.Builder(MainActivity.this).setTitle("位置权限").setMessage(origin).setNegativeButton("拒绝", (d, w) -> callback.invoke(origin, false, false)).setPositiveButton("允许一次", (d, w) -> callback.invoke(origin, live(tab, tab.web) && tab.ready, false)).setOnCancelListener(d -> callback.invoke(origin, false, false)).show();
        }
        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (!live(tab, view) || !tab.ready) { callback.onReceiveValue(null); return true; }
            if (fileCallback != null) fileCallback.onReceiveValue(null); fileCallback = callback; fileTab = tab; fileGeneration = tab.generation;
            try { startActivityForResult(params.createIntent(), FILE_CHOOSER); } catch (ActivityNotFoundException error) { fileCallback.onReceiveValue(null); fileCallback = null; }
            return true;
        }
        @Override public boolean onCreateWindow(WebView view, boolean dialog, boolean gesture, Message result) {
            if (!gesture || !live(tab, view) || !(result.obj instanceof WebView.WebViewTransport) || tabs.size() >= 32) return false;
            Tab child = new Tab(UUID.randomUUID().toString(), BrowserNavigationPolicy.DEFAULT_HOME, "新标签"); child.web = createWebView(child); tabs.add(child);
            active = tabs.size() - 1; showCurrent(); renderTabs();
            ((WebView.WebViewTransport) result.obj).setWebView(child.web); result.sendToTarget(); return true;
        }
    }

    private boolean permissionStillCurrent(Tab tab, long generation, String origin, String[] resources) {
        if (!live(tab, tab.web) || !tab.ready || !tab.error.isEmpty() || tab.generation != generation) return false;
        Uri requester = Uri.parse(origin), document = Uri.parse(tab.url);
        int sourcePort = requester.getPort() == -1 ? ("https".equals(requester.getScheme()) ? 443 : 80) : requester.getPort();
        int pagePort = document.getPort() == -1 ? ("https".equals(document.getScheme()) ? 443 : 80) : document.getPort();
        if (!Objects.equals(requester.getScheme(), document.getScheme()) || !Objects.equals(requester.getHost(), document.getHost()) || sourcePort != pagePort) return false;
        for (String resource : resources) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource) && checkSelfPermission(android.Manifest.permission.CAMERA) != android.content.pm.PackageManager.PERMISSION_GRANTED) return false;
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource) && checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) return false;
            if (!PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource) && !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return false;
        }
        return true;
    }

    // Original Wallet/Auth/AI boundaries retained; ordinary browsing never calls these implicitly.
  private void reviewSigning(Uri request){if(!getPackageName().equals("com.ynxweb4.browser")){status.setText("QA 测试版禁用 Wallet 接入。");return;}String chain=request.getQueryParameter("chainId"),from=request.getQueryParameter("from"),to=request.getQueryParameter("to"),amount=request.getQueryParameter("amountYNXT"),fee=request.getQueryParameter("feeYNXT"),memo=request.getQueryParameter("memo"),data=request.getQueryParameter("data");if(!"ynx_6423-1".equals(chain)||from==null||to==null||amount==null||fee==null){status.setText("Signing request rejected: required exact fields or chain missing");return;}String review=LocaleCatalog.get(localeTag,"transactionReview")+"\n\nChain: "+chain+"\nFrom: "+from+"\nTo: "+to+"\nAmount: "+amount+" YNXT\nFee: "+fee+" YNXT\nMemo: "+(memo==null?"—":memo)+"\nContract data: "+(data==null||data.trim().isEmpty()?"none":data);new AlertDialog.Builder(this).setTitle("YNXT transaction").setMessage(review).setNegativeButton("Reject",null).setPositiveButton("Review in YNX Wallet",(d,w)->{try{startActivity(new Intent(Intent.ACTION_VIEW,request));}catch(Exception error){status.setText("Wallet unavailable: "+error.getMessage());}}).show();}
  private void pageAi(){Tab tab=current();if(tab==null)return;if(!tab.ready||!tab.error.isEmpty()){status.setText("当前网页尚未成功载入，未读取页面内容。");return;}if(tab.privacy){status.setText("AI is unavailable in private tabs.");return;}final long pageGeneration=tab.generation;final String selectedUrl=tab.url;tab.web.evaluateJavascript("JSON.stringify((document.body&&document.body.innerText||'').slice(0,50000))",value->{if(!live(tab,tab.web)||!tab.ready||tab.generation!=pageGeneration||!sameUrl(tab.url,selectedUrl))return;int size=value==null?0:value.length();new AlertDialog.Builder(this).setTitle(LocaleCatalog.get(localeTag,"ai")).setMessage("Authorized current page only\n"+tab.url+"\n"+LocaleCatalog.formatNumber(localeTag,size)+" characters\nNo history, Wallet identity, unrelated tabs, or private content.\nAI output: "+getSharedPreferences(PREFS,MODE_PRIVATE).getString("aiLocale",localeTag)).setNegativeButton("Cancel",null).setPositiveButton("Approve",(d,w)->{if(AppConfig.GATEWAY_URL.isEmpty())status.setText("AI provider unavailable — no Gateway session configured.");else status.setText("Gateway session verification is required before AI transmission.");}).show();});}
  private void startWallet(){if(!getPackageName().equals("com.ynxweb4.browser")){status.setText("QA 测试版禁用 Wallet 接入。");return;}new AlertDialog.Builder(this).setTitle(LocaleCatalog.get(localeTag,"wallet")).setMessage(LocaleCatalog.get(localeTag,"walletReview")).setNegativeButton("Cancel",null).setPositiveButton("Open YNX Wallet",(d,w)->{try{String nonce=randomToken(32),key=devicePublicKey();long issued=System.currentTimeMillis(),expiry=issued+300000;JSONObject request=new JSONObject().put("version","1").put("nonce",nonce).put("chainId","ynx_6423-1").put("requestingProduct","browser").put("productClientId","ynx-browser-android").put("bundleId","com.ynxweb4.browser").put("productDeviceAlgorithm","p256-sha256").put("productDeviceKey",key).put("callback","ynxbrowser://com.ynxweb4.browser/auth/callback").put("scopes",new JSONArray().put("account:read").put("browser:wallet-request")).put("purpose","Sign in to YNX Browser").put("issuedAt",iso(issued)).put("expiresAt",iso(expiry));String encoded=Base64.getUrlEncoder().withoutPadding().encodeToString(request.toString().getBytes(StandardCharsets.UTF_8));getSharedPreferences(WALLET,MODE_PRIVATE).edit().putString("nonce",nonce).putLong("expires",expiry).apply();Intent intent=new Intent(Intent.ACTION_VIEW,Uri.parse("ynxwallet://authorize?request="+encoded));startActivity(intent);}catch(Exception error){status.setText("Wallet unavailable: "+error.getMessage());}}).show();}
  private void handleCallback(Intent intent){if(!getPackageName().equals("com.ynxweb4.browser"))return;Uri uri=intent==null?null:intent.getData();if(uri==null)return;if(!"ynxbrowser".equals(uri.getScheme())||!"com.ynxweb4.browser".equals(uri.getHost())||!"/auth/callback".equals(uri.getPath())){status.setText("Wallet callback rejected: route mismatch");return;}try{SharedPreferences p=getSharedPreferences(WALLET,MODE_PRIVATE);if(p.getLong("expires",0)<=System.currentTimeMillis())throw new SecurityException("expired request");String response=uri.getQueryParameter("response");if(response==null)throw new SecurityException("missing response");JSONObject payload=new JSONObject(new String(Base64.getUrlDecoder().decode(response),StandardCharsets.UTF_8));if(!p.getString("nonce","").equals(payload.getString("nonce")))throw new SecurityException("nonce mismatch");if(p.getBoolean("used:"+payload.getString("nonce"),false))throw new SecurityException("replayed response");if(!"ynx_6423-1".equals(payload.getString("chainId"))||!"ynx-browser-android".equals(payload.getString("productClientId"))||!"com.ynxweb4.browser".equals(payload.getString("bundleId")))throw new SecurityException("product binding mismatch");p.edit().putBoolean("used:"+payload.getString("nonce"),true).remove("nonce").apply();status.setText("Wallet response received. Gateway signature and device challenge verification are required; no session created locally.");}catch(Exception error){status.setText("Wallet callback rejected: "+error.getMessage());}}
  private String devicePublicKey()throws Exception{KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);String alias="ynx_browser_device_p256";if(!store.containsAlias(alias)){KeyPairGenerator generator=KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC,"AndroidKeyStore");generator.initialize(new KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_SIGN|KeyProperties.PURPOSE_VERIFY).setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256).setUserAuthenticationRequired(false).build());generator.generateKeyPair();}ECPublicKey key=(ECPublicKey)store.getCertificate(alias).getPublicKey();byte[]x=fixed(key.getW().getAffineX(),32),out=new byte[33];out[0]=(byte)(key.getW().getAffineY().testBit(0)?3:2);System.arraycopy(x,0,out,1,32);return Base64.getUrlEncoder().withoutPadding().encodeToString(out);}
  private static byte[]fixed(BigInteger value,int length){byte[]raw=value.toByteArray(),out=new byte[length];System.arraycopy(raw,Math.max(0,raw.length-length),out,Math.max(0,length-raw.length),Math.min(length,raw.length));return out;}
  private String randomToken(int bytes){byte[]value=new byte[bytes];random.nextBytes(value);return Base64.getUrlEncoder().withoutPadding().encodeToString(value);}private String iso(long millis){return new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",Locale.US){{setTimeZone(TimeZone.getTimeZone("UTC"));}}.format(new Date(millis));}

    private String downloadPhase(String state) {
        switch (state) {
            case "selecting": return "选择保存位置";
            case "downloading": return "正在下载";
            case "saving": return "正在保存";
            case "completed": return "已保存";
            case "cancelled": return "已取消";
            case "failed": return "下载失败";
            default: return "下载状态未知";
        }
    }

    private void setupDownloads() {
        downloads = new BrowserDownloads(this, false, new BrowserDownloads.Listener() {
            @Override public void onStateChanged(String state, String filename, long bytes, long total, String detail) {
                if (destroyed) return;
                if ("selecting".equals(state)) downloadRecordWarning = "";
                status.setText("下载 · " + downloadPhase(state) + " · " + filename + " · " + bytes + (total > 0 ? "/" + total : "") + " 字节" + (detail == null || detail.isEmpty() ? "" : "\n" + detail)
                    + (downloadRecordWarning.isEmpty() ? "" : "\n" + downloadRecordWarning));
            }
            @Override public void onCompleted(BrowserDownloads.CompletedDownload item) {
                if (destroyed) return;
                try {
                    if (!record("downloads", new JSONObject().put("title", item.filename).put("filename", item.filename).put("url", item.url)
                        .put("documentUri", item.documentUri).put("mime", item.mime).put("bytes", item.bytes).put("at", item.completedAt))) {
                        downloadRecordWarning = "文件已保存；下载记录未能保存，原记录未被清除。";
                    }
                } catch (JSONException error) { downloadRecordWarning = "文件已保存；下载记录未能保存。"; }
                if (!downloadRecordWarning.isEmpty()) status.setText(downloadRecordWarning);
            }
        });
    }
    private void reviewDownload(Tab tab, String url, String userAgent, String disposition, String mime) {
        if (!live(tab, tab.web) || !tab.error.isEmpty()) { status.setText("网页已失效，未开始下载。"); return; }
        // Download handoff is not a document commit. Invalidate provisional callbacks
        // before stopping WebView, then retain only an actually finished document.
        tab.generation++; tab.downloadHandoff = true; tab.restoringDocumentVisual = false; tab.visualCallbackPosted = false; tab.loadingUrl = null; tab.committedUrl = null; tab.finishedUrl = null; tab.loading = false;
        tab.web.stopLoading(); tab.ready = false; tab.recorded = false; tab.error = "";
        if (tab.completedUrl != null) {
            tab.url = tab.completedUrl; tab.title = tab.completedTitle;
            tab.sessionUrl = tab.completedUrl; tab.sessionTitle = tab.completedTitle;
            tab.emptyAfterDownload = false; tab.progress = 0;
            // Android normally retains the previous DOM for an attachment response.
            // Confirm that the WebView still owns that URL before showing its body/status.
            tab.error = "下载链接已交给文件保存；保留最后网页地址，未自动重新载入。";
            tab.restoringDocumentVisual = sameUrl(tab.web.getUrl(), tab.completedUrl);
        } else {
            // This safe homepage is metadata only: the blank marker suppresses automatic
            // activation now and after cold restore. Only a new user action may load it.
            tab.emptyAfterDownload = true; tab.url = BrowserNavigationPolicy.DEFAULT_HOME; tab.title = "新标签";
            tab.sessionUrl = tab.url; tab.sessionTitle = tab.title; tab.progress = 0;
        }
        persist(); if (tab == current()) showCurrent(); renderTabs();
        downloads.request(url, userAgent, disposition, mime, -1);
    }
    private void confirmRetainedDocumentVisual(Tab tab) {
        if (!tab.restoringDocumentVisual || tab.visualCallbackPosted || tab != current() || !tab.web.isAttachedToWindow()) return;
        // SDK contract: keep the real WebView attached and INVISIBLE until this callback,
        // then make it visible. A background tab waits until ordinary activation.
        final long handoffGeneration = tab.generation; tab.visualCallbackPosted = true;
        tab.web.postVisualStateCallback(handoffGeneration, new WebView.VisualStateCallback() {
            @Override public void onComplete(long requestId) {
                if (!live(tab, tab.web) || !tab.downloadHandoff || tab.generation != handoffGeneration) return;
                tab.restoringDocumentVisual = false; tab.visualCallbackPosted = false;
                if (sameUrl(tab.web.getUrl(), tab.completedUrl)) { tab.error = ""; tab.ready = true; tab.progress = 100; }
                else { tab.ready = false; tab.progress = 0; }
                if (tab == current()) showCurrent();
            }
        });
    }
    private boolean record(String key, JSONObject item) {
        try {
            SharedPreferences preferences = getSharedPreferences(PREFS, MODE_PRIVATE);
            JSONArray previous = new JSONArray(preferences.getString(key, "[]")), next = new JSONArray(); next.put(item);
            for (int i = 0; i < Math.min(previous.length(), 499); i++) next.put(previous.get(i));
            return preferences.edit().putString(key, next.toString()).commit();
        } catch (JSONException | RuntimeException error) { return false; }
    }
    private void showDownloads() {
        try {
            JSONArray array = new JSONArray(getSharedPreferences(PREFS, MODE_PRIVATE).getString("downloads", "[]"));
            List<JSONObject> entries = new ArrayList<>(); List<String> labels = new ArrayList<>();
            for (int i = 0; i < Math.min(array.length(), 100); i++) {
                JSONObject item = array.getJSONObject(i); entries.add(item);
                labels.add(item.optString("filename", item.optString("title", "文件")) + "\n" + item.optString("url", "") + "\n" + item.optLong("bytes", 0) + " 字节");
            }
            Runnable cancelCurrent = downloads.cancellationAction();
            AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle("下载 · 文件保留在所选位置").setNegativeButton("关闭", null);
            if (cancelCurrent != null) dialog.setNeutralButton("取消当前下载", (d, which) -> cancelCurrent.run());
            if (labels.isEmpty()) dialog.setMessage(cancelCurrent == null ? "暂无已完成下载记录。" : "当前下载：" + downloads.activeFilename() + "\n可取消本次下载；已保存的其他文件不会删除。");
            else dialog.setItems(labels.toArray(new String[0]), (d, index) -> {
                JSONObject item = entries.get(index); String document = item.optString("documentUri", "");
                if (!document.startsWith("content://")) { status.setText("旧记录没有可打开的文档授权，请在系统文件应用查看。"); return; }
                try {
                    Intent open = new Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse(document), item.optString("mime", "application/octet-stream"));
                    open.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION); startActivity(Intent.createChooser(open, "打开已保存文件"));
                } catch (RuntimeException error) { status.setText("无法打开该文档；文件可能已移动或系统授权已失效。"); }
            });
            dialog.show();
        } catch (JSONException error) { status.setText("下载记录无法读取，原资料保持不变。"); }
    }
    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (downloads != null && downloads.onActivityResult(requestCode, resultCode, data)) return;
        if (requestCode == FILE_CHOOSER && fileCallback != null) {
            boolean current = fileTab != null && live(fileTab, fileTab.web) && fileTab.generation == fileGeneration && fileTab.ready;
            fileCallback.onReceiveValue(current ? WebChromeClient.FileChooserParams.parseResult(resultCode, data) : null); fileCallback = null; fileTab = null;
        }
    }
    private void launchPrivate() {
        if (!PrivateActivity.isSupported()) {
            new AlertDialog.Builder(this).setTitle("无痕 · Unavailable").setMessage("此 Android 安装尚未通过实际私密隔离验收，未创建无痕 WebView。Standard 浏览可继续使用。")
                .setPositiveButton("关闭", null).show(); return;
        }
        new AlertDialog.Builder(this).setTitle(LocaleCatalog.get(localeTag, "private")).setMessage(LocaleCatalog.get(localeTag, "privateBoundary"))
            .setNegativeButton("取消", null).setPositiveButton("打开独立无痕窗口", (d, w) -> startActivity(new Intent(this, PrivateActivity.class))).show();
    }
    private void settings() {
        new AlertDialog.Builder(this).setTitle(LocaleCatalog.get(localeTag, "settings")).setItems(LocaleCatalog.TAGS, (d, which) -> {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("locale", LocaleCatalog.TAGS[which]).apply(); recreate();
        }).setNeutralButton(LocaleCatalog.get(localeTag, "clear"), (d, w) -> clearData()).setNegativeButton("取消", null).show();
    }
    private void clearData() {
        String[] labels = {"历史记录", "书签", "网站权限", "Cookies 和缓存", "下次冷启动恢复"};
        boolean[] checked = {true, false, true, true, false};
        new AlertDialog.Builder(this).setTitle(LocaleCatalog.get(localeTag, "clear")).setMultiChoiceItems(labels, checked, (d, index, on) -> checked[index] = on)
            .setNegativeButton("取消", null).setPositiveButton("清除所选", (d, w) -> {
                boolean saved = true;
                if (checked[0]) saved &= profile.clearHistory(); if (checked[1]) saved &= profile.clearBookmarks(); if (checked[4]) { boolean cleared = profile.clearSession(); saved &= cleared; if (cleared) recoverySuppressed = true; }
                if (checked[2]) {
                    SharedPreferences preferences = getSharedPreferences(PREFS, MODE_PRIVATE); SharedPreferences.Editor editor = preferences.edit();
                    for (String key : preferences.getAll().keySet()) if (key.startsWith("permission:")) editor.remove(key); saved &= editor.commit();
                }
                if (checked[3]) {
                    CookieManager.getInstance().removeAllCookies(null); CookieManager.getInstance().flush(); WebStorage.getInstance().deleteAllData();
                    for (Tab tab : tabs) if (tab.web != null) tab.web.clearCache(true);
                }
                status.setText(saved ? "所选本地资料已清除。账户、Wallet 请求及已保存文件保持不变。" : "部分资料未能清除；原资料未冒报成功。");
            }).show();
    }
    private void registerNetwork() {
        connectivity = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (connectivity == null) return;
        updateNetwork();
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network network) { runOnUiThread(() -> updateNetwork()); }
            @Override public void onLost(Network network) { runOnUiThread(() -> updateNetwork()); }
            @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) { runOnUiThread(() -> updateNetwork()); }
        };
        try { connectivity.registerDefaultNetworkCallback(networkCallback); }
        catch (RuntimeException error) { networkCallback = null; status.setText("系统网络状态观察不可用；网页载入结果仍由 WebView 回报。"); }
    }
    private void updateNetwork() {
        if (destroyed || connectivity == null) return;
        NetworkCapabilities capabilities = connectivity.getNetworkCapabilities(connectivity.getActiveNetwork());
        networkAvailable = capabilities != null && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        updateStatus(); // No reload, alternate engine or direct-connect fallback on reconnect.
    }
    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); setIntent(intent); handleCallback(intent); }
    @Override protected void onPause() { persist(); if (current() != null) current().web.onPause(); super.onPause(); }
    @Override protected void onResume() { super.onResume(); if (current() != null) current().web.onResume(); }
    @Override protected void onDestroy() {
        persist(); destroyed = true;
        if (Build.VERSION.SDK_INT >= 33) { Api33Back.update(this, systemBackCallback, false); systemBackCallback = null; }
        if (connectivity != null && networkCallback != null) { try { connectivity.unregisterNetworkCallback(networkCallback); } catch (RuntimeException ignored) {} networkCallback = null; }
        if (downloads != null) downloads.close();
        if (fileCallback != null) { fileCallback.onReceiveValue(null); fileCallback = null; }
        webHost.removeAllViews();
        for (Tab tab : tabs) { tab.disposed = true; if (tab.web != null) { tab.web.stopLoading(); tab.web.setWebViewClient(null); tab.web.setWebChromeClient(null); tab.web.destroy(); } }
        super.onDestroy();
    }
}
