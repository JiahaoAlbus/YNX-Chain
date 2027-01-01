"""Check the actual installed ZIP payload in a fresh local directory.

Default checks use only the launcher itself. The optional desktop run needs
all explicit, verified runtime and reviewed guest inputs and never captures the host.
"""
import argparse
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import zipfile

spec = importlib.util.spec_from_file_location("ynx_prepare", Path(__file__).resolve().parents[1] / "prepare.py")
kit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kit)


def metadata(folder, rid, approved):
    kit.plain(folder, True)
    kit.require(re.fullmatch("[0-9a-f]{64}", approved), "Supply the SHA-256 from the approved build.")
    receipt = kit.plain(folder / "PACKAGE.json")
    kit.require(receipt.stat().st_size <= (1 << 20), "Oversize package record.")
    info = json.loads(receipt.read_bytes())
    filename = f"YNX-Browser-VM-{kit.VERSION}-{rid}.zip"
    kit.require(info["launcher"] == kit.VERSION and info["rid"] == rid and info["filename"] == filename and
                info["sha256"] == approved and info["qemuIncluded"] is False and info["sealedGuestIncluded"] is False,
                "Unexpected release metadata.")
    catalog = kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA)
    releases = kit.reviewed_guests(catalog)
    kit.require(info["guest"] == catalog["guest"] and info["requiredOfflineMedia"] == releases[max(releases)] and
                info["supportedGuestMedia"] == releases and
                info["toolSource"] == catalog["winget"]["packages"][rid][0] and
                info["privacyRoutesVerified"] is False and info["windowsGuestBootVerified"] is False,
                "Guest, host tools or acceptance status do not match this QA kit.")
    package = kit.plain(folder / filename)
    if os.name == "nt":
        # This harness is for a known local build. Never strip a download
        # zone by automatically unpacking a marked archive.
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        read_stream = kernel.CreateFileW
        read_stream.argtypes = [ctypes.c_wchar_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_void_p,
                                ctypes.c_ulong, ctypes.c_ulong, ctypes.c_void_p]
        read_stream.restype = ctypes.c_void_p
        handle = read_stream(str(package) + ":Zone.Identifier", 0, 7, None, 3, 0, None)
        if handle != ctypes.c_void_p(-1).value:
            kernel.CloseHandle(ctypes.c_void_p(handle))
            raise ValueError("Use the normal Windows approval path for a marked archive.")
        kit.require(ctypes.get_last_error() == 2, "The archive zone could not be verified.")
    kit.require(package.stat().st_size <= 200 << 20 and kit.sha(package) == approved, "Installer ZIP changed.")
    return package, info["files"]


def entry_names(archive, expected):
    files = archive.infolist()
    required = {"YNXBrowser.VM.exe", "YNXBrowser.VM.dll", "YNXBrowser.VM.deps.json",
                "YNXBrowser.VM.runtimeconfig.json", "createdump.exe", "hostfxr.dll", "hostpolicy.dll", "coreclr.dll",
                "LICENSE.TXT", "THIRD-PARTY-NOTICES.TXT", *kit.EXTRAS}
    kit.require(isinstance(expected, dict) and len(files) == len(expected) == 191 and
                required <= set(expected) and {f.filename for f in files} == set(expected) and
                len(set(name.lower() for name in expected)) == len(files), "Payload list mismatch.")
    kit.require(sum(f.file_size for f in files) <= 240 << 20, "Unexpected launcher payload size.")
    reserved = {"CON", "PRN", "AUX", "NUL", *[f"{stem}{n}" for stem in ("COM", "LPT") for n in range(10)]}
    for item in files:
        name = item.filename
        kit.require(re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,170}", name) and ".." not in name and
                    name.split(".")[0].upper() not in reserved and
                    (name in required or name.lower().endswith(".dll")) and not item.is_dir() and
                    not stat.S_ISLNK(item.external_attr >> 16) and not item.flag_bits & 1 and
                    re.fullmatch("[0-9a-f]{64}", expected[name]), "Unsupported entry.")
    return files


