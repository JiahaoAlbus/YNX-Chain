# Windows QA 21 packaging

Use a fresh local output directory outside the source tree. From the installer source directory on an authorized Windows QA machine, run the following commands with .NET SDK 8.0.428 and Python 3.

```powershell
$root = Join-Path $env:RUNNER_TEMP 'ynx-win'
python -B build_qa.py --rid win-x64 --output $root --include-ui
```

Use `win-arm64` for a native ARM64 build. The normal entry point downloads the pinned NuGet files for the selected architecture, verifies SHA-512 and signatures, and calls the existing VM QA13 packager with the same feed. No launcher executable, guest image or external ZIP argument is accepted. Builds require the reviewed browser, VM and Linux search sources in their original relative locations.

- `launcher/kit` contains the complete standalone VM ZIP and its original `PACKAGE.json`. Run the standalone VM checks on this exact kit. Do not build a second launcher for the same release.
- `browser/RouteVM.Pins.json` is generated only in the isolated browser source copy. The browser embeds the launcher version, RID and full flat file-to-SHA-256 map. Keep this resource with its build. A .NET runtime, source, signed-feed, architecture, guest catalog or archive mismatch stops packaging.
- `seal` contains the combined ZIP, `PACKAGE.json` and `SOURCE.json`. The `routeVM.sha256` field identifies the standalone ZIP from the same run. The `routeVM.pinsSHA256` field identifies the browser resource. The outer manifest lists the launcher files under `RouteVM/`. The launcher has its own complete runtime and notices. QEMU, firmware, VM profiles and Linux guest media are separate.
- `extracted` is the verified readback for the normal Windows installation tests. The embedded installer inventory covers the application and all 191 VM QA13 files. The installer verifies staging, moves it to a new current-user folder without replacement, then verifies the installed files and exact launcher folder before creating the [Windows Shell Link](https://learn.microsoft.com/windows/win32/shell/links). An existing folder or shortcut is preserved. Failed copies leave staging for diagnosis. A failed installed check creates no shortcut. A shortcut failure leaves verified files in place.

Run `Install-YNXBrowserQA.exe` only after checking the full archive against an independent SHA-256 and following Windows application policy. This unsigned internal QA build cannot establish publisher identity through its own hashes. The installer does not elevate, register protocols, start an application, fetch runtime tools, change profiles or update a previous installation.

## Offline checks

```powershell
python -IB test-route-vm.py
python -IB test-payload.py --output (Join-Path $env:RUNNER_TEMP 'ynx-qa21-copy-check')
```

These checks use synthetic files and an isolated .NET 8 console project. Windows user consent, shortcut creation, the installed program and the VM menu require the real Windows QA run. The menu opens a separate launcher. Only a verified, explicitly started guest can test Tor or Nym. Respect all Windows policy denials.
