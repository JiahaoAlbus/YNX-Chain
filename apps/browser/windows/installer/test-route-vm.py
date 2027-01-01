"""Offline contract checks. Only synthetic data, no executable launch or package download."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import stat
import tempfile
import unittest
import warnings
import zipfile

here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("ynx_win_package", here / "package.py")
package = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package)
vm = package.vm
kit = vm.kit
spec = importlib.util.spec_from_file_location("ynx_win_reader", here.parent / "tests/read-installed.py")
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)


def sha(data):
    return hashlib.sha256(data).hexdigest()


class RouteVM(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def test_same_run_receipt_and_embedded_inventory(self):
        supply = kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA)
        releases = kit.reviewed_guests(supply)
        feed = kit.manifest(here / "nuget-versions.json", kit.NUGET_SHA)
        inputs = {n: kit.sha(kit.HERE / n) for n in (*kit.PROGRAM, *kit.EXTRAS)}
        for rid in ("win-x64", "win-arm64"):
            root = self.root / rid
            folder = root / "launcher/kit"
            folder.mkdir(parents=True)
            (root / "browser").mkdir()
            name = vm.filename(rid)
            entries = {n: inputs[n] for n in kit.EXTRAS}
            entries.update({n: sha(n.encode()) for n in vm.APP})
            entries.update({f"Runtime{i}.dll": sha(str(i).encode()) for i in range(191 - len(entries))})
            # Only the receipt and its digest are under test in this case.
            raw = b"non-executable digest fixture"
            (folder / name).write_bytes(raw)
            body = dict(launcher=vm.VERSION, filename=name, rid=rid, sha256=sha(raw), sdk=kit.SDK,
                        inputs=inputs, preparerSHA256=kit.sha(kit.HERE / "prepare.py"),
                        nupkg={k + ".8.0.34.nupkg": v["sha512"] for k, v in feed.items() if k.endswith(rid)},
                        files=entries, qemuIncluded=False, sealedGuestIncluded=False, signedByPublisher=False,
                        windowsGuestBootVerified=False, privacyRoutesVerified=False, guest=supply["guest"],
                        hostStatus="experimental" if rid == "win-arm64" else "primary QA target",
                        supportedGuestMedia=releases, requiredOfflineMedia=releases[max(releases)],
                        toolSource=supply["winget"]["packages"][rid][0])
            manifest = folder / "PACKAGE.json"
            package.write(manifest, body)
            info, archive = vm.receipt(root, rid, sha(raw))
            self.assertEqual(archive, folder / name)
            self.assertEqual(info["requiredOfflineMedia"]["version"], "81.40.1.1")
            self.assertEqual(name, f"YNX-Browser-VM-0.4.3-windows-vm-qa32-{rid}.zip")
            self.assertEqual(info["supportedGuestMedia"]["81.31.1.1"], releases["81.31.1.1"])
            self.assertEqual(info["supportedGuestMedia"]["81.32.1.1"], releases["81.32.1.1"])
            self.assertEqual(info["supportedGuestMedia"]["81.33.1.1"], releases["81.33.1.1"])
            self.assertEqual(info["supportedGuestMedia"]["81.34.1.1"], releases["81.34.1.1"])
            self.assertEqual(info["supportedGuestMedia"]["81.35.1.1"], releases["81.35.1.1"])
            self.assertEqual(info["supportedGuestMedia"]["81.36.1.1"], releases["81.36.1.1"])
            self.assertEqual(info["supportedGuestMedia"]["81.37.1.1"], releases["81.37.1.1"])
            self.assertEqual(info["supportedGuestMedia"]["81.38.1.1"], releases["81.38.1.1"])
            self.assertEqual(info["supportedGuestMedia"]["81.39.1.1"], releases["81.39.1.1"])
            pin = root / "browser" / vm.PINS
            package.write(pin, vm.pins(info))
            self.assertEqual(json.loads(pin.read_bytes()), dict(launcher=vm.VERSION, rid=rid, files=entries))
            marker = b"YNXBrowser.Windows.RouteVM.Pins.json"
            binding = vm.binding(root, marker + pin.read_bytes(), info)
            self.assertEqual(binding["pinsSHA256"], kit.sha(pin))
            self.assertEqual(binding["requiredOfflineMedia"], releases["81.40.1.1"])
            installed_catalog = {"RouteVM/supply.json": entries["supply.json"]}
            reader.check_media(rid, binding, installed_catalog, info)
            old = releases["81.32.1.1"]
            current = releases["81.40.1.1"]
            deb = current["debianInstaller"]
            labels = [deb["name"], current["archive"]]
            notice = (here / "Readme-Windows.txt").read_text(encoding="utf-8")
            self.assertTrue(all(s in notice for s in (*labels, deb["sha256"], current["archiveSHA256"])))
            package.check_media_notice(notice.encode("utf-16le"), current)
            for label in labels:
                with self.assertRaises(ValueError):
                    package.check_media_notice(notice.replace(label, "").encode("utf-16le"), current)
            self.assertEqual(deb, reader.DEBIAN_INSTALLER)
            self.assertEqual([v for v, row in releases.items() if "debianInstaller" in row], ["81.33.1.1", "81.34.1.1", "81.35.1.1", "81.36.1.1", "81.37.1.1", "81.38.1.1", "81.39.1.1", "81.40.1.1"])
            # A stale kit cannot remove the tar, advertise the Debian file
            # on another release or change the identity of either container.
            modified = [{k: v for k, v in current.items() if k != "debianInstaller"},
                        {k: v for k, v in current.items() if k != "archive"},
                        dict(current, archiveSHA256=deb["sha256"]), dict(current, profileSchema=True)]
            for field, value in (("name", "guest.deb"), ("sha256", current["archiveSHA256"]),
                                 ("bytes", deb["bytes"] + 1), ("dataTarOffset", deb["dataTarOffset"] + 1),
                                 ("dataTarOffset", float(deb["dataTarOffset"]))):
                modified.append(dict(current, debianInstaller={**deb, field: value}))
            changes = [{"launcher": "0.4.3-windows-vm-qa19"},
                       {"launcher": "0.4.3-windows-vm-qa18"},
                       {"launcher": "0.4.3-windows-vm-qa17"},
                       {"supportedGuestMedia": {**releases, old["version"]: dict(old, debianInstaller=deb)}}]
            changes.extend([
                {"requiredOfflineMedia": releases["81.33.1.1"]},
                {"supportedGuestMedia": {**releases, "81.33.1.1": dict(releases["81.33.1.1"], debianInstaller=deb)}},
                {"supportedGuestMedia": {k: v for k, v in releases.items() if k != "81.33.1.1"}},
            ])
            changes.extend([
                {"launcher": "0.4.3-windows-vm-qa27"},
                {"launcher": "0.4.3-windows-vm-qa28"},
                {"launcher": "0.4.3-windows-vm-qa29"},
                {"launcher": "0.4.3-windows-vm-qa30"},
                {"launcher": "0.4.3-windows-vm-qa31"},
                {"launcher": "0.4.3-windows-vm-qa26"},
                {"launcher": "0.4.3-windows-vm-qa25"},
                {"launcher": "0.4.3-windows-vm-qa24"},
                {"launcher": "0.4.3-windows-vm-qa23"},
                {"launcher": "0.4.3-windows-vm-qa22"},
                {"launcher": "0.4.3-windows-vm-qa21"},
                {"launcher": "0.4.3-windows-vm-qa20"},
                {"requiredOfflineMedia": releases["81.34.1.1"]},
                {"supportedGuestMedia": {**releases, "81.34.1.1": dict(releases["81.34.1.1"], debianInstaller=deb)}},
                {"supportedGuestMedia": {k: v for k, v in releases.items() if k != "81.34.1.1"}},
            ])
            changes.extend([
                {"requiredOfflineMedia": releases["81.35.1.1"]},
                {"supportedGuestMedia": {**releases, "81.35.1.1": dict(releases["81.35.1.1"], debianInstaller=deb)}},
                {"supportedGuestMedia": {k: v for k, v in releases.items() if k != "81.35.1.1"}},
            ])
            changes.extend([
                {"requiredOfflineMedia": releases["81.36.1.1"]},
                {"supportedGuestMedia": {**releases, "81.36.1.1": dict(releases["81.36.1.1"], debianInstaller=deb)}},
                {"supportedGuestMedia": {k: v for k, v in releases.items() if k != "81.36.1.1"}},
            ])
            changes.extend([
                {"requiredOfflineMedia": releases["81.37.1.1"]},
                {"supportedGuestMedia": {**releases, "81.37.1.1": dict(releases["81.37.1.1"], debianInstaller=deb)}},
                {"supportedGuestMedia": {k: v for k, v in releases.items() if k != "81.37.1.1"}},
            ])
            changes.extend([
                {"requiredOfflineMedia": releases["81.38.1.1"]},
                {"supportedGuestMedia": {**releases, "81.38.1.1": dict(releases["81.38.1.1"], debianInstaller=deb)}},
                {"supportedGuestMedia": {k: v for k, v in releases.items() if k != "81.38.1.1"}},
            ])
            changes.extend([
                {"requiredOfflineMedia": releases["81.39.1.1"]},
                {"supportedGuestMedia": {**releases, "81.39.1.1": dict(releases["81.39.1.1"], debianInstaller=deb)}},
                {"supportedGuestMedia": {k: v for k, v in releases.items() if k != "81.39.1.1"}},
            ])
            for other in modified:
                changes.append({"requiredOfflineMedia": other})
                changes.append({"supportedGuestMedia": {**releases, current["version"]: other}})
                with self.assertRaises(reader.Rejected):
                    reader.check_media(rid, dict(binding, requiredOfflineMedia=other), installed_catalog, info)
            for change in changes:
                manifest.write_bytes(json.dumps({**body, **change}).encode())
                with self.assertRaises(ValueError):
                    vm.receipt(root, rid, sha(raw))
                with self.assertRaises(reader.Rejected):
                    reader.check_media(rid, binding, installed_catalog, {**info, **change})
            manifest.write_bytes(json.dumps(body).encode())
            for change in ({"requiredOfflineMedia": old}, {"guest": "81.32"},
                           {"requiredOfflineMedia": dict(releases["81.40.1.1"], profileSchema=True)},
                           {"supportedGuestMedia": {k: v for k, v in releases.items() if k != old["version"]}},
                           {"sealedGuestIncluded": True}, {"windowsGuestBootVerified": True},
                           {"privacyRoutesVerified": True}):
                with self.assertRaises(reader.Rejected):
                    reader.check_media(rid, binding, installed_catalog, {**info, **change})
            with self.assertRaises(reader.Rejected):
                reader.check_media(rid, dict(binding, requiredOfflineMedia=old), installed_catalog, info)
            with self.assertRaises(reader.Rejected):
                reader.check_media(rid, binding, {"RouteVM/supply.json": old["archiveSHA256"]}, info)
            for bad in (marker, pin.read_bytes(), marker + b"different"):
                with self.assertRaises(ValueError):
                    vm.binding(root, bad, info)
            for change in ({"rid": "win-x86"}, {"launcher": "qa12"}, {"sealedGuestIncluded": True},
                           {"launcher": "0.4.3-windows-vm-qa15"}, {"guest": "81.32"},
                           {"requiredOfflineMedia": releases["81.32.1.1"]},
                           {"supportedGuestMedia": {k: v for k, v in releases.items() if k != "81.32.1.1"}},
                           {"launcher": "0.4.3-windows-vm-qa14"}, {"guest": "81.31"},
                           {"requiredOfflineMedia": releases["81.31.1.1"]},
                           {"requiredOfflineMedia": releases["81.27.1.1"]},
                           {"supportedGuestMedia": {k: v for k, v in releases.items() if k != "81.31.1.1"}},
                           {"qemuIncluded": True}, {"signedByPublisher": True}, {"inputs": {}},
                           {"nupkg": {}}, {"files": {}}, {"requiredOfflineMedia": {}},
                           {"filename": "../foreign.zip"}, {"sha256": sha(b"foreign")}):
                manifest.write_bytes(json.dumps({**body, **change}).encode())
                with self.assertRaises(ValueError, msg=str(change)):
                    vm.receipt(root, rid, sha(raw))
            manifest.write_bytes(json.dumps(body).encode())
            (folder / name).write_bytes(b"replaced")
            with self.assertRaises(ValueError):
                vm.receipt(root, rid, sha(raw))
            (folder / name).write_bytes(raw)
            (folder / "spare.zip").touch()
            with self.assertRaises(ValueError):
                vm.receipt(root, rid, sha(raw))
        with self.assertRaises(ValueError):
            json.loads('{"files":{},"files":{}}', object_pairs_hook=vm.unique)

    def test_installed_media_ui_requires_real_stage_observations(self):
        # A detected label never promotes a failed or untested stage.
        self.assertEqual(set(reader.MEDIA_UI), {"installAndVerifyShortcut", "nativeVmEntryGuide",
                                               "nativeModeMenu", "nativeVmSetupCancel", "nativeVmArchiveCancel",
                                               "nativeVmVerifyCancel"})
        for stage, key in reader.MEDIA_UI.items():
            for value in (None, False, 1, "true"):
                with self.assertRaisesRegex(reader.Rejected, "missing VM media instructions at " + stage):
                    reader.check({"state": "FAILED", "stages": {stage: {"status": "PASSED"}},
                                  "metrics": {key: value}})
            for state in ("FAILED", "NOT_TESTED"):
                with self.assertRaisesRegex(reader.Rejected, "installed flow incomplete"):
                    reader.check({"state": "FAILED", "stages": {stage: {"status": state}},
                                  "metrics": {key: True}})

    def test_installed_check_needs_same_kit_and_does_not_substitute_for_foreground(self):
        self.assertIn("nativeVmInstalledCheck", reader.REQUIRED)
        for rid, wrong in (("win-x64", "win-arm64"), ("win-arm64", "win-x64")):
            metrics = dict(bundledVmRid=rid, vmInstalledCheckRid=rid, vmInstalledCheckFiles=191,
                           vmInstalledCheckOwnedMenu=True, vmInstalledCheckReadOnlyResult=True,
                           vmInstalledCheckNoMediaDirectory=True, vmInstalledCheckOriginalTab=True)
            reader.check_installed_files(metrics)
            for field in metrics:
                for bad in (None, False, 1, 190, 191.0, wrong):
                    with self.assertRaises(reader.Rejected, msg=field):
                        reader.check_installed_files({**metrics, field: bad})
            with self.assertRaisesRegex(reader.Rejected, "installed flow incomplete"):
                reader.check({"state": "FAILED", "metrics": metrics, "stages": {
                    "nativeVmInstalledCheck": {"status": "PASSED"},
                    "nativeModeMenu": {"status": "FAILED", "reason": "ModeButtonFocusMissing"},
                    "nativeVmSetupCancel": {"status": "NOT_TESTED"}}})

    def test_read_only_cancel_needs_distinct_installed_foreground_observations(self):
        # Contract-only values. A missing proof cannot borrow another picker's
        # result or promote the UI flow to success.
        steps = dict.fromkeys(("nativeModeMenu", "nativeVmSetupCancel",
                               "nativeVmArchiveCancel", "nativeVmVerifyCancel"), "PASSED")
        truth = ("DirectChildFromInstalledRouteVM", "InitiallyUnselected", "MediaChoice",
                 "StatusRunningAtSelection", "DialogOwned", "ClosePosted", "NoMediaDirectoryCreated",
                 "StatusClearedAfterExit", "OriginalMenuUsable", "PreservedTabAddressAndMode")
        observed = {"vmVerify" + key: True for key in truth}
        observed.update(vmVerifyReleaseNeedingImport=reader.GUEST, vmVerifySelectedRelease=reader.GUEST,
                        vmVerifyFocusGuard="verified", vmVerifyReturnGuard="verified", vmVerifyExitCode=0,
                        vmVerifyPhase="cancelledAndExited", vmVerifyToPickerMs=1, vmVerifyToArchiveMs=2,
                        vmVerifyCancelToExitMs=3)
        reader.check_verify_picker(steps, observed)
        for key in steps:
            for invalid in ("FAILED", "NOT_TESTED"):
                with self.assertRaises(reader.Rejected):
                    reader.check_verify_picker({**steps, key: invalid}, observed)
        for key, value in observed.items():
            wrong = [None, 1, "true"] if value is True else [None, False, -1, "wrong"]
            for invalid in wrong:
                with self.assertRaises(reader.Rejected, msg=key):
                    reader.check_verify_picker(steps, {**observed, key: invalid})
        with self.assertRaises(reader.Rejected):
            reader.check_verify_picker(steps, {k.replace("vmVerify", "vmArchive"): v for k, v in observed.items()})

    def test_onion_resume_requires_its_own_child_and_return(self):
        steps = dict.fromkeys(("nativeVmVerifyCancel", "nativeOnionReturn"), "PASSED")
        flags = ("DirectChildFromInstalledRouteVM", "InitiallyUnselected", "MediaChoice",
                 "StatusRunningAtSelection", "StatusClearedAfterExit", "NoMediaDirectoryCreated",
                 "DraftAndFocusRestored", "EmptyTabRestored")
        sample = {"vmOnion" + key: True for key in flags}
        sample.update(vmOnionPhase="cancelledAndResumed", vmOnionReleaseNeedingImport=reader.GUEST,
                      vmOnionAddressState="verified", vmOnionHomeState="verified",
                      vmOnionExitCode=0, vmOnionToPickerMs=4, vmOnionCancelToExitMs=1)
        reader.check_onion_return(steps, sample)
        for key in steps:
            for invalid in ("FAILED", "NOT_TESTED"):
                with self.assertRaises(reader.Rejected):
                    reader.check_onion_return({**steps, key: invalid}, sample)
        for key, value in sample.items():
            for invalid in ([None, 1, "true", False] if value is True else [None, False, -1, "wrong"]):
                with self.assertRaises(reader.Rejected, msg=key):
                    reader.check_onion_return(steps, {**sample, key: invalid})
        with self.assertRaises(reader.Rejected):
            reader.check_onion_return(steps, {k.replace("vmOnion", "vmVerify"): v for k, v in sample.items()})

    def test_blocked_focus_is_observation_only_and_never_reveals_untrusted_data(self):
        gate = dict(modeFirstKeyboardRequest="notSentExternalForeground")
        for value in ("readyWithoutFocus", "notFocusable", "popupOrGuide", "sampleChanged", "unavailable"):
            fields = dict(gate, modeBlockedLocalTarget=value)
            self.assertEqual(reader.blocked_target(fields), value)
            self.assertEqual(reader.blocked_target(dict(modeBlockedLocalTarget=value)), "unobserved")
            with self.assertRaises(reader.Rejected):
                reader.check({"metrics": fields, "state": "INCOMPLETE", "stages": {
                    "nativeModeMenu": {"status": "FAILED", "reason": "ModeButtonFocusMissing"},
                    "nativeVmVerifyCancel": {"status": "NOT_TESTED"}}})
        for value in (None, True, "arbitrary-external-caption", ["notFocusable"]):
            self.assertEqual(reader.blocked_target(dict(gate, modeBlockedLocalTarget=value)), "unobserved")

    def test_runtime_closure(self):
        rid = "win-arm64"
        runtime = self.root / f"Microsoft.NETCore.App.Runtime.{rid}.8.0.34.nupkg"
        items = {"LICENSE.TXT": b"notice", "THIRD-PARTY-NOTICES.TXT": b"third", "coreclr.dll": b"sample"}
        path = f"runtimes/{rid}/native/coreclr.dll"
        with zipfile.ZipFile(runtime, "x") as z:
            z.writestr("data/RuntimeList.xml", f'<FileList><File Path="{path}"/></FileList>')
            for key, raw in items.items():
                z.writestr(path if key == "coreclr.dll" else key, raw)
        extras = {k: sha(k.encode()) for k in kit.EXTRAS}
        files = {**extras, **{k: sha(raw) for k, raw in items.items()}}
        info = dict(rid=rid, nupkg={runtime.name: kit.sha(runtime, "sha512")}, files=files, inputs=extras)
        vm.check_runtime(self.root, info)
        for changes in ({"another.dll": sha(b"extra")}, {"coreclr.dll": sha(b"changed")}, {"QEMU.exe": sha(b"x")}):
            with self.assertRaises(ValueError):
                vm.check_runtime(self.root, {**info, "files": {**files, **changes}})
        with self.assertRaises(ValueError):
            vm.check_runtime(self.root, {**info, "nupkg": {runtime.name: "0" * 128}})

    def test_exact_inner_and_outer_zip(self):
        def check(names, *, flat=True, expected=None):
            raw = io.BytesIO()
            with warnings.catch_warnings(), zipfile.ZipFile(raw, "w", zipfile.ZIP_DEFLATED) as z:
                warnings.filterwarnings("ignore", message="Duplicate name:.*", category=UserWarning)
                for n in names:
                    z.writestr(n, b"unit data")
            if expected is None:
                expected = {n if isinstance(n, str) else n.filename: sha(b"unit data") for n in names}
            dest = Path(tempfile.mkdtemp(dir=self.root))
            with zipfile.ZipFile(raw) as z:
                vm.unpack(z, expected, dest, flat=flat)
            return {f.relative_to(dest).as_posix(): kit.sha(f) for f in dest.rglob("*") if f.is_file()}

        inner = check(["coreclr.dll", "README.md"])
        outer = check(["coreclr.dll", "RouteVM/coreclr.dll", "RouteVM/README.md"], flat=False)
        self.assertEqual(vm.inventory(outer), inner)
        link = zipfile.ZipInfo("link.dll")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for bad in (["../bad"], ["/bad"], ["subdir/app.dll"], [r"..\bad"], ["file:stream"], ["nul.dll"],
                    ["trailing."], ["a.dll", "A.dll"], ["a.dll", "a.dll"], [link]):
            with self.assertRaises(ValueError, msg=str(bad)):
                check(bad)
        for bad in ("RouteVM/../bad", "RouteVM//bad", "RouteVM/AUX.txt", "C:/bad"):
            with self.assertRaises(ValueError, msg=bad):
                check([bad], flat=False)
        for expected in ({"a.dll": sha(b"changed")}, inner):
            with self.assertRaises(ValueError):
                check(["a.dll"], expected=expected)


if __name__ == "__main__":
    unittest.main()
