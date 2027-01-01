# Windows recovery lifecycle regression

Run from the repository root with a .NET 8 SDK and Python 3:

```sh
python3 -B apps/browser/windows/tests/test-session-lifecycle.py --output <new-output-directory>
```

Use `--dotnet <SDK-host-path>` when the SDK is not on PATH. `--source <retained-MainWindow.cs>` runs the same checks against a retained preimage. Output must be new; existing evidence is not replaced.

The runner compiles the production MainWindow source into a BCL-only console fixture. WPF controls, WebView2 initialization/navigation and profile clearing, message-box choices, and Wallet calls are explicit doubles. The actual recovery parsing, serialization, file writes/deletion, asynchronous control flow and closing handlers execute against an owned temporary profile. A serial synchronization context supplies dispatcher-like ordering. Only the two async event return types are adapted to Task so their completion can be awaited. No native Windows engine, actual cookies, GUI, signing or installation is claimed.

Coverage includes clear→close→cold reopen, explicit ordinary activity after clear, private activity retaining its privacy boundary, repeated/cancelled/failed clearing, delayed old navigation IDs, partial/failed/cancelled startup restoration, original A/B/C order while an item is still pending, close while restoration or profile clearing awaits, and unknown recovery data. Missing/null/string/duplicate `Private` fields retain the entire file and do not navigate to its URL. Existing valid records explicitly containing `Private: false` continue to restore.

The test keeps compilation and NuGet state inside its output directory, disables package sources, SDK telemetry, first-use development-certificate generation and global-tools PATH updates, and disables shared build servers. It does not trust, inspect or remove certificates. `RESULT.json` identifies those environment values and the explicit engine boundary. The actual Windows WPF build and manual cold-start/WebView2 acceptance remain separate checks in the original platform workflow.

The production Clear Data dialog retains its existing scope: site data and normal recovery. This change does not add deletion of bookmark/download files or otherwise silently expand clearing to unrelated records. Cleared tabs can stay visible; passive callbacks and private activity cannot restore their old ordinary recovery entries. A subsequent explicit ordinary navigation or new ordinary tab may save only its newly eligible state. Unreadable or unknown original recovery is preserved until an explicit successful clear.


The harness includes the actual AddressPolicy.cs and MainWindow handlers. Engine and WPF objects are explicit doubles. Startup tests suspend individual controllers because ordinary tabs share an environment. Tests cover successful and refused private controller creation, background popups, deferred download and permission decisions, late restoration while editing a private draft, ordinary and custom search choices, Unicode encoding, unknown settings, direct addresses, .onion refusal, close/reopen and a clean local first tab. They do not launch Windows or make network requests.

On a Windows QA machine, launch YNXBrowser.exe from the published folder and check the fixed AutomationIds Address, Go, Engine, Identity, Security, Tabs, NewTab, NewPrivate, CloseTab and Downloads. After a real ordinary navigation confirm state.json only contains successful ordinary destinations. A new tab should show a local page. Confirm that a private popup retains the InPrivate identity and is absent on restart. Download a known file after review, compare bytes independently and check Menu > Download history. A declined or cancelled transfer must never become a completed record.

## QA3 controls

In the handler harness, the supplied WebView2 stand-ins record how many times the window request was deferred or completed. They cannot prove that Windows followed a live redirect. The Standard popup test checks that the original request receives an unvisited controller in the same profile and that the host does not replay the URI. Cancellation cases release the controller after source retirement. Storage cases hold a previous write while navigating and check the files after closure.

On the disposable Windows runner the Bing stage requires a verified destination, completed search navigation, and a stable, visible link before its only activation. A failure reports finite host/path classes, status flags and recovery counts. It must never retry that click or substitute an address-bar visit. Keep the independent direct navigation and same-machine Edge comparison separate from the search result.

## QA4 deferred recovery

With YNX_WINDOWS_QA_DEFERRED_RESTORE=1 on the existing disposable Windows runner, saveOwnedSecondaryTab and deferredTabActivation cover restoration of a controlled second tab. They reuse the test-only loopback page. The expected absolute counts for secondaryInitialRequests, secondaryRequestsBeforeSelection and secondaryRequestsAfterSelection are 1, 1 and 2. The test does not edit the browser profile or submit the local page to a search engine. Keep the IANA direct navigation, search, transfer, restart and optional Edge observations separate.

