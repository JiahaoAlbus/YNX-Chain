# YNX Browser for Windows

This Windows shell uses WPF on .NET 8 and the Microsoft WebView2 runtime. The ordinary profile shares one WebView2 environment between tabs. Empty tabs are local and do not submit a query. The address bar accepts HTTP(S) URLs and UTF-8 searches through Bing, Google, Yandex, DuckDuckGo, or an HTTPS template with one `{query}` in the path or query. Bing is selected on a clean profile. An unreadable saved choice blocks searches until the user chooses a provider. Changing the provider sends no query.

On a fresh launch or Ctrl+T, the Standard address field accepts input while WebView2 starts. Pressing Enter before the controller is ready holds one destination in that tab's memory. Another submission replaces it. Editing the draft, choosing a different search provider, pressing Stop, switching or closing the tab, or clearing data cancels it. Startup failure preserves the draft and requires a new submission. A pending tab cannot stand in for a validated private profile or a saved recovery record.

Typing while recovery is still being read opens a separate Standard tab as soon as the saved search choice is known. A submitted visit can proceed without waiting for saved tabs. Once the file is available the browser merges completed visits and keeps the other tabs dormant. If the first InPrivate tab is still being verified, a submission cannot create a Standard request. Text entered before that first tab is ready stays in the window until a verified InPrivate tab can display it. The user must explicitly submit it again.

Without an intervening user action, the first eligible saved Standard tab opens on restart. Other tabs marked “Saved” keep their addresses and order without creating a WebView2 controller or visiting their sites. Selecting one loads it once. A saved address is identified as such until WebView2 supplies the live source. Editing the address or pressing Stop before startup finishes cancels that pending visit. A failed page keeps its previous recovery record. Closing a tab removes that record. Blocked addresses stay in the recovery file and never become a search.

Opening the tab picker from a verified Standard tab can initialize one blank WebView2 controller when saved addresses remain. It receives no destination or site data from the saved session. Selection can adopt that controller while initialization is still in progress. Only a verified matching profile can navigate. Closing the picker without selecting, pressing Stop, switching profiles, clearing data or closing the window releases the unused controller.

New InPrivate tabs and their popups use named, isolated WebView2 profiles. The host checks the runtime's InPrivate flag before navigating. Activity in these tabs does not enter YNX history, recovery, bookmarks, download records, or ordinary search preferences. Downloaded files remain on disk. InPrivate uses the ordinary network and supplies no Tor or Nym protection. The app refuses .onion input, top-level destinations, popups and redirects in this browser. It does not assert whole-window network isolation.

A Standard link that requests another window uses an unvisited WebView2 controller with the opener's validated environment and profile. WebView2 handles the original request and redirects. Cancelling the popup, closing its source, clearing data, losing the renderer or waiting 20 seconds without a controller releases the request. A late target cannot replace an active draft. InPrivate popups continue to open a validated address in an independent private profile. They cannot share the opener window object across profiles.

Successful ordinary visits queue immutable history and recovery records on one ordered writer. Closing a saved tab queues its removal on that same writer, including an empty recovery list on last close. Unused local tabs and InPrivate tabs make no such write. Clearing and exiting still drain pending writes. Exit retries the removal if storage had failed. The writer retains its 16-operation backpressure limit, so a saturated disk can still delay the UI.

Startup reads and validates recovery data while WPF creates the window. All WebView2 operations remain on the UI dispatcher. The first local tab lets pending input run between runtime setup steps. Switching tabs takes inactive controllers out of the layout pass, keeps their original profiles and pages, and avoids replaying requests. This does not suspend background sites or downloads.

The Downloads button opens the current page's WebView2 transfer panel. Menu > Download history lists completed ordinary downloads. A transfer interrupted before completion is not recorded as successful. Clearing site data removes the ordinary recovery snapshot and requests a WebView2 site-data clear. The command preserves the separate bookmark, history, download and search preference files as well as downloaded files.

## Windows QA 8

Use the .NET 8 SDK with WebView2 SDK 1.0.3537.50. The two supported build targets for this candidate are win-arm64 and win-x64. Run this from the Windows source directory, substituting the selected architecture in both places.

```sh
dotnet publish YNXBrowser.Windows/YNXBrowser.Windows.csproj -c Release -p:EnableWindowsTargeting=true -p:YNXWindowsQA=true -p:RuntimeIdentifier=win-arm64 -p:SelfContained=true -o ./artifacts/win-arm64
```

Keep the complete published directory together. Launch YNXBrowser.exe on Windows 10 build 19041 or later with an up-to-date [Microsoft WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). The self-contained build includes .NET and WPF. WebView2 Runtime is supplied by Windows or Microsoft's installer. QA uses %LOCALAPPDATA%\YNXBrowser\WindowsQA and disables Wallet authorization and callback processing. The QA build is unsigned and does not register a protocol handler. Respect Windows application control and signing requirements.

