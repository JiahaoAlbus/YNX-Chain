# Controlled merchant browser / Store integration

This test uses the real merchant page, PayAPI, merchant HTTP router and an isolated Store, with a controlled central Pay provider and a test-only authentication adapter. It does not exercise a real Wallet, holder, registered session, network settlement, or money. The adapter must never be included in a production candidate.

Build the current merchant source in a fresh temporary copy using `node internal/payproduct/testsupport/merchant-browser/prepare-controlled.mjs SOURCE NEW_DESTINATION ESBUILD_PACKAGE`. The script requires clean fixed UI inputs, the locked esbuild version, and a new destination; it substitutes only the temporary copy's authentication and prints the source commit and artifact hash. Its output is a test-only artifact, never an installable candidate. The adapter sets an explicit marker which the browser checks. Do not change the original source or original `dist`. Point `YNX_PAY_CONTROLLED_BROWSER_DIST` to the temporary `dist`, `YNX_PAY_CONTROLLED_BROWSER_SCRIPT` to `controlled-browser.mjs`, and `YNX_QA_PLAYWRIGHT_PACKAGE_JSON` to an installed Playwright project's absolute `package.json` path. Then run:

```
go test ./internal/payproduct -run '^TestMerchantHTTPPartialRefundUsesScopedProviderAndColdSeventyReadback$' -count=1 -v
```

The test-only loopback server supplies the controlled session and exposes two isolated fixture mutation endpoints. The browser confirms 100/30/70 and CSV, reads the original UNKNOWN refund before and after page reload, then checks UNKNOWN and mismatched-evidence export guidance. The Go test verifies both reads used the same refund ID, no second provider submission occurred, and restores its isolated Store row. Without the browser variables the Go test runs its existing Store/API controls only.