The interval ending at restartUiReadyMs includes an editable saved address. Use restartLaunchToRenderedMs for launch to verified IANA content. The optional firstControllerPhaseObservedMs is the first sample of the controller initialization status. A controller that starts between samples can leave this value absent. It is not a high-resolution runtime trace.

## QA5 responsiveness

The handler cases hold an earlier write behind a gate, close a saved tab and check that the remaining address field accepts edits before releasing the gate. A watchdog prevents a synchronous implementation from hanging this case. Other checks cover blank-tab disk writes, retry after a temporary recovery failure, clear after queued removal, pending close before controller allocation, repeated Standard/InPrivate switches and browser identity changes at completion. Layout and text assignments use control stand-ins. Only Windows can demonstrate actual responsiveness and frame visibility.

No new runner options are required. With the existing deferred recovery option, secondaryCloseToReferenceUiMs measures the time from the close button action to the reference address and identity being observed. secondaryCloseToSingleRecordObservedMs uses the same start and waits for the sole IANA recovery entry. Both include automation work. The paired comparison also records the focus category before requesting activation and whether Windows accepted an activation request when one was issued. A comparison still requires both browsers to be foreground at each measured start and finish. The document, matching text and HTTPS checks are unchanged.

## QA6 early entry and tab selection

The handler tests gate the original file read, submit a Chinese search through a selected provider and verify the merged recovery snapshot and single history visit. Cancellation and private-profile checks deliberately reverse the order in which the controller and file read complete. Picker tests cover one unassigned blank controller, late completion, cancellation, changed sources or profiles and unexpected navigation. The navigation event doubles count getter calls. Their counts do not measure Windows native latency.

Use the same disposable runner and YNX_WINDOWS_QA_DEFERRED_RESTORE option. The secondarySelectToRenderedMs endpoint remains unchanged. Also compare secondaryOpenPickerToRenderedMs from the start of the expand action through the verified page. secondaryExpandCallMs includes the initial expansion-state read. secondaryPickerToSelectMs records how much time elapsed before the selection action. Continue requiring exactly one original request, no request before selection on restart and one request after selection. If the Windows picker closes before the selection callback, the original lazy path remains available.


## QA7 native home and tab strip

The same lifecycle runner now includes six QA7 cases: a home query uses the selected provider once; private home activity does not change ordinary records or preferences; Stop cancels the pending home query; the visible strip selects the real tab while preserving its draft; onion input and mode information neither send a search nor claim a proxy. The HomeKey and Home async event signatures are adapted to Task only in the fixture. A final case closes the window while Home is still starting and verifies that late completion does not refocus or navigate. WPF layout, focus and screen rendering remain native Windows acceptance.

The unchanged Windows UIA entry consumes the QA7 version strings. The Bing stage now uses the actual HomeSearch/HomeSearchGo controls and requires their draft to match Address. Existing address-bar direct navigation, private switching, popup, download, recovery and Edge boundaries remain. Both original Tabs ComboBox and the new TabStrip retain Selection semantics. A controlled new tab is captured at `observations/new-tab.png`; original `local-tab.png` remains. No new runner flags or external sites are added.


## QA7 restored-picker follow-up

The actual x64/ARM64 QA7 run found an automation mismatch: product saved-tab labels were Chinese (`已保存 · `) but the deferred-selection probe still required the QA6 English prefix. The probe now uses one exact `DeferredTabTitle` formatter. The lifecycle runner compiles that real formatter's string expression against the actual product tab presentation in the 32-tab deferred-restoration case. `--ui-flow-source <retained-Flows.cs>` can reproduce the retained QA7 failure without touching an installed profile.

The controlled secondary page must still receive exactly one initial request, none before selection, exactly one on activation, and none after close. It must render its owned title/link before closure; the sole remaining reference recovery record must be observed before the Edge stage. These checks have not been relaxed. If deferred activation fails, the independent comparison and post-comparison check are `NOT_TESTED` with `DeferredTabActivationDidNotComplete`, and the overall result still fails. The probe does not discard recovery records or force a direct visit to conceal a failed prerequisite. The application and installer remain QA7; only the UIA probe revision is `qa7-restored-picker-1`.


