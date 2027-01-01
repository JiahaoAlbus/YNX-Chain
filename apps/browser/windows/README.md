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

The download review shows the source host, filename and absolute destination. Save uses the browser suggestion. Save As returns to the review for a final decision. The picker retains the file suffix and checks for an existing local file, including a second check for custom paths before handing off to WebView2. This does not provide atomic exclusion against a separate writer between review and WebView2 opening the destination. Closing the review cancels the original request. No second HTTP request is made by the host.

The Downloads button opens the current page's WebView2 transfer panel. Menu > Download history lists completed ordinary downloads. A transfer interrupted before completion is not recorded as successful. Clearing site data removes the ordinary recovery snapshot and requests a WebView2 site-data clear. The command preserves the separate bookmark, history, download and search preference files as well as downloaded files.

## Search in the installed browser

Choose YNX Search as a default in the engine selector, or press Ctrl+K and select
YNX Search · 本地 for one query. This offline option shares the reviewed Linux catalog at
`apps/browser/linux/search/python-docs.json`. A normal build links that file and the isolated
installer build stages a verified LF copy before compiling. Neither needs a port, a daemon,
a wallet or a running Python interpreter. The catalog contains 11 Python documentation
titles and URLs as of 2026-12-12. Credit and [license](https://docs.python.org/3/license.html)
belong to the Python Software Foundation. Beyond 96 hours the interface warns that titles
can change. At one year entries expire. Refreshing the index requires a reviewed catalog
and digest in a new build.

The results dialog handles Chinese and English text, zero matches and expired data locally.
Only a selection with a current catalog URL, still owned by the original tab, can navigate.
Closing it consumes a one-off query. Entering an ordinary URL opens it as usual. InPrivate
isolates local browser data and still uses the ordinary network for clicked links.

## Windows QA 51

Network menu actions require the active, enabled browser window. If focus has moved to another app or dialog, return to YNX and choose the command again. Closing the connection guide leaves the new foreground window in control.

The toolbar mode button opens a native menu above WebView2. Its header follows the selected tab. Open a blank standard or InPrivate tab from here, read the guide or explicitly launch the installed VM picker. The command never transfers the current page or an address draft. InPrivate still uses the normal network. Press Escape to dismiss the menu.

Use the .NET 8 SDK with WebView2 SDK 1.0.3537.50. The two supported build targets are win-arm64 and win-x64. Build the complete candidate with the matching launcher from the Windows source directory. Use a new output directory for each RID. A standalone project publish lacks VM pins and cannot start the companion.

```sh
python -B installer/build_qa.py --rid win-arm64 --output ./artifacts/win-arm64 --include-ui
```

Fully extract the ZIP from `seal`, then install with `Install-YNXBrowserQA.exe`. Start from the Start menu on Windows 10 build 19041 or later with an up-to-date [Microsoft WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). The self-contained build includes .NET and WPF. WebView2 Runtime is supplied by Windows or Microsoft's installer. QA uses %LOCALAPPDATA%\YNXBrowser\WindowsQA and disables Wallet authorization and callback processing. The QA build is unsigned and does not register a protocol handler. Respect Windows application control and signing requirements.

Cross-publish checks can verify PE architecture and the runtime files. A Windows run must separately confirm startup, navigation, private popup isolation, recovery, cancellation, and an actual completed transfer. The project does not claim a built or signed Windows package for public release on the basis of cross-compilation or handler tests.

## Bookmarks, history and downloads

Ctrl+D saves the successfully opened ordinary page once. Ctrl+Shift+O opens the bookmark library. Ctrl+H opens recent history. Ctrl+J shows completed downloads. Ctrl+F moves focus to the local filter. The library never submits a search. Selecting Open in bookmarks or history visits the address in a new ordinary tab. The browser never replays a form or launches a file from this list.

The ordinary library is unavailable in private tabs. Removing a bookmark requires inline confirmation and a byte-for-byte match with the file the user reviewed. An edit keeps unrecognised and malformed rows intact. Lists show 30 matches at a time. History and download views use up to 500 recent entries from the last 4 MiB of each log. The editor refuses to rewrite a bookmark file above 16 MiB.

## QA51 native interface and upgrade

Press Ctrl+Shift+M to focus the network button, then Ctrl+Shift+P for the read-only guide. Press Esc while reading to return to the button. If you move to the address bar or a different tab, that later choice takes priority. Opening the guide leaves your draft and network mode unchanged.

You can edit the address or choose a search engine while Home loads. If you keep typing in an existing InPrivate tab while another one starts, the new tab opens in the background. Select it from the tab strip when ready. A link that opens a new tab also leaves a later keyboard choice in place, including the network button.

After closing the separate launcher, choose 继续编辑 to resume the original draft. Changing tabs or editing the address retires this prompt. The browser leaves the network and search engine unchanged. No draft is passed to the launcher.

A tab shows the host reported by WebView2 when a page changes location. The title replaces it only after a successful load. A failed destination keeps its host in the tab. The last successful page remains the one eligible for session recovery. A draft in the address field stays in that tab. Use the site indicator to check the loaded host while editing.

When you stop a page or replace a search, the navigation handler rejects late redirects for the old request. It keeps the current tab’s draft and ignores duplicate completions.

The tab finder follows live host changes in the current browsing mode. Updating a hidden private tab leaves the ordinary list in place. Switching tabs updates the old and new selection without rewriting the tab count.

On a first blank launch, the address field can receive focus after you bring the window forward. Selecting a toolbar control, entering a draft, or opening another tab cancels that offer. The browser never requests system foreground ownership. The installed keyboard checks still require the browser to own the foreground.

When you open an InPrivate tab from an ordinary tab, the original draft stays visible and both entry fields are read-only while WebView2 verifies the private profile. Wait for the InPrivate label before entering new text. A tab you select during the wait keeps its place when the verified blank tab becomes available. Switching across the privacy boundary clears the shared editors’ undo history while preserving each tab’s current draft.

With the browser active, use Ctrl+Shift+M in the address bar to focus the network button, then Enter or Space to open it. Esc dismisses the menu. Ctrl+Shift+E opens the engine list for the current mode. Ordinary changes persist and private changes end with their tab. Ctrl+K still selects a one-use engine. An external foreground window prevents complete keyboard and VM acceptance even if browsing and local search pass independently.

Use Ctrl+Shift+T or the tab menu to review a recently closed Standard address. The app keeps up to ten eligible addresses in memory. Inspect the proposed URL, then press Enter to visit it. Reopening does not replay a form, restore a private tab or restore a previous login. The list is cleared on exit or when clearing browsing data.

Use Ctrl+Shift+A or the browser menu to find open tabs in the current mode by title or host. Use Up/Down and Enter to switch, or Escape to return. Local drafts stay out of the finder.

Ctrl+Tab / Ctrl+Shift+Tab switch this window’s tabs with wraparound; Ctrl+1…8 select by position and Ctrl+9 selects the last tab. The browser menu exposes Previous/Next with the same actions. Switching keeps each tab’s controller, draft and local privacy mode. A missing numbered position leaves selection unchanged. Long titles retain their full tooltip; the home shortcuts explain what they open.

The native WPF interface uses a light tab strip, a horizontal toolbar and a local Chinese new-tab page. The main search box and address field share the active tab's draft, confirmed search choice and existing submit policy. Neither typing nor selecting an engine sends a query. The Home button opens a new local tab in the current mode so the previous document and forms stay intact. The four home shortcuts open existing bookmarks, history, completed-download records and browser menu controls.

`Tabs` remains the native all-tabs ComboBox for accessibility, keyboard selection and the existing prepared-controller path. Its collapsed face shows only an icon and the actual tab count; opening it reveals every full tab title. `TabStrip` exposes the single horizontal selection, with a close button inside each tab. The active close keeps the `CloseTab` automation ID and Ctrl+W action. Closing a background tab preserves the selected controller, draft and scroll position. The new-tab and all-tabs buttons stay visible when the strip overflows. A newly activated tab is requested into view; background navigation and title updates do not request a scroll. Local labels are Chinese. The existing `Standard`/`InPrivate` site identity markers remain explicit, while the mode button explains the current network capability in Chinese. InPrivate is not Tor or Nym.

QA51 installs into its own `0.4.3-windows-qa51-<rid>` folder and creates `YNX Browser Windows QA 51 (<rid>)` in the Start menu. Existing QA50 and earlier files and shortcuts are kept. All QA editions share the existing `WindowsQA` test profile. Exit the previous QA browser before opening QA51. No migration, profile clearing, automatic launch or background update occurs. Unknown recovery records retain the existing fail-closed behavior.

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


## QA51 独立窗口

在启动器首页点“从原包导入…”，选择已有的 .deb 或 .tar，核对显示的版本和完整摘要后确认。取消选择不会启动虚拟机。已经导入的版本可直接在列表中打开。

首次启动时可以确认位于系统 Program Files 下 QEMU 目录中的一对工具。找不到两份匹配的程序时，请手动选择。设置会继续核对固件并单独请求启动确认。

启动器退出时，浏览器会保留未完成操作或结果未知的提示。关闭启动器不会把地址交给普通网络。要重试，请从网络菜单重新打开独立窗口，确认对应的连接状态后再提交。

来宾完成正常关机，且启动器确认资料盘完整后，点“再开 81.40.1.1…”可沿用这次选择的版本和工具路径。程序会重新核对工具、固件和系统盘，再请你确认。退出启动器后不会记住选择。

先确认浏览器在前台。按 **Ctrl+Shift+M** 选中网络按钮，按 **Enter** 展开菜单，按 **Esc** 可回到按钮。浏览器仍在后台时，先从任务栏选中它。日常使用无需测试工具。Windows 测试人员可另见[桌面菜单观察步骤](tests/README.md#可选的真人桌面菜单观察)。

普通和本机无痕标签在直接提交符合 v3 格式的 .onion 地址后提供独立启动器入口。取消保留草稿，编辑、切换标签或离开窗口撤销操作。启动器不接收原地址。请在独立窗口选择 Tor，待连接验证后手动输入。此提示仅判断地址格式。

请从开始菜单启动已安装的 Windows QA51。浏览器随附 VM-QA32，无需另下启动器。请使用同一安装目录的完整组件。不要从旧目录复制文件。

**81.40.1.1 可用原 .deb 或 .tar，二选一。** 已有 Linux 安装包时直接选用即可。请保留原包，不要解压，也不要在 Windows 上执行 Debian 安装。启动器仅核验并导入所需的来宾数据。

| 可选原包 | SHA-256 |
| --- | --- |
| `ynx-browser-vm-qa_81.40.1.1-1_all.deb` | `dd4c72e4e1e2a9a150f1c16556a3dd79d54dac3f9a654efe7f61eea768021294` |
| `YNX-Browser-Linux-Offline-81.40.1.1.tar` | `2623a48db3fc45a11f4fb363623e4e4bc51f65582952d40f73ebaee75b81ee5d` |

另用发行方独立提供的摘要核实所选原包和 Windows 安装包。网络菜单关闭后，键盘焦点留在网络按钮。悬停仍显示操作提示。

如需先检查安装，从右上角的浏览器菜单选择 **核验已装独立启动器**。说明面板会显示本机架构和本次核对的文件数。关闭说明即可取消，核验不会打开程序、导入来宾或更改网络。若提示需要安装，请先完成当前用户安装，从开始菜单打开同版浏览器。

在网络菜单选择 **打开 Tor / Nym 独立窗口…**。本机先校验安装目录及同次构建的 191 个文件，再打开版本选择框。取消会保留原标签。若只想检查已下载的 Linux 包，选中完整版本号后点 **仅核验原包…**，选择文件并确认。检查完成后退出，不导入、不启动，已有同版系统时也能使用。原生 WebView2 的网络保持不变，只有在来宾里选择并连通 Tor 或 Nym 的标签才使用相应路线。关闭浏览器不会强制关掉来宾。请从来宾正常关机。

启动器已在安装包内，另外需要 QEMU、固件及受支持的来宾镜像。按下面第 3 至 5 步进入来宾。校验失败或系统拒绝时请停止，保留系统保护。使用独立 ZIP 只适用于单独安装启动器的流程。

### 只读说明与独立启动器

在菜单中选择 **Tor / Nym 独立虚拟机说明…** 或按 **Ctrl+Shift+P**。说明只读取 `RuntimeInformation.OSArchitecture`，即使应用处于模拟环境，也按 Windows 系统架构给出首选包。说明不会查找、下载或启动程序，不读取或传送当前网址、查询和个人资料，也不会切换代理。**Ctrl+Shift+N** 继续新建使用普通网络的本机无痕标签。

| Windows 系统 | 首选 VM-QA32 压缩包 |
| --- | --- |
| x64 | `YNX-Browser-VM-0.4.3-windows-vm-qa32-win-x64.zip` |
| ARM64 | `YNX-Browser-VM-0.4.3-windows-vm-qa32-win-arm64.zip` |

Windows ARM64 主机上的虚拟机仍处于实验阶段。其他系统架构不受支持。请勿混用安装包。缺包、身份无法核实或系统拒绝时请停止并联系发行方，保留系统保护。

1. 用发行方单独提供的 SHA-256 核验同次交付的 VM-QA32 完整 ZIP 和来宾原包。包内 `PACKAGE.json` 是文件清单，不能独立证明发布者身份。
2. 将对应 ZIP 完整解压到新目录，在已核验的目录内双击 `YNXBrowser.VM.exe`。原生应用不会通过环境变量、目录搜索、文件选择器或同名程序启动 VM。
3. 首次选择 `81.40.1.1`，点“继续”，选择上表中的一份原包，确认版本后导入。81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1 也允许二选一，更早版本首次导入仅接受对应的原 `.tar`。已安装的旧版可在“所有版本…”中按完整版本号明确选择复用，不隐式升级。切换版本前请先在来宾内正常关机，各版本共用当前用户的资料盘。
4. 另备并核验适用的 QEMU 和固件。TCG 软件模拟较慢，明确同意后再启动。
5. 进入来宾后，按 Ctrl+Alt+2 选择 Tor 或 Ctrl+Alt+3 选择 Nym，等待实际连接验证。结束时在来宾按 Ctrl+Alt+0 返回选择页，点“关闭虚拟机”，再点“关闭”。请等资料盘检查通过。

原生导航、引擎选择、持久化、隐私和安装签名规则保持不变。说明只列出匹配的文件，不代表已验证本机模拟器、虚拟机启动或线路可用性。

## 只改下一次搜索

在地址栏旁打开本次搜索选项，或按 Ctrl+K，选定引擎后输入关键词并回车。Esc 可取消，原来的输入和默认设置保留。正常网址仍按网址打开。地址栏的默认选项仍用于长期偏好。本机无痕标签的设置只在该标签中使用。
