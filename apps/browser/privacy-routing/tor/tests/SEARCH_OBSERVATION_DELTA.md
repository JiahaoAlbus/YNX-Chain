# Routed search observation lifetime delta

Three preserved counterexamples execute the original `RoutedBrowserPage` observation/navigation methods with PUBLIC in-memory WebKit/route doubles: an old JS callback publishes ready after a new same-URL navigation; a callback publishes ready after route authorization is withdrawn; five empty observations leave SearchAvailable checking indefinitely. The counterexamples do not instantiate WebKit or exercise any network.

The fixed Native page gives each observation/navigation a fresh UUID, checks the exact active navigation as well as view/URL identity, and invalidates old work synchronously for load/back/forward/reload, permitted main-frame navigation, provisional start, failure and close. Public same-URL/reused-object identity cannot substitute for that generation. It rechecks current protection before JS evaluation, when the callback returns and immediately before publication. A recording callback may itself revoke the session; status text then cannot overwrite the blocked page.

The existing visible-result/challenge DOM classifier is unchanged. HTTPS DuckDuckGo result endpoints require either a nonempty URL query or an observed main-document search context. The latter is a boolean derived after authorization from a main-frame DDG form POST to the DDG search endpoint, then retained for same-site non-home continuation; request bodies, search text and identity are not read or recorded. Direct no-query pages and unrelated paths cannot become ready solely because result-like anchors exist. Home without a submitted search remains notRun. All trusted DDG pages may be inspected for a manual challenge, including a no-query HTTP refusal page; an HTTP error never becomes ready from links. Five samples at one-second intervals plus one final callback interval bound the observation to approximately five seconds while the actor remains schedulable. Empty, invalid or unanswered result-context observations finish as SearchAvailable.failed with an explicit unverified-result reason; this does not assert network/engine failure, alter TransportReady/LeakSafe/ReleaseApproved, or retry. Terminal publication withdraws pending callbacks. A challenge remains a website blocked state and never a route-safety verdict. New navigation/reload creates a new generation; it does not reuse a cancelled callback. An accepted main-document action also withdraws old callbacks before the new provisional navigation starts.

Run the new focused driver from the worktree root on macOS with a fresh absolute scratch path:

```sh
/usr/bin/python3 apps/browser/privacy-routing/tor/tests/test_search_observation_delta.py "$RUNNER_TEMP/ynx-search-observation-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
```

The driver snapshots actual observation/navigation declarations and records exact compiler/runtime commands, PID, deadline, exit, reap, source hashes and stdout/stderr. Target architecture uses `platform.machine()`, minimum macOS14, Swift6 and jobs1. The fixed run passed12 checks. The archived pre-fix run passed3 bug-reproduction assertions separately; `--legacy-counterexample` is not a fixed-source CI mode. No prior Tor/backend/86/37/13/9 group was rerun. Actual WK, installed DDG results and full route/leak acceptance remain NOT_RUN. The parent owns whole Native compilation/packaging, CI and the updated22 page pin.

The 2026-11-21 POST-context follow-up preserves two additional original-method
counterexamples: a no-query POST result and a no-query challenge were both
discarded as notRun before DOM inspection. Run only this focused new delta with
`--post-context-delta`; it executes the actual action policy, provisional-start
and observation methods with local public API doubles, including trusted POST,
challenge continuation, no-context and unrelated-page rejection, HTTP-error
rejection, and old same-URL callbacks. `--post-context-counterexample` is only for
the separately archived pre-fix source and is not a fixed-source success mode.
These are callback-contract results; they do not substitute for installed
WebKit navigation or a real DuckDuckGo POST/challenge acceptance run. No code in
the observation submits a form, replays a POST, changes route or solves a
challenge. Apple documents the frame identities and main navigation lifecycle in
[WKNavigationAction](https://developer.apple.com/documentation/webkit/wknavigationaction)
and [didStartProvisionalNavigation](https://developer.apple.com/documentation/webkit/wknavigationdelegate/webview(_:didstartprovisionalnavigation:)).

## Existing installed-QA purpose boundary

Normal compilation rejects protected-acceptance arguments before AppKit startup. The separately compiled QA dispatcher requires signing preflight, exact private launch inputs and a dedicated routed role. Its real path is `openAcceptanceRoute` → `ProtectedSyntheticWindowController` → `BrowserRouteProtection.prepareAcceptance` → actual self/WebKit canaries → typed Tor provider → actual backend graph/resume/official marker → `PrivacySyntheticTrialSession` → `makeSyntheticWebView` → reviewed bootstrap/explicit synthetic phases.

That authority permits only two controlled origins, the exact run nonce path and known probe query. Session URL policy, opaque authority validation and native WK content rules all narrow the same scope. The address field is disabled and ordinary `load` only accepts a production `PrivacyRouteSession`. SearchAvailable explicitly reports that DDG/user queries are outside the synthetic role. Existing Core tests already reject DDG input; they are reused rather than repeated. This search-observation fix adds no manual-public-target authority and does not change those boundaries.

A visible DDG search trial would need a distinct authenticated, expiring, purpose-specific manual-target authority and entry: the exact initial HTTPS query, one explicit human attempt, exact window/backend/Root binding and permitted subresource/redirect behavior. It cannot be minted from the synthetic scope or promoted into ordinary production permission. Public SOCKS no-failover, nonpersistent data storage and native Lockdown are configured, but those settings alone are not asserted as proof of all DNS/UDP/QUIC/worker/download/route-loss isolation. C owns the separate current official-source assessment; no Team/NE/platform restriction is bypassed. Without a proved independent isolation path, that real installed-DDG action remains blocked.