## QA8 single-row tab controls

The existing lifecycle command adds four cases using the real controller methods: closing a background tab preserves the active private controller and draft without scrolling or a request; closing the active tab selects the adjacent survivor and preserves recovery order; closing the last private tab creates only another local private tab; and the all-tabs count remains correct with 35 dormant saved tabs without loading them. A stale close identity is ignored. The original QA7 snapshot can be supplied with `--source` to preserve the missing-entry red result; no installed data is used.

The same native UIA entry, now targeting QA8, tests the real `TabStrip` selection, count-only collapsed `Tabs` picker, active `CloseTab` bounds inside its selected item, and background close without losing a synthetic local draft. It operates only on owned empty preview tabs before `observations/new-tab.png`. Existing search, private, deferred restoration, download and record assertions stay intact. Product layout, mouse routing and accessibility must still pass the actual x64/ARM64 installed workflow; macOS BCL checks are not Windows UI acceptance. No workflow flag or new artifact path is needed.


### QA8 native count peer follow-up

Actual x64 and ARM64 run 50566805746 stopped at `MissingControl_TabCount`: WPF's ComboBox peer exposes its items, not every decorative control-template child. The visible number remains bound to `Tabs.Tag`; the ComboBox's own Name and HelpText now bind to that same Tag. The original all-tabs selection, keyboard and prepared-controller handlers are unchanged. The UIA probe checks the enabled visible ComboBox bounds, strict canonical count in Name, matching HelpText, actual strip item count, and the decremented count after background close. It does not require a decorative TextBlock peer. A finite wait permits the two owner bindings to settle on separate dispatcher turns, but still requires their exact agreement and the expected count. Permanent inconsistency fails; the last fixed classification and numeric count identify that local failure.

Close buttons are real item-content Buttons, not ComboBox chrome. The probe now scopes each close lookup to its actual ListItem and requires exactly one matching identity, correct accessible label, Invoke pattern, enabled visible bounds inside that item, and unchanged selection/draft after invocation. Missing or ambiguous peers have distinct selected/background error codes with numeric peer counts; no website labels or page contents are added to logs. These native peer/geometry checks still require the actual Windows run; XML and cross-compilation cannot pass them on macOS. The failed original run remains a failure.


## QA11 独立 VM 只读入口与中文状态（历史）

本节记录首次接入时的版本与回归。当前安装版使用 QA49 和 VM-QA30，见下方同版安装复核。

菜单 `VmGuide` 和 Ctrl+Shift+P 按 Windows 的 `RuntimeInformation.OSArchitecture` 首先显示对应 VM-QA8 文件，并明确禁止混用。其他架构只提示停止操作。说明保留核验身份、另备 QEMU、慢速 TCG 需同意、首次导入 81.24.1.1 及选择复用 81.23.1.1、81.21.1.1 或 81.20.1.1 的提示。原 Mode、Address、Identity、Security 等 AutomationId、中文状态、Ctrl+Shift+N、引擎和原数据合同保留。

`python3 tests/test-vm-guide-contract.py --output <new-dir>` 在 Windows 源目录执行纯 Python 源合同和对比度检查。它限制说明的输入、固定文字和架构映射，检查菜单与快捷键接线、两个文件名、旧版复用及安全提示。不编译、不联网、不开 GUI。

`test-session-lifecycle.py` 通过现有 WPF/WebView2 替身保留三项处理器回归，分别检查普通草稿与导航、无痕快捷键、关窗后的行为。QA11 另用实际产品函数覆盖 x64、ARM64、x86、Arm 和未知架构。旧程序源码缺少该函数时不得冒报通过。

一次性 Windows 试验机的 UIA 探针版本为 `qa11-tabs-1`。`nativeVmEntryGuide` 从本进程的 MoreMenu 打开说明，核对本机首选和另一架构警示、来宾版本、身份与同意要求，确认返回后页面、模式及标签未变。仅输出 `nativeVmGuideRecommendedRid`、`nativeVmGuideGuest`、`nativeVmGuideQemuSeparate` 和原 `nativeVmGuideReadOnly`，不记录当前网址或草稿。此步骤不启动 VM，快捷键走上述处理器回归。C# 编译、Windows 安装与界面验证须以实机结果为准。


## QA11 标签操作

