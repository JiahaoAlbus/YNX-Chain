# YNX Browser for Windows

This Windows shell uses WPF on .NET 8 and the Microsoft WebView2 runtime. The ordinary profile shares one WebView2 environment between tabs. Empty tabs are local and do not submit a query. The address bar accepts HTTP(S) URLs and UTF-8 searches through Bing, Google, Yandex, DuckDuckGo, or an HTTPS template with one `{query}` in the path or query. Bing is selected on a clean profile. An unreadable saved choice blocks searches until the user chooses a provider. Changing the provider sends no query.

New InPrivate tabs and their popups use named, isolated WebView2 profiles. The host checks the runtime's InPrivate flag before navigating. Activity in these tabs does not enter YNX history, recovery, bookmarks, download records, or ordinary search preferences. Downloaded files remain on disk. InPrivate uses the ordinary network and supplies no Tor or Nym protection. The app refuses .onion input, top-level destinations, popups and redirects in this browser. It does not assert whole-window network isolation.

The Downloads button opens the current page's WebView2 transfer panel. Menu > Download history lists completed ordinary downloads. A transfer interrupted before completion is not recorded as successful. Clearing site data removes the ordinary recovery snapshot and requests a WebView2 site-data clear. The command preserves the separate bookmark, history, download and search preference files as well as downloaded files.

## Windows QA 1

Use the .NET 8 SDK with WebView2 SDK 1.0.3537.50. The two supported build targets for this candidate are win-arm64 and win-x64. Run this from the Windows source directory, substituting the selected architecture in both places.

```sh
dotnet publish YNXBrowser.Windows/YNXBrowser.Windows.csproj -c Release -p:EnableWindowsTargeting=true -p:YNXWindowsQA=true -p:RuntimeIdentifier=win-arm64 -p:SelfContained=true -o ./artifacts/win-arm64
```

Keep the complete published directory together. Launch YNXBrowser.exe on Windows 10 build 19041 or later with an up-to-date [Microsoft WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). The self-contained build includes .NET and WPF. WebView2 Runtime is supplied by Windows or Microsoft's installer. QA uses %LOCALAPPDATA%\YNXBrowser\WindowsQA and disables Wallet authorization and callback processing. The QA build is unsigned and does not register a protocol handler. Respect Windows application control and signing requirements.

Cross-publish checks can verify PE architecture and the runtime files. A Windows run must separately confirm startup, navigation, private popup isolation, recovery, cancellation, and an actual completed transfer. The project does not claim a built or signed Windows package for public release on the basis of cross-compilation or handler tests.

## Production boundary

The Windows Wallet boundary now constructs the reviewed `ynx-browser-windows` authorization tuple with an operating-system CNG P-256 device key. The private key is non-exportable. Pending Nonce/expiry/product/callback/scope state is signed by that key before local persistence; callback state is single-use, exact-bound and fail-closed. Browser only launches Wallet review and validates the local callback envelope. Gateway signature and device-challenge verification remain mandatory, and Browser never signs a transaction or creates an authoritative Product Session.

Updates are deliberately outside the app process: only a future signed MSIX/App Installer feed may update the app. Web content and AI responses cannot replace binaries.
