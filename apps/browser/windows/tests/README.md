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


## QA9 独立 VM 只读入口与中文状态

新增菜单 `VmGuide` 和 Ctrl+Shift+P 仅显示固定的 VM-QA6 文件名、同版校验边界及81.21.1.1 与已有 81.20.1.1 使用步骤，不查找或执行程序，不接收页面/查询参数。原 Mode、Address、Identity、Security 等 AutomationId 保留；普通/无痕身份及常见状态以实际中文文本断言。Ctrl+Shift+N、引擎和原数据合同保留。

`test-vm-guide-contract.py --output <new-dir>` 是纯 Python 的源合同/对比度检查，不编译、不联网、不开 GUI。它检查只读方法、菜单/键盘接线、精确架构包名、VM 版本、保护说明和常用文字对比度。它不能证明 C# 编译或实际 WPF/键盘/系统提示。

原 lifecycle 入口增加三项实际处理器回归（显式 WPF/WebView2 替身）：普通草稿不进入说明、不新建控制器或导航，私密快捷键不改变资料，以及关窗后不再弹出说明。原 Windows UIA 添加 `nativeVmEntryGuide`，从本进程 MoreMenu 打开原生说明，核完整文件名及边界、确认返回后页面/模式/标签未变；不打开 VM。它和已同步的中文状态断言须由同版 Windows 构建实跑，本轮未在本机编译或执行。