原 `test-session-lifecycle.py --output <新目录>` 默认包含两项 QA11 处理器回归，使用真实 MainWindow 方法与显式 WPF/WebView2 替身：10 标签前后循环、Ctrl+1/8/9、中文草稿、组合键不抢占、关窗拒绝及无痕不落恢复档。它不是 Windows 运行证据。原 native-ui 默认的 ownedNewTabPreview 在自有空白页中以 UIA 调用 NextTab/PreviousTab，核实际选中项和草稿保留，随后执行原后台关闭检查。Windows 实际物理快捷键与 WebView2 获焦时的行为需同版实机验收。

## QA20 本地文档搜索

`tests/local-docs/LocalDocsChecks.csproj` 使用实际收录文件和固定时钟检查词义、排序、空结果与过期。
生命周期测试走主窗口的提交路径，只替代对话框和 WebView2 控件，检查取消、换标签和目录外链接。
安装版 UIA 探针通过 Ctrl+K 选择本地引擎，输入中文和英文，核对页面标题、网址、空结果及结果访问。
只有点击、网页完成和目标地址相符后才会记录实网通过。受控的本地结果窗口允许单独截图。

## QA20 网络菜单

点击标签栏右侧网络按钮，确认当前标签的本机记录策略，再分别打开新的普通和无痕标签页。按 Esc 收起菜单时，原标签和未提交文字应保持原样。虚拟机说明只显示步骤，不会转交网址。实装检查为 `nativeModeMenu`。仅在确认空白标签和同进程菜单窗口归属后，才会生成 `mode-menu.png`。若窗口状态无法确认，探针会停止后续联网步骤。

## QA20 标签查找

本版查找快捷键是 Ctrl+Shift+A。生命周期测试覆盖标题、主机匹配、筛选不触发导航、私密范围、草稿保留、上下键、Enter、Esc 和关闭时清空。Windows UIA 探针 `qa20-docs-1` 在原窗口菜单打开查找，通过 `TabFindInput` 和结果按钮切换自有空白标签并核对原草稿。成功回读对应 `ownedLocalTabSearchAndSwitch`。两目标架构的实际运行取决于同版 Windows 包。

## QA20 误关标签恢复

Ctrl+Shift+T 与菜单复用同一个入口。只记录当前窗口最近 10 条已完成的普通网页地址，确认前不创建页面控件或发送请求。生命周期测试覆盖关闭时的导航归属、无痕隔离、清除、过期回调和草稿。原生窗口回归的 `reopenClosedTabReview` 只访问测试自有的本地地址，核对恢复后计数仍为 2，明确打开后为 3。此项不测 Tor、Nym 或外部搜索。

## QA20 本地浏览记录

生命周期用例覆盖普通书签、无痕隔离、保留无法解释的字节、并发变化时拒绝移除以及下载记录只读。Windows 安装验证从快捷方式打开，记录实际书签标题与目标网址、关闭重启后可见性、新普通页及移除确认，也检查已完成下载记录与历史入口。测试不调用外部程序打开下载文件。

Windows QA 20 checks the real download review before saving the IANA CSV. The custom target, collision, suffix and closure checks use the real C# handlers with a test replacement for the file picker and download operation. The OS picker requires a separate desktop check.

## 分清网站拒绝和用户停止

普通 HTTPS 浏览、搜索、下载、重启和本地记录检查之后，另开临时普通标签，访问测试进程独占的本机回环端口。仅本轮随机路径和主机名完全匹配才触发检查。先确认 403 错误页显示网站拒绝访问，再对未发送响应头的请求点击“停止”。两次都检查刷新按钮恢复、原标签保留、请求没有被重复提交、地址未作为成功访问记入历史或恢复记录。此用例不代表任何外站搜索结果。

## QA49 与 VM-QA30 的安装复核

先检查普通显示快捷方式。若外部窗口覆盖模式按钮，保留原始前台状态，终止按键步骤。另查启动器遇到操作错误后退出时，主窗口保留未完成提示，不向普通网络重放地址。

关闭来宾后检查“再开”只在资料盘核验成功时出现，键盘默认操作仍为退出。取消复核不得启动。换掉任一工具或固件后，应停止原流程并保留上次正常退出记录。另测正常复开和独立窗口中实际浏览，结合真实下载文件检查结果。