def install(package, expected, approved, dest, rid):
    with package.open("rb") as raw:
        digest = hashlib.sha256()
        for part in iter(lambda: raw.read(1 << 20), b""):
            digest.update(part)
        kit.require(digest.hexdigest() == approved, "Changed ZIP before extraction.")
        raw.seek(0)
        with zipfile.ZipFile(raw) as archive:
            files = entry_names(archive, expected)
            kit.fresh(dest)
            for item in files:
                path = dest / item.filename
                with archive.open(item) as source, path.open("xb") as out:
                    shutil.copyfileobj(source, out)
                kit.require(kit.sha(path) == expected[item.filename], "Installed payload mismatch.")
    launcher = dest / "YNXBrowser.VM.exe"
    kit.require(kit.pe_arch(launcher) == kit.MACHINE[rid] == kit.pe_arch(dest / "coreclr.dll"),
                "Incorrect runtime architecture.")
    return launcher


def clean_env(work):
    buf = ctypes.create_unicode_buffer(32768)
    length = ctypes.windll.kernel32.GetWindowsDirectoryW(buf, len(buf))
    kit.require(0 < length < len(buf), "Cannot locate Windows.")
    windows = kit.plain(Path(buf.value), True)
    return {"SystemRoot": str(windows), "WINDIR": str(windows), "PATH": str(windows / "System32"),
            "TEMP": str(work), "TMP": str(work), "USERPROFILE": str(work), "APPDATA": str(work),
            "LOCALAPPDATA": str(work), "DOTNET_EnableDiagnostics": "0", "DOTNET_CLI_TELEMETRY_OPTOUT": "1"}


def invoke(exe, work, args, expected=0, timeout=45):
    proc = subprocess.run([exe, *args], cwd=exe.parent, shell=False, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout,
                          creationflags=subprocess.CREATE_NO_WINDOW, env=clean_env(work))
    kit.require(proc.returncode == expected, "Installed launcher failed during " + args[0] + ".")
    return proc


def self_check(exe, work, rid, approved, expected):
    result = json.loads(invoke(exe, work, ["self-check"]).stdout)
    arch = "Arm64" if rid == "win-arm64" else "X64"
    catalog = kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA)
    releases = kit.reviewed_guests(catalog)
    route = result.get("localRouteState")
    kit.require(route in ("up", "no-route", "changed", "suspended"), "Native route observation failed.")
    kit.require(result == dict(schema="ynx-windows-vm-self-v1", guest=catalog["guest"], architecture=arch,
                               supportedGuests=sorted({item["guestVersion"] for item in releases.values()}),
                               supportedReleases=sorted(releases), localRouteState=route,
                               launcherSHA256=expected["YNXBrowser.VM.exe"], nativePathObservation=True,
                               launchedQemu=False, networkRequested=False), "Invalid self-check receipt.")
    bad = work / "wrong media, 资料.json"
    bad.write_bytes(b"{}")
    failure = invoke(exe, work, ["verify", "--record", bad, "--image", bad, "--template", bad], expected=1)
    kit.require(b"sealed input verification" in failure.stderr, "Invalid input was not rejected at the expected stage.")
    # Neither malformed media nor a missing opt-in may reach setup,
    # the user profile, TCG, or Windows program discovery.
    for name in ("verify", "install"):
        failure = invoke(exe, work, [name, "--bundle", bad], expected=1)
        kit.require(b"offline archive verification" in failure.stderr and
                    b"No disk was installed" in failure.stderr, "Bad archive reached an unexpected stage.")
    # Incorrect local files bearing the published name are not installers.
    # Exercise both native entry points without a VM or writable user profile.
    for version in ("81.33.1.1", "81.34.1.1", "81.35.1.1", "81.36.1.1", "81.37.1.1", "81.38.1.1", "81.39.1.1", "81.40.1.1"):
        wrapper = releases[version]["debianInstaller"]
        forged_name = work / wrapper["name"]
        forged_name.write_bytes(b"!<arch>\n")
        for name in ("verify", "install"):
            failure = invoke(exe, work, [name, "--bundle", forged_name, "--expect-release", version], expected=1)
            kit.require(b"offline archive verification" in failure.stderr, "Debian name alone must not authorize import.")
    approved_installer = catalog["winget"]["packages"][rid][0]
    source = invoke(exe, work, ["qemu-source"]).stdout
    kit.require(all(approved_installer[key].encode("ascii") in source for key in ("url", "sha256", "sha512")),
                "Native QEMU supply information mismatch.")
    failure = invoke(exe, work, ["verify-qemu", "--installer", bad], expected=1)
    kit.require(b"QEMU installer digest" in failure.stderr and b"Nothing was installed" in failure.stderr,
                "An unapproved tool installer was accepted.")
    failure = invoke(exe, work, ["open", "--qemu-dir", work], expected=2)
    kit.require(b"explicit --allow-tcg" in failure.stderr, "An unapproved TCG start was accepted.")
    kit.write(work / "installed.json", dict(packageSHA256=approved, rid=rid, installedFiles=len(expected),
                                           nativeCheck=result, invalidReceiptRejected=True, invalidArchiveRejected=True,
                                           missingConsentRejected=True, invalidInstallerRejected=True, desktopTested=False))
    print("PASS installed ZIP native launcher, path observer and invalid media refusal", rid, route, flush=True)


