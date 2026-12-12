# Independent Nym backend flow

These scripts exercise the existing pinned Nym Mixnet client. They do not open production WebKit, grant platform admission, install tools, change system proxy/DNS/trust, import a browser account, or solve a challenge. All profiles/cache/tmp/downloads must use a new exclusive directory on the external supply volume.

The official Nym [exit security guide](https://nym.com/docs/developers/exit-security) distinguishes target DNS through `socks5h` and the anonymous reply flag. The normal/free/Mix settings and actual SURB generation/dispatch/decryption remain verified by the pinned client. A listener or forwarding guard is never READY evidence.

`run_profile_operation.py` reuses an existing controlled profile and validates its config hash, fixed binary, current epoch and assigned roles. Append an entry using official `add-gateway` if required; never replay `init`. Retain the original operation and keys. Stop through its recorded supervisor SIGINT and check the flush/exit/key/config receipt.

`socks_flow_guard.py` accepts only approved DOMAIN:443 CONNECT streams on 127.0.0.1, and opens only its numeric Nym loopback upstream. It rejects IP literals, UDP/BIND, other ports and unapproved suffixes. Connections and byte counts are recorded; there is no direct target connector. Per-operation bounds are 100 connections, 8MiB per direction/stream and an explicit lifetime. Rejections can therefore mean policy/budget, not only network outage; preserve their reasons.

`https_backend_flow.py` requests example.com, the Tor Project's public exit-IP JSON, the DDG HTML search page, and the RFC Editor's RFC1928 text. It keeps normal TLS, remote DNS and the same explicit proxy through HTTPS redirects. Completed download publication requires success status, trusted TLS and expected document markers; the saved file is hashed again. HTTP transport, page/search outcome and completed download are distinct fields. Failed partials remain uncompleted.

`headless_ddg_flow.mjs OUTPUT PORT` uses the already installed Chrome with an empty external profile, DevTools pipe and a single guarded SOCKS5 endpoint. [Chromium's proxy documentation](https://chromium.googlesource.com/chromium/src/+/HEAD/net/docs/proxy.md) specifies proxy-side DNS for SOCKS5 and documents subtracting implicit bypasses. Local hostname resolution, QUIC, non-proxied WebRTC UDP and browser background networking are disabled; Fetch additionally blocks non-HTTPS/non-DDG page requests. Unknown requests are refused. There is no UA/fingerprint spoof, TLS bypass, CAPTCHA input, automatic exit change or engine substitution. [Headless mode](https://developer.chrome.com/docs/automation-and-testing/headless) executes the real browser without displaying its windows.

The renderer observes actual scripts/styles/fonts, deduplicates HTTPS responses, and classifies visible challenge nodes/text before results. HTTP202/title/script references alone are insufficient. Chinese React challenges are handled as challenges; no challenge images are interpreted. A network error remains the primary outcome even when its page cannot be screenshotted. It closes its own browser after completion. Chrome internal/Updater logs and configuration are not OS-wide packet-attribution proof: helper, UDP and complete Native isolation remain separate platform gates.

DDG [official non-JavaScript guidance](https://duckduckgo.com/duckduckgo-help-pages/features/non-javascript) documents another DDG frontend, not a replacement engine or a CAPTCHA bypass. When a real challenge is returned, preserve it and report `captcha`; a later properly admitted product window may let the user interact normally. Never synthesize result links or auto-transfer the search into a Standard window.

Focused offline checks, suitable for the parent's existing test command (Package/CI write ownership stays with the parent):

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s apps/browser/privacy-routing/nym -p 'test_*.py'
node --test apps/browser/privacy-routing/nym/test_headless_ddg_flow.mjs
```

Actual evidence for the 2026-10-31 continuation is under `supply/nym/backend-20261031T154411Z/`: `https/*-result.json`, `headless-corrected/{result.json,network-events.json,page.png}`, `run/operation.json`, and `headless-disconnected-corrected/result.json`. The first renderer misclassified the Chinese challenge and double-counted sessions; its receipt/screenshot remain in `headless/`. The first disconnected renderer let an optional screenshot error replace the network outcome; that original receipt remains in `headless-disconnected/`. Neither historical misclassification was rewritten into success.