在真实安装的本机无痕首页和普通地址栏分别提交仅符合格式的本地测试输入。核对独立窗口入口和取消按钮，取消保留输入，编辑后撤销入口，还原输入不会自动打开。短地址只显示警告。这两项仅检查提交与取消，独立启动器的启动和退出由下方 nativeOnionReturn 单独检查。

本版 UIA 标识为 `qa49-live-source-1`，沿用 QA48 全部 43 项，包括启动器退出后恢复草稿、确认编辑框焦点和清空测试输入，包含启动器安装文件核验和“仅核验原包”选择框取消。此前的 ARM64 前台失败记录仍保留。用户后续激活、后台只读回查及控制器测试均不能代替真实前台验收。

从开始菜单启动后，先在原始标签上检查独立窗口说明、安装目录、网络菜单及选择器返回。随后预览临时引擎，确认新建的标签与首个标签编号不同。关闭两者后，必须从替代标签重新读出空白页，才能提交 Bing 查询。观察到外部窗口持有前台时，桌面采样只用于解释失败。

安装确认框、浏览器菜单说明、网络菜单说明和启动器版本选择页应显示 81.40.1.1 的两种原包。已有 `ynx-browser-vm-qa_81.40.1.1-1_all.deb` 时直接选用，或选用 `YNX-Browser-Linux-Offline-81.40.1.1.tar`。保留原包，只导入来宾数据，不执行 Debian 安装脚本。81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1 也支持两种原包，更早版本仅接受对应原 tar。

原 UIA 流程分别记录 `setupVmMediaChoice`、`vmGuideMediaChoice`、`modeVmGuideMediaChoice`、`vmPickerMediaChoice` 和 `vmArchiveMediaChoice`。最后两项分别对应退出版本页和进入文件选择框前的版本页。探针只取消所核实的文件选择框，不检查目录或输入文件名。新阶段 `nativeVmVerifyCancel` 仅在网络菜单、版本页退出和原导入选择框取消均通过后执行。它从已安装的浏览器再次打开网络菜单，核准直属启动器进程与前台后选择“仅核验原包…”。只关闭标题与版本吻合的只读文件选择框，不填写文件名或提交任何文件。须观察子进程正常退出、来宾目录未创建、原标签与草稿不变、状态清除且菜单仍可操作。其 `vmVerify*` 记录不能由 `vmArchive*` 代替。

`nativeOnionReturn` 仅在上述三个独立启动器检查通过后进行。在空白标签输入测试地址，通过地址栏提示打开已安装的启动器，核对直属子进程、前台及初始无选择。只退出版本选择器，不读取介质。子进程退出后须由用户操作“继续编辑”，确认原网络、引擎、双编辑框草稿及地址栏焦点，并恢复空标签。这一步不访问 onion 服务，不代表 Tor 或 Nym 已联网。

当首次发键前已有外部前台且仍未发键时，`modeBlockedLocalTarget` 单独只读记录本窗口的按钮、原标签和弹窗状态。`readyWithoutFocus` 仅说明本地目标可用但未获得焦点。`unobserved`、`unavailable` 和 `sampleChanged` 不可判定就绪。保留原 `ModeButtonFocusMissing`，不根据外部窗口类别推断占用者身份。

真正的导入、QEMU 与固件验证、来宾启动和线路回查需另用授权的 Windows 环境完成。

### 单独核验已安装的启动器

安装验收的 43 项中，`nativeVmInstalledCheck` 核对浏览器菜单中的“核验已装独立启动器”。它从已安装的空白普通标签开始，检查同一窗口下的只读结果、同架构和 191 个文件的总数。关掉说明后需要确认原标签未变、启动器未运行且无来宾资料目录。它不能代替启动器的前台检查、原包核验、来宾导入或联网验收。键盘及前台受阻时仍保留失败。

离线控制器只替代文件核验的工作线程和原有界面组件。它覆盖无痕草稿、重复请求、关闭和回调顺序，以及不向界面输出异常内容。完整的文件读取和进程归属由 Windows 实装验证负责。

## Windows 11 ARM64 的 QA49 键盘和无痕复核

