# Windows QA 49 packaging

Use a fresh local output directory outside the source tree. From the installer source directory on an authorized Windows QA machine, run the following commands with .NET SDK 8.0.428 and Python 3.

```powershell
$root = Join-Path $env:RUNNER_TEMP 'ynx-win'
python -B build_qa.py --rid win-x64 --output $root --include-ui
```

Use `win-arm64` for a native ARM64 build. The normal entry point downloads the pinned NuGet files for the selected architecture, verifies SHA-512 and signatures, and calls the existing VM QA30 packager with the same feed. No launcher executable, guest image or external ZIP argument is accepted. Builds require the reviewed browser, VM and Linux search sources in their original relative locations.

- `launcher/kit` contains the complete standalone VM ZIP and its original `PACKAGE.json`. Run the standalone VM checks on this exact kit. Do not build a second launcher for the same release.
- `browser/RouteVM.Pins.json` is generated only in the isolated browser source copy. The browser embeds the launcher version, RID and full flat file-to-SHA-256 map. Keep this resource with its build. A .NET runtime, source, signed-feed, architecture, guest catalog or archive mismatch stops packaging.
- `seal` contains the combined ZIP, `PACKAGE.json` and `SOURCE.json`. The `routeVM.sha256` field identifies the standalone ZIP from the same run. The `routeVM.pinsSHA256` field identifies the browser resource. The outer manifest lists the launcher files under `RouteVM/`. The launcher has its own complete runtime and notices. QEMU, firmware, VM profiles and Linux guest media are separate.
- `routeVM.requiredOfflineMedia` in both records lists two alternatives for 81.40.1.1. Use the original Linux package `ynx-browser-vm-qa_81.40.1.1-1_all.deb` if you already have it, or `YNX-Browser-Linux-Offline-81.40.1.1.tar`. Leave the file intact. Check the chosen file against an independent SHA-256. The launcher reads the guest payload without running Debian installation scripts. 81.39.1.1, 81.38.1.1, 81.37.1.1, 81.36.1.1, 81.35.1.1, 81.34.1.1 and 81.33.1.1 retain both packaging options. Earlier releases require their original tar archives.
- The launcher manifest's `supportedGuestMedia["81.40.1.1"]` and `requiredOfflineMedia` must match the same reviewed record in the browser and its source receipt. The tar uses `archive`, `bytes` and `archiveSHA256`. The optional source uses `debianInstaller.name`, `bytes`, `sha256` and `dataTarOffset`. Both sets of metadata are mandatory. Neither guest file belongs inside the Windows payload.
- `extracted` is the verified readback for the normal Windows installation tests. The embedded installer inventory covers the application and all 191 VM QA30 files. The installer verifies staging, moves it to a new current-user folder without replacement, then verifies the installed files and exact launcher folder before creating the [Windows Shell Link](https://learn.microsoft.com/windows/win32/shell/links). An existing folder or shortcut is preserved. Failed copies leave staging for diagnosis. A failed installed check creates no shortcut. A shortcut failure leaves verified files in place.

Run `Install-YNXBrowserQA.exe` only after checking the full archive against an independent SHA-256 and following Windows application policy. This unsigned internal QA build cannot establish publisher identity through its own hashes. The installer does not elevate, register protocols, start an application, fetch runtime tools, change profiles or update a previous installation.

## Installed observations

On the disposable Windows runner the existing install step still returns the exit code from `NativeUi.dll`. The next step reads that run's `observations/result.json`, even after a failure. To repeat only that readback on the same runner, use the following command from this directory with the matching RID and GitHub commit.

```powershell
python -IB ../tests/read-installed.py --root $root --rid win-x64 --commit $env:GITHUB_SHA
```

The reader checks QA49, probe `qa49-live-source-1`, the combined ZIP, the installer inventory, the launcher and the probe binary. A full pass requires all 43 stages, including the independent installed-file check, cancellation from the read-only media picker and restoration of an onion draft after closing the launcher. If the foreground remains external, the probe can use verified controls in its own window to check local search after the mode test has safely restored the ordinary tab. In that case `ynxSearchKeyboardFocus` and `nativeNarrowModeAndEngine` stay untested and the run stays incomplete. The separate `ynxSearchReference` step requires the actual HTTPS document and a single committed visit. No browser profile or desktop capture is needed by the reader.

The final compact-window check uses a new private tab and verifies that the ordinary engine and page survive its closure. It confirms the Ctrl+Shift+M binding, acquires and reads actual button focus, directs Enter and Escape to verified foreground controls, then reads the returned focus without correcting it. The physical Ctrl+Shift+M and Ctrl+Shift+E chords need a separate keyboard check on an active Windows desktop. The controller cases exercise their handlers offline.

The installed mode-menu check reads both native text fields after Escape returns focus to the network button. It requires a verified private draft and then the restored ordinary draft. Both fields must be editable. The report records separate field states without the entered text, alongside the two boolean observations `modePrivateEditorsReady` and `modeOrdinaryEditorsRestored` for this check. The controller tests cover the waiting period and failure paths that the live run cannot time reliably.

Before creating files the QA49 installer requires its process architecture to match the native x64 or ARM64 Windows system. A mismatch stops setup and identifies the correct ZIP. Existing installations, profiles and shortcuts remain in place. The QA49 installer checks both destination names before consent and again before copying. A file or a directory at either location stops setup. The final moves still refuse overwrites. Its isolated payload checks preserve QA30, QA30, QA31, QA32, QA33, QA34, QA35, QA36, QA37, QA38, QA39, QA40, QA41, QA42, QA43, QA44, QA45, QA46, QA47 and QA48 markers, exercise both RID names and reject earlier manifests. The UI probe checks the two media options in the installer notice, both read-only guides and the launcher's version picker. It cancels the file chooser without inspecting shell entries or selecting a file. This does not demonstrate an import, a guest boot or either privacy route. VM use still requires the bundled VM-QA30, a verified QEMU runtime and firmware, and user consent.

## Offline checks

```powershell
python -IB test-route-vm.py
python -IB test-payload.py --output (Join-Path $env:RUNNER_TEMP 'ynx-qa49-copy-check')
```

These checks use synthetic files and an isolated .NET 8 console project. Windows user consent, shortcut creation, the installed program and the VM menu require the real Windows QA run. The menu opens a separate launcher. Only a verified, explicitly started guest can test Tor or Nym. Respect all Windows policy denials.
