# Android Standard navigation and profile contract

`BrowserNavigationPolicy`, `BrowserProfileStore` and the package-private `BrowserStateJson` are pure Java. They use Android28-era public Java APIs, without `android.jar`, networking, TLS overrides or browser processes in the offline suite. A host test is not Android runtime/GUI evidence. The parent owns Android compilation/build/CI and A owns MainActivity consumption.

Run on a JDK17 host (source/target11):

```sh
YNX_ANDROID_POLICY_TEST_OUTPUT=/external/owned/output \
  bash apps/browser/android/offline-tests/run.sh
```

Optional `YNX_ANDROID_JAVAC`/`YNX_ANDROID_JAVA` select existing tools; the script installs nothing. Each run has a unique external directory containing compiler identity, compile/result logs and exact source hashes. No Gradle, emulator, actual user preferences, browser request or remote search is invoked.

Navigation defaults to `https://duckduckgo.com/` and `https://duckduckgo.com/?q={query}`. Explicit HTTP(S) links and bare domains are validated with `java.net.URI`, normalized IDN host and strict authority/port checks. Unsupported schemes, credentials, malformed percent escapes, controls and backslashes reject. Ordinary explicit HTTP remains permitted for existing pages; the UI must label its transport honestly. A custom engine requires an explicit user selection and one whole `{query}` query value on HTTPS, without credentials/fragment. UTF-8 queries are percent encoded as one parameter. No provider availability test or automatic alternate engine exists.

`canonicalUrl` is a library identity: host/default-port/dot-path/percent-unreserved normalization, with fragments removed and query order retained. Do not use it as an authorization grant, TLS validation or private-route proof.

Construct `BrowserProfileStore(Preferences)` over `browser_state_v2`. Preferences adapters must serialize all calls/other preference changes on the main thread and implement `commit(strings,ints)` with one real synchronous `SharedPreferences.Editor.commit()`. A failed commit must not be reported as saved. The existing `tabs` JSON array (`id`,`url`,`title`), integer `active`, `history` and `bookmarks` arrays (`url`,`title`,`at`) remain compatible. `search_template` stores only an explicit choice. No old search-staging preference or AppConfig URL is silently imported as an engine.

`loadSession()` is read-only and exposes immutable `tabs`, `activeIndex`, `issues`. It recovers independently valid ordinary records and maps the selected original ordinal into the sanitized list. Private/unknown-mode/unsafe records and duplicate IDs reject; two distinct tabs showing the same URL remain legal. Invalid raw JSON is retained untouched. An out-of-range/unavailable active tab recovers to zero with an issue. Missing active defaults to zero. Callers must show recovery issues and must never `remove("tabs")` on parse failure.

`saveSession` rejects new private/unsafe/duplicate-ID input. If original stored records are malformed, skipped or contain unknown fields, it preserves exact original JSON at `recovery:<key>:<SHA256>` and the prior active scalar before updating. Backup and new state share one atomic commit; existing backups cannot be overwritten with different content. A preference type mismatch is read without mutation and refuses writes that would replace unrepresentable original state. Unknown tab/page fields are backed up before a normalized rewrite, rather than silently lost.

`history` and `bookmarks` expose immutable sanitized views. A successful main-frame visit calls `recordVisit(url,title,at)` once; the newest same canonical URL replaces prior visits and the list stays at500. A later title calls `updateHistoryTitle`: it changes only an existing entry, preserving timestamp/order and never inventing a visit. `putBookmark` canonically upserts and retains original bookmark creation time; `removeBookmark` matches canonically. `clearHistory`, `clearBookmarks`, `clearSession` are explicit human actions and preserve prior raw data with the same atomic backup protocol. Downloads remain C's independent key/storage and are untouched.

Consumer responsibilities: validate main-frame callbacks against the live tab/current request, call history only on actual successful navigation, cancel every TLS error, retain the original network/error state, check boolean persistence outcomes, and keep PrivateActivity away from this ordinary store. These helpers do not establish WebView page/search success, Android permission admission, route isolation, download completion or Wallet/Auth authority.