原安装验证的 `nativeModeMenu` 仅在窗口归属、前台和 Esc 回焦都成立后回读两个编辑框。核对 `modePrivateEditorsReady` 与 `modeOrdinaryEditorsRestored` 是否都为真。若其它程序始终持有前台，`modeDraftEntryGuard` 会记录 `unownedForeground`。原窗口及记录复核通过后，独立流程可以继续，菜单键盘与受限窗口操作仍未通过。

若第一次键盘操作在输入前被阻止，探针确认原标签已恢复且未执行键盘无痕测试，会在重开和本地搜索临时标签清理后单独记录 `ownedPrivateTabControls`。仅当安装前、重开前和当前采样的外部前台窗口、线程和进程一致时，才调用本次安装程序自己的工具栏按钮、标签条选项和关闭按钮。它不发送按键、不输入草稿，也不提交搜索。

核对 `ownedPrivateEmptyEditors`、`ownedPrivateChoicesIsolated`、`ownedPrivateClosedToStandard`、`ownedTabsOriginalAndHistoryPreserved` 四项。两个临时空白标签分别选择一次 Google 与本地 YNX Search，双向切换，关闭无痕标签，取消普通标签的临时选择，关闭普通标签，再核对原 IANA 标签、Bing 默认设置、会话与历史记录。前台或控件归属发生变化时停止该观察。该阶段只证明控件操作，不能替代 `nativeModeMenu`、`privateTabSwitchAndClose`、`onionAddressBoundary` 或任何受保护路线验收。整轮仍保留原失败。

回读时，`Mode` 对应网络按钮，`Engine` 对应默认引擎下拉框。地址栏 `Address` 和主页的 `HomeInput` 分别使用 `Address` 和 `HomeSearch` 两个自动化 ID。每个输入框独立刷新一次 UIA 数据，同时核对文字和只读状态。前后还要确认同一标签、两个实时值、引擎、按钮焦点与主窗口归属。探针不会再次输入、补发 Esc 或为了回读另行设置焦点。

检查 `modePrivate` 和 `modeOrdinary` 下的 `AddressState`、`HomeState`、`EditorGuard`。六项均为 `verified` 才能通过。失败时只记录固定类别，例如 `readOnly`、`label` 或 `returnFocus`。不打印草稿、控件文字或窗口标识。生命周期用例另行检查无痕身份验证完成后，首次解除只读时两个框均已更换文字并清除旧撤销记录。此用例使用替身，实际菜单和键盘回焦仍由 Windows 安装版验证。

1. 使用可交互的本机测试桌面和独立测试账号。各 QA 版共享测试资料，保留已有账号和资料。核对同次交付的 win-arm64 安装包及发布方独立提供的 SHA-256，按正常安装说明操作。系统拒绝时停止，记录拒绝阶段。
2. 从开始菜单启动 `YNX Browser Windows QA 49 (win-arm64)`。先记录浏览器是否自行成为前台，窗口可见与能接收键盘输入要分开记录。若其它程序持有前台，不发键、不中断其它程序。用户正常选择浏览器后可另记一轮主动操作，保留冷启动的原结果。
3. 在空白普通标签输入测试用的普通草稿，不提交。将窗口宽度缩至约 624 个逻辑像素，检查地址栏换行、引擎、单次搜索和前往按钮都可用。地址栏有焦点时按 Ctrl+Shift+M，确认焦点到网络按钮，再按 Enter 展开，按 Esc 后焦点应回到按钮。整个过程须保持浏览器或它自己的菜单在前台。若焦点离开，停在当前步骤。
4. 通过网络菜单新建本机无痕标签。验证期间旧普通草稿应保留，地址栏和首页搜索框暂时只读。若这一阶段过快无法观察，记为未观察。成功后核对无痕标识、空输入框和普通网络提示。只在已验证的无痕标签中输入另一段测试文字。按 Ctrl+Shift+E 选择 YNX Search，不提交。切回普通标签核对原草稿和 Bing，分别在两输入框按 Ctrl+Z 和 Ctrl+Y，均不得出现无痕文字。再选回无痕标签，确认其草稿仍在。关闭无痕标签后复核普通标签。
5. 在仅含测试内容的窗口新建无痕标签，关闭普通空白标签，只留一个无痕标签。输入测试文字后关闭最后一页。替换页准备期间和准备完成后，两个输入框均不应显示上一页的文字。若验证失败，不出现普通请求或新增普通记录。