def desktop(exe, work, options):
    output = work / "offline-guest"
    releases = kit.reviewed_guests(kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA))
    expected = kit.resolve_release(releases, options.expect_guest)
    revision = expected
    if options.record is not None:
        record = kit.plain(options.record)
        kit.require(record.stat().st_size <= 1 << 20, "Unexpected detached record size.")
        pin = releases[expected]
        record_hash = kit.sha(record)
        if record_hash != pin["toolReleaseSHA256"]:
            if record_hash != pin["sourceBuildRecordSHA256"]:
                legacy = json.loads(record.read_bytes())
                kit.require(pin["guestVersion"] == "81.19" and legacy.get("imageSHA256") == pin["imageSHA256"] and
                            legacy.get("debSHA256") == pin["applicationDebSHA256"], "Unexpected detached guest record.")
            revision = None  # Build.json or image.json proves guest identity, not packaging.
    # The owned diagnostic has internal deadlines and a guest shutdown path.
    # Do not terminate its supervisor at an arbitrary outer timeout.
    args = ["desktop", "--output", output, "--allow-tcg", "--qemu-dir", options.qemu_dir]
    if options.firmware_code is not None:
        args += ["--firmware-code", options.firmware_code, "--firmware-vars", options.firmware_vars]
    if options.bundle is not None:
        args += ["--bundle", options.bundle, "--expect-release", expected]
    else:
        args += ["--record", options.record, "--image", options.image, "--template", options.template]
    invoke(exe, work, args, timeout=None)
    receipt = json.loads(kit.plain(output / "desktop.json").read_bytes())
    kit.require(receipt["schema"] == "ynx-vm-guest-desktop-v1" and receipt["guest"] == releases[expected]["guestVersion"] and
                receipt["guestRelease"] == revision and receipt["systemPciSlot"] == 7 and
                receipt["imageSHA256"] == releases[expected]["imageSHA256"] and
                receipt["templateSHA256"] == releases[expected]["templateSHA256"] and
                receipt["systemBootIndex"] == 1 and
                receipt["exitCode"] == 0 and receipt["shutdownObserved"] is True and
                all(receipt[name] is False for name in ("hostDisplay", "guestNetwork", "productionProfile",
                                                        "torTested", "nymTested")), "Invalid guest result.")
    last = 0
    expected_frames = desktop_frames(receipt["guest"])
    kit.require(set(receipt["frames"]) == set(expected_frames), "Unexpected guest screen sequence.")
    for name in expected_frames:
        item = receipt["frames"][name]
        kit.require(0 <= last <= item["firstObservedMs"] < item["confirmedMs"] and
                    kit.sha(output / (name + ".ppm")) == item["guestPpmSHA256"], "Missing or invalid guest frame.")
        last = item["confirmedMs"]
    print("PASS detached guest first standard frame, picker, returned standard and guest shutdown.",
          "First observed ms", receipt["frames"]["first-standard"]["firstObservedMs"])


