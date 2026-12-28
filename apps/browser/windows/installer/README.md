# Windows QA 27 packaging

Use a fresh local output directory outside the source tree. From the installer source directory on an authorized Windows QA machine, run the following commands with .NET SDK 8.0.428 and Python 3.

```powershell
$root = Join-Path $env:RUNNER_TEMP 'ynx-win'
python -B build_qa.py --rid win-x64 --output $root --include-ui
```

Use `win-arm64` for a native ARM64 build. The normal entry point downloads the pinned NuGet files for the selected architecture, verifies SHA-512 and signatures, and calls the existing VM QA17 packager with the same feed. No launcher executable, guest image or external ZIP argument is accepted. Builds require the reviewed browser, VM and Linux search sources in their original relative locations.

- `launcher/kit` contains the complete standalone VM ZIP and its original `PACKAGE.json`. Run the standalone VM checks on this exact kit. Do not build a second launcher for the same release.
- `browser/RouteVM.Pins.json` is generated only in the isolated browser source copy. The browser embeds the launcher version, RID and full flat file-to-SHA-256 map. Keep this resource with its build. A .NET runtime, source, signed-feed, architecture, guest catalog or archive mismatch stops packaging.
- `seal` contains the combined ZIP, `PACKAGE.json` and `SOURCE.json`. The `routeVM.sha256` field identifies the standalone ZIP from the same run. The `routeVM.pinsSHA256` field identifies the browser resource. The outer manifest lists the launcher files under `RouteVM/`. The launcher has its own complete runtime and notices. QEMU, firmware, VM profiles and Linux guest media are separate.
- `routeVM.requiredOfflineMedia` in both records gives the reviewed 81.33.1.1 archive identity. Compare it with the same kit's `PACKAGE.json` and the independently provided Linux tar SHA-256. The catalog retains the original 81.32.1.1 entry for explicit reuse. An installer readback does not verify a boot or either privacy route.
- `extracted` is the verified readback for the normal Windows installation tests. The embedded installer inventory covers the application and all 191 VM QA17 files. The installer verifies staging, moves it to a new current-user folder without replacement, then verifies the installed files and exact launcher folder before creating the [Windows Shell Link](https://learn.microsoft.com/windows/win32/shell/links). An existing folder or shortcut is preserved. Failed copies leave staging for diagnosis. A failed installed check creates no shortcut. A shortcut failure leaves verified files in place.

Run `Install-YNXBrowserQA.exe` only after checking the full archive against an independent SHA-256 and following Windows application policy. This unsigned internal QA build cannot establish publisher identity through its own hashes. The installer does not elevate, register protocols, start an application, fetch runtime tools, change profiles or update a previous installation.

## Installed observations

On the disposable Windows runner the existing install step still returns the exit code from `NativeUi.dll`. The next step reads that run's `observations/result.json`, even after a failure. To repeat only that readback on the same runner, use the following command from this directory with the matching RID and GitHub commit.

```powershell
python -IB ../tests/read-installed.py --root $root --rid win-x64 --commit $env:GITHUB_SHA
```

The reader checks QA27, probe `qa27-editor-ownership-1`, the combined ZIP, the installer inventory, the launcher and the probe binary. A full pass requires all 40 ordinary stages. If the foreground remains external, the probe can use verified controls in its own window to check local search after the mode test has safely restored the ordinary tab. In that case `ynxSearchKeyboardFocus` and `nativeNarrowModeAndEngine` stay untested and the run stays incomplete. The separate `ynxSearchReference` step requires the actual HTTPS document and a single committed visit. No browser profile or desktop capture is needed by the reader.

The final compact-window check uses a new private tab and verifies that the ordinary engine and page survive its closure. It confirms the Ctrl+Shift+M binding, acquires and reads actual button focus, directs Enter and Escape to verified foreground controls, then reads the returned focus without correcting it. The physical Ctrl+Shift+M and Ctrl+Shift+E chords need a separate keyboard check on an active Windows desktop. The controller cases exercise their handlers offline.

The installed mode-menu check reads both native text fields after Escape returns focus to the network button. It requires a verified private draft and then the restored ordinary draft. Both fields must be editable. The report records separate field states without the entered text, alongside the two boolean observations `modePrivateEditorsReady` and `modeOrdinaryEditorsRestored` for this check. The controller tests cover the waiting period and failure paths that the live run cannot time reliably.

The QA27 installer uses a new directory and Start menu link. Its isolated payload checks keep a QA26 marker in place, exercise both RID names and reject the previous manifest. Runtime checks still require the exact VM-QA17 kit bundled with this build and the original Linux 81.33.1.1 media.

## Offline checks

```powershell
python -IB test-route-vm.py
python -IB test-payload.py --output (Join-Path $env:RUNNER_TEMP 'ynx-qa27-copy-check')
```

These checks use synthetic files and an isolated .NET 8 console project. Windows user consent, shortcut creation, the installed program and the VM menu require the real Windows QA run. The menu opens a separate launcher. Only a verified, explicitly started guest can test Tor or Nym. Respect all Windows policy denials.