逐项记录架构、同版安装包摘要、系统缩放、启动前台结果、手动选择后的焦点和菜单返回结果。只记测试结果，不采集其它应用标题、截图、路径或输入内容。原生探针的控件调用、快捷键声明和真人按键分别记录。`tests/test-session-lifecycle.py` 中的 `network-private-*` 用例通过可控的 WebView2 替身覆盖延迟、拒绝和乱序，实际撤销栈与按键需要在 Windows 上复核。


QA49 首次空白窗口焦点另行验证。在干净的测试用户中，从开始菜单启动。若浏览器没有获得前台，不发送任何按键。由用户从任务栏选择此窗口，再验证空白地址栏。另一轮由用户主动点击首页编辑区或网络按钮，确认延迟加载不会夺走原焦点。两个场景不能互相替代，也不能把用户激活记作自动获得前台。

### 可选的真人桌面菜单观察

普通使用无需运行此工具。浏览器已在前台时，按 **Ctrl+Shift+M** 选中右上角网络按钮，按 **Enter** 打开菜单。能看到“打开 Tor / Nym 独立窗口…”后按 **Esc**，检查焦点回到网络按钮。若浏览器不在前台，先从任务栏选中它，切勿在其他窗口里按这组键。

下面的只读工具供 Windows 验收人员区分首次窗口状态、本人选择窗口和菜单实际响应。只使用独立、未运行过 YNX Browser 的普通测试账户。按原流程安装同架构 QA 版本，退出安装器，先不要启动浏览器。已有资料时换用合适的独立测试账户，**保留原资料**。准备原生架构的 .NET 8 SDK、Windows Desktop 引用包、原始浏览器 ZIP 和从独立可信渠道取得的该 ZIP 的 SHA-256。缺少任一项、系统拒绝或没有交互桌面时停止。

在可信的同版 Windows 源码目录打开普通 PowerShell。以下命令只在新临时目录编译现有测试工具的观察入口，使用空的本地包源。运行 `--check-order` 只检查分类逻辑，无法证明桌面可用。

```powershell
$qa = Join-Path $env:TEMP ("ynx-menu-" + [Guid]::NewGuid().ToString("N"))
$src = Join-Path $qa "src"
$dest = Join-Path $qa "tool"
$offline = Join-Path $qa "offline"
New-Item -ItemType Directory -Path $src, $offline | Out-Null
Copy-Item -Path .\tests\native-ui\*.cs, .\tests\native-ui\NativeUi.csproj -Destination $src
dotnet build "$src\NativeUi.csproj" -c Release -p:YNXDesktopObservation=true --source $offline --output $dest --disable-build-servers
if ($LASTEXITCODE -ne 0) { throw "停止，未生成桌面观察入口" }
dotnet "$dest\NativeUi.Desktop.dll" --check-order
if ($LASTEXITCODE -ne 0) { throw "停止，顺序检查未通过" }
$zip = Read-Host "原始浏览器 ZIP 的本机绝对路径（不要加引号）"
$sha = Read-Host "发行方单独提供的 64 位 ZIP 摘要"
dotnet "$dest\NativeUi.Desktop.dll" --observe-start-menu $zip $sha
```

让终端在桌面一侧保持可见。工具核对 ZIP、已装目录全部文件、启动器和开始菜单快捷方式，只观察同一会话中新开的这一版浏览器。收到提示后亲自从开始菜单打开应用，停在唯一的普通新标签页，不输入网址或草稿。等首次窗口采样提示，必要时自行从任务栏选中浏览器。按照终端顺序提示操作，每一步等上一项被观察到。不要把鼠标停在按钮上。窗口被遮挡、焦点转移或菜单不符合预期时停止，保留当次结果。工具不启动、切换或关闭任何应用，不发送或监听浏览器按键，不读页面和输入框内容，不截图或上传。

如实回答终端最后的确认。实际菜单顺序已观察完整时，仅在本人从开始菜单启动并依次按键时回答 1 或 2。主动切换过前台选 1，未主动切换选 2。不确定请直接回车。观察不完整时，说明是否曾选中浏览器也不能补齐缺失步骤。