def desktop_frames(guest):
    screens = ("first-standard", "window-picker", "returned-standard")
    return ("startup-picker", *screens) if guest in ("81.27", "81.28", "81.29", "81.30", "81.31", "81.32", "81.33", "81.34", "81.35", "81.36", "81.37", "81.38", "81.39", "81.40") else screens


def picker_radio_id(releases, selected):
    # Same ordinal order as GuestRelease.All and NativeSetupDialogs; name only,
    # never authority to import a different archive or start a guest.
    kit.require(type(selected) is str and selected in releases, "Select an exact reviewed dialog release.")
    return 1000 + sorted(releases).index(selected)


def picker_steps(releases, selected):
    """Native radio IDs don't change when the newest-first catalog is paged."""
    index = picker_radio_id(releases, selected) - 1000
    if index == len(releases) - 1:
        return []  # Fresh-user page always contains the current release.
    total = (len(releases) + 5) // 6
    page = 1 + (len(releases) - 1 - index) // 6
    steps = [(201, 1)] + [(205, number) for number in range(2, page + 1)]
    if index == 0 and page > 1:
        # Return once via Previous, without selecting any version, before
        # verifying the oldest dialog still opens the exact expected archive.
        steps.extend(((204, page - 1), (205, page)))
    return [(button, f"YNX Browser VM · Windows QA32 · 所有版本 ({number}/{total})")
            for button, number in steps]


def installed_picker(exe, work):
    """Disposable CI only. Exercise exactly the published EXE and cancel before selecting any file."""
    import time
    from ctypes import wintypes as w

    kit.require(os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted" and
                os.environ.get("YNX_WINDOWS_QA_DISPOSABLE") == "1", "Requires a disposable hosted desktop.")
    u = ctypes.WinDLL("user32", use_last_error=True)
    enum_proc = ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    u.EnumWindows.argtypes = [enum_proc, w.LPARAM]
    u.IsWindowVisible.argtypes = [w.HWND]
    u.GetWindowThreadProcessId.argtypes = [w.HWND, ctypes.POINTER(w.DWORD)]
    u.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, ctypes.c_int]
    u.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]

    def owns(hwnd):
        pid = w.DWORD()
        return (child.poll() is None and u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid)) and
                pid.value == child.pid and u.IsWindowVisible(hwnd))

    def visible(label, diagnostic):
        found = []

        @enum_proc
        def inspect(hwnd, unused):
            if owns(hwnd):
                title = ctypes.create_unicode_buffer(160)
                if u.GetWindowTextW(hwnd, title, len(title)) and title.value == label:
                    found.append(hwnd)
            return True

        end = time.monotonic() + 18
        while child.poll() is None and time.monotonic() < end:
            kit.require(u.EnumWindows(inspect, 0), "Cannot enumerate launcher windows.")
            if found:
                kit.require(len(found) == 1, "Ambiguous launcher dialog.")
                return found[0]
            time.sleep(.15)
        raise ValueError("Missing installed " + diagnostic + " dialog.")

    def post(window, message, parameter):
        kit.require(owns(window) and u.PostMessageW(window, message, parameter, 0),
                    "Lost the installed launcher dialog.")

    # No global keystrokes, screenshot, shell, synthetic approval or storage import.
    # Known-folder APIs expand USERPROFILE. Merely setting LOCALAPPDATA
    # cannot stand in for an existing AppData\Local on a fresh machine.
    profile = work / "Profile"
    local, roaming = (profile / "AppData" / x for x in ("Local", "Roaming"))
    for folder in (local, roaming, profile / "Desktop", profile / "Documents"):
        folder.mkdir(parents=True)
    env = dict(clean_env(work), USERPROFILE=str(profile), APPDATA=str(roaming), LOCALAPPDATA=str(local))
    releases = kit.reviewed_guests(kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA))
    # Keep every original import-cancellation observation and exercise the
    # read-only button separately on both current and older reviewed releases.
    actions = [(key, False) for key in (None, "file-first", *sorted(releases))]
    actions.extend((key, True) for key in ("81.40.1.1", "81.39.1.1", "81.38.1.1", "81.37.1.1", "81.36.1.1", "81.35.1.1", "81.34.1.1", "81.33.1.1", "81.32.1.1"))
    for selected, verify_only in actions:
        args = [] if selected is None else ["gui"]
        child = subprocess.Popen([str(exe), *args], cwd=work, stdin=subprocess.DEVNULL,
                                 env=env, creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            picker = visible("YNX Browser VM · Windows QA32", "version")
            if selected == "file-first":
                # Follow the normal explicit import action without selecting a
                # radio or reading any filenames. Cancel only our own dialog.
                post(picker, 0x400 + 102, 206)
                chooser = visible("选择原始 Linux 离线包（不要解压）", "file-first import")
                post(chooser, 0x10, 0)
            elif selected is not None:
                for button, expected_title in picker_steps(releases, selected):
                    post(picker, 0x400 + 102, button)
                    picker = visible(expected_title, "reviewed versions")
                post(picker, 0x400 + 110, picker_radio_id(releases, selected))  # TDM_CLICK_RADIO_BUTTON
                post(picker, 0x400 + 102, 203 if verify_only else 200)  # Verify only or Continue
                title = ("仅核验 " if verify_only else "选择 ") + selected + " 原始离线包（不要解压）"
                chooser = visible(title, "read-only archive" if verify_only else "offline archive")
                post(chooser, 0x10, 0)           # WM_CLOSE leaves file selection empty
            else:
                post(picker, 0x400 + 102, 2)     # Cancel from the double-click entry
            kit.require(child.wait(timeout=10) == 0, "Launcher cancellation did not exit cleanly.")
        finally:
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=5)
    kit.require(not (local / "YNXBrowserVM").exists(), "Cancellation wrote user data.")
    print("PASS installed Windows QA32 version selection, file-first import, versioned import and read-only picker cancellations. No guest started.")