Cross-publish checks can verify PE architecture and the runtime files. A Windows run must separately confirm startup, navigation, private popup isolation, recovery, cancellation, and an actual completed transfer. The project does not claim a built or signed Windows package for public release on the basis of cross-compilation or handler tests.

## QA8 native interface and upgrade

The native WPF interface uses a light tab strip, a horizontal toolbar and a local Chinese new-tab page. The main search box and address field share the active tab's draft, confirmed search choice and existing submit policy. Neither typing nor selecting an engine sends a query. The Home button opens a new local tab in the current mode so the previous document and forms stay intact. The four home shortcuts open existing bookmarks, history, completed-download records and browser menu controls.

`Tabs` remains the native all-tabs ComboBox for accessibility, keyboard selection and the existing prepared-controller path. Its collapsed face shows only an icon and the actual tab count; opening it reveals every full tab title. `TabStrip` exposes the single horizontal selection, with a close button inside each tab. The active close keeps the `CloseTab` automation ID and Ctrl+W action. Closing a background tab preserves the selected controller, draft and scroll position. The new-tab and all-tabs buttons stay visible when the strip overflows. A newly activated tab is requested into view; background navigation and title updates do not request a scroll. Local labels are Chinese. The existing `Standard`/`InPrivate` site identity markers remain explicit, while the mode button explains the current network capability in Chinese. InPrivate is not Tor or Nym.

QA8 installs into its own `0.4.3-windows-qa8-<rid>` folder and creates its own QA8 shortcut. QA7 files and shortcuts are kept. Both editions deliberately use the existing `WindowsQA` test profile, so exit the previous QA browser before opening QA8. No migration, profile clearing, automatic launch or background update occurs. Unknown recovery records retain the existing fail-closed behavior.

The existing native UI probe also verifies the actual count, selected close-button bounds and background-close draft preservation on owned blank tabs, then exercises the home search button for the same bounded Bing stage and captures `observations/new-tab.png` after opening a new, owned local tab. Capture requires a Standard identity, an empty address and an empty visible home input before and after the capture. It never captures a real browsing page or a personal profile. This source change does not claim that the Windows screenshot or actual installation has run on macOS.

## Optional recovery check

The disposable Windows test host accepts YNX_WINDOWS_QA_DEFERRED_RESTORE=1. It opens one additional non-cacheable loopback page through the native browser controls and counts exact requests across the existing restart. The real IANA page remains first. The secondary must receive one request initially, none during restart and one more when selected. The probe closes it and verifies ordinary records again. It records the return of the reference tab and the observation of its single remaining recovery record separately. The switch is off by default. This check cannot establish public website availability.

## Optional Windows timing comparison

Only the separate native UI test host on a disposable GitHub-hosted Windows runner supports this check. In addition to the existing disposable-runner requirement, opt in with `YNX_WINDOWS_QA_EDGE_COMPARE=1`. A 360-second overall deadline leaves room for the extra stage. The desktop app and installer contain no comparison server or Edge launcher.

- `firstUiReadyMs` records when the local tab has a Standard identity. `firstInputAcceptedMs` requires an actual draft read back from the native address field. `firstEngineReadyObservedMs` separately measures when a validated controller is ready. The draft must survive that transition without a history or recovery entry.
- The opt-in stage follows a verified restart. It starts the installed Edge Stable executable with a fresh, disposable profile under the runner's temporary directory. It operates only on a verified process and a window bearing this run's unique start-page title. Keep that temporary profile out of artifacts.
- A private loopback page serves a single script-free link with no referrer. Both browsers invoke the same link to the live IANA reserved-domains page. The timer stops on a visible UI Automation document containing the expected title and body markers. The result is accepted only after a separate HTTPS destination check. A verification prompt or unconfirmed destination prevents success.
- Exclude both warmups. Record two warm visits per browser in Standard, Edge, Edge, Standard order. Poll every 40 ms plus UI Automation work. Separate action-return and document-observation measurements include automation overhead and can overlap rendering. They are never subtracted from the observed times. The means are available only when each measured window was in the foreground at both endpoints. These samples measure observed link-to-content latency on this runner. They cannot establish first paint, a cold-cache comparison or general browser speed parity.

## Production boundary

The Windows Wallet boundary now constructs the reviewed `ynx-browser-windows` authorization tuple with an operating-system CNG P-256 device key. The private key is non-exportable. Pending Nonce/expiry/product/callback/scope state is signed by that key before local persistence; callback state is single-use, exact-bound and fail-closed. Browser only launches Wallet review and validates the local callback envelope. Gateway signature and device-challenge verification remain mandatory, and Browser never signs a transaction or creates an authoritative Product Session.

Updates are deliberately outside the app process: only a future signed MSIX/App Installer feed may update the app. Web content and AI responses cannot replace binaries.