- `firstVisibleForeground` 是首次捕获到的前台状态。它无法证明系统自动激活了浏览器。`operatorReport` 单独记录操作人确认，工具没有原始按键记录。
- `ReadyForegroundNotObserved` 表示空白页可见但未观察到它持有前台。`ForegroundInterrupted` 表示途中前台转移。`InputDesktopUnverified` 表示无法确认输入桌面。不要推断其他应用身份或强制激活。
- `ButtonFocusNotObserved`、`MenuNotObserved`、`ReturnFocusNotObserved` 分别标出没有观察到的操作。保留原状态，不把漏采推断为程序缺陷。
- 退出码 0 只表示同一空白标签的按钮聚焦、真实菜单和回焦都已观察且得到本人确认。1 表示未完整确认，2 表示前置条件或核对失败。终端输出的 `ynx-operator-menu-v1` 始终带有 `unattendedSuite=NOT_RUN`，不要写成托管测试的 `result.json`。原 43 项、无人冷启动、无痕操作、安装和联网验收仍各自独立。

## QA49 导航与标签回归

在普通和无痕空白页分别输入未提交的草稿。浏览器取得前台后按 Ctrl+Shift+M 定位网络按钮，按 Ctrl+Shift+P 查看说明，再按 Esc。焦点应回到网络按钮，草稿和临时搜索引擎不变。再次打开说明，主动进入地址栏或按 Ctrl+Shift+M，再用说明中的关闭按钮，确认回到最后选中的控件。切到另一应用后不得夺回焦点。窗口被遮挡时保留原始结果，用户主动切回后的观察单独记录。

在有权使用键盘的独立 Windows 测试桌面上，确认当前浏览器已在前台。以下步骤只使用测试资料。

1. 打开新标签主页，准备期间按 Ctrl+L 编辑地址或按 Ctrl+Shift+E 选择引擎。网页组件就绪后确认焦点仍在所选控件，未提交的文字没有发出。
2. 从已打开的无痕标签再开一个无痕标签，准备期间在原标签编辑草稿或通过 Ctrl+K 选择仅本次使用的引擎。新标签准备好后应留在后台。切换到它，确认没有带入原稿。切回原标签，核对原输入和选择。
3. 在可控的测试页点击会新开标签的链接，目标出现前将焦点移至网络按钮或地址栏。原页应保持选中，手动选择新标签应能看到原目标。通过菜单恢复误关的普通标签后，再将焦点移到网络按钮，确认迟到的回调不会夺回焦点或重新提交网址。

若实际操作没有遇到等待窗口，记录未观察到该时序。控制器回归用可控的异步事件验证上述顺序，Windows 本机菜单和前台键盘仍须独立验收。

在受控测试站点让第一个请求等待重定向，点击停止。改用另一个引擎，在同一标签提交新的测试查询，输入尚未提交的草稿。打开再关闭一个空白标签，回到原标签。确认延迟到达的旧响应没有替换新搜索的加载状态、当前站点和草稿。核对本次搜索只将成功跳转后的最终页面写入普通历史。无痕回归使用独立的测试输入，关闭后核对普通记录未增加。若未观察到重叠回调，仅记录本轮实际操作。

原控制器另覆盖停止后跳转、普通和无痕搜索替换、旧拒绝与重复完成。它使用可控的 WebView2 事件，不能证明 Windows 已实测此时序，也不能据此判断网络请求是否已经发出。

运行原 `test-session-lifecycle.py`，其中的 WebView2 与 WPF 事件由离线控制器提供。文件读写只在临时测试目录。八个新用例覆盖来源到达后的标签、失败标题、标签查找范围、重复通知、渲染进程退出、切换时的状态保留，以及转址成功和 HTTP 403 两种情况的重启恢复。控件读写次数不能换算成浏览或加载耗时。

Windows 桌面回查应使用单独的临时测试资料。选择开始菜单中的 QA 49，确认浏览器处在前台。按原 Bing → IANA 验收流程操作，在网页加载时核对活动标签、地址和站点指示。查看标签时，输入未提交的草稿再切到别的标签并返回。若网页发生跳转，以 WebView2 当前已报告的主机名为准。只在成功完成后核对最终标题和重启恢复的地址。遇到站点或系统拒绝要保留原结果，不要补发请求。使用原同机配对流程比较延迟，并单独标注各阶段是否处在前台。