def valid_inputs(args):
    media = sum(p is not None for p in (args.record, args.image, args.template))
    firmware = sum(p is not None for p in (args.firmware_code, args.firmware_vars))
    if not args.desktop:
        return (not args.allow_tcg and not media and not firmware and
                args.bundle is None and args.qemu_dir is None)
    return (args.allow_tcg and args.qemu_dir is not None and firmware in (0, 2) and
            (media == 3 if args.bundle is None else media == 0))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kit", required=True, type=Path)
    parser.add_argument("--sha256", required=True, type=str.lower)
    parser.add_argument("--rid", required=True, choices=kit.MACHINE)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--dialogs", action="store_true")
    parser.add_argument("--desktop", action="store_true")
    parser.add_argument("--expect-guest")
    parser.add_argument("--allow-tcg", action="store_true")
    for name in ("bundle", "record", "image", "template", "qemu-dir", "firmware-code", "firmware-vars"):
        parser.add_argument("--" + name, type=Path)
    args = parser.parse_args()
    if sys.platform != "win32":
        parser.error("Use the native Windows host.")
    if not valid_inputs(args) or (args.expect_guest is not None and not args.desktop):
        parser.error("Desktop verification requires --allow-tcg, --qemu-dir and one complete sealed input set.")
    package, files = metadata(args.kit, args.rid, args.sha256)
    work = kit.fresh(args.output)
    exe = install(package, files, args.sha256, work / "YNX VM, 本机检查", args.rid)
    self_check(exe, work, args.rid, args.sha256, files)
    if args.dialogs:
        installed_picker(exe, work)
    if args.desktop:
        desktop(exe, work, args)


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, TypeError, subprocess.TimeoutExpired, zipfile.BadZipFile) as error:
        detail = str(error) if isinstance(error, ValueError) else type(error).__name__
        sys.exit("Installed kit check failed. " + detail)
